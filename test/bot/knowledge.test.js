const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { BotFaq, BotCatalog } = require('../../models/Knowledge');
const context = require('../../bot/context');
const settings = require('../../bot/settings');

// Mongo en memoria mínimo para los modelos (sin base real).
function memoryModel(Model) {
  let rows = [];
  let seq = 0;
  const sorted = () => [...rows].sort((a, b) => a.order - b.order || a.seq - b.seq);
  const query = (result) => ({ sort: () => ({ lean: async () => result(), then: (r) => r(result()) }), lean: async () => result() });
  Model.find = (filter = {}) => query(() => sorted().filter((r) => Object.entries(filter).every(([k, v]) => r[k] === v)));
  Model.findOne = () => ({ sort: () => ({ lean: async () => [...rows].sort((a, b) => b.order - a.order)[0] || null }) });
  Model.create = async (data) => { const row = { _id: String(++seq), seq, active: true, descripcion: '', ...data }; rows.push(row); return row; };
  Model.findByIdAndUpdate = async (id, { $set }) => { const r = rows.find((x) => x._id === id); if (r) Object.assign(r, $set); return r || null; };
  Model.findByIdAndDelete = async (id) => { const r = rows.find((x) => x._id === id); rows = rows.filter((x) => x._id !== id); return r || null; };
  Model.bulkWrite = async (ops) => { for (const { updateOne: { filter, update } } of ops) Object.assign(rows.find((x) => x._id === filter._id), update.$set); };
  return { reset: () => { rows = []; seq = 0; } };
}

const faqs = memoryModel(BotFaq);
const catalogs = memoryModel(BotCatalog);
let server;
let base;
const H = { 'x-api-password': 'pw', 'content-type': 'application/json' };
const call = async (method, path, body) => {
  const res = await fetch(base + path, { method, headers: H, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};

before(async () => {
  process.env.ADMIN_PASSWORD = 'pw';
  const app = express();
  app.use(express.json());
  app.use('/api/bot', require('../../bot/knowledgeRoutes'));
  server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  base = `http://127.0.0.1:${server.address().port}/api/bot`;
});
after(() => server.close());
beforeEach(() => { faqs.reset(); catalogs.reset(); context.clearCache(); settings.setForTests({}); });

test('requiere contraseña', async () => {
  const res = await fetch(`${base}/faqs`);
  assert.equal(res.status, 401);
});

test('FAQs: alta, edición, orden, desactivar y borrar; el bot solo ve las activas en orden', async () => {
  const a = (await call('POST', '/faqs', { question: '¿Envían?', answer: 'Sí, a todo el país' })).body;
  const b = (await call('POST', '/faqs', { question: '¿Horario?', answer: '9 a 18' })).body;
  assert.equal(a.order, 0);
  assert.equal(b.order, 1);
  await call('PUT', '/faqs/order', { ids: [b._id, a._id] });
  assert.equal(await context.getFaqs(), 'Pregunta: ¿Horario?\nRespuesta: 9 a 18\n\nPregunta: ¿Envían?\nRespuesta: Sí, a todo el país');
  await call('PUT', `/faqs/${b._id}`, { active: false });
  context.clearCache();
  assert.equal(await context.getFaqs(), 'Pregunta: ¿Envían?\nRespuesta: Sí, a todo el país');
  assert.equal((await call('DELETE', `/faqs/${a._id}`)).status, 200);
  assert.equal((await call('GET', '/faqs')).body.length, 1);
});

test('validaciones', async () => {
  assert.match((await call('POST', '/faqs', { question: '', answer: 'x' })).body.error, /Pregunta: es obligatorio/);
  assert.match((await call('POST', '/catalogs', { nombre: 'Mates', link: 'drive' })).body.error, /http/);
  assert.equal((await call('PUT', '/faqs/nope', { active: 'si' })).status, 400);
  assert.equal((await call('DELETE', '/faqs/999')).status, 404);
});

test('catálogos en el formato que espera el prompt', async () => {
  await call('POST', '/catalogs', { nombre: 'Mates', link: 'https://drive.google.com/file/d/X/view', descripcion: 'Mates y termos' });
  assert.match(await context.getCatalogsText(), /CATÁLOGO 1\nNombre: Mates\nDescripción: Mates y termos\nLink: https:\/\/drive/);
});

test('datos de la empresa salen de Configuración', async () => {
  settings.setForTests({ businessName: 'GM', businessHours: 'Lun a Vie 9-18' });
  const info = await context.getBusinessInfo();
  assert.match(info, /^Nombre: GM/);
  assert.match(info, /Horario: Lun a Vie 9-18/);
});
