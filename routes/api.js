const express = require('express');
const Conversation = require('../models/Conversation');
const { applyConversationState } = require('./conversationState');
const { registerIncomingMessage } = require('../services/conversations');
const router = express.Router();

const { validatePassword } = require('../middleware/auth');

// ═══════════════════════════════════════════════════════════════════════
// POST /api/message - 🎯 ENDPOINT PRINCIPAL PARA n8n
// ═══════════════════════════════════════════════════════════════════════
// FLUJO:
// 1. Recibe: phoneNumber, whatsappName (desde webhook de Brevo)
// 2. Si NO EXISTE el número → Crea registro, retorna isSilenced: false
// 3. Si EXISTE el número → Chequea si está silenciado, retorna isSilenced
// 
// RESPUESTA:
// {
//   "exists": boolean,        // ¿El número ya existía?
//   "created": boolean,       // ¿Se creó un nuevo registro?
//   "isSilenced": boolean,    // ⚠️ CRÍTICO: ¿Está silenciado? n8n usa esto
//   "isDesilenced": boolean,  // ✅ true si un agente lo volvió a activar
//   "silencedBy": string      // "manual" | "bot" | null
// }
// ═══════════════════════════════════════════════════════════════════════
router.post('/message', async (req, res) => {
  try {
    const { phoneNumber, whatsappName } = req.body;

    if (!phoneNumber) {
      return res.status(400).json({ error: 'phoneNumber es requerido' });
    }

    console.log(`📱 Mensaje recibido: ${phoneNumber} (${whatsappName || 'sin nombre'})`);
    const response = await registerIncomingMessage(req.body);
    console.log(`📤 Respuesta: ${JSON.stringify(response)}`);
    res.json(response);
  } catch (error) {
    console.error('❌ Error en POST /message:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// GET /api/conversations - Obtiene todas las conversaciones
router.get('/conversations', validatePassword, async (req, res) => {
  try {
    const conversations = await Conversation.find()
      .sort({ lastMessageAt: -1 })
      .lean();
    
    res.json(conversations);
  } catch (error) {
    console.error('Error en GET /conversations:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// PUT /api/conversations/:phoneNumber - Silencia/dessilencia conversación o actualiza estado
router.put('/conversations/:phoneNumber', validatePassword, async (req, res) => {
  try {
    const { phoneNumber } = req.params;
    const { isSilenced, silencedBy, contactStatus, derivationReason, lastUserMessage } = req.body;

    const conversation = await Conversation.findOne({ phoneNumber });
    
    if (!conversation) {
      return res.status(404).json({ error: 'Conversación no encontrada' });
    }

    if (derivationReason !== undefined) conversation.derivationReason = derivationReason;
    if (lastUserMessage !== undefined) conversation.lastUserMessage = lastUserMessage;
    applyConversationState(conversation, { isSilenced, silencedBy, contactStatus });
    await conversation.save();
    
    res.json(conversation);
  } catch (error) {
    console.error('Error en PUT /conversations/:phoneNumber:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// DELETE /api/conversations/:phoneNumber - Elimina conversación
router.delete('/conversations/:phoneNumber', validatePassword, async (req, res) => {
  try {
    const { phoneNumber } = req.params;
    
    const result = await Conversation.findOneAndDelete({ phoneNumber });
    
    if (!result) {
      return res.status(404).json({ error: 'Conversación no encontrada' });
    }
    
    res.json({ message: 'Conversación eliminada' });
  } catch (error) {
    console.error('Error en DELETE /conversations/:phoneNumber:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

module.exports = router;
