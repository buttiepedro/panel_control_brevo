# Plan: buscador de productos con IA para el asesor comercial

Rama `buscador-ia`. Objetivo: bajar el costo de OpenAI (~250 USD/mes en diciembre 2026) sin que el asesor
pierda lo que le daba tener el catálogo completo en el prompt: conocer todos los productos aunque el cliente
no use su nombre ("una birome" → lapiceras).

## Diagnóstico (medido el 30/12/2026 en producción)
- El prompt de sistema del asesor comercial ocupa **~186.000 tokens por llamada**. El 95% es `{{lista_final}}`
  (2.137 productos con stock, ~503.000 caracteres).
- El prompt se reenvía en **cada iteración** de herramientas: hubo mensajes con 25–40 llamadas.
- FAQs (~3.100 tokens) y redactor (~1.700 tokens) son despreciables.
- Volumen: ~1.700 consultas/mes de 622 personas.
- `consultar_precios` falla en 1 de cada 3 llamadas (299 de 903), porque busca con `ILIKE '%nombre%'` sobre el
  nombre que inventa el modelo ("merchandising", "Mate Tronador negro con bombilla").
- El caché de prompts de gpt-6.1-terra dura 30 minutos: cada hueco sin consultas reescribe los 186k tokens.

## Solución
Reemplazar la lista del prompt por:
1. **`buscar_productos`**: búsqueda híbrida sobre el catálogo.
   - Por significado: embeddings (`text-embedding-3-small`) en Postgres con **pgvector**.
   - Por texto: trigramas (`pg_trgm` + `unaccent`) para nombres exactos y modelos ("Belt Dome").
   - Se combinan con Reciprocal Rank Fusion y se devuelven ~15 productos con ID, nombre, categoría, link,
     disponibilidad y variantes con stock. Con el ID, `consultar_stock` y `consultar_precios` ya no dependen del nombre.
2. **Índice de categorías** en el prompt (categorías de WooCommerce con cantidad de productos, unos cientos de
   tokens), para que el asesor sepa qué familias existen y ofrezca alternativas.

Se mantiene el modo actual detrás de un selector en Configuración (**Catálogo del asesor: lista completa /
buscador**) para comparar y volver atrás sin deploy.

## Fases
| # | Fase | Hecho cuando |
|---|---|---|
| F0 | Copia de las conversaciones de diciembre (el registro vence a los 30 días) | Copia privada fuera del repo ✔ |
| F1 | Infra: extensiones `vector`, `pg_trgm`, `unaccent`; columna `categorias` en el catálogo (sync de WooCommerce); tabla `productos_busqueda` con embedding; job de sync `embeddings` incremental por hash, después de `productos` | Tests + embeddings generados en local |
| F2 | Herramienta `buscar_productos` (híbrida, RRF) | Tests; "birome" devuelve lapiceras |
| F3 | Prompt `comercial.buscador.system.md`: sin `lista_final`, con índice de categorías y reglas reescritas para `buscar_productos`; partes fijas primero y variables (fecha, último producto, historial) al final para aprovechar el caché | Prompt < 12k tokens |
| F4 | Selector `catalogMode` en Configuración (`lista` / `buscador`) | Cambia en caliente |
| F5 | Registro de consumo: tokens de entrada, cacheados y de salida por respuesta en `botruns` | Se ve el costo por consulta |
| F6 | Corregir la carrera de `registerIncomingMessage` (E11000 cuando llegan dos mensajes de un número nuevo a la vez: se pierde uno) | Test de concurrencia |
| F7 | Replay: re-responder conversaciones reales de diciembre en modo buscador (todas las de precio fallido + muestra aleatoria), con el historial previo de cada número, y comparar contra la respuesta original con un juez (gpt-5.4-mini) + métricas (precio encontrado, tokens) | Igual o mejor en ≥90% de la muestra |
| F8 | Deploy con `lista` por defecto → generar embeddings en producción → pasar a `buscador` → vigilar 3–5 días el costo y las respuestas | Costo diario medido |

## Riesgos
- **Peores alternativas**: el asesor solo ve lo que trae la búsqueda. Mitigación: índice de categorías,
  búsquedas por categoría y replay antes de activar.
- **Embeddings desactualizados**: se recalculan en el sync nocturno, solo los productos que cambiaron.
- **Volver atrás**: selector en Configuración, sin deploy.

## Estado al 30/12/2026
- F1–F6 implementadas en la rama (75 tests). F7: primer replay hecho.
- Prompt del asesor con buscador: **6.549 tokens** (contra ~186.000 con la lista).
- Replay de 240 conversaciones reales (120 con precio fallido + 120 al azar), juez gpt-5.4-mini a ciegas:
  - buscador mejor 57% · empate 15% · original mejor 28%. En la muestra al azar quedan parejos (37/31/33).
  - errores graves: original 77 · buscador 36.
  - precio no encontrado: 128 en el original → 49 con buscador (de 153 respuestas que consultaron precio).
  - tokens de entrada por respuesta: ~29.000 (90% cacheados) contra ~554.000 estimados con la lista: **5%**.
- Las 77 consultas de precio que siguen fallando son todas por ID y fallan porque el producto **no está en
  precios.json** (sin escalas): 571 de 2.595 productos (22%) solo tienen el precio publicado en WooCommerce.
  Pendiente decidir con el cliente si el asesor puede informar ese precio de la web.
- El buscador deriva más que el original (27 contra 14 de 240), sobre todo cuando no consigue precio.
