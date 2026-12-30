// Replay del asesor comercial en modo buscador contra conversaciones reales.
//
// Toma una copia de botruns (JSONL), elige una muestra (todas las respuestas en las que
// falló consultar_precios + una muestra al azar), reconstruye el historial previo de
// cada número con las respuestas anteriores del registro y vuelve a responder solo con
// el asesor comercial en modo buscador. Las herramientas son de solo lectura: corren
// contra el Postgres de BOT_POSTGRES_URL y no envían nada ni derivan (modo sombra).
// Después un juez (modelo barato) compara a ciegas la respuesta original con la nueva.
//
//   MONGODB_URI=… BOT_POSTGRES_URL=… node scripts/replay-buscador.js <botruns.jsonl> <salida.jsonl> \
//     [--fallidos 120] [--azar 120] [--concurrencia 4] [--semilla 1]
//
// MONGODB_URI solo se usa para leer la configuración del panel (claves y modelos).
require('dotenv').config();
const fs = require('fs');
const mongoose = require('mongoose');
const settings = require('../bot/settings');
const { getConfig } = require('../bot/config');
const { closeStores } = require('../bot/clients/stores');
const llm = require('../bot/clients/llm');
const memoryStore = require('../bot/memory');
const { runAgent } = require('../bot/agent');
const { render, todayLabel } = require('../bot/prompts');
const { COMERCIAL_TOOLS_BUSCADOR } = require('../bot/tools');
const context = require('../bot/context');
const search = require('../bot/search');

const HISTORY_TURNS = 5;
const HISTORY_WINDOW_MS = 24 * 3600 * 1000;
const JUDGE_MODEL = 'gpt-5.4-mini';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? Number(process.argv[i + 1]) : fallback;
}

// Pseudoaleatorio con semilla, para que la muestra sea repetible.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const priceFailed = (run) => (run.trace || []).some((t) => t.tool === 'consultar_precios' && t.result && t.result.Error);
const usable = (run) => run.mode === 'live' && run.comercial && run.input && !run.error && !run.skippedReason;

function pickSample(runs, { failed, random, seed }) {
  const rand = rng(seed);
  const shuffle = (list) => list.map((r) => [rand(), r]).sort((a, b) => a[0] - b[0]).map(([, r]) => r);
  const candidates = runs.filter(usable);
  const withFailure = shuffle(candidates.filter(priceFailed)).slice(0, failed);
  const chosen = new Set(withFailure);
  const others = shuffle(candidates.filter((r) => !chosen.has(r))).slice(0, random);
  return [...withFailure.map((r) => ({ run: r, grupo: 'precio_fallido' })), ...others.map((r) => ({ run: r, grupo: 'azar' }))];
}

// Historial como lo vería el asesor: los turnos anteriores del mismo número (mensaje y
// respuesta del comercial), hasta 5 turnos y dentro de las 24 horas previas.
function historyFor(runs, target) {
  const at = new Date(target.createdAt).getTime();
  return runs
    .filter((r) => r.phoneNumber === target.phoneNumber && usable(r))
    .filter((r) => {
      const t = new Date(r.createdAt).getTime();
      return t < at && at - t < HISTORY_WINDOW_MS;
    })
    .slice(-HISTORY_TURNS)
    .flatMap((r) => [{ role: 'user', content: r.input }, { role: 'assistant', content: r.comercial }]);
}

// Herramientas en modo sombra: set_ultimo_producto no escribe en Redis.
const TOOLS = COMERCIAL_TOOLS_BUSCADOR.map((tool) => (tool.name === 'set_ultimo_producto'
  ? { ...tool, run: async () => 'OK' }
  : tool));

async function replay(item, runs, base) {
  const { run } = item;
  const history = historyFor(runs, run);
  const original = memoryStore.loadHistory;
  const ctx = { phone: run.phoneNumber, visitorId: 'replay', mensaje: run.input, live: false, redisPrefix: 'replay:', effects: [], derived: false };
  const started = Date.now();
  // runAgent toma el historial de la memoria: se le pasa el reconstruido.
  memoryStore.loadHistory = async () => history;
  try {
    const result = await runAgent({
      name: 'comercial',
      model: getConfig().llm.modelComercial,
      system: render('comercial.buscador.system', {
        ...base,
        fecha: todayLabel(getConfig().timezone, new Date(run.createdAt)),
        ultimo_producto: '',
        historial_obligatorio: '',
      }),
      input: render('comercial.user', { mensaje: run.input }),
      tools: TOOLS,
      memory: { table: 'replay', sessionId: run.phoneNumber, save: false },
      ctx,
    });
    return { output: result.output, trace: result.trace, usage: result.usage, derived: ctx.derived, ms: Date.now() - started, history };
  } finally {
    memoryStore.loadHistory = original;
  }
}

function summarizeTrace(trace) {
  return (trace || []).map((t) => {
    const r = t.result || {};
    const ok = r.Error || r.encontrado === false ? 'sin resultado' : 'ok';
    return `${t.tool}(${JSON.stringify(t.args).slice(0, 120)}) → ${ok}`;
  }).join('\n') || '(sin herramientas)';
}

const JUDGE_PROMPT = `Sos un evaluador de un asesor comercial por WhatsApp de una empresa argentina de merchandising (GM Promociones).
Te doy el historial, el último mensaje del cliente y dos respuestas posibles (A y B), cada una con las herramientas que usó.
Las dos respuestas se generaron en momentos distintos: el stock y algunos precios pueden haber cambiado, NO penalices diferencias de stock o de precio en sí mismas.
Evaluá cuál atiende mejor al cliente:
- encontró productos que corresponden a lo que pidió (aunque lo haya nombrado distinto);
- dio precio cuando el cliente lo pidió y había forma de obtenerlo, en vez de decir que no pudo;
- no inventó productos, precios ni links (todo dato debe salir de una herramienta);
- avanzó la venta sin vueltas, con una sola pregunta al final, y derivó a ventas solo cuando correspondía.
Respondé SOLO un JSON: {"mejor":"A"|"B"|"empate","grave_A":bool,"grave_B":bool,"motivo":"una oración"}.
"grave" = la respuesta tiene un error que perjudica al cliente o a la empresa (producto que no corresponde, dato inventado, precio equivocado, no responde lo que se pidió).`;

async function judge(item, result, rand) {
  const swap = rand() < 0.5;
  const original = { text: item.run.comercial, trace: summarizeTrace(item.run.trace.filter((t) => t.agent === 'comercial')) };
  const nuevo = { text: result.output, trace: summarizeTrace(result.trace) };
  const [A, B] = swap ? [nuevo, original] : [original, nuevo];
  const history = result.history.map((m) => `${m.role === 'user' ? 'Cliente' : 'Asesor'}: ${m.content}`).join('\n') || '(sin historial)';
  const reply = await llm.chatCompletion({
    model: JUDGE_MODEL,
    messages: [
      { role: 'system', content: JUDGE_PROMPT },
      { role: 'user', content: `HISTORIAL:\n${history}\n\nÚLTIMO MENSAJE DEL CLIENTE:\n${item.run.input}\n\nRESPUESTA A:\n${A.text}\nHerramientas A:\n${A.trace}\n\nRESPUESTA B:\n${B.text}\nHerramientas B:\n${B.trace}` },
    ],
  });
  const verdict = JSON.parse(String(reply.content).replace(/^```(json)?|```$/g, '').trim());
  const map = (v) => (v === 'empate' ? 'empate' : ((v === 'A') !== swap ? 'original' : 'buscador'));
  return {
    mejor: map(verdict.mejor),
    grave_original: swap ? verdict.grave_B : verdict.grave_A,
    grave_buscador: swap ? verdict.grave_A : verdict.grave_B,
    motivo: verdict.motivo,
  };
}

async function main() {
  const [input, output] = process.argv.slice(2).filter((a) => !a.startsWith('--') && !/^\d+$/.test(a));
  if (!input || !output) throw new Error('Uso: node scripts/replay-buscador.js <botruns.jsonl> <salida.jsonl>');
  await mongoose.connect(process.env.MONGODB_URI);
  await settings.load();
  await mongoose.disconnect();

  const runs = fs.readFileSync(input, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  const seed = arg('semilla', 1);
  const sample = pickSample(runs, { failed: arg('fallidos', 120), random: arg('azar', 120), seed });
  const base = {
    empresa_info: await context.getBusinessInfo(),
    indice_categorias: await search.categoryIndex(),
  };
  const done = new Set(fs.existsSync(output)
    ? fs.readFileSync(output, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).id)
    : []);
  console.log(`[replay] muestra ${sample.length} (${done.size} ya hechas) · índice: ${base.indice_categorias.slice(0, 120)}…`);

  const rand = rng(seed + 7);
  const queue = sample.filter((item) => !done.has(String(item.run._id)));
  let next = 0;
  let finished = 0;
  async function worker() {
    while (next < queue.length) {
      const item = queue[next];
      next += 1;
      const record = { id: String(item.run._id), grupo: item.grupo, fecha: item.run.createdAt, input: item.run.input, original: item.run.comercial };
      try {
        const result = await replay(item, runs, base);
        Object.assign(record, {
          buscador: result.output, trace: result.trace, usage: result.usage, derivo: result.derived, ms: result.ms,
          precio_fallido_original: priceFailed(item.run),
          precio_fallido_buscador: result.trace.some((t) => t.tool === 'consultar_precios' && t.result && t.result.Error),
          consulto_precio_buscador: result.trace.some((t) => t.tool === 'consultar_precios'),
        });
        record.juez = await judge(item, result, rand);
      } catch (err) {
        record.error = err.message;
      }
      fs.appendFileSync(output, `${JSON.stringify(record)}\n`);
      finished += 1;
      if (finished % 10 === 0) console.log(`[replay] ${finished}/${queue.length}`);
    }
  }
  await Promise.all(Array.from({ length: arg('concurrencia', 4) }, worker));
  console.log('[replay] listo');
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => closeStores());
