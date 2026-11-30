// Cliente de dashboard-api (servicio aparte): interruptor global del bot, clientes y catálogos.
const { request } = require('./http');
const { getConfig } = require('../config');

const TOKEN_TTL_MS = 10 * 60 * 1000;
let cached = null; // { token, at }

async function login(force = false) {
  if (!force && cached && Date.now() - cached.at < TOKEN_TTL_MS) return cached.token;
  const { dashboardApi } = getConfig();
  if (!dashboardApi.url) throw new Error('DASHBOARD_API_URL no configurado');
  const data = await request(`${dashboardApi.url}/auth/login`, {
    method: 'POST',
    json: { username: dashboardApi.user, password: dashboardApi.password },
  });
  if (!data || !data.token) throw new Error('dashboard-api: login sin token');
  cached = { token: data.token, at: Date.now() };
  return cached.token;
}

async function call(path, options = {}) {
  const { dashboardApi } = getConfig();
  const run = async (token) => request(`${dashboardApi.url}${path}`, {
    ...options,
    headers: { ...(options.headers || {}), Authorization: `Bearer ${token}` },
  });
  try {
    return await run(await login());
  } catch (err) {
    if (err.status !== 401) throw err;
    return run(await login(true));
  }
}

function first(data) {
  return Array.isArray(data) ? data[0] : data;
}

async function isBotActive() {
  const data = first(await call('/bot/'));
  return Boolean(data && data.active === true);
}

async function findClient(phone) {
  const list = await call('/clientes/');
  const items = Array.isArray(list) ? list : [];
  return items.find((c) => c.telefono === phone) || null;
}

async function createClient(phone) {
  return call('/clientes/', {
    method: 'POST',
    json: { nombre: '', tipo: '', ubicacion: '', zona: '', cuit_cuil: '', telefono: phone, bot: true },
  });
}

async function getCatalogs() {
  const data = await call('/catalogs/');
  return Array.isArray(data) ? data : [];
}

function resetTokenCache() {
  cached = null;
}

module.exports = { isBotActive, findClient, createClient, getCatalogs, resetTokenCache };
