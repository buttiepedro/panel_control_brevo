// Catálogo, stock y precios. Portado de los subflujos n8n "Buscar stock",
// "Consultar Precios", "Leer producto por link" y del nodo "Lista Productos".
// Las funciones puras (sin DB) se exportan para testearlas.
const stores = require('./clients/stores');

// Productos con stock normalizado ('NO' / número) y variantes con stock_disponible SI/NO.
const LISTA_SQL = `
SELECT
    p.producto,
    p.id,
    p.categorias,
    p.link_pagina,
    p.tipo_producto,
    CASE
        WHEN p.tipo_producto = 'simple' AND p.stock_disponible IN (-1, 0) THEN 'NO'
        ELSE p.stock_disponible::text
    END AS stock_disponible,
    CASE
        WHEN p.tipo_producto = 'variable' THEN (
            SELECT jsonb_agg(
                jsonb_build_object(
                    'id', v->'id',
                    'stock', v->'stock',
                    'nombre', v->'nombre',
                    'stock_disponible', CASE
                        WHEN v->>'stock_status' = 'instock' THEN 'SI'
                        WHEN (v->>'stock')::numeric IN (-1, 0) OR v->>'stock_status' = 'outofstock' THEN 'NO'
                        ELSE 'SI'
                    END
                )
            )
            FROM jsonb_array_elements(
                CASE
                    WHEN jsonb_typeof(p.variantes->'lista') = 'array' THEN p.variantes->'lista'
                    ELSE '[]'::jsonb
                END
            ) AS v
        )
        ELSE NULL
    END AS lista_variantes
FROM gmpromociones_lista_precios p`;

// Escalas de precio por volumen ($1 product_id, $2 nombre, $3 variation_id, $4 cantidad).
const PRECIOS_SQL = `
WITH productos_filtrados AS (
    SELECT
        p.id AS producto_db_id,
        p.sku,
        p.product_id,
        p.variation_id,
        p.nombre_producto,
        COALESCE(v.elem->>'nombre', p.nombre_producto) AS nombre_variante,
        p.precio_base
    FROM productos_NewTable p
    LEFT JOIN gmpromociones_lista_precios lp ON lp.id = p.product_id
    LEFT JOIN LATERAL jsonb_array_elements(
        CASE
            WHEN jsonb_typeof(lp.variantes->'lista') = 'array' THEN lp.variantes->'lista'
            ELSE '[]'::jsonb
        END
    ) AS v(elem) ON (v.elem->>'id')::bigint = p.variation_id
    WHERE
      (
        (NULLIF($1::text, '')::bigint IS NOT NULL AND p.product_id = NULLIF($1::text, '')::bigint)
        OR
        (NULLIF($2::text, '') IS NOT NULL AND p.nombre_producto ILIKE '%' || TRIM($2::text) || '%')
      )
      AND (
        NULLIF($3::text, '')::bigint IS NULL
        OR p.variation_id = NULLIF($3::text, '')::bigint
      )
),
escalas_limpias AS (
    SELECT DISTINCT ON (p.product_id, t.cantidad_desde)
        p.product_id,
        t.etiqueta,
        t.cantidad_desde,
        t.cantidad_hasta,
        t.precio_unitario,
        MIN(t.cantidad_desde) FILTER (WHERE t.cantidad_desde > 1) OVER (PARTITION BY p.product_id) AS cantidad_minima_requerida
    FROM productos_NewTable p
    JOIN tiers_NewTable t ON t.producto_id = p.id
    ORDER BY p.product_id, t.cantidad_desde ASC, t.id ASC
),
escalas_por_variacion AS (
    SELECT
        pf.sku, pf.product_id, pf.variation_id, pf.nombre_producto, pf.nombre_variante, pf.precio_base,
        el.etiqueta AS tier_etiqueta, el.cantidad_desde, el.cantidad_hasta, el.precio_unitario,
        COALESCE(el.cantidad_minima_requerida, el.cantidad_desde) AS cantidad_minima_requerida
    FROM productos_filtrados pf
    JOIN escalas_limpias el ON el.product_id = pf.product_id
),
escalas_calculadas AS (
    SELECT
        *,
        ROW_NUMBER() OVER w AS orden_escala,
        LEAD(tier_etiqueta) OVER w AS sig_tier_etiqueta,
        LEAD(cantidad_desde) OVER w AS sig_cantidad_desde,
        LEAD(cantidad_hasta) OVER w AS sig_cantidad_hasta,
        LEAD(precio_unitario) OVER w AS sig_precio_unitario,
        CASE
            WHEN $4::integer IS NOT NULL
                 AND $4::integer >= cantidad_desde
                 AND ($4::integer <= cantidad_hasta OR cantidad_hasta IS NULL)
            THEN TRUE ELSE FALSE
        END AS es_escala_actual
    FROM escalas_por_variacion
    WINDOW w AS (PARTITION BY product_id, variation_id ORDER BY cantidad_desde ASC)
)
SELECT
    sku, product_id, variation_id, nombre_producto, nombre_variante, precio_base, cantidad_minima_requerida,
    CASE WHEN $4::integer IS NOT NULL AND es_escala_actual AND orden_escala = 1 THEN sig_tier_etiqueta ELSE tier_etiqueta END AS tier_etiqueta,
    CASE WHEN $4::integer IS NOT NULL AND es_escala_actual AND orden_escala = 1 THEN sig_cantidad_desde ELSE cantidad_desde END AS cantidad_desde,
    CASE WHEN $4::integer IS NOT NULL AND es_escala_actual AND orden_escala = 1 THEN sig_cantidad_hasta ELSE cantidad_hasta END AS cantidad_hasta,
    CASE WHEN $4::integer IS NOT NULL AND es_escala_actual AND orden_escala = 1 THEN sig_precio_unitario ELSE precio_unitario END AS precio_unitario,
    CASE
        WHEN $4::integer IS NOT NULL THEN
            CASE
                WHEN es_escala_actual AND orden_escala = 1 THEN NULL
                WHEN $4::integer < cantidad_minima_requerida THEN NULL
                ELSE ($4::numeric * precio_unitario)
            END
        ELSE NULL
    END AS precio_total,
    CASE
        WHEN $4::integer IS NOT NULL AND (es_escala_actual AND orden_escala = 1 OR $4::integer < cantidad_minima_requerida) THEN
            'Aviso: El precio unitario mostrado corresponde a la compra mínima de ' || cantidad_minima_requerida || ' unidades. Comprar menos de esa cantidad cambia el precio unitario y se coordina directamente con ventas.'
        ELSE NULL
    END AS aclaracion_precio
FROM escalas_calculadas
WHERE
    ($4::integer IS NULL AND orden_escala > 1)
    OR ($4::integer IS NOT NULL AND es_escala_actual = TRUE)
ORDER BY product_id, variation_id ASC, cantidad_desde ASC`;

// ---------------------------------------------------------------- helpers

function normalizeText(value) {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim();
}

function digitsOrNull(value) {
  if (value === null || value === undefined) return null;
  const match = String(value).match(/\d+/);
  return match ? match[0] : null;
}

function hasStock(obj) {
  if (!obj) return false;
  if (obj.stock_disponible !== undefined && obj.stock_disponible !== null) {
    if (typeof obj.stock_disponible === 'boolean') return obj.stock_disponible;
    const val = String(obj.stock_disponible).trim().toLowerCase();
    if (['sí', 'si', 'yes', 'true', '1', 'instock', 'en stock'].includes(val)) return true;
    if (['no', 'false', '0', 'outofstock', 'sin stock', 'agotado', '-1'].includes(val)) return false;
    // Valor numérico de stock en productos simples.
    if (!Number.isNaN(Number(val))) return Number(val) > 0;
  }
  if (obj.stock !== undefined && obj.stock !== null && obj.stock !== '') {
    return Number(obj.stock) > 0;
  }
  return false;
}

// ---------------------------------------------------------------- lista_final

function buildListaFinal(rows) {
  let text = '';
  for (const data of rows) {
    const tipo = String(data.tipo_producto ?? '').toLowerCase().trim();
    if (tipo === 'simple') {
      if (!hasStock(data)) continue;
      text += `- ${data.producto} (ID: ${data.id}) | Link: ${data.link_pagina}\n`;
      text += '  Disponible: Sí\n\n';
    } else if (tipo === 'variable' && Array.isArray(data.lista_variantes)) {
      const withStock = data.lista_variantes.filter(hasStock);
      if (!withStock.length) continue;
      text += `- ${data.producto} (ID: ${data.id}) | Link: ${data.link_pagina} \n`;
      text += '  Variantes:\n';
      for (const v of withStock) {
        text += `    * ${v.nombre} (ID: ${v.id}) - Disponible: Si\n`;
      }
      text += '\n';
    }
  }
  return text.trim() || 'No hay productos con stock disponible.';
}

// ---------------------------------------------------------------- consultar_stock

function formatStockProduct(data, filteredVariants = null) {
  const variants = filteredVariants ?? (Array.isArray(data.lista_variantes) ? data.lista_variantes : []);
  const result = {
    producto: data.producto,
    id: data.id,
    link_pagina: data.link_pagina,
    tipo_producto: data.tipo_producto,
    stock_disponible: data.stock_disponible,
  };
  if (data.stock !== undefined && data.stock !== null) result.stock = data.stock;
  if (data.tipo_producto === 'variable' || variants.length > 0) {
    result.lista_variantes = variants.map((v) => ({
      id: v.id,
      nombre: v.nombre,
      stock: v.stock ?? 0,
      stock_disponible: v.stock_disponible ?? (Number(v.stock) > 0 ? 'SI' : 'NO'),
    }));
  }
  return result;
}

function searchStock(rows, { nombre, producto_id, variante_id } = {}) {
  const name = nombre ? String(nombre).trim() : '';
  const productId = producto_id !== null && producto_id !== undefined ? String(producto_id).trim() : '';
  const variantId = variante_id !== null && variante_id !== undefined ? String(variante_id).trim() : '';

  if (!name && !productId && !variantId) {
    return {
      encontrado: false,
      mensaje: 'Debés enviar al menos un parámetro: nombre, producto_id o variante_id.',
      resultados: [],
    };
  }

  let results = [];

  if (variantId) {
    for (const data of rows) {
      const match = Array.isArray(data.lista_variantes)
        && data.lista_variantes.find((v) => String(v.id).trim() === variantId);
      if (match) {
        results.push(formatStockProduct(data, [match]));
        break;
      }
    }
  }

  if (!results.length && productId) {
    const found = rows.find((data) => String(data.id).trim() === productId);
    if (found) results.push(formatStockProduct(found));
  }

  if (!results.length && name) {
    const query = normalizeText(name);
    const words = query.split(/\s+/).filter(Boolean);
    const matches = [];
    for (const data of rows) {
      const productName = normalizeText(data.producto);
      if (!words.every((w) => productName.includes(w))) continue;
      let score = 0;
      if (productName === query) score = 3;
      else if (productName.startsWith(query)) score = 2;
      else if (productName.includes(query)) score = 1;
      matches.push({ score, producto: formatStockProduct(data) });
    }
    matches.sort((a, b) => b.score - a.score);
    results = matches.slice(0, 10).map((m) => m.producto);
  }

  if (!results.length) {
    return {
      encontrado: false,
      mensaje: 'No se encontró ningún producto o variante que coincida con la búsqueda.',
      resultados: [],
    };
  }
  return { encontrado: true, total_encontrados: results.length, resultados: results };
}

// ---------------------------------------------------------------- consultar_precios

function normalizePriceParams(input = {}) {
  const productId = digitsOrNull(input.product_id);
  const name = productId ? null : (String(input.nombre_producto || '').trim() || null);
  if (!productId && !name) {
    return { error: "Debes proporcionar al menos un 'product_id' o un 'nombre_producto' para realizar la búsqueda." };
  }
  return {
    product_id: productId,
    nombre_producto: name,
    variation_id: digitsOrNull(input.variation_id),
    cantidad: digitsOrNull(input.cantidad),
  };
}

const round2 = (val) => (val !== null && val !== undefined && val !== '' ? Number(Number(val).toFixed(2)) : null);
const withIva = (val) => (val === null ? null : `${val} + IVA`);

// Agrupa filas SQL por producto+variación (equivale al nodo "Code2").
function groupPriceRows(rows, cantidad) {
  if (!rows.length || !rows[0].product_id) {
    return { encontrado: false, tipo_respuesta: 'sin_resultados' };
  }
  const requested = cantidad !== null && cantidad !== undefined && cantidad !== '' ? Number(cantidad) : null;
  const map = new Map();

  for (const data of rows) {
    const key = data.variation_id ? `${data.product_id}_${data.variation_id}` : `${data.product_id}`;
    if (!map.has(key)) {
      map.set(key, {
        product_id: data.product_id,
        variation_id: data.variation_id,
        producto: data.nombre_producto,
        variante: data.nombre_variante || data.nombre_producto,
        sku: data.sku,
        escalas: [],
      });
    }
    const from = Number(data.cantidad_desde);
    const minimum = data.cantidad_minima_requerida ? Number(data.cantidad_minima_requerida) : from;
    const belowMinimum = requested !== null && requested > 0 && requested < minimum;

    const tier = {
      cantidad: from > 1 ? `Más de ${from} unidades` : '1 unidad',
      precio_unitario: withIva(round2(data.precio_unitario)),
    };
    if (belowMinimum) {
      tier.precio_total = null;
      tier.aclaracion = data.aclaracion_precio
        || `La compra mínima es de ${minimum} unidades. Para compras menores a esa cantidad, se deriva con el equipo de ventas.`;
    } else {
      if (data.aclaracion_precio) tier.aclaracion = data.aclaracion_precio;
      if (data.precio_total !== null && data.precio_total !== undefined) {
        tier.precio_total = withIva(round2(data.precio_total));
      }
    }
    map.get(key).escalas.push(tier);
  }

  const products = [...map.values()];
  if (products.length === 1) {
    return { encontrado: true, tipo_respuesta: 'producto_unico', total_coincidencias: 1, producto: products[0] };
  }
  if (products.length <= 5) {
    return { encontrado: true, tipo_respuesta: 'multiples_opciones', total_coincidencias: products.length, productos: products };
  }
  return {
    encontrado: true,
    tipo_respuesta: 'demasiados_resultados',
    total_coincidencias: products.length,
    opciones_sugeridas: products.slice(0, 5).map((p) => ({
      product_id: p.product_id,
      variation_id: p.variation_id,
      producto: p.producto,
      variante: p.variante,
    })),
  };
}

// Respuesta final para el agente (equivale a las ramas If/Set del subflujo, con el
// total corregido: en n8n la expresión de "Total" siempre devolvía vacío).
function formatPriceResult(grouped, cantidad) {
  if (!grouped.encontrado) return { Error: 'Lo siento no encontré el producto que mencionas' };

  if (grouped.tipo_respuesta === 'demasiados_resultados') {
    return {
      Respuesta: 'Se encontraron demasiadas coincidencias, necesito que seas mas especifico',
      instruccion_bot: 'Se encontraron muchos productos. Pídele al cliente que sea más específico con el nombre o modelo.',
      'Opciones sugeridas': grouped.opciones_sugeridas,
    };
  }

  if (grouped.tipo_respuesta === 'multiples_opciones') {
    return {
      instruccion_bot: 'Muestra la lista de opciones encontradas al usuario para que elija o especifique cuál desea. Aclara al usuario que el precio brindado no contiene IVA',
      productos: grouped.productos,
      total_coincidencias: grouped.total_coincidencias,
    };
  }

  const product = grouped.producto;
  if (!cantidad) {
    return {
      Producto: product.producto,
      Variante: product.variante,
      product_id: product.product_id,
      variation_id: product.variation_id,
      Escalas: product.escalas,
      Aclaracion: 'No se especificó cantidad. Se adjunta la tabla completa de precios por volumen. Aclara que el precio no contiene IVA',
    };
  }

  const tier = product.escalas[0] || {};
  const result = {
    Producto: product.producto,
    Variante: product.variante,
    'Cantidad solicitada': Number(cantidad),
    Escala: tier.cantidad,
    'Precio Unitario': tier.precio_unitario,
    Total: tier.precio_total || null,
  };
  if (tier.aclaracion) result.aclaracion = tier.aclaracion;
  return result;
}

// ---------------------------------------------------------------- link de producto

function linkCandidates(link) {
  const clean = String(link || '').trim().split(/[?#]/)[0];
  if (!clean) return [];
  const noSlash = clean.replace(/\/+$/, '');
  const variants = new Set([clean, noSlash, `${noSlash}/`]);
  for (const v of [...variants]) {
    variants.add(v.replace('://www.', '://'));
    if (!v.includes('://www.')) variants.add(v.replace('://', '://www.'));
  }
  return [...variants];
}

function formatLinkResult(rows) {
  if (!rows.length) return { Respuesta: 'No encontré el producto que corresponde a ese link' };
  return rows.map((r) => ({
    producto: r.producto,
    id: r.id,
    precio: r.precio,
    stock_disponible: r.stock_disponible,
    descripcion: r.descripcion,
    variantes: r.variantes && r.variantes.lista ? r.variantes.lista : [],
  }));
}

// ---------------------------------------------------------------- consultas a DB

async function fetchListaRows() {
  const { rows } = await stores.getPg().query(LISTA_SQL);
  return rows;
}

async function consultarStock(params) {
  return searchStock(await fetchListaRows(), params);
}

async function consultarPrecios(input) {
  const params = normalizePriceParams(input);
  if (params.error) return { Error: params.error };
  const { rows } = await stores.getPg().query(PRECIOS_SQL, [
    params.product_id, params.nombre_producto, params.variation_id, params.cantidad,
  ]);
  return formatPriceResult(groupPriceRows(rows, params.cantidad), params.cantidad);
}

async function buscarPorLink(link) {
  const candidates = linkCandidates(link);
  if (!candidates.length) return formatLinkResult([]);
  const { rows } = await stores.getPg().query(
    `SELECT id, producto, precio, stock_disponible, descripcion, variantes
       FROM gmpromociones_lista_precios WHERE link_pagina = ANY($1::text[])`,
    [candidates],
  );
  return formatLinkResult(rows);
}

module.exports = {
  LISTA_SQL,
  PRECIOS_SQL,
  hasStock,
  buildListaFinal,
  searchStock,
  normalizePriceParams,
  groupPriceRows,
  formatPriceResult,
  linkCandidates,
  formatLinkResult,
  fetchListaRows,
  consultarStock,
  consultarPrecios,
  buscarPorLink,
};
