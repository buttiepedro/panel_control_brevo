// Configuración del bot derivada de los parámetros guardados en el panel
// (bot/settings.js). Lo único que viene del entorno son las conexiones a las bases
// de datos del bot, que se gestionan en Railway.
const settings = require('./settings');

function getConfig() {
  const s = settings.current();
  return {
    // off: el webhook responde 200 y no hace nada.
    // shadow: procesa todo pero NO escribe en sistemas compartidos con n8n
    //         (no envía por Brevo, no deriva, no toca memoria ni Redis de n8n) y
    //         guarda la respuesta que habría dado en la colección botruns.
    // live: reemplaza a n8n.
    mode: s.mode,
    webhookToken: s.webhookToken,
    debounceMs: s.debounceSeconds * 1000,
    allowedPrefixes: s.allowedPrefixes,
    ignoredSources: s.ignoredSources,
    timezone: s.timezone,
    memoryWindow: s.memoryWindow,
    maxToolIterations: s.maxToolIterations,
    catalogMode: s.catalogMode,
    redisPrefix: s.mode === 'shadow' ? 'shadow:' : '',

    brevo: { apiKey: s.brevoApiKey, agentId: s.brevoAgentId, baseUrl: s.brevoBaseUrl },
    redisUrl: process.env.REDIS_URL || '',
    postgresUrl: process.env.BOT_POSTGRES_URL || '',

    llm: {
      openaiKey: s.openaiApiKey,
      openaiUrl: s.openaiBaseUrl,
      modelComercial: s.modelComercial,
      modelFaqs: s.modelFaqs,
      modelRedactor: s.modelRedactor,
      modelVision: s.modelVision,
      modelTranscribe: s.modelTranscribe,
      modelEmbeddings: s.modelEmbeddings,
      reasoningEffort: s.reasoningEffort,
    },

    memoryTables: { comercial: s.memoryTableComercial },

    sync: {
      enabled: s.syncEnabled,
      wcBaseUrl: s.wcBaseUrl,
      wcConsumerKey: s.wcConsumerKey,
      wcConsumerSecret: s.wcConsumerSecret,
      preciosJsonUrl: s.preciosJsonUrl,
      crons: { productos: s.cronProductos, variantes: s.cronVariantes, precios: s.cronPrecios, buscador: s.cronBuscador },
    },

    business: {
      name: s.businessName,
      description: s.businessDescription,
      address: s.businessAddress,
      city: s.businessCity,
      country: s.businessCountry,
      phone: s.businessPhone,
      whatsapp: s.businessWhatsapp,
      email: s.businessEmail,
      website: s.businessWebsite,
      maps_url: s.businessMapsUrl,
      business_hours: s.businessHours,
      founded_year: s.businessFoundedYear,
    },

    errorWebhookUrl: s.errorWebhookUrl,
  };
}

module.exports = { getConfig };
