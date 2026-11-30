const { request } = require('./http');
const { getConfig } = require('../config');

function headers() {
  const { brevo } = getConfig();
  if (!brevo.apiKey) throw new Error('BREVO_API_KEY no configurado');
  return { 'api-key': brevo.apiKey };
}

async function getMessage(messageId) {
  const { brevo } = getConfig();
  return request(`${brevo.baseUrl}/conversations/messages/${encodeURIComponent(messageId)}`, {
    headers: headers(),
  });
}

async function sendMessage({ visitorId, text }) {
  const { brevo } = getConfig();
  if (!brevo.agentId) throw new Error('BREVO_AGENT_ID no configurado');
  return request(`${brevo.baseUrl}/conversations/messages`, {
    method: 'POST',
    headers: headers(),
    json: { text, visitorId, agentId: brevo.agentId },
  });
}

async function downloadFile(url) {
  const res = await request(url, { raw: true, timeoutMs: 60000 });
  const buffer = Buffer.from(await res.arrayBuffer());
  return { buffer, contentType: res.headers.get('content-type') || 'application/octet-stream' };
}

module.exports = { getMessage, sendMessage, downloadFile };
