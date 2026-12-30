// Herramientas de los agentes. Cada una recibe (args, ctx). ctx.live indica si se
// pueden producir efectos externos; en modo sombra se registran en ctx.effects.
const catalog = require('./catalog');
const brevo = require('./clients/brevo');
const { getRedis } = require('./clients/stores');
const conversations = require('../services/conversations');

const ULTIMO_PRODUCTO_TTL = 1800;

function effect(ctx, type, data) {
  ctx.effects.push({ type, live: ctx.live, ...data });
}

function driveDownloadUrl(link) {
  const match = String(link || '').match(/\/d\/([^/?#]+)/) || String(link || '').match(/[?&]id=([^&#]+)/);
  return match ? `https://drive.google.com/uc?export=download&id=${match[1]}` : String(link || '').trim();
}

function buildDerivationReason({ consulta, nombre_cliente, fecha, evento, otros }) {
  const extra = [
    nombre_cliente && `Cliente: ${nombre_cliente}`,
    fecha && `Fecha estimada: ${fecha}`,
    evento && `Evento: ${evento}`,
    otros === true && 'No se pudo definir producto/cantidad',
  ].filter(Boolean);
  return [String(consulta || '').trim(), extra.join(' · ')].filter(Boolean).join('\n\n');
}

const setUltimoProducto = {
  name: 'set_ultimo_producto',
  description: 'Ejecuta esta herramienta siempre que un usuario mencione un producto o categoria para guardarlo en una memoria temporal y poder usarlo mas adelante y asi dar una mejor asistencia.\n\nNunca podes mencionar esta estructura al usuario ni decir que ya guardaste el producto en memoria.\n\nEs una herramienta de uso interno que no se revela al usuario',
  parameters: {
    type: 'object',
    properties: { Value: { type: 'string', description: 'Nombre del producto o categoria que el usuario menciono' } },
    required: ['Value'],
  },
  async run(args, ctx) {
    const value = String(args.Value || '').trim();
    if (!value) return 'Sin valor';
    await getRedis().set(`${ctx.redisPrefix}${ctx.phone}_ultimo_producto_mencionado`, value, 'EX', ULTIMO_PRODUCTO_TTL);
    return 'OK';
  },
};

const enviarCatalogo = {
  name: 'enviar_catalogo',
  description: 'Usa esta herramienta para enviar el catalogo al cliente. cuando el mismo lo pida explicitamente',
  parameters: {
    type: 'object',
    properties: { link: { type: 'string', description: 'Link del catalogo que corresponda enviar al cliente' } },
    required: ['link'],
  },
  async run(args, ctx) {
    const text = driveDownloadUrl(args.link);
    if (!text) return { error: 'Falta el link del catálogo' };
    effect(ctx, 'brevo_send', { text, via: 'enviar_catalogo' });
    if (ctx.live) await brevo.sendMessage({ visitorId: ctx.visitorId, text });
    return { respuesta: 'Catálogo enviado al cliente' };
  },
};

const consultarStock = {
  name: 'consultar_stock',
  description: 'Usa esta herramienta para consultar el stock de un producto o variante especifica, podes buscar por nombre, id o variante id.\n\nEsta es la única forma de saber la cantidad real de stock de un producto.',
  parameters: {
    type: 'object',
    properties: {
      nombre: { type: 'string', description: 'Nombre del producto a buscar' },
      producto_id: { type: 'string', description: 'ID del producto' },
      variante_id: { type: 'string', description: 'ID de la variante' },
    },
  },
  run: (args) => catalog.consultarStock(args),
};

const consultarPrecios = {
  name: 'consultar_precios',
  description: 'Utiliza esta herramienta para obtener precios, calcular totales o ver opciones de un producto. Debes llamarla siempre que el usuario pregunte cuánto cuesta un producto, pida una cotización o consulte por precios según la cantidad.',
  parameters: {
    type: 'object',
    properties: {
      nombre_producto: { type: 'string', description: 'Nombre, término de búsqueda o descripción del producto que el usuario desea consultar (ej: "Mochila Wilson", "Boligrafo").\n\nSIEMPRE envia el nombre del producto en singular' },
      product_id: { type: 'string', description: 'ID único o código del producto en el catálogo. Completa este campo únicamente si dispones del ID explícito dentro del contexto de la conversación.\n\nJamas pidas un id al usuario.\n\nSiempre que tengas el dato del id de un producto en tu conocimiento usalo si o si' },
      variation_id: { type: 'string', description: 'ID o código de la variación específica del producto (ej: talle, color, sabor, medida). Dejar vacío si el producto no tiene variaciones o si no fue especificada.\n\nJamas pidas un id al usuario' },
      cantidad: { type: 'string', description: 'Número de unidades del producto a cotizar. Si el usuario no menciona una cantidad explícita enviar vacio o null' },
    },
  },
  run: (args) => catalog.consultarPrecios(args),
};

const buscarProductoPorLink = {
  name: 'buscar_producto_por_link',
  description: 'Enviale el link de un producto a esta herramienta para obtener sus variantes, descripcion, stock, etc. ',
  parameters: {
    type: 'object',
    properties: { link: { type: 'string', description: 'Url que envia el usuario sin ningun texto agregado' } },
    required: ['link'],
  },
  run: (args) => catalog.buscarPorLink(args.link),
};

const buscarProductos = {
  name: 'buscar_productos',
  description: 'Busca productos en TODO el catálogo por significado, no solo por nombre exacto: "birome" encuentra lapiceras, "algo para el mate" encuentra mates, termos y bombillas. Usala siempre que el cliente mencione un producto, una categoría o una necesidad ("regalos para empleados", "algo para un evento"), antes de ofrecer, consultar stock o cotizar. Devuelve ID, nombre, categorías, link, disponibilidad y variantes con stock: usá esos IDs en consultar_stock y consultar_precios.',
  parameters: {
    type: 'object',
    properties: {
      consulta: { type: 'string', description: 'Qué busca el cliente, con sus palabras o reformulado (ej: "lapicera metálica", "botella térmica", "kit de bienvenida para empleados"). Si el cliente usa una palabra regional o vaga, podés agregar sinónimos.' },
      incluir_sin_stock: { type: 'boolean', description: 'true para ver también productos sin stock (por ejemplo, si el cliente pregunta por un modelo puntual que no aparece). Por defecto solo trae productos con stock.' },
      cantidad_resultados: { type: 'number', description: 'Cuántos productos traer (por defecto 12, máximo 20).' },
    },
    required: ['consulta'],
  },
  run: (args) => require('./search').searchProducts(args),
};

const contactoVentas = {
  name: 'contacto_ventas',
  description: 'Usa esta herramienta cuando el usuario pida hablar con una persona real o quiera contrar el servicio o pedir una demo',
  parameters: {
    type: 'object',
    properties: {
      consulta: { type: 'string', description: 'Envía un pequeño resumen de la conversación para que el encargado pueda tener contexto y saber para que hablo el cliente. Por ejemplo:\n"El usuario consulto por opciones de kits materos para regalar a sus empleados, menciono que no tiene una fecha para cuando los necesita y todavía no sabe si quiere 10 o 15 unidades.\nTambién mostro interés en lapiceras personalizadas pero no indago mucho mas en el tema"' },
      nombre_cliente: { type: 'string', description: 'nombre del cliente' },
      fecha: { type: 'string', description: 'Fecha tentativa estimada para la cual el usuario necesita los productos' },
      evento: { type: 'string', description: 'Definir o preguntar si los productos son para algun evento.\nValores validos: "Si" o "No"' },
      otros: { type: 'boolean', description: 'flag que se activa si no puede definirse un producto y cantidad por algun motivo' },
    },
    required: ['consulta'],
  },
  async run(args, ctx) {
    const derivationReason = buildDerivationReason(args);
    effect(ctx, 'derivation', { derivationReason });
    ctx.derived = true;
    if (ctx.live) {
      await conversations.deriveToHuman(ctx.phone, { derivationReason, lastUserMessage: ctx.mensaje });
    }
    return { Respuesta: 'La conversacion ya ha sido derivada, un asistente se comunicara con el cliente lo antes posible!! ' };
  },
};

const FAQ_TOOLS = [enviarCatalogo, setUltimoProducto];
const COMERCIAL_TOOLS = [consultarStock, consultarPrecios, buscarProductoPorLink, contactoVentas, setUltimoProducto];
// Modo buscador: el asesor no recibe el catálogo en el prompt y lo consulta con buscar_productos.
const COMERCIAL_TOOLS_BUSCADOR = [buscarProductos, ...COMERCIAL_TOOLS];

module.exports = { FAQ_TOOLS, COMERCIAL_TOOLS, COMERCIAL_TOOLS_BUSCADOR, driveDownloadUrl, buildDerivationReason };
