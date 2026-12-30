const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const llm = require('../../bot/clients/llm');
const memory = require('../../bot/memory');
const brevo = require('../../bot/clients/brevo');
const context = require('../../bot/context');
const conversations = require('../../services/conversations');
const BotRun = require('../../models/BotRun');
const pipeline = require('../../bot/pipeline');
const settings = require('../../bot/settings');

const originals = [];
function stub(obj, key, fn) {
  originals.push([obj, key, obj[key]]);
  obj[key] = fn;
}

let log;
let savedRun;
let status;

beforeEach(() => {
  log = { sent: [], derived: [], saved: [], created: [], models: [], lastMsg: [] };
  status = { exists: true, isSilenced: false, isDesilenced: false };
  stub(memory, 'loadHistory', async () => []);
  stub(memory, 'saveTurn', async (table) => { log.saved.push(table); });
  stub(brevo, 'sendMessage', async (msg) => { log.sent.push(msg); });
  stub(context, 'getBusinessInfo', async () => 'Nombre: GM');
  stub(context, 'getFaqs', async () => 'Pregunta: x');
  stub(context, 'getCatalogsText', async () => 'CATÁLOGO 1');
  stub(context, 'getListaFinal', async () => '- Mate (ID: 1)');
  stub(context, 'getUltimoProducto', async () => '');
  stub(context, 'getHistory', async () => 'Agente: hola');
  stub(conversations, 'peekConversationStatus', async () => status);
  stub(conversations, 'deriveToHuman', async (phone, data) => { log.derived.push({ phone, ...data }); });
  stub(conversations, 'updateLastUserMessage', async (phone, text) => { log.lastMsg.push(text); });
  stub(BotRun, 'create', async (run) => { savedRun = run; });
  // Modelo falso: el comercial deriva, FAQs no aplica, el redactor arma el texto final.
  stub(llm, 'chatCompletion', async ({ model, messages }) => {
    const system = messages[0].content;
    log.models.push(model);
    if (system.includes('Asistente de FAQs')) return { content: 'ESTA_CONSULTA_NO_RESPONDE_A_FAQS' };
    if (system.includes('Editor Final')) return { content: 'Ya le pasé toda la información a un asesor.' };
    const usedTool = messages.some((m) => m.role === 'tool');
    if (!usedTool) {
      return {
        content: null,
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 'contacto_ventas', arguments: '{"consulta":"Quiere 100 mates"}' } }],
      };
    }
    return { content: 'Perfecto. Ya le pasé toda la información…' };
  });
});

afterEach(() => {
  while (originals.length) {
    const [obj, key, value] = originals.pop();
    obj[key] = value;
  }
  settings.setForTests({});
});

const batch = (text) => [[{ message: text }], { text, last: { visitorId: 'v1', message: text } }];

test('modo live: deriva, responde por Brevo y guarda memoria', async () => {
  settings.setForTests({ mode: 'live' });
  await pipeline.processBatch('5493511111111', ...batch('quiero 100 mates'));
  assert.equal(savedRun.error, undefined);
  assert.deepEqual(log.sent, [{ visitorId: 'v1', text: 'Ya le pasé toda la información a un asesor.' }]);
  assert.equal(log.derived.length, 1);
  assert.equal(log.derived[0].derivationReason, 'Quiere 100 mates');
  assert.equal(log.derived[0].lastUserMessage, 'quiero 100 mates');
  assert.deepEqual(log.saved, ['gm_asistente_comercial'], 'solo el comercial tiene memoria, como en n8n');
  assert.deepEqual(log.lastMsg, ['quiero 100 mates']);
  assert.ok(log.models.includes('gpt-6.1-terra'));
  assert.equal(savedRun.sent, true);
  assert.equal(savedRun.derived, true);
});

test('modo sombra: no envía, no deriva, no escribe memoria; registra lo que haría', async () => {
  settings.setForTests({ mode: 'shadow' });
  await pipeline.processBatch('5493511111111', ...batch('quiero 100 mates'));
  assert.deepEqual(log.sent, []);
  assert.deepEqual(log.derived, []);
  assert.deepEqual(log.saved, []);
  assert.equal(savedRun.sent, false);
  assert.equal(savedRun.output, 'Ya le pasé toda la información a un asesor.');
  const types = savedRun.effects.map((e) => `${e.type}:${e.live}`);
  assert.deepEqual(types.sort(), ['brevo_send:false', 'derivation:false']);
});

test('si la conversación se silenció mientras se esperaba, no responde', async () => {
  settings.setForTests({ mode: 'live' });
  status = { exists: true, isSilenced: true };
  await pipeline.processBatch('5493511111111', ...batch('hola'));
  assert.equal(savedRun.skippedReason, 'silenciado');
  assert.deepEqual(log.sent, []);
});

test('si un agente falla igual responde con el otro (bug de n8n)', async () => {
  settings.setForTests({ mode: 'live' });
  const fake = llm.chatCompletion;
  llm.chatCompletion = async (args) => {
    if (args.messages[0].content.includes('Asistente de FAQs')) throw new Error('timeout');
    return fake(args);
  };
  await pipeline.processBatch('5493511111111', ...batch('quiero 100 mates'));
  assert.equal(log.sent.length, 1);
  assert.equal(savedRun.faqs, 'SIN_ACCION');
});

test('reactivado por un asesor: inyecta el historial del propio teléfono', async () => {
  settings.setForTests({ mode: 'live' });
  status = { exists: true, isSilenced: false, isDesilenced: true };
  let system = '';
  const fake = llm.chatCompletion;
  llm.chatCompletion = async (args) => {
    if (args.messages[0].content.includes('Editor Final')) system = args.messages[0].content;
    return fake(args);
  };
  await pipeline.processBatch('5493511111111', ...batch('sigo'));
  assert.match(system, /HISTORIAL RECIENTE[\s\S]*Agente: hola/);
});

test('modo buscador: el asesor recibe categorías y la herramienta buscar_productos, no la lista', async () => {
  settings.setForTests({ mode: 'live', catalogMode: 'buscador' });
  stub(context, 'getCategoryIndex', async () => 'Mates (3)');
  stub(context, 'getListaFinal', async () => { throw new Error('no debería cargar la lista'); });
  let comercial;
  const fake = llm.chatCompletion;
  llm.chatCompletion = async (args) => {
    const system = args.messages[0].content;
    if (!system.includes('Asistente de FAQs') && !system.includes('Editor Final')) comercial = args;
    return { ...(await fake(args)), usage: { input: 100, cached: 60, output: 5 } };
  };
  await pipeline.processBatch('5493511111111', ...batch('quiero 100 mates'));
  assert.equal(savedRun.catalogMode, 'buscador');
  assert.match(comercial.messages[0].content, /Mates \(3\)/);
  assert.doesNotMatch(comercial.messages[0].content, /Mate \(ID: 1\)/);
  assert.ok(comercial.tools.some((t) => t.function.name === 'buscar_productos'));
  // El comercial hizo 2 llamadas (herramienta + respuesta) y se suman sus tokens.
  assert.deepEqual(savedRun.usage.comercial, { input: 200, cached: 120, output: 10, calls: 2 });
  assert.deepEqual(savedRun.usage.redactor, { input: 100, cached: 60, output: 5, calls: 1 });
});

test('modo lista (por defecto): el asesor recibe el catálogo y no tiene buscar_productos', async () => {
  settings.setForTests({ mode: 'live' });
  let comercial;
  const fake = llm.chatCompletion;
  llm.chatCompletion = async (args) => {
    const system = args.messages[0].content;
    if (!system.includes('Asistente de FAQs') && !system.includes('Editor Final')) comercial = args;
    return fake(args);
  };
  await pipeline.processBatch('5493511111111', ...batch('quiero 100 mates'));
  assert.equal(savedRun.catalogMode, 'lista');
  assert.match(comercial.messages[0].content, /Mate \(ID: 1\)/);
  assert.ok(!comercial.tools.some((t) => t.function.name === 'buscar_productos'));
});

test('números fuera de los prefijos permitidos no reciben envío', async () => {
  settings.setForTests({ mode: 'live' });
  await pipeline.processBatch('34600111222', ...batch('hola'));
  assert.equal(savedRun.skippedReason, 'prefijo_no_permitido');
  assert.deepEqual(log.sent, []);
});
