// Parámetros del bot editables desde el panel (botón "Configuración").
// Se guardan en el Mongo del panel, NO en variables de entorno. En el entorno quedan
// solo MONGODB_URI, ADMIN_PASSWORD, PORT y las conexiones a las bases de datos del bot
// (REDIS_URL, BOT_POSTGRES_URL), que se gestionan en Railway.
const mongoose = require('mongoose');

const settingSchema = new mongoose.Schema({
  _id: { type: String, default: 'bot' },
  values: { type: mongoose.Schema.Types.Mixed, default: {} },
  updatedAt: { type: Date, default: null },
}, { minimize: false });

const Setting = mongoose.models.Setting || mongoose.model('Setting', settingSchema);

const GROUPS = [
  { id: 'bot', label: 'Bot', description: 'Comportamiento general del asistente.' },
  { id: 'brevo', label: 'Brevo', description: 'Conexión con Brevo Conversations para leer y enviar mensajes.' },
  { id: 'business', label: 'Datos de la empresa', description: 'El bot los usa para completar respuestas (dirección, horarios, contacto).' },
  { id: 'models', label: 'Modelos de IA', description: 'Todos los modelos se llaman directo a la API de OpenAI.' },
  { id: 'sync', label: 'Sincronización de catálogo', description: 'Importación diaria desde WooCommerce y precios.json.' },
  { id: 'advanced', label: 'Avanzado', description: 'Valores técnicos. Cambiar solo si se sabe qué hacen.' },
];

// type: text | number | select | secret | list | boolean | cron | url
const FIELDS = [
  { key: 'mode', group: 'bot', type: 'select', label: 'Modo del bot', default: 'off',
    options: [
      { value: 'off', label: 'Apagado' },
      { value: 'shadow', label: 'Sombra (procesa sin enviar)' },
      { value: 'live', label: 'Activo (responde a clientes)' },
    ],
    help: 'Sombra guarda lo que respondería sin enviar nada ni tocar los datos de n8n. Activo reemplaza a n8n.' },
  { key: 'debounceSeconds', group: 'bot', type: 'number', label: 'Espera antes de responder (segundos)', default: 9, min: 1, max: 120,
    help: 'Tiempo sin mensajes nuevos del cliente antes de contestar, para agrupar ráfagas.' },
  { key: 'allowedPrefixes', group: 'bot', type: 'list', label: 'Prefijos de teléfono permitidos', default: ['54'],
    help: 'Separados por coma. Solo se envían respuestas a estos números. Vacío = todos.' },
  { key: 'ignoredSources', group: 'bot', type: 'list', label: 'Canales ignorados', default: ['instagram', 'facebook'],
    help: 'Separados por coma. Mensajes de estos canales no los responde el bot.' },
  { key: 'timezone', group: 'bot', type: 'text', label: 'Zona horaria', default: 'America/Argentina/Buenos_Aires' },
  { key: 'webhookToken', group: 'bot', type: 'secret', label: 'Token del webhook', default: '',
    help: 'Si se define, Brevo debe llamar a /webhooks/brevo?token=<valor>.' },
  { key: 'errorWebhookUrl', group: 'bot', type: 'url', label: 'Webhook de alertas de error', default: '',
    help: 'Opcional. Recibe un POST con el detalle de cada error.' },

  { key: 'businessName', group: 'business', type: 'text', label: 'Nombre', default: 'GM Promociones' },
  { key: 'businessDescription', group: 'business', type: 'text', label: 'Descripción', default: '' },
  { key: 'businessAddress', group: 'business', type: 'text', label: 'Dirección', default: '' },
  { key: 'businessCity', group: 'business', type: 'text', label: 'Ciudad', default: '' },
  { key: 'businessCountry', group: 'business', type: 'text', label: 'País', default: '' },
  { key: 'businessPhone', group: 'business', type: 'text', label: 'Teléfono', default: '' },
  { key: 'businessWhatsapp', group: 'business', type: 'text', label: 'WhatsApp', default: '' },
  { key: 'businessEmail', group: 'business', type: 'text', label: 'Email', default: '' },
  { key: 'businessWebsite', group: 'business', type: 'url', label: 'Sitio web', default: '' },
  { key: 'businessMapsUrl', group: 'business', type: 'url', label: 'Google Maps', default: '' },
  { key: 'businessHours', group: 'business', type: 'text', label: 'Horario de atención', default: '' },
  { key: 'businessFoundedYear', group: 'business', type: 'text', label: 'Año de fundación', default: '' },

  { key: 'brevoApiKey', group: 'brevo', type: 'secret', label: 'API key', default: '' },
  { key: 'brevoAgentId', group: 'brevo', type: 'text', label: 'ID del agente bot', default: '',
    help: 'agentId con el que se firman los mensajes del bot.' },
  { key: 'brevoBaseUrl', group: 'brevo', type: 'url', label: 'URL de la API', default: 'https://api.brevo.com/v3' },


  { key: 'openaiApiKey', group: 'models', type: 'secret', label: 'API key de OpenAI', default: '',
    help: 'Se usa para los tres agentes, la transcripción de audios y el análisis de imágenes.' },
  { key: 'modelComercial', group: 'models', type: 'text', label: 'Modelo del asesor comercial', default: 'gpt-6.1-terra',
    help: 'Nombre del modelo en la API de OpenAI.' },
  { key: 'modelFaqs', group: 'models', type: 'text', label: 'Modelo del asistente de FAQs', default: 'gpt-5.4-mini' },
  { key: 'modelRedactor', group: 'models', type: 'text', label: 'Modelo del redactor', default: 'gpt-5.4-mini' },
  { key: 'reasoningEffort', group: 'models', type: 'select', label: 'Esfuerzo de razonamiento', default: '',
    options: [
      { value: '', label: 'Por defecto del modelo' },
      { value: 'none', label: 'Ninguno (más rápido)' },
      { value: 'low', label: 'Bajo' },
      { value: 'medium', label: 'Medio' },
      { value: 'high', label: 'Alto (más lento)' },
    ],
    help: 'Aplica a los tres agentes. Más razonamiento mejora decisiones complejas pero tarda más en responder.' },
  { key: 'modelVision', group: 'models', type: 'text', label: 'Modelo para imágenes', default: 'gpt-4o' },
  { key: 'modelTranscribe', group: 'models', type: 'text', label: 'Modelo para audios', default: 'whisper-1' },
  { key: 'modelEmbeddings', group: 'models', type: 'text', label: 'Modelo del buscador de productos', default: 'text-embedding-3-small',
    help: 'Convierte cada producto en un vector de significado para que el asesor lo encuentre aunque el cliente lo nombre distinto. Si se cambia, hay que volver a generar el índice (sync de buscador).' },


  { key: 'syncEnabled', group: 'sync', type: 'boolean', label: 'Sincronización automática', default: false,
    help: 'Dejar apagado mientras sigan activos los crons de n8n.' },
  { key: 'wcBaseUrl', group: 'sync', type: 'url', label: 'URL de WooCommerce', default: 'https://gmpromociones.com.ar' },
  { key: 'wcConsumerKey', group: 'sync', type: 'secret', label: 'WooCommerce consumer key', default: '' },
  { key: 'wcConsumerSecret', group: 'sync', type: 'secret', label: 'WooCommerce consumer secret', default: '' },
  { key: 'preciosJsonUrl', group: 'sync', type: 'url', label: 'URL de precios.json',
    default: 'https://gmpromociones.com.ar/wp-content/uploads/industrial-pricing/precios.json' },
  { key: 'cronProductos', group: 'sync', type: 'cron', label: 'Horario de productos', default: '0 0 * * *', help: 'Formato cron.' },
  { key: 'cronVariantes', group: 'sync', type: 'cron', label: 'Horario de variantes', default: '30 0 * * *', help: 'Formato cron.' },
  { key: 'cronPrecios', group: 'sync', type: 'cron', label: 'Horario de precios', default: '0 0 * * *', help: 'Formato cron.' },
  { key: 'cronBuscador', group: 'sync', type: 'cron', label: 'Horario del índice del buscador', default: '30 1 * * *',
    help: 'Formato cron. Después de productos y variantes: recalcula solo los productos que cambiaron.' },

  { key: 'catalogMode', group: 'advanced', type: 'select', label: 'Catálogo del asesor comercial', default: 'lista',
    options: [
      { value: 'lista', label: 'Lista completa en el prompt (más caro)' },
      { value: 'buscador', label: 'Buscador de productos con IA' },
    ],
    help: 'Con el buscador, el asesor busca los productos que necesita en vez de recibir el catálogo entero en cada mensaje. Requiere el índice del buscador generado.' },
  { key: 'memoryWindow', group: 'advanced', type: 'number', label: 'Mensajes de memoria del asesor comercial', default: 10, min: 0, max: 50 },
  { key: 'maxToolIterations', group: 'advanced', type: 'number', label: 'Máximo de herramientas por respuesta', default: 10, min: 1, max: 30 },
  { key: 'memoryTableComercial', group: 'advanced', type: 'text', label: 'Tabla de memoria comercial', default: 'gm_asistente_comercial', pattern: '^[a-zA-Z_][a-zA-Z0-9_]*$' },
  { key: 'openaiBaseUrl', group: 'advanced', type: 'url', label: 'URL de OpenAI', default: 'https://api.openai.com/v1' },
];

class SettingsError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SettingsError';
    this.status = 400;
  }
}

const BY_KEY = new Map(FIELDS.map((f) => [f.key, f]));
const DEFAULTS = Object.fromEntries(FIELDS.map((f) => [f.key, f.default]));

let stored = {};
let updatedAt = null;
const listeners = [];

function current() {
  return { ...DEFAULTS, ...stored };
}

function onChange(fn) {
  listeners.push(fn);
}

function validate(field, value) {
  if (value === null) return field.default; // null = volver al valor por defecto
  switch (field.type) {
    case 'number': {
      const n = Number(value);
      if (!Number.isFinite(n)) throw new SettingsError(`${field.label}: debe ser un número`);
      if (field.min !== undefined && n < field.min) throw new SettingsError(`${field.label}: mínimo ${field.min}`);
      if (field.max !== undefined && n > field.max) throw new SettingsError(`${field.label}: máximo ${field.max}`);
      return n;
    }
    case 'boolean':
      if (typeof value !== 'boolean') throw new SettingsError(`${field.label}: debe ser sí o no`);
      return value;
    case 'select':
      if (!field.options.some((o) => o.value === value)) throw new SettingsError(`${field.label}: opción inválida`);
      return value;
    case 'list': {
      const items = Array.isArray(value) ? value : String(value).split(',');
      return items.map((s) => String(s).trim()).filter(Boolean);
    }
    case 'cron': {
      const expr = String(value).trim();
      // eslint-disable-next-line global-require
      if (!require('node-cron').validate(expr)) throw new SettingsError(`${field.label}: expresión cron inválida`);
      return expr;
    }
    case 'url': {
      const url = String(value).trim();
      if (url && !/^https?:\/\/\S+$/i.test(url)) throw new SettingsError(`${field.label}: debe empezar con http:// o https://`);
      return url.replace(/\/+$/, '');
    }
    default: {
      const text = String(value).trim();
      if (field.pattern && text && !new RegExp(field.pattern).test(text)) throw new SettingsError(`${field.label}: formato inválido`);
      return text;
    }
  }
}

function maskSecret(value) {
  if (!value) return { configured: false };
  return { configured: true, hint: value.length > 8 ? `…${value.slice(-4)}` : '' };
}

// Vista para el panel: los secretos nunca viajan al navegador.
function publicView() {
  const values = current();
  const out = {};
  for (const field of FIELDS) {
    out[field.key] = field.type === 'secret' ? maskSecret(values[field.key]) : values[field.key];
  }
  return {
    groups: GROUPS,
    fields: FIELDS.map(({ default: def, ...rest }) => ({ ...rest, default: rest.type === 'secret' ? undefined : def })),
    values: out,
    updatedAt,
  };
}

async function load() {
  const doc = await Setting.findById('bot').lean();
  stored = (doc && doc.values) || {};
  updatedAt = (doc && doc.updatedAt) || null;
  return current();
}

async function update(patch = {}) {
  const next = { ...stored };
  const changed = [];
  for (const [key, raw] of Object.entries(patch)) {
    const field = BY_KEY.get(key);
    if (!field) throw new SettingsError(`Parámetro desconocido: ${key}`);
    // Secretos: cadena vacía o ausente = no cambiar; null = borrar.
    if (field.type === 'secret' && raw === '') continue;
    const value = field.type === 'secret' && raw === null ? '' : validate(field, raw);
    if (JSON.stringify(value) !== JSON.stringify(current()[key])) changed.push(key);
    next[key] = value;
  }
  if (!changed.length) return { changed, view: publicView() };

  const now = new Date();
  await Setting.updateOne({ _id: 'bot' }, { $set: { values: next, updatedAt: now } }, { upsert: true });
  const previous = current();
  stored = next;
  updatedAt = now;
  for (const fn of listeners) {
    try {
      await fn(changed, current(), previous);
    } catch (err) {
      console.error('[settings] error aplicando cambios:', err.message);
    }
  }
  return { changed, view: publicView() };
}

// Solo para tests.
function setForTests(values = {}) {
  stored = { ...values };
}

module.exports = { SettingsError, FIELDS, GROUPS, DEFAULTS, current, load, update, publicView, onChange, validate, setForTests, Setting };
