// Aplica en caliente los cambios de Configuración: reconecta stores, reinicia el
// debounce, invalida cachés y reprograma los crons, sin reiniciar el servidor.
const settings = require('./settings');
const { ensureSchema } = require('./schema');
const dashboardApi = require('./clients/dashboardApi');
const context = require('./context');
const pipeline = require('./pipeline');
const sync = require('../sync');

const DEBOUNCE_KEYS = ['mode', 'debounceSeconds'];
const DASHBOARD_KEYS = ['dashboardApiUrl', 'dashboardApiUser', 'dashboardApiPassword', 'dashboardApiKey'];
const CONTEXT_KEYS = DASHBOARD_KEYS;
const SYNC_KEYS = ['syncEnabled', 'cronProductos', 'cronVariantes', 'cronPrecios', 'timezone'];

const touches = (changed, keys) => changed.some((k) => keys.includes(k));

async function applyChanges(changed) {
  if (touches(changed, DEBOUNCE_KEYS)) pipeline.resetDebouncer();
  if (touches(changed, DASHBOARD_KEYS)) dashboardApi.resetTokenCache();
  if (touches(changed, CONTEXT_KEYS)) context.clearCache();
  if (touches(changed, SYNC_KEYS)) sync.applySchedule();
  console.log(`[settings] aplicados: ${changed.join(', ')}`);
}

async function init() {
  settings.onChange(applyChanges);
  await settings.load();
  console.log(`🤖 Bot: modo ${settings.current().mode}`);
  try {
    if (await ensureSchema()) console.log('✓ Tablas del bot verificadas en Postgres');
  } catch (err) {
    console.error('✗ No se pudieron crear las tablas del bot:', err.message);
  }
  sync.applySchedule();
}

module.exports = { init, applyChanges };
