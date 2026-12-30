const express = require('express');
const { getConfig } = require('./config');
const { handleEvent } = require('./pipeline');
const { notifyError } = require('./errors');
const { validatePassword } = require('../middleware/auth');
const BotRun = require('../models/BotRun');
const settings = require('./settings');
const { checkStores } = require('./clients/stores');

// POST /webhooks/brevo — reemplazo del webhook de n8n. Responde 200 al instante
// (Brevo no espera la respuesta del bot) y procesa en segundo plano.
const webhook = express.Router();

webhook.post('/brevo', (req, res) => {
  const { webhookToken } = getConfig();
  if (webhookToken && req.query.token !== webhookToken) {
    return res.status(401).json({ error: 'token inválido' });
  }
  res.json({ ok: true });
  const body = req.body || {};
  handleEvent(body)
    .then((result) => console.log(`[bot] ${body.event_name} ${body.identifiers && body.identifiers.whatsapp_id}: ${result}`))
    .catch((err) => notifyError(err, 'handleEvent', { evento: body.event_name }));
});

// GET /api/bot/runs — últimas corridas (para comparar en modo sombra).
const api = express.Router();

api.get('/runs', validatePassword, async (req, res) => {
  try {
    const filter = req.query.phone ? { phoneNumber: String(req.query.phone) } : {};
    const limit = Math.min(parseInt(req.query.limit, 10) || 50, 500);
    res.json(await BotRun.find(filter).sort({ createdAt: -1 }).limit(limit).lean());
  } catch (error) {
    console.error('Error en GET /api/bot/runs:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

api.get('/status', validatePassword, (req, res) => {
  const cfg = getConfig();
  res.json({ mode: cfg.mode, debounceMs: cfg.debounceMs, syncEnabled: cfg.sync.enabled });
});

// GET/PUT /api/bot/settings — parámetros editables desde "Configuración".
// Los secretos se devuelven enmascarados; en el PUT, "" deja el secreto como está y
// null lo borra.
// Estado de las bases y del índice del buscador de productos (modo "buscador").
async function storesStatus() {
  const stores = await checkStores();
  stores.buscador = { configured: stores.postgres.configured, ok: false };
  if (stores.postgres.ok) {
    try {
      const status = await require('./search').indexStatus();
      Object.assign(stores.buscador, { ok: status.productos > 0, productos: status.productos, actualizado: status.actualizado });
    } catch (err) {
      stores.buscador.error = 'índice no creado';
    }
  }
  return stores;
}

api.get('/settings', validatePassword, async (req, res) => {
  res.json({ ...settings.publicView(), stores: await storesStatus() });
});

api.put('/settings', validatePassword, async (req, res) => {
  const values = req.body && req.body.values;
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    return res.status(400).json({ error: 'Se espera { values: { ... } }' });
  }
  try {
    const { changed, view } = await settings.update(values);
    res.json({ ...view, changed, stores: await storesStatus() });
  } catch (error) {
    const known = error instanceof settings.SettingsError;
    if (!known) console.error('Error en PUT /api/bot/settings:', error);
    res.status(known ? 400 : 500).json({ error: known ? error.message : 'Error interno del servidor' });
  }
});

api.use(require('./knowledgeRoutes'));

module.exports = { webhook, api };
