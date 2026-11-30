// Reemplazo del workflow "Registro de Errores": log + webhook opcional de alertas.
const { getConfig } = require('./config');

async function notifyError(err, where, extra = {}) {
  console.error(`[bot] Error en ${where}:`, err && err.stack ? err.stack : err);
  const { errorWebhookUrl } = getConfig();
  if (!errorWebhookUrl) return;
  try {
    await fetch(errorWebhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        Servidor: 'panel-control-brevo',
        Workflow: 'Asistente Comercial (código)',
        Error: err && err.message ? err.message : String(err),
        'Nodo Error': where,
        Fecha: new Date().toISOString(),
        ...extra,
      }),
      signal: AbortSignal.timeout(10000),
    });
  } catch (notifyErr) {
    console.error('[bot] No se pudo notificar el error:', notifyErr.message);
  }
}

module.exports = { notifyError };
