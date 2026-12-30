const { test } = require('node:test');
const assert = require('node:assert/strict');
const { render, todayLabel, historyBlocks } = require('../../bot/prompts');
const { driveDownloadUrl, buildDerivationReason } = require('../../bot/tools');
const context = require('../../bot/context');
const { isAllowedPhone } = require('../../bot/pipeline');
const { messageToText } = require('../../bot/media');
const { toChatMessage, toStored } = require('../../bot/memory');

const values = {
  mensaje: 'hola', fecha: 'lunes 30/11/2026', empresa_info: 'GM', ultimo_producto: '', faqs: 'F', catalogos: 'C',
  lista_final: 'L', indice_categorias: 'I', respuesta_faqs: 'SIN_ACCION', respuesta_comercial: 'R', ...historyBlocks(''),
};

test('los 7 prompts renderizan sin placeholders ni expresiones de n8n', () => {
  for (const name of ['faqs.system', 'faqs.user', 'comercial.system', 'comercial.buscador.system', 'comercial.user', 'redactor.system', 'redactor.user']) {
    const text = render(name, values);
    assert.doesNotMatch(text, /\{\{|\$\(|\$json/, name);
  }
});

test('el prompt del buscador no lleva el catálogo y deja lo variable al final', () => {
  const text = render('comercial.buscador.system', { ...values, indice_categorias: 'Mates (2)', historial_obligatorio: 'HISTORIAL X' });
  assert.doesNotMatch(text, /lista_final/);
  assert.match(text, /buscar_productos/);
  assert.match(text, /Mates \(2\)/);
  assert.ok(text.indexOf('Fecha de hoy') > text.indexOf('# TONO'), 'la fecha va después de las reglas fijas');
  assert.ok(text.trim().endsWith('HISTORIAL X'), 'el historial va al final para no romper el caché');
});

test('render exige todos los valores', () => {
  assert.throws(() => render('comercial.user', {}), /falta el valor "mensaje"/);
});

test('fecha en formato de n8n (EEEE dd/MM/yyyy)', () => {
  assert.equal(todayLabel('America/Argentina/Buenos_Aires', new Date('2026-11-30T15:00:00Z')), 'lunes 30/11/2026');
});

test('bloques de historial solo cuando hay conversación', () => {
  assert.equal(historyBlocks('').historial_obligatorio, '');
  const blocks = historyBlocks('Agente: hola');
  assert.match(blocks.historial_obligatorio, /HISTORIAL[\s\S]*Agente: hola/);
  assert.match(blocks.contexto_reciente, /CONTEXTO RECIENTE/);
  assert.match(blocks.historial_reciente, /HISTORIAL RECIENTE/);
});

test('link de Drive a descarga directa', () => {
  assert.equal(
    driveDownloadUrl('https://drive.google.com/file/d/ABC123/view?usp=sharing'),
    'https://drive.google.com/uc?export=download&id=ABC123',
  );
  assert.equal(driveDownloadUrl('https://otro.com/catalogo.pdf'), 'https://otro.com/catalogo.pdf');
});

test('motivo de derivación incluye los datos juntados', () => {
  const reason = buildDerivationReason({ consulta: 'Quiere 100 mates', nombre_cliente: 'Ana', evento: 'Si', otros: false });
  assert.equal(reason, 'Quiere 100 mates\n\nCliente: Ana · Evento: Si');
});

test('historial de conversation_ended', () => {
  const messages = context.historyFromWebhook({
    messages: [{ html: 'hola', type: 'visitor' }, { html: 'qué tal', type: 'agent' }],
  });
  assert.deepEqual(messages, [{ mensaje: 'hola', enviado_por: 'cliente' }, { mensaje: 'qué tal', enviado_por: 'agente' }]);
  assert.equal(context.formatHistory(JSON.stringify(messages)), 'Cliente: hola\nAgente: qué tal');
  assert.equal(context.formatHistory('no-json'), '');
});

test('catálogos y FAQs con el formato de n8n', () => {
  assert.match(context.formatCatalogs([{ nombre: 'Mates', descripcion: 'd', link: 'L' }]), /CATÁLOGO 1\nNombre: Mates\nDescripción: d\nLink: L/);
  assert.equal(context.formatFaqs([{ question: 'q', answer: 'a' }]), 'Pregunta: q\nRespuesta: a');
});

test('prefijos permitidos', () => {
  assert.equal(isAllowedPhone('5493511234567', ['54']), true);
  assert.equal(isAllowedPhone('34600111222', ['54']), false);
  assert.equal(isAllowedPhone('34600111222', []), true);
});

test('memoria compatible con el formato LangChain de n8n', () => {
  assert.deepEqual(toChatMessage(toStored('human', 'hola')), { role: 'user', content: 'hola' });
  assert.deepEqual(toChatMessage(JSON.stringify(toStored('ai', 'chau'))), { role: 'assistant', content: 'chau' });
});

test('mensajes con adjunto: audio, imagen, otro y caption', async () => {
  const calls = [];
  const deps = {
    brevo: { downloadFile: async () => ({ buffer: Buffer.from('x'), contentType: deps.type }) },
    llm: {
      transcribeAudio: async () => { calls.push('audio'); return 'quiero mates'; },
      analyzeImage: async () => { calls.push('image'); return 'Descripcion: botella'; },
    },
  };
  assert.equal(await messageToText({ text: ' hola ' }, deps), 'hola');
  deps.type = 'audio/ogg';
  assert.equal(await messageToText({ file: { name: 'Audio', link: 'l' } }, deps), 'quiero mates');
  deps.type = 'image/jpeg';
  assert.equal(await messageToText({ text: 'esta', file: { name: 'foto', link: 'l' } }, deps), 'esta\nDescripcion: botella');
  deps.type = 'application/pdf';
  assert.match(await messageToText({ file: { name: 'x', filename: 'a.pdf', link: 'l' } }, deps), /archivo: a\.pdf/);
  assert.deepEqual(calls, ['audio', 'image']);
});
