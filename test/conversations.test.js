const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const Conversation = require('../models/Conversation');
const conversations = require('../services/conversations');

const originalFindOne = Conversation.findOne;
const originalSave = Conversation.prototype.save;
afterEach(() => {
  Conversation.findOne = originalFindOne;
  Conversation.prototype.save = originalSave;
});

test('dos mensajes simultáneos de un número nuevo: el segundo reintenta en vez de perderse', async () => {
  let stored = null;
  let saves = 0;
  // Las dos llamadas leen "no existe" antes de que la primera guarde.
  let reads = 0;
  Conversation.findOne = async () => {
    reads += 1;
    return reads <= 2 || !stored ? null : Conversation.hydrate(stored);
  };
  Conversation.prototype.save = async function () {
    saves += 1;
    if (this.isNew && stored) {
      const err = new Error('E11000 duplicate key error collection: test.conversations index: phoneNumber_1');
      err.code = 11000;
      throw err;
    }
    stored = this.toObject();
    return this;
  };

  const results = await Promise.all([
    conversations.registerIncomingMessage({ phoneNumber: '5493511111111' }),
    conversations.registerIncomingMessage({ phoneNumber: '5493511111111' }),
  ]);
  assert.equal(results.length, 2);
  assert.equal(results.filter((r) => r.created).length, 1);
  assert.equal(saves, 3);
});

test('otros errores al guardar no se reintentan', async () => {
  Conversation.findOne = async () => null;
  Conversation.prototype.save = async () => { throw new Error('sin conexión'); };
  await assert.rejects(conversations.registerIncomingMessage({ phoneNumber: '1' }), /sin conexión/);
});
