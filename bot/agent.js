// Agente con herramientas: system + memoria + mensaje, y bucle de tool calls
// hasta que el modelo responde texto (equivalente al nodo Agent de n8n).
const llm = require('./clients/llm');
const memoryStore = require('./memory');
const { getConfig } = require('./config');

function toolSchema(tool) {
  return { type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } };
}

function parseArgs(raw) {
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

async function runAgent({ name, model, system, input, tools = [], memory, ctx }) {
  let usage = null;
  const cfg = getConfig();
  const history = memory ? await memoryStore.loadHistory(memory.table, memory.sessionId, cfg.memoryWindow) : [];
  const messages = [{ role: 'system', content: system }, ...history, { role: 'user', content: input }];
  const byName = new Map(tools.map((t) => [t.name, t]));
  const trace = [];

  for (let i = 0; i < cfg.maxToolIterations; i += 1) {
    const reply = await llm.chatCompletion({ model, messages, tools: tools.map(toolSchema), cacheKey: `gm-${name}` });
    usage = llm.addUsage(usage, reply.usage);
    const calls = reply.tool_calls || [];
    if (!calls.length) {
      const output = String(reply.content || '').trim();
      if (memory && memory.save) await memoryStore.saveTurn(memory.table, memory.sessionId, input, output);
      return { output, trace, usage };
    }
    messages.push({ role: 'assistant', content: reply.content || null, tool_calls: calls, rawItems: reply.rawItems });
    for (const call of calls) {
      const tool = byName.get(call.function && call.function.name);
      const args = parseArgs(call.function && call.function.arguments);
      let result;
      try {
        result = tool ? await tool.run(args, ctx) : { error: `Herramienta desconocida: ${call.function.name}` };
      } catch (err) {
        console.error(`[bot] ${name}: error en ${call.function.name}:`, err.message);
        result = { error: 'La herramienta falló, no uses datos inventados.' };
      }
      trace.push({ tool: call.function && call.function.name, args, result });
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: typeof result === 'string' ? result : JSON.stringify(result),
      });
    }
  }
  throw new Error(`${name}: se superó el máximo de ${cfg.maxToolIterations} iteraciones de herramientas`);
}

module.exports = { runAgent };
