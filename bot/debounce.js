// Agrupa ráfagas de mensajes de un mismo teléfono antes de responder.
//
// - Cada mensaje se agrega a la lista Redis "{phone}_buffer".
// - Un timer por teléfono se reinicia con cada mensaje; vence `debounceMs`
//   después del último.
// - Al vencer se toma un lock (SET NX) y se lee+borra el buffer de forma atómica
//   (MULTI), así dos procesos nunca responden el mismo lote (bug de n8n).
// - Mientras un lote se procesa, el lock sigue tomado; mensajes nuevos quedan en
//   el buffer y se reintentan al liberarse.
const { randomUUID } = require('crypto');

const LOCK_TTL_MS = 5 * 60 * 1000;
const RETRY_MS = 3000;

function sortAndJoin(entries) {
  const sorted = [...entries].sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
  return { text: sorted.map((e) => e.message).filter(Boolean).join(' '), last: sorted[sorted.length - 1] };
}

function createDebouncer({ redis, debounceMs, prefix = '', onBatch, now = () => Date.now(), timers = { setTimeout, clearTimeout } }) {
  const pending = new Map();

  const bufferKey = (phone) => `${prefix}${phone}_buffer`;
  const lockKey = (phone) => `${prefix}${phone}_lock`;

  function schedule(phone, delay) {
    timers.clearTimeout(pending.get(phone));
    const handle = timers.setTimeout(() => {
      pending.delete(phone);
      flush(phone).catch((err) => console.error(`[bot] debounce ${phone}:`, err));
    }, delay);
    if (handle && handle.unref) handle.unref();
    pending.set(phone, handle);
  }

  async function push(phone, entry) {
    const item = { ...entry, timestamp: entry.timestamp || new Date(now()).toISOString() };
    await redis.rpush(bufferKey(phone), JSON.stringify(item));
    schedule(phone, debounceMs);
  }

  async function flush(phone) {
    const token = randomUUID();
    const acquired = await redis.set(lockKey(phone), token, 'PX', LOCK_TTL_MS, 'NX');
    if (!acquired) {
      schedule(phone, RETRY_MS);
      return false;
    }
    try {
      const raw = await redis.lrange(bufferKey(phone), 0, -1);
      if (!raw.length) return false;
      const entries = raw.map((r) => JSON.parse(r));
      const newest = Math.max(...entries.map((e) => Date.parse(e.timestamp) || 0));
      const wait = debounceMs - (now() - newest);
      if (wait > 0) {
        schedule(phone, wait);
        return false;
      }
      const result = await redis.multi().lrange(bufferKey(phone), 0, -1).del(bufferKey(phone)).exec();
      const taken = (result[0][1] || []).map((r) => JSON.parse(r));
      if (!taken.length) return false;
      await onBatch(phone, taken, sortAndJoin(taken));
      return true;
    } finally {
      // Libera solo si el lock sigue siendo nuestro.
      const current = await redis.get(lockKey(phone));
      if (current === token) await redis.del(lockKey(phone));
    }
  }

  return { push, flush, pending };
}

module.exports = { createDebouncer, sortAndJoin };
