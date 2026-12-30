// Llamadas a la API de OpenAI: chat con tools (agentes), transcripción de audio y
// análisis de imagen. Una sola API key, configurada en el panel.
const { request } = require('./http');
const { getConfig } = require('../config');

function openaiHeaders() {
  const { llm } = getConfig();
  if (!llm.openaiKey) throw new Error('Falta la API key de OpenAI en Configuración');
  return { Authorization: `Bearer ${llm.openaiKey}` };
}

// Convierte la conversación (formato chat: system/user/assistant/tool) a items de la
// Responses API. Los items crudos de una respuesta anterior (razonamiento + llamadas a
// herramientas) se reenvían tal cual para que el modelo conserve su razonamiento.
function toResponsesInput(messages) {
  let instructions = '';
  const input = [];
  for (const m of messages) {
    if (m.role === 'system') {
      instructions += (instructions ? '\n\n' : '') + m.content;
    } else if (m.role === 'tool') {
      input.push({ type: 'function_call_output', call_id: m.tool_call_id, output: String(m.content) });
    } else if (m.role === 'assistant' && m.rawItems) {
      input.push(...m.rawItems);
    } else if (m.role === 'assistant' && m.tool_calls && m.tool_calls.length) {
      if (m.content) input.push({ role: 'assistant', content: m.content });
      for (const c of m.tool_calls) {
        input.push({ type: 'function_call', call_id: c.id, name: c.function.name, arguments: c.function.arguments || '{}' });
      }
    } else {
      input.push({ role: m.role, content: String(m.content ?? '') });
    }
  }
  return { instructions, input };
}

// Adapta la salida de la Responses API al formato que usa el agente
// ({ content, tool_calls }), guardando los items crudos para el siguiente turno.
function fromResponsesOutput(output = []) {
  const text = [];
  const toolCalls = [];
  for (const item of output) {
    if (item.type === 'message') {
      for (const part of item.content || []) if (part.type === 'output_text') text.push(part.text);
    } else if (item.type === 'function_call') {
      toolCalls.push({ id: item.call_id, type: 'function', function: { name: item.name, arguments: item.arguments } });
    }
  }
  return { content: text.join('').trim(), tool_calls: toolCalls, rawItems: output };
}

// Llamada de un agente vía Responses API (necesaria para usar herramientas con
// modelos de razonamiento como gpt-6.1-terra). store:false → OpenAI no guarda la
// conversación; el razonamiento viaja cifrado entre turnos.
async function chatCompletion({ model, messages, tools, cacheKey }) {
  const { llm } = getConfig();
  const { instructions, input } = toResponsesInput(messages);
  const body = { model, instructions, input, store: false, include: ['reasoning.encrypted_content'] };
  // Misma clave para el mismo agente: OpenAI rutea al mismo caché el prefijo fijo del prompt.
  if (cacheKey) body.prompt_cache_key = cacheKey;
  if (tools && tools.length) {
    body.tools = tools.map((t) => ({
      type: 'function',
      name: t.function.name,
      description: t.function.description,
      parameters: t.function.parameters,
    }));
  }
  if (llm.reasoningEffort) body.reasoning = { effort: llm.reasoningEffort };
  const data = await request(`${llm.openaiUrl}/responses`, {
    method: 'POST',
    headers: openaiHeaders(),
    json: body,
    timeoutMs: 180000,
  });
  if (!data || !Array.isArray(data.output)) throw new Error(`Respuesta de modelo inválida (${model})`);
  if (data.status === 'incomplete') {
    const reason = data.incomplete_details && data.incomplete_details.reason;
    throw new Error(`Respuesta incompleta de ${model}${reason ? `: ${reason}` : ''}`);
  }
  return { ...fromResponsesOutput(data.output), usage: normalizeUsage(data.usage) };
}

// Tokens de una llamada: entrada total, la parte leída del caché y salida.
function normalizeUsage(usage) {
  if (!usage) return null;
  const details = usage.input_tokens_details || usage.prompt_tokens_details || {};
  return {
    input: usage.input_tokens ?? usage.prompt_tokens ?? 0,
    cached: details.cached_tokens ?? 0,
    output: usage.output_tokens ?? usage.completion_tokens ?? 0,
  };
}

function addUsage(total, usage) {
  if (!usage) return total;
  const base = total || { input: 0, cached: 0, output: 0, calls: 0 };
  return {
    input: base.input + (usage.input || 0),
    cached: base.cached + (usage.cached || 0),
    output: base.output + (usage.output || 0),
    calls: base.calls + (usage.calls || 1),
  };
}

const EMBEDDING_DIMENSIONS = 1536;

// Vectores de significado (embeddings) para el buscador de productos. Hasta 100 textos por llamada.
async function embed(texts) {
  const { llm } = getConfig();
  const out = [];
  for (let i = 0; i < texts.length; i += 100) {
    const batch = texts.slice(i, i + 100);
    const data = await request(`${llm.openaiUrl}/embeddings`, {
      method: 'POST',
      headers: openaiHeaders(),
      // La tabla guarda vectores de EMBEDDING_DIMENSIONS; los modelos text-embedding-3 permiten fijarlo.
      json: {
        model: llm.modelEmbeddings,
        input: batch,
        ...(/^text-embedding-3/.test(llm.modelEmbeddings) ? { dimensions: EMBEDDING_DIMENSIONS } : {}),
      },
      timeoutMs: 120000,
    });
    if (!data || !Array.isArray(data.data) || data.data.length !== batch.length) {
      throw new Error(`Respuesta de embeddings inválida (${llm.modelEmbeddings})`);
    }
    for (const item of [...data.data].sort((a, b) => a.index - b.index)) out.push(item.embedding);
  }
  return out;
}

async function transcribeAudio(buffer, contentType, filename = 'audio.ogg') {
  const { llm } = getConfig();
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: contentType }), filename);
  form.append('model', llm.modelTranscribe);
  const data = await request(`${llm.openaiUrl}/audio/transcriptions`, {
    method: 'POST',
    headers: openaiHeaders(),
    body: form,
    timeoutMs: 120000,
  });
  return (data && data.text) || '';
}

async function analyzeImage(buffer, contentType, prompt) {
  const { llm } = getConfig();
  const url = `data:${contentType};base64,${buffer.toString('base64')}`;
  const data = await request(`${llm.openaiUrl}/chat/completions`, {
    method: 'POST',
    headers: openaiHeaders(),
    json: {
      model: llm.modelVision,
      messages: [{
        role: 'user',
        content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url } }],
      }],
    },
    timeoutMs: 120000,
  });
  return (data && data.choices && data.choices[0] && data.choices[0].message.content) || '';
}

module.exports = {
  chatCompletion, transcribeAudio, analyzeImage, embed, EMBEDDING_DIMENSIONS, toResponsesInput, fromResponsesOutput, normalizeUsage, addUsage,
};
