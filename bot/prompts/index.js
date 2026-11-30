// Carga los prompts (.md) y reemplaza {{placeholders}}. Un placeholder sin valor
// es un error: así no se envía al modelo un prompt con huecos.
const fs = require('fs');
const path = require('path');

const cache = new Map();

function load(name) {
  if (!cache.has(name)) {
    cache.set(name, fs.readFileSync(path.join(__dirname, `${name}.md`), 'utf8'));
  }
  return cache.get(name);
}

function render(name, values) {
  return load(name).replace(/\{\{(\w+)\}\}/g, (_, key) => {
    if (!(key in values)) throw new Error(`Prompt ${name}: falta el valor "${key}"`);
    const value = values[key];
    return value === null || value === undefined ? '' : String(value);
  });
}

function todayLabel(timezone, now = new Date()) {
  const parts = new Intl.DateTimeFormat('es-AR', {
    timeZone: timezone, weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric',
  }).formatToParts(now);
  const get = (type) => (parts.find((p) => p.type === type) || {}).value;
  return `${get('weekday')} ${get('day')}/${get('month')}/${get('year')}`;
}

// Bloques condicionales que en n8n dependían de "Es desilenciado".
function historyBlocks(conversation) {
  if (!conversation) {
    return { historial_obligatorio: '', contexto_reciente: '', historial_reciente: '' };
  }
  return {
    historial_obligatorio: `
Antes de generar cualquier respuesta debés obligatoriamente:

1. Leer todo el historial.
2. Identificar el último mensaje del cliente.
3. Identificar la última respuesta del asesor (humano o bot).
4. Detectar qué preguntas ya fueron realizadas.
5. Detectar qué información ya fue respondida.
6. Continuar exactamente desde ese punto.

Si el historial contradice cualquier regla general de este prompt, SIEMPRE prevalece el historial.

Está prohibido: volver a saludar, volver a presentarte, reiniciar la conversación, volver a pedir datos ya solicitados, repetir preguntas ya respondidas, repetir información ya explicada, actuar como si fuera el primer mensaje del cliente.

==========================
HISTORIAL
=========

${conversation}

==========================
FIN HISTORIAL
=============
`,
    contexto_reciente: `
# CONTEXTO RECIENTE
Usalo solo para interpretar a qué FAQ se refiere una respuesta corta del cliente:
${conversation}`,
    historial_reciente: `
# HISTORIAL RECIENTE

Usalo solo para no repetir saludos si el chat ya estaba activo, y para que el mensaje empalme con lo último que se habló:

${conversation}`,
  };
}

module.exports = { render, todayLabel, historyBlocks };
