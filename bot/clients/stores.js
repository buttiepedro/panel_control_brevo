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
    if (!redisUrl) throw new Error('REDIS_URL no configurado');
    redis = new Redis(redisUrl, { maxRetriesPerRequest: 3 });
    redis.on('error', (err) => console.error('[bot] Redis:', err.message));
  }
  return redis;
}

function getPg() {
  if (!pool) {
    const { postgresUrl } = getConfig();
    if (!postgresUrl) throw new Error('BOT_POSTGRES_URL no configurado');
    pool = new Pool({ connectionString: postgresUrl, max: 5 });
    pool.on('error', (err) => console.error('[bot] Postgres:', err.message));
  }
  return pool;
}

async function getBotMongo() {
  if (!mongoConn) {
    const { mongoUri } = getConfig();
    if (!mongoUri) throw new Error('BOT_MONGODB_URI no configurado');
    mongoConn = mongoose.createConnection(mongoUri);
  }
  await mongoConn.asPromise();
  return mongoConn.db;
}

async function closeStores() {
  await Promise.allSettled([
    redis && redis.quit(),
    pool && pool.end(),
    mongoConn && mongoConn.close(),
  ]);
  redis = pool = mongoConn = undefined;
}

module.exports = { getRedis, getPg, getBotMongo, closeStores };
