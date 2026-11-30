// CRUD de FAQs y catálogos para Configuración (requiere la contraseña del panel).
const express = require('express');
const { validatePassword } = require('../middleware/auth');
const { BotFaq, BotCatalog } = require('../models/Knowledge');
const context = require('./context');

class InputError extends Error {}

const text = (value, label, { required = false, max = 5000 } = {}) => {
  const s = typeof value === 'string' ? value.trim() : '';
  if (required && !s) throw new InputError(`${label}: es obligatorio`);
  if (s.length > max) throw new InputError(`${label}: máximo ${max} caracteres`);
  return s;
};

const RESOURCES = {
  faqs: {
    Model: BotFaq,
    clean(body, partial) {
      const out = {};
      if (!partial || 'question' in body) out.question = text(body.question, 'Pregunta', { required: true, max: 500 });
      if (!partial || 'answer' in body) out.answer = text(body.answer, 'Respuesta', { required: true });
      if ('active' in body) {
        if (typeof body.active !== 'boolean') throw new InputError('Activa: debe ser sí o no');
        out.active = body.active;
      }
      return out;
    },
  },
  catalogs: {
    Model: BotCatalog,
    clean(body, partial) {
      const out = {};
      if (!partial || 'nombre' in body) out.nombre = text(body.nombre, 'Nombre', { required: true, max: 200 });
      if (!partial || 'link' in body) {
        out.link = text(body.link, 'Link', { required: true, max: 1000 });
        if (!/^https?:\/\/\S+$/i.test(out.link)) throw new InputError('Link: debe empezar con http:// o https://');
      }
      if (!partial || 'descripcion' in body) out.descripcion = text(body.descripcion, 'Descripción', { max: 1000 });
      return out;
    },
  },
};

function handle(fn) {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      if (err instanceof InputError) return res.status(400).json({ error: err.message });
      if (err.name === 'CastError') return res.status(404).json({ error: 'No encontrado' });
      console.error('Error en', req.method, req.originalUrl, err);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  };
}

const list = (Model) => Model.find().sort({ order: 1, createdAt: 1 }).lean();

const router = express.Router();
router.use(validatePassword);

for (const [name, { Model, clean }] of Object.entries(RESOURCES)) {
  router.get(`/${name}`, handle(async (req, res) => {
    res.json(await list(Model));
  }));

  router.post(`/${name}`, handle(async (req, res) => {
    const data = clean(req.body || {}, false);
    const last = await Model.findOne().sort({ order: -1 }).lean();
    const created = await Model.create({ ...data, order: last ? last.order + 1 : 0 });
    context.clearCache();
    res.status(201).json(created);
  }));

  // Reordenar: { ids: [...] } en el orden deseado.
  router.put(`/${name}/order`, handle(async (req, res) => {
    const ids = req.body && Array.isArray(req.body.ids) ? req.body.ids : null;
    if (!ids) throw new InputError('Se espera { ids: [...] }');
    await Model.bulkWrite(ids.map((id, order) => ({ updateOne: { filter: { _id: id }, update: { $set: { order } } } })));
    context.clearCache();
    res.json(await list(Model));
  }));

  router.put(`/${name}/:id`, handle(async (req, res) => {
    const updated = await Model.findByIdAndUpdate(req.params.id, { $set: clean(req.body || {}, true) }, { new: true, runValidators: true });
    if (!updated) return res.status(404).json({ error: 'No encontrado' });
    context.clearCache();
    res.json(updated);
  }));

  router.delete(`/${name}/:id`, handle(async (req, res) => {
    const deleted = await Model.findByIdAndDelete(req.params.id);
    if (!deleted) return res.status(404).json({ error: 'No encontrado' });
    context.clearCache();
    res.json({ ok: true });
  }));
}

module.exports = router;
