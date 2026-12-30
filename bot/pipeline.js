// Orquestación del bot: reemplaza al workflow n8n "Asistente Comercial".
// Ver docs/n8n/FLUJO.md para el detalle de cada paso.
const { getConfig } = require('./config');
const { getRedis } = require('./clients/stores');
const brevo = require('./clients/brevo');
const context = require('./context');
const { messageToText } = require('./media');
const { createDebouncer } = require('./debounce');
const { runAgent } = require('./agent');
const { FAQ_TOOLS, COMERCIAL_TOOLS, COMERCIAL_TOOLS_BUSCADOR } = require('./tools');
const { render, todayLabel, historyBlocks } = require('./prompts');
const { notifyError } = require('./errors');
const conversations = require('../services/conversations');
const BotRun = require('../models/BotRun');

const NO_ANSWER = 'SIN_ACCION';

let debouncer;

function getDebouncer() {
  if (!debouncer) {
    const cfg = getConfig();
    debouncer = createDebouncer({
      redis: getRedis(),
      debounceMs: cfg.debounceMs,
      prefix: cfg.redisPrefix,
      onBatch: (phone, entries, joined) => processBatch(phone, entries, joined),
    });
  }
  return debouncer;
}

function phoneFrom(body) {
  return body && body.identifiers && body.identifiers.whatsapp_id
    ? String(body.identifiers.whatsapp_id)
    : null;
}

function isAllowedPhone(phone, prefixes) {
  return !prefixes.length || prefixes.some((p) => phone.startsWith(p));
}

// Paso 0: evento del webhook. Devuelve un motivo cuando el evento se descarta.
async function handleEvent(body) {
  const cfg = getConfig();
  if (cfg.mode === 'off') return 'bot_off';
  const live = cfg.mode === 'live';
  const phone = phoneFrom(body);
  if (!phone) return 'sin_telefono';
  const visitor = body.visitor || {};

  if (body.event_name === 'conversation_ended') {
    if (live) await context.saveHistory(phone, context.historyFromWebhook(body));
    return 'historial_guardado';
  }

  if (cfg.ignoredSources.includes(visitor.source)) return `fuente_ignorada:${visitor.source}`;

  const status = live
    ? await conversations.registerIncomingMessage({
      phoneNumber: phone,
      whatsappName: visitor.displayedName,
      hipervinculo_conversacion: visitor.threadLink,
    })
    : await conversations.peekConversationStatus(phone);
  if (status.exists && status.isSilenced) return 'silenciado';

  if (body.event_name !== 'message_received') return `evento_ignorado:${body.event_name}`;
  if (!body.message || !body.message.id) return 'sin_mensaje';

  const message = await brevo.getMessage(body.message.id);
  const text = await messageToText(message);
  if (!text) return 'mensaje_vacio';

  await getDebouncer().push(phone, {
    message: text,
    visitorId: message.visitorId,
    messageId: body.message.id,
  });
  return 'encolado';
}

// Con el buscador, el asesor recibe un índice de categorías en lugar del catálogo entero.
async function loadAgentContext(phone, prefix, catalogMode = 'lista') {
  const buscador = catalogMode === 'buscador';
  const [empresa_info, faqs, catalogos, catalogo, ultimo_producto] = await Promise.all([
    context.getBusinessInfo(),
    context.getFaqs(),
    context.getCatalogsText(),
    buscador ? context.getCategoryIndex() : context.getListaFinal(),
    context.getUltimoProducto(phone, prefix),
  ]);
  const data = { empresa_info, faqs, catalogos, ultimo_producto };
  if (buscador) data.indice_categorias = catalogo;
  else data.lista_final = catalogo;
  return data;
}

async function runWithRetry(fn) {
  try {
    return await fn();
  } catch (err) {
    console.warn('[bot] reintentando agente:', err.message);
    return fn();
  }
}

// Pasos 11–14: un lote de mensajes ya agrupado.
async function processBatch(phone, entries, { text, last }) {
  const cfg = getConfig();
  const live = cfg.mode === 'live';
  const started = Date.now();
  const run = { phoneNumber: phone, mode: cfg.mode, input: text, sent: false, derived: false, effects: [], trace: [], usage: {} };

  try {
    // El estado pudo cambiar mientras se esperaba (derivación o silencio manual).
    const status = await conversations.peekConversationStatus(phone);
    if (status.exists && status.isSilenced) {
      run.skippedReason = 'silenciado';
      return;
    }

    // El interruptor global es el modo del bot y el corte por cliente es silenciar la
    // conversación en el panel (en n8n ambos venían de dashboard-api).

    const conversation = status.isDesilenced ? await context.getHistory(phone) : '';
    const buscador = cfg.catalogMode === 'buscador';
    run.catalogMode = buscador ? 'buscador' : 'lista';
    const ctxData = await loadAgentContext(phone, cfg.redisPrefix, run.catalogMode);
    const fecha = todayLabel(cfg.timezone);
    const blocks = historyBlocks(conversation);
    const ctx = {
      phone,
      visitorId: last.visitorId,
      mensaje: text,
      live,
      redisPrefix: cfg.redisPrefix,
      effects: run.effects,
      derived: false,
    };

    const faqsInput = render('faqs.user', { mensaje: text, fecha, ...ctxData });
    const comercialInput = render('comercial.user', { mensaje: text });

    const [faqsResult, comercialResult] = await Promise.allSettled([
      runWithRetry(() => runAgent({
        name: 'faqs',
        model: cfg.llm.modelFaqs,
        system: render('faqs.system', { ...ctxData, ...blocks }),
        input: faqsInput,
        tools: FAQ_TOOLS,
        // Sin memoria, igual que en n8n (el nodo de memoria de FAQs estaba desconectado).
        ctx,
      })),
      runAgent({
        name: 'comercial',
        model: cfg.llm.modelComercial,
        system: render(buscador ? 'comercial.buscador.system' : 'comercial.system', { ...ctxData, fecha, ...blocks }),
        input: comercialInput,
        tools: buscador ? COMERCIAL_TOOLS_BUSCADOR : COMERCIAL_TOOLS,
        memory: { table: cfg.memoryTables.comercial, sessionId: `${phone}_asistente_derivar`, save: live },
        ctx,
      }),
    ]);

    // Bug corregido: en n8n si un agente no producía salida no se respondía nada.
    if (faqsResult.status === 'rejected' && comercialResult.status === 'rejected') {
      throw comercialResult.reason;
    }
    for (const [name, result] of [['faqs', faqsResult], ['comercial', comercialResult]]) {
      if (result.status === 'rejected') {
        await notifyError(result.reason, `agente ${name}`, { telefono: phone });
      } else {
        run.trace.push(...result.value.trace.map((t) => ({ agent: name, ...t })));
        run.usage[name] = result.value.usage || null;
      }
    }
    run.faqs = faqsResult.status === 'fulfilled' ? faqsResult.value.output || NO_ANSWER : NO_ANSWER;
    run.comercial = comercialResult.status === 'fulfilled' ? comercialResult.value.output || NO_ANSWER : NO_ANSWER;
    run.derived = ctx.derived;

    const redactor = await runAgent({
      name: 'redactor',
      model: cfg.llm.modelRedactor,
      system: render('redactor.system', blocks),
      input: render('redactor.user', {
        mensaje: text,
        respuesta_faqs: run.faqs,
        respuesta_comercial: run.comercial,
        empresa_info: ctxData.empresa_info,
      }),
      // Sin memoria, igual que en n8n (el nodo de memoria del redactor estaba desconectado).
      ctx,
    });
    run.output = redactor.output;
    run.usage.redactor = redactor.usage || null;

    if (!run.output) {
      run.skippedReason = 'respuesta_vacia';
    } else if (!isAllowedPhone(phone, cfg.allowedPrefixes)) {
      run.skippedReason = 'prefijo_no_permitido';
    } else {
      run.effects.push({ type: 'brevo_send', live, text: run.output });
      if (live) {
        await brevo.sendMessage({ visitorId: last.visitorId, text: run.output });
        run.sent = true;
      }
    }

    if (live) await conversations.updateLastUserMessage(phone, text);
  } catch (err) {
    run.error = err.message;
    await notifyError(err, 'processBatch', { telefono: phone });
  } finally {
    run.durationMs = Date.now() - started;
    run.entries = entries.length;
    try {
      await BotRun.create(run);
    } catch (err) {
      console.error('[bot] no se pudo guardar BotRun:', err.message);
    }
  }
}

function resetDebouncer() {
  debouncer = undefined;
}

module.exports = { handleEvent, processBatch, isAllowedPhone, phoneFrom, resetDebouncer };
