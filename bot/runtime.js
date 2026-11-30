// Aplica en caliente los cambios de Configuración: reconecta stores, reinicia el
// debounce, invalida cachés y reprograma los crons, sin reiniciar el servidor.
const settings = require('./settings');
const { closeStores } = require('./clients/stores');
const dashboardApi = require('./clients/dashboardApi');
const context = require('./context');
const pipeline = require('./pipeline');
const sync = require('../sync');

const STORE_KEYS = ['redisUrl', 'postgresUrl', 'botMongoUri'];
const DEBOUNCE_KEYS = ['mode', 'debounceSeconds', 'redisUrl'];
const DASHBOARD_KEYS = ['dashboardApiUrl', 'dashboardApiUser', 'dashboardApiPassword'];
const CONTEXT_KEYS = [...STORE_KEYS, ...DASHBOARD_KEYS];
const SYNC_KEYS = ['syncEnabled', 'cronProductos', 'cronVariantes', 'cronPrecios', 'timezone'];

const touches = (changed, keys) => changed.some((k) => keys.includes(k));

async function applyChanges(changed) {
  if (touches(changed, DEBOUNCE_KEYS)) pipeline.resetDebouncer();
  if (touches(changed, STORE_KEYS)) await closeStores();
  if (touches(changed, DASHBOARD_KEYS)) dashboardApi.resetTokenCache();
  if (touches(changed, CONTEXT_KEYS)) context.clearCache();
  if (touches(changed, SYNC_KEYS)) sync.applySchedule();
  console.log(`[settings] aplicados: ${changed.join(', ')}`);
}

async function init() {
  settings.onChange(applyChanges);
  await settings.load();
  console.log(`🤖 Bot: modo ${settings.current().mode}`);
  sync.applySchedule();
}

module.exports = { init, applyChanges };
