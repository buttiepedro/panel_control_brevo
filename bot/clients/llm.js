// Llamadas a la API de OpenAI: chat con tools (agentes), transcripción de audio y
// análisis de imagen. Una sola API key, configurada en el panel.
const { request } = require('./http');
const { getConfig } = require('../config');

function openaiHeaders() {
  const { llm } = getConfig();
  if (!llm.openaiKey) throw new Error('Falta la API key de OpenAI en Configuración');
  return { Authorization: `Bearer ${llm.openaiKey}` };
}

async function chatCompletion({ model, messages, tools }) {
  const { llm } = getConfig();
  const body = { model, messages };
  if (tools && tools.length) body.tools = tools;
  const data = await request(`${llm.openaiUrl}/chat/completions`, {
    method: 'POST',
    headers: openaiHeaders(),
    json: body,
    timeoutMs: 120000,
  });
  const choice = data && data.choices && data.choices[0];
  if (!choice || !choice.message) throw new Error(`Respuesta de modelo inválida (${model})`);
  return choice.message;
}

async function transcribeAudio(buffer, contentType, filename = 'audio.ogg') {
  const { llm } = getConfig();
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: contentType }), filename);
  form.append('model', llm.modelTranscribe);
  const data = await request(`${llm.openaiUrl}/audio/transcriptions`, {
    method: 'POST',
    headers: openaiHeaders(),
    body: form,
    timeoutMs: 120000,
  });
  return (data && data.text) || '';
}

async function analyzeImage(buffer, contentType, prompt) {
  const { llm } = getConfig();
  const url = `data:${contentType};base64,${buffer.toString('base64')}`;
  const data = await request(`${llm.openaiUrl}/chat/completions`, {
    method: 'POST',
    headers: openaiHeaders(),
    json: {
      model: llm.modelVision,
      messages: [{
        role: 'user',
        content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url } }],
      }],
    },
    timeoutMs: 120000,
  });
  return (data && data.choices && data.choices[0] && data.choices[0].message.content) || '';
}

module.exports = { chatCompletion, transcribeAudio, analyzeImage };
