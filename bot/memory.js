// Memoria de chat por agente, compatible con las tablas que usa n8n
// (LangChain PostgresChatMessageHistory: id SERIAL, session_id, message JSONB
// con {type: 'human'|'ai', data: {content}}). Así el historial sigue siendo el
// mismo al pasar de n8n al código.
const { getPg } = require('./clients/stores');

const SAFE_TABLE = /^[a-z_][a-z0-9_]*$/i;

function assertTable(table) {
  if (!SAFE_TABLE.test(table)) throw new Error(`Nombre de tabla inválido: ${table}`);
  return table;
}

function toChatMessage(stored) {
  const message = typeof stored === 'string' ? JSON.parse(stored) : stored;
  const content = message && message.data ? message.data.content : '';
  return { role: message && message.type === 'ai' ? 'assistant' : 'user', content: String(content ?? '') };
}

function toStored(type, content) {
  return {
    type,
    data: { content, additional_kwargs: {}, response_metadata: {}, ...(type === 'ai' ? { tool_calls: [], invalid_tool_calls: [] } : {}) },
  };
}

async function ensureTable(table) {
  await getPg().query(`CREATE TABLE IF NOT EXISTS ${assertTable(table)} (
    id SERIAL PRIMARY KEY, session_id VARCHAR(255) NOT NULL, message JSONB NOT NULL)`);
}

async function loadHistory(table, sessionId, limit) {
  const { rows } = await getPg().query(
    `SELECT message FROM (
       SELECT id, message FROM ${assertTable(table)} WHERE session_id = $1 ORDER BY id DESC LIMIT $2
     ) t ORDER BY id ASC`,
    [sessionId, limit],
  );
  return rows.map((r) => toChatMessage(r.message));
}

async function saveTurn(table, sessionId, humanText, aiText) {
  await ensureTable(table);
  await getPg().query(
    `INSERT INTO ${assertTable(table)} (session_id, message) VALUES ($1, $2), ($1, $3)`,
    [sessionId, JSON.stringify(toStored('human', humanText)), JSON.stringify(toStored('ai', aiText))],
  );
}

module.exports = { loadHistory, saveTurn, toChatMessage, toStored };
