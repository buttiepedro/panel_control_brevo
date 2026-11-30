// Conexiones perezosas a las bases del bot (Redis y Postgres), configuradas por
// variables de entorno en Railway.
const Redis = require('ioredis');
const { Pool } = require('pg');
const { getConfig } = require('../config');

let redis;
let pool;

function getRedis() {
  if (!redis) {
    const { redisUrl } = getConfig();
    if (!redisUrl) throw new Error('Falta REDIS_URL en las variables del servidor');
    redis = new Redis(redisUrl, { maxRetriesPerRequest: 3 });
    redis.on('error', (err) => console.error('[bot] Redis:', err.message));
  }
  return redis;
}

function getPg() {
  if (!pool) {
    const { postgresUrl } = getConfig();
    if (!postgresUrl) throw new Error('Falta BOT_POSTGRES_URL en las variables del servidor');
    pool = new Pool({ connectionString: postgresUrl, max: 5 });
    pool.on('error', (err) => console.error('[bot] Postgres:', err.message));
  }
  return pool;
}

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('sin respuesta')), ms))]);
}

// Estado de cada base para mostrar en Configuración (solo lectura).
async function checkStores() {
  const cfg = getConfig();
  const check = async (configured, fn) => {
    if (!configured) return { configured: false, ok: false };
    try {
      await withTimeout(fn(), 4000);
      return { configured: true, ok: true };
    } catch (err) {
      return { configured: true, ok: false, error: err.message };
    }
  };
  const [redisState, postgres] = await Promise.all([
    check(Boolean(cfg.redisUrl), () => getRedis().ping()),
    check(Boolean(cfg.postgresUrl), () => getPg().query('SELECT 1')),
  ]);
  return { redis: redisState, postgres };
}

async function closeStores() {
  await Promise.allSettled([
    redis && redis.quit(),
    pool && pool.end(),
  ]);
  redis = pool = undefined;
}

module.exports = { getRedis, getPg, checkStores, closeStores };
