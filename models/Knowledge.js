const mongoose = require('mongoose');

// Contenido que usa el bot y se edita desde Configuración del panel
// (antes vivía en el tablero de dashboard-api).

const faqSchema = new mongoose.Schema({
  question: { type: String, required: true, trim: true },
  answer: { type: String, required: true, trim: true },
  active: { type: Boolean, default: true },
  order: { type: Number, default: 0 },
}, { timestamps: true });

const catalogSchema = new mongoose.Schema({
  nombre: { type: String, required: true, trim: true },
  link: { type: String, required: true, trim: true },
  descripcion: { type: String, default: '', trim: true },
  order: { type: Number, default: 0 },
}, { timestamps: true });

const BotFaq = mongoose.models.BotFaq || mongoose.model('BotFaq', faqSchema, 'bot_faqs');
const BotCatalog = mongoose.models.BotCatalog || mongoose.model('BotCatalog', catalogSchema, 'bot_catalogs');

module.exports = { BotFaq, BotCatalog };
