const mongoose = require('mongoose');

// Registro de cada lote procesado por el bot en código. En modo sombra es la
// única salida: permite comparar contra lo que respondió n8n antes del corte.
const botRunSchema = new mongoose.Schema({
  phoneNumber: { type: String, index: true },
  mode: { type: String, enum: ['shadow', 'live'] },
  input: String,
  faqs: String,
  comercial: String,
  output: String,
  sent: { type: Boolean, default: false },
  skippedReason: { type: String, default: null },
  derived: { type: Boolean, default: false },
  effects: { type: Array, default: [] },
  trace: { type: Array, default: [] },
  error: { type: String, default: null },
  // Tokens por agente ({ input, cached, output, calls }) para medir el costo de cada respuesta.
  usage: { type: Object, default: {} },
  catalogMode: { type: String, default: null },
  durationMs: Number,
  entries: Number,
  createdAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 30 },
});

module.exports = mongoose.model('BotRun', botRunSchema);
