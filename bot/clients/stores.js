// Conexiones perezosas a los stores que comparte con n8n: Redis, Postgres y el Mongo
// de FAQs / business_info (distinto del Mongo del panel).
const Redis = require('ioredis');
const { Pool } = require('pg');
const mongoose = require('mongoose');
const { getConfig } = require('../config');

let redis;
let pool;
let mongoConn;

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

async function getBotMongo() {
  if (!mongoConn) {
    const { mongoUri } = getConfig();
    if (!mongoUri) throw new Error('Falta BOT_MONGODB_URI en las variables del servidor');
    mongoConn = mongoose.createConnection(mongoUri);
  }
  await mongoConn.asPromise();
  return mongoConn.db;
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
  const [redisState, postgres, mongo] = await Promise.all([
    check(Boolean(cfg.redisUrl), () => getRedis().ping()),
    check(Boolean(cfg.postgresUrl), () => getPg().query('SELECT 1')),
    check(Boolean(cfg.mongoUri), async () => (await getBotMongo()).command({ ping: 1 })),
  ]);
  return { redis: redisState, postgres, mongo };
}

async function closeStores() {
  await Promise.allSettled([
    redis && redis.quit(),
    pool && pool.end(),
    mongoConn && mongoConn.close(),
  ]);
  redis = pool = mongoConn = undefined;
}

module.exports = { getRedis, getPg, getBotMongo, checkStores, closeStores };
