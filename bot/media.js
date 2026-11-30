// Convierte un mensaje de Brevo en texto: texto plano, audio transcripto o imagen descripta.
const brevo = require('./clients/brevo');
const llm = require('./clients/llm');

const IMAGE_PROMPT = `Analizá la imagen recibida e identificá qué TIPO de artículo o producto es (por ejemplo: botella, termo, mochila, etc.).

Describí la imagen lo más detalladamente posible. Transcribí todo el texto que encuentres en ella, haciendo tu mejor esfuerzo.

Si identificás el tipo de producto, recomendá la categoría relacionada de la página para que se le pueda enviar al usuario el link del producto exacto.

No uses formato markdown.

Responde exactamente con este formato:

Descripcion de la imágen: [aquí la descripción detallada e identificación del tipo de artículo]
Texto presente en la imágen: [aquí todo el texto transcripto de la imagen]`;

function isAudio(file, contentType) {
  return file.name === 'Audio' || /^audio\//.test(contentType || '');
}

async function messageToText(message, deps = { brevo, llm }) {
  const caption = String(message.text || '').trim();
  const file = message.file;
  if (!file || !file.link) return caption;

  const { buffer, contentType } = await deps.brevo.downloadFile(file.link);
  let derived;
  if (isAudio(file, contentType)) {
    derived = await deps.llm.transcribeAudio(buffer, contentType, file.filename || 'audio.ogg');
  } else if (/^image\//.test(contentType)) {
    derived = await deps.llm.analyzeImage(buffer, contentType, IMAGE_PROMPT);
  } else {
    derived = `[El cliente envió un archivo: ${file.filename || file.name || 'sin nombre'}]`;
  }
  return [caption, String(derived || '').trim()].filter(Boolean).join('\n');
}

module.exports = { messageToText, IMAGE_PROMPT };
