# Relevamiento del flujo n8n — Bot "Asistente Comercial" de GM Promociones

Relevado el 2026-11-30 desde la instancia n8n de producción vía API. Los exports
sanitizados (sin secretos) están en [`workflows/`](workflows/). Este documento es la
especificación funcional que hay que reproducir en código en la rama `flujo-completo`.

## 1. Mapa de workflows

| Workflow | Archivo | Rol | Estado en n8n |
|---|---|---|---|
| Asistente Comercial | `asistente-comercial.json` | Flujo principal (98 nodos), webhook de Brevo | **activo** |
| Derivar con persona real | `derivar-con-persona-real.json` | Tool `contacto_ventas` | subflujo |
| Enviar Catalogo | `enviar-catalogo.json` | Tool `enviar_catalogo` | subflujo |
| Consultar Precios | `consultar-precios.json` | Tool `consultar_precios` | subflujo |
| Buscar stock | `buscar-stock.json` | Tool `consultar_stock` | subflujo |
| Leer producto por link - Tool | `leer-producto-por-link-tool.json` | Tool `buscar_producto_por_link` | subflujo |
| Buscar Productos - Tool | `buscar-productos-tool.json` | Tool `buscar_producto` (**no conectada** a ningún agente) | subflujo |
| Guardar Productos | `sync-guardar-productos.json` | Cron: WooCommerce → `gmpromociones_lista_precios` | **activo** |
| Guardar Variantes de Productos | `sync-guardar-variantes.json` | Cron: variaciones WooCommerce → columna `variantes` | **activo** |
| Guardar Precios Productos | `sync-guardar-precios.json` | Cron: `precios.json` → `productos_NewTable` + `tiers_NewTable` | **activo** |
| Registro de Errores | `registro-de-errores.json` | Error workflow → webhook de alertas en otra instancia n8n | error handler |

El resto de los workflows de la instancia (`My workflow*`, `Templates`, `Prueba Brevo`, `AgentID`,
`Obtener FAQs/Catalogos`, `Actualizar lista de precios`, `Buscar similares`, `Asignar Clasificacion`,
`Actualizar Labels y Criterios`, `Mensaje Enviado Brevo`) están inactivos o vacíos y no participan.

## 2. Flujo principal, paso a paso

```
Brevo webhook POST /webhook/brevo
│
├─ event_name == "conversation_ended"
│     └─ guarda en Redis  historial_{whatsapp_id} = [{mensaje, enviado_por}]  (TTL 3 h)
│        (son los mensajes del hilo que manda Brevo; sirve de contexto tras un asesor humano)
│
└─ otro evento
   1. Login en dashboard-api (POST /auth/login, usuario de servicio) → token
   2. GET dashboard-api /bot/  → si active != true: FIN (interruptor global del bot)
   3. Si visitor.source ∈ {instagram, facebook}: FIN (solo WhatsApp)
   4. POST panel /api/message {phoneNumber, whatsappName, hipervinculo_conversacion}
      → si exists == true Y isSilenced == true: FIN (silenciado / derivado)
   5. Lee historial (Redis) y, si isDesilenced, arma texto "Agente: …\nCliente: …"
   6. Si event_name != "message_received": FIN
   7. GET Brevo /v3/conversations/messages/{message.id}  → texto, visitorId, file
   8. Adjuntos:
        - file.name == "Audio" → descarga + transcripción OpenAI (Whisper)
        - otro archivo         → descarga + análisis de imagen gpt-4o (prompt fijo: describir
                                  el artículo, transcribir texto, sugerir categoría)
   9. Normaliza {phone_number = identifiers.whatsapp_id, mensaje, timestamp=now, visitorId}
  10. DEBOUNCE (agrupar ráfagas de mensajes):
        - RPUSH {phone}_buffer  {"message", "timestamp"}
        - loop: LRANGE buffer
             vacío                         → FIN (otra ejecución ya respondió)
             último msg hace > 9 s         → DEL buffer, seguir con todos los mensajes
             si no                         → esperar 30 s y volver a leer
        - ordena por timestamp y concatena con " " → `mensaje`
  11. Carga contexto:
        - Mongo `business_info` → bloque "Datos de la empresa"
        - dashboard-api GET /clientes/ → busca por teléfono
              no existe        → POST /clientes/ {telefono, bot:true} (alta automática)
              existe, bot=false → FIN sin responder ("Bot desactivado para este usuario")
        - dashboard-api GET /catalogs/ → lista de catálogos (nombre, descripción, link)
        - Redis {phone}_ultimo_producto_mencionado
        - Redis {phone}_cant_mensajes += 1 (TTL 24 h)  ← se calcula pero NO se usa
        - Mongo `faqs` → texto "Pregunta/Respuesta"
        - Postgres `gmpromociones_lista_precios` → `lista_final` (solo productos/variantes con stock)
  12. En paralelo, dos agentes:
        A. Asistente FAQs        (openai/gpt-5.4-mini vía OpenRouter, SIN memoria: el nodo de memoria
                                  `gm_asistente_faqs` existe pero está desconectado)
           tools: enviar_catalogo, set_ultimo_producto
           salida: SIN_ACCION | CATALOGO_ENVIADO | texto de FAQ | link Drive general |
                   ESTA_CONSULTA_NO_RESPONDE_A_FAQS
        B. Consultor de Merchandising Corporativo
                                 (openai/gpt-6.1-terra vía OpenRouter, memoria PG `gm_asistente_comercial`,
                                  key `{phone}_asistente_derivar`)
           tools: consultar_stock, consultar_precios, buscar_producto_por_link,
                  contacto_ventas, set_ultimo_producto
           salida: respuesta comercial | SIN_ACCION | SIN INTENCION DE COMPRA
  13. Redactor (openai/gpt-5.4-mini, SIN memoria: el nodo `asistente_redactor` está desconectado)
        une FAQ + Comercial en un único mensaje de WhatsApp, quita códigos internos.
  14. Envío:
        - si el teléfono NO empieza con "54" (chat web de pruebas) → no envía
        - POST Brevo /v3/conversations/messages {text, visitorId, agentId fijo del bot}
```

Hay además un trigger de **chat web público de n8n** (`When chat message received`) que entra
en el paso 9 con `visitorId = "chatWeb"`; es solo para pruebas.

## 3. Herramientas (tools) de los agentes

| Tool | Qué hace | Fuente |
|---|---|---|
| `consultar_stock(nombre?, producto_id?, variante_id?)` | Busca en todo el catálogo (con o sin stock). Prioridad variante_id > producto_id > nombre (todas las palabras contenidas, sin tildes). Máx 10 resultados. | PG `gmpromociones_lista_precios` |
| `consultar_precios(nombre_producto?, product_id?, variation_id?, cantidad?)` | Escalas de precio por volumen. Si hay `cantidad`, devuelve la escala que aplica y total; si es menor al mínimo, `aclaracion` y sin total. Clasifica `producto_unico` / `multiples_opciones` (≤5) / `demasiados_resultados`. Todo "+ IVA". | PG `productos_NewTable` + `tiers_NewTable` (+ nombre de variante desde lista_precios) |
| `buscar_producto_por_link(link)` | `link_pagina LIKE link` → producto, precio, descripción, variantes. | PG `gmpromociones_lista_precios` |
| `enviar_catalogo(link)` | Convierte link de Drive `/d/{id}/` a `uc?export=download&id=` y lo manda por Brevo al visitor. | Brevo API |
| `set_ultimo_producto(value)` | SET `{phone}_ultimo_producto_mencionado` TTL 30 min. | Redis |
| `contacto_ventas(consulta, nombre_cliente, fecha, evento, otros, telefono, ultimo_mensaje)` | Ver §4. | Redis + Panel |

## 4. Derivación a humano (`contacto_ventas`)

Camino realmente conectado hoy:

1. Redis `SET {telefono}_gm_agente_respondiendo = "<agentId VENTAS 1>"` TTL 5 h.
2. `PUT panel /api/conversations/{telefono}` con
   `{isSilenced: true, silencedBy: "bot", derivationReason: consulta, lastUserMessage: ultimo_mensaje}`.
3. Devuelve al agente "La conversación ya ha sido derivada…".
4. El agente responde con la frase fija de derivación y el Redactor la envía.

Desde ese momento el paso 4 del flujo (panel `isSilenced`) corta todos los mensajes siguientes
hasta que un asesor reactiva el bot en el panel (`isDesilenced = true`), y entonces el
historial guardado en `conversation_ended` se inyecta como contexto.

Nodos **desconectados** en el subflujo (lógica a medio hacer, no se ejecuta): cálculo de total
de la consulta, `Switch` por monto (<1M → VENTAS 1, ≤3M → VENTAS 2, >3M → template WhatsApp
#21 a un número interno) y otro template #37. Requieren decisión de negocio si se quieren.

## 5. Sincronización de catálogo (crons activos)

| Job | Origen | Destino | Notas |
|---|---|---|---|
| Guardar Productos | WooCommerce `GET /wp-json/wc/v3/products` (paginado, 100) | upsert `gmpromociones_lista_precios` (id, producto, precio, stock_disponible, tipo_producto, link_pagina, descripcion) | stock `-1` = no gestiona stock. **Ejecuta en paralelo un `deleteTable` (truncate) de la misma tabla** → carrera. |
| Guardar Variantes | por cada producto `variable`: `GET /products/{id}/variations` | update `variantes = {lista:[{id,nombre,precio,stock,stock_status}]}` y `stock_disponible` = suma | trigger a los :30 |
| Guardar Precios | `https://gmpromociones.com.ar/wp-content/uploads/industrial-pricing/precios.json` | `TRUNCATE productos_NewTable CASCADE`, insert producto + tiers | `{sku, product_id, variation_id, nombre_producto, precio_base, tiers:[{etiqueta,cantidad_desde,cantidad_hasta,precio_unitario}]}` |

## 6. Estado y almacenamiento

| Store | Claves / tablas | Uso |
|---|---|---|
| Redis | `{phone}_buffer` | debounce de mensajes |
| | `{phone}_ultimo_producto_mencionado` (30 min) | contexto de producto |
| | `{phone}_cant_mensajes` (24 h) | contador sin uso |
| | `{phone}_gm_agente_respondiendo` (5 h) | marcado al derivar; el check que lo lee está desconectado |
| | `historial_{phone}` (3 h) | mensajes del hilo al cerrar conversación |
| Postgres | `gm_asistente_comercial` | memoria de chat LangChain del asesor comercial (las tablas `gm_asistente_faqs` y `asistente_redactor` tienen nodos desconectados) |
| | `gmpromociones_lista_precios`, `productos_NewTable`, `tiers_NewTable` | catálogo, stock y precios |
| MongoDB (n8n) | `faqs`, `business_info` | FAQs y datos de la empresa |
| dashboard-api (`dashboard-api.rx65fd.easypanel.host`) | `/auth/login`, `/bot/`, `/clientes/`, `/catalogs/` | interruptor global, flag bot por cliente, alta de clientes, catálogos |
| Este panel (Mongo) | `conversations` | semáforo silenciado / derivaciones |

## 7. Modelos

| Uso | Modelo actual |
|---|---|
| Consultor comercial | `openai/gpt-6.1-terra` (OpenRouter) |
| Asistente FAQs | `openai/gpt-5.4-mini` (OpenRouter) |
| Redactor | `openai/gpt-5.4-mini` (OpenRouter) |
| Audio | OpenAI transcribe (Whisper) |
| Imagen | `gpt-4o` image analyze |

Los system prompts completos están en el export (`asistente-comercial.json`, nodos
`Asistente FAQs1`, `Consultor de Merchandising Corporativo`, `Redactor`).

## 8. Bugs y riesgos detectados

1. **Historial hardcodeado**: el nodo `Historial` lee `historial_5493385409800` (un número de
   prueba) en vez de `historial_{phone}`. Toda conversación reactivada recibe como contexto el
   historial de ese número, o nada.
2. **Secretos en texto plano en los nodos**: API key de Brevo, contraseña del panel
   (`x-api-password`), usuario/contraseña de dashboard-api, consumer key/secret de WooCommerce.
   Hay que rotarlos y moverlos a variables de entorno.
3. **Truncate en paralelo al upsert** en "Guardar Productos": la tabla puede quedar vacía o
   a medias durante/tras la sync.
4. **Debounce con carrera**: dos ejecuciones que despiertan a la vez pueden ver el buffer
   "viejo" y responder las dos (respuesta duplicada).
5. **Merge por SQL** entre FAQ y Comercial: si alguno no produce salida, no hay respuesta.
6. Rama `If2` (agente respondiendo) envía igual por ambas salidas → el chequeo es inefectivo.
7. `Panel de mensajes` no envía `lastUserMessage` en cada mensaje (el README del panel lo espera).
8. **`lista_final` excluía casi todos los productos simples**: la función `tieneStock` no
   reconocía stock numérico ("25") como disponible; solo "1" pasaba.
9. **`consultar_precios` nunca devolvía el total**: la expresión del campo `Total` era
   `x + ' + IVA' && ''` (siempre vacío). Y con una sola escala y sin cantidad, la tabla de
   escalas salía vacía.
10. `enviar_catalogo` fallaba si el link no era de Drive (`split('/d/')`); el análisis de
    imagen se aplicaba también a archivos que no son imagen; el texto que acompaña a un
    adjunto se perdía.
11. Lógica muerta: `buscar_producto`, contador de mensajes, nodos de reset manual
   (`Redis1/2/3`, `Delete table or rows*`, `Delete Cliente`), modelo `gpt-5.4` sin conectar.

## 9. Implementación en código (rama `flujo-completo`)

| n8n | Código |
|---|---|
| Webhook Brevo + pasos 1–10 | `bot/routes.js` → `bot/pipeline.js#handleEvent` |
| Debounce Redis (Wait 30 s) | `bot/debounce.js` — timer por teléfono + lock `SET NX` + `MULTI` |
| Audio / imagen | `bot/media.js` |
| Contexto (Mongo, dashboard-api, PG, Redis) | `bot/context.js`, `bot/clients/*` |
| Agentes + memoria Postgres | `bot/agent.js`, `bot/memory.js` (mismas tablas y sesiones) |
| Prompts | `bot/prompts/*.md` (texto idéntico, expresiones → `{{placeholders}}`) |
| Tools y subflujos | `bot/tools.js`, `bot/catalog.js` |
| Derivación (PUT al panel) | `services/conversations.js#deriveToHuman` (en el mismo proceso) |
| Crons de catálogo | `sync/index.js` (transaccional) |
| Registro de Errores | `bot/errors.js` (`ERROR_WEBHOOK_URL`) |

Cambios deliberados respecto de n8n:
- Bugs 1–10 corregidos.
- Los agentes usan la API de OpenAI directo (sin OpenRouter): `gpt-6.1-terra` (comercial) y
  `gpt-5.4-mini` (FAQs y redactor), editables en Configuración.
- Parámetros en Mongo, editables desde el panel (botón Configuración), no en `.env`.
  Excepción: las conexiones a Redis y Postgres del bot van por variables de entorno en Railway.
- El bot ya no usa dashboard-api. FAQs, catálogos y datos de la empresa se editan en
  Configuración del panel (colecciones `bot_faqs`, `bot_catalogs` y parámetros `business*`),
  importados una vez desde el Mongo del tablero. El interruptor global del bot es el modo
  en Configuración y el corte por cliente es silenciar la conversación en el panel.
  No se registran clientes nuevos en el tablero (en n8n casi no ocurría: había 2).
- El estado de silencio se vuelve a chequear al responder el lote (si un asesor silenció
  mientras se esperaba, no se responde).
- La clave Redis `{phone}_gm_agente_respondiendo` ya no se escribe: nada la leía.
- El motivo de derivación incluye nombre, fecha y evento juntados por el agente.
- El debounce responde 9 s después del último mensaje (n8n tardaba hasta ~30 s).
- No se migró: chat web público de pruebas, tool `buscar_producto` (no conectada),
  contador de mensajes, nodos de reset manual, derivación por monto (desconectada).
