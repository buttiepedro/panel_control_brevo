// Contexto que se inyecta a los agentes: empresa, FAQs, catálogos, lista de
// productos con stock, último producto mencionado e historial tras un asesor.
const { getBotMongo, getRedis } = require('./clients/stores');
const dashboardApi = require('./clients/dashboardApi');
const catalog = require('./catalog');

const CACHE_TTL_MS = 60 * 1000;
const HISTORY_TTL_SECONDS = 3 * 60 * 60;
const cache = new Map();

async function cached(key, loader) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
  const value = await loader();
  cache.set(key, { value, at: Date.now() });
  return value;
}

function clearCache() {
  cache.clear();
}

function formatBusinessInfo(item) {
  if (!item) return '';
  return `
Nombre: ${item.name}
Descripción: ${item.description}
Dirección: ${item.address}
Ciudad: ${item.city}
País: ${item.country}
Teléfono: ${item.phone}
WhatsApp: ${item.whatsapp}
Email: ${item.email}
Sitio Web: ${item.website}
Google Maps: ${item.maps_url}
Horario: ${item.business_hours}
Año de fundación: ${item.founded_year}
`.trim();
}

function formatFaqs(items) {
  return items
    .map((i) => `Pregunta: ${i.question || ''}\nRespuesta: ${i.answer || ''}`)
    .join('\n\n')
    .trim();
}

function formatCatalogs(items) {
  return items.map((c, index) => `
CATÁLOGO ${index + 1}
Nombre: ${c.nombre}
Descripción: ${(c.atributos && c.atributos['Descripción']) || ''}
Link: ${c.link}
`).join('\n-------------------\n');
}

// Historial guardado al cerrar una conversación con un asesor.
function formatHistory(raw) {
  if (!raw) return '';
  let list = [];
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    list = Array.isArray(parsed) ? parsed : [];
  } catch {
    list = [];
  }
  return list
    .map((m) => `${m.enviado_por === 'agente' ? 'Agente' : 'Cliente'}: ${m.mensaje}`)
    .join('\n');
}

function historyFromWebhook(body) {
  const messages = Array.isArray(body && body.messages) ? body.messages : [];
  return messages.map((msg) => ({
    mensaje: msg.html ?? msg.text ?? '',
    enviado_por: msg.type === 'agent' ? 'agente' : (msg.type === 'visitor' ? 'cliente' : msg.type),
  }));
}

const getBusinessInfo = () => cached('business', async () => {
  const db = await getBotMongo();
  return formatBusinessInfo(await db.collection('business_info').findOne({}));
});

const getFaqs = () => cached('faqs', async () => {
  const db = await getBotMongo();
  return formatFaqs(await db.collection('faqs').find({}).toArray());
});

const getCatalogsText = () => cached('catalogs', async () => formatCatalogs(await dashboardApi.getCatalogs()));

const getListaFinal = () => cached('lista', async () => catalog.buildListaFinal(await catalog.fetchListaRows()));

async function getUltimoProducto(phone, prefix) {
  const redis = getRedis();
  const key = `${phone}_ultimo_producto_mencionado`;
  return (prefix && await redis.get(`${prefix}${key}`)) || (await redis.get(key)) || '';
}

// Bug corregido: n8n leía siempre "historial_5493385409800".
async function getHistory(phone) {
  return formatHistory(await getRedis().get(`historial_${phone}`));
}

async function saveHistory(phone, messages) {
  await getRedis().set(`historial_${phone}`, JSON.stringify(messages), 'EX', HISTORY_TTL_SECONDS);
}

module.exports = {
  formatBusinessInfo,
  formatFaqs,
  formatCatalogs,
  formatHistory,
  historyFromWebhook,
  getBusinessInfo,
  getFaqs,
  getCatalogsText,
  getListaFinal,
  getUltimoProducto,
  getHistory,
  saveHistory,
  clearCache,
};
