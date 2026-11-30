const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDebouncer, sortAndJoin } = require('../../bot/debounce');
const { createFakeRedis } = require('./fakeRedis');

function setup() {
  let clock = Date.parse('2026-11-30T12:00:00Z');
  const batches = [];
  const redis = createFakeRedis();
  const debouncer = createDebouncer({
    redis,
    debounceMs: 9000,
    now: () => clock,
    // Timers manuales: los tests llaman flush explícitamente.
    timers: { setTimeout: () => null, clearTimeout: () => {} },
    onBatch: async (phone, entries, joined) => { batches.push({ phone, entries, joined }); },
  });
  return { redis, debouncer, batches, advance: (ms) => { clock += ms; } };
}

test('ordena por timestamp y concatena con espacio', () => {
  const { text, last } = sortAndJoin([
    { message: 'segundo', timestamp: '2026-11-30T12:00:02Z', visitorId: 'b' },
    { message: 'primero', timestamp: '2026-11-30T12:00:01Z', visitorId: 'a' },
  ]);
  assert.equal(text, 'primero segundo');
  assert.equal(last.visitorId, 'b');
});

test('agrupa la ráfaga y no responde antes de que pase el silencio', async () => {
  const { debouncer, batches, advance, redis } = setup();
  await debouncer.push('549', { message: 'hola' });
  advance(3000);
  await debouncer.push('549', { message: 'quiero mates' });
  advance(5000);
  assert.equal(await debouncer.flush('549'), false, 'todavía no pasaron 9 s del último');
  advance(5000);
  assert.equal(await debouncer.flush('549'), true);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].joined.text, 'hola quiero mates');
  assert.equal(redis.data.has('549_buffer'), false);
  assert.equal(redis.data.has('549_lock'), false, 'libera el lock');
});

test('dos flush concurrentes procesan el lote una sola vez (bug de n8n)', async () => {
  const { debouncer, batches, advance } = setup();
  await debouncer.push('549', { message: 'hola' });
  advance(10000);
  const results = await Promise.all([debouncer.flush('549'), debouncer.flush('549')]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(batches.length, 1);
});

test('el prefijo del modo sombra separa las claves de n8n', async () => {
  const redis = createFakeRedis();
  const debouncer = createDebouncer({
    redis, debounceMs: 1, prefix: 'shadow:', onBatch: async () => {},
    timers: { setTimeout: () => null, clearTimeout: () => {} },
  });
  await debouncer.push('549', { message: 'hola' });
  assert.ok(redis.data.has('shadow:549_buffer'));
  assert.ok(!redis.data.has('549_buffer'));
});
