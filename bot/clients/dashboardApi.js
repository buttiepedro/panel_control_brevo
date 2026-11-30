// Cliente de dashboard-api (servicio aparte): interruptor global del bot, clientes,
// catálogos, FAQs y datos de la empresa. Todas las llamadas llevan el header x-api-key
// y, salvo el login, también el token Bearer.
const { request } = require('./http');
const { getConfig } = require('../config');

const TOKEN_TTL_MS = 10 * 60 * 1000;
let cached = null; // { token, at }

function apiKeyHeader() {
  const { dashboardApi } = getConfig();
  if (!dashboardApi.apiKey) throw new Error('Falta la API key de dashboard-api en Configuración');
  return { 'x-api-key': dashboardApi.apiKey };
}

async function login(force = false) {
  if (!force && cached && Date.now() - cached.at < TOKEN_TTL_MS) return cached.token;
  const { dashboardApi } = getConfig();
  if (!dashboardApi.url) throw new Error('DASHBOARD_API_URL no configurado');
  const data = await request(`${dashboardApi.url}/auth/login`, {
    method: 'POST',
    headers: apiKeyHeader(),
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
    headers: { ...(options.headers || {}), ...apiKeyHeader(), Authorization: `Bearer ${token}` },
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

// Solo FAQs activas, en el orden definido en el dashboard.
async function getFaqs() {
  const data = await call('/faqs/');
  return (Array.isArray(data) ? data : [])
    .filter((f) => f.active !== false)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

async function getBusiness() {
  return first(await call('/business/')) || null;
}

function resetTokenCache() {
  cached = null;
}

module.exports = { isBotActive, findClient, createClient, getCatalogs, getFaqs, getBusiness, resetTokenCache };
