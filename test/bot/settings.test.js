const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const settings = require('../../bot/settings');
const { getConfig } = require('../../bot/config');

const { Setting } = settings;
const originalUpdateOne = Setting.updateOne;
let writes;

beforeEach(() => {
  writes = [];
  settings.setForTests({});
  Setting.updateOne = async (filter, update) => { writes.push(update.$set.values); };
});

afterEach(() => {
  Setting.updateOne = originalUpdateOne;
  settings.setForTests({});
});

test('sin configuración guardada: valores por defecto, bot apagado y modelos de OpenAI', () => {
  const cfg = getConfig();
  assert.equal(cfg.mode, 'off');
  assert.equal(cfg.debounceMs, 9000);
  assert.equal(cfg.llm.modelComercial, 'gpt-6.1-terra');
  assert.equal(cfg.llm.modelFaqs, 'gpt-5.4-mini');
  assert.equal(cfg.llm.modelRedactor, 'gpt-5.4-mini');
  assert.equal(cfg.llm.openaiUrl, 'https://api.openai.com/v1');
  assert.equal(cfg.sync.enabled, false);
});

test('no lee variables de entorno', () => {
  process.env.BOT_MODE = 'live';
  process.env.OPENAI_API_KEY = 'sk-env';
  try {
    assert.equal(getConfig().mode, 'off');
    assert.equal(getConfig().llm.openaiKey, '');
  } finally {
    delete process.env.BOT_MODE;
    delete process.env.OPENAI_API_KEY;
  }
});

test('las conexiones a bases de datos vienen del entorno y no son editables', () => {
  process.env.REDIS_URL = 'redis://r:6379';
  process.env.BOT_POSTGRES_URL = 'postgres://p/db';
  process.env.BOT_MONGODB_URI = 'mongodb://m/gm_bot';
  try {
    const cfg = getConfig();
    assert.equal(cfg.redisUrl, 'redis://r:6379');
    assert.equal(cfg.postgresUrl, 'postgres://p/db');
    assert.equal(cfg.mongoUri, 'mongodb://m/gm_bot');
    const keys = settings.publicView().fields.map((f) => f.key);
    assert.ok(!keys.some((k) => /redis|postgres|mongo/i.test(k)));
  } finally {
    delete process.env.REDIS_URL;
    delete process.env.BOT_POSTGRES_URL;
    delete process.env.BOT_MONGODB_URI;
  }
});

test('guarda, normaliza y avisa qué cambió', async () => {
  const calls = [];
  settings.onChange(async (changed) => { calls.push(changed); });
  const { changed } = await settings.update({
    mode: 'shadow', debounceSeconds: '12', allowedPrefixes: '54, 598 ,', wcBaseUrl: 'https://x.com/',
  });
  assert.deepEqual(changed.sort(), ['allowedPrefixes', 'debounceSeconds', 'mode', 'wcBaseUrl']);
  const cfg = getConfig();
  assert.equal(cfg.mode, 'shadow');
  assert.equal(cfg.debounceMs, 12000);
  assert.deepEqual(cfg.allowedPrefixes, ['54', '598']);
  assert.equal(cfg.sync.wcBaseUrl, 'https://x.com');
  assert.equal(writes.length, 1);
  assert.ok(calls.length >= 1);
});

test('sin cambios no escribe', async () => {
  const { changed } = await settings.update({ mode: 'off' });
  assert.deepEqual(changed, []);
  assert.equal(writes.length, 0);
});

test('secretos: nunca se exponen, "" no cambia y null borra', async () => {
  await settings.update({ openaiApiKey: 'sk-abcdefghijklmnop' });
  assert.equal(getConfig().llm.openaiKey, 'sk-abcdefghijklmnop');
  const view = settings.publicView();
  assert.deepEqual(view.values.openaiApiKey, { configured: true, hint: '…mnop' });
  assert.doesNotMatch(JSON.stringify(view), /sk-abcdefgh/);

  await settings.update({ openaiApiKey: '' });
  assert.equal(getConfig().llm.openaiKey, 'sk-abcdefghijklmnop');
  await settings.update({ openaiApiKey: null });
  assert.equal(getConfig().llm.openaiKey, '');
  assert.deepEqual(settings.publicView().values.openaiApiKey, { configured: false });
});

test('valida tipos y rechaza valores inválidos sin guardar', async () => {
  const cases = [
    [{ mode: 'turbo' }, /opción inválida/],
    [{ debounceSeconds: 0 }, /mínimo 1/],
    [{ debounceSeconds: 'abc' }, /número/],
    [{ syncEnabled: 'si' }, /sí o no/],
    [{ cronPrecios: 'todos los días' }, /cron inválida/],
    [{ brevoBaseUrl: 'ftp://x' }, /http/],
    [{ memoryTableComercial: 'drop table;' }, /formato inválido/],
    [{ noExiste: 1 }, /Parámetro desconocido/],
  ];
  for (const [patch, message] of cases) {
    await assert.rejects(settings.update(patch), (err) => err instanceof settings.SettingsError && message.test(err.message));
  }
  assert.equal(writes.length, 0);
});

test('null vuelve al valor por defecto en campos comunes', async () => {
  await settings.update({ modelFaqs: 'gpt-x' });
  await settings.update({ modelFaqs: null });
  assert.equal(getConfig().llm.modelFaqs, 'gpt-5.4-mini');
});

test('el esquema publicado no incluye OpenRouter', () => {
  const keys = settings.publicView().fields.map((f) => f.key);
  assert.ok(!keys.some((k) => /openrouter/i.test(k)));
  assert.ok(keys.includes('openaiApiKey'));
});
