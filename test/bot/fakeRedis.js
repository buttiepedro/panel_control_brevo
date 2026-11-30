// Redis en memoria con lo mínimo que usa el bot.
function createFakeRedis() {
  const data = new Map();
  const api = {
    data,
    async rpush(key, value) {
      const list = data.get(key) || [];
      list.push(value);
      data.set(key, list);
      return list.length;
    },
    async lrange(key) {
      return [...(data.get(key) || [])];
    },
    async del(key) {
      return data.delete(key) ? 1 : 0;
    },
    async get(key) {
      return data.has(key) ? data.get(key) : null;
    },
    async set(key, value, ...args) {
      if (args.includes('NX') && data.has(key)) return null;
      data.set(key, value);
      return 'OK';
    },
    multi() {
      const ops = [];
      const chain = {
        lrange(key) { ops.push(async () => api.lrange(key)); return chain; },
        del(key) { ops.push(async () => api.del(key)); return chain; },
        async exec() {
          const out = [];
          for (const op of ops) out.push([null, await op()]);
          return out;
        },
      };
      return chain;
    },
  };
  return api;
}

module.exports = { createFakeRedis };
