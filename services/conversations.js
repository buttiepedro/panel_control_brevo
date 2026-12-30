// Lógica de conversaciones compartida entre la API REST y el bot en código.
const Conversation = require('../models/Conversation');
const { applyConversationState } = require('../routes/conversationState');

function statusOf(conversation, created) {
  return {
    exists: !created,
    created,
    isSilenced: conversation.isSilenced,
    isDesilenced: conversation.isDesilenced,
    silencedBy: conversation.silencedBy,
    contactStatus: conversation.contactStatus,
  };
}

// Registra un mensaje entrante (crea o actualiza) y devuelve el estado de silencio.
// Si llegan a la vez dos mensajes de un número nuevo, los dos intentan crear la
// conversación y el segundo choca con el índice único (E11000): se reintenta una vez,
// y en el reintento ya encuentra la conversación creada por el primero.
async function registerIncomingMessage(payload, now = new Date()) {
  try {
    return await upsertIncomingMessage(payload, now);
  } catch (err) {
    if (err && err.code === 11000) return upsertIncomingMessage(payload, now);
    throw err;
  }
}

async function upsertIncomingMessage(payload, now) {
  const {
    phoneNumber,
    whatsappName,
    hipervinculo_conversacion,
    lastUserMessage,
    derivationReason,
    isSilenced,
    silencedBy,
  } = payload;

  let conversation = await Conversation.findOne({ phoneNumber });
  let created = false;

  if (!conversation) {
    conversation = new Conversation({
      phoneNumber,
      whatsappName: whatsappName || null,
      hipervinculo_conversacion: hipervinculo_conversacion || null,
      lastUserMessage: lastUserMessage || null,
      derivationReason: derivationReason || null,
    });
    created = true;
  } else {
    if (whatsappName && !conversation.whatsappName) conversation.whatsappName = whatsappName;
    if (hipervinculo_conversacion) conversation.hipervinculo_conversacion = hipervinculo_conversacion;
    if (lastUserMessage) conversation.lastUserMessage = lastUserMessage;
    if (derivationReason) conversation.derivationReason = derivationReason;
  }

  applyConversationState(conversation, { isSilenced, silencedBy }, now);
  conversation.lastMessageAt = now;
  await conversation.save();
  return statusOf(conversation, created);
}

// Solo lectura (modo sombra): mismo resultado que registerIncomingMessage sin escribir.
async function peekConversationStatus(phoneNumber) {
  const conversation = await Conversation.findOne({ phoneNumber });
  if (!conversation) {
    return { exists: false, created: false, isSilenced: false, isDesilenced: false, silencedBy: null, contactStatus: 'in_bot' };
  }
  return statusOf(conversation, false);
}

async function updateLastUserMessage(phoneNumber, lastUserMessage) {
  if (!lastUserMessage) return;
  await Conversation.updateOne({ phoneNumber }, { $set: { lastUserMessage } });
}

// Derivación del bot a un asesor humano.
async function deriveToHuman(phoneNumber, { derivationReason, lastUserMessage }, now = new Date()) {
  let conversation = await Conversation.findOne({ phoneNumber });
  if (!conversation) conversation = new Conversation({ phoneNumber });
  if (derivationReason !== undefined) conversation.derivationReason = derivationReason;
  if (lastUserMessage) conversation.lastUserMessage = lastUserMessage;
  applyConversationState(conversation, { isSilenced: true, silencedBy: 'bot' }, now);
  await conversation.save();
  return statusOf(conversation, false);
}

module.exports = { registerIncomingMessage, peekConversationStatus, updateLastUserMessage, deriveToHuman };
