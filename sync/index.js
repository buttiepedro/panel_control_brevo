// Sincronización de catálogo (reemplaza los crons n8n "Guardar Productos",
// "Guardar Variantes de Productos" y "Guardar Precios Productos").
//
// Diferencias con n8n (bugs corregidos):
// - productos: upsert + borrado de los que ya no existen en una sola transacción
//   (n8n hacía un truncate EN PARALELO con el upsert).
// - precios: truncate + insert en una transacción (la tabla nunca queda vacía).
const cron = require('node-cron');
const { request } = require('../bot/clients/http');
const { getPg } = require('../bot/clients/stores');
const { notifyError } = require('../bot/errors');
const { getConfig } = require('../bot/config');

function wcConfig() {
  const { sync } = getConfig();
  const base = (sync.wcBaseUrl || 'https://gmpromociones.com.ar').replace(/\/$/, '');
  const key = sync.wcConsumerKey;
  const secret = sync.wcConsumerSecret;
  if (!key || !secret) throw new Error('Faltan las credenciales de WooCommerce en Configuración');
  return { base, auth: `Basic ${Buffer.from(`${key}:${secret}`).toString('base64')}` };
}

async function fetchAllPages(url, perPage) {
  const { auth } = wcConfig();
  const all = [];
  for (let page = 1; page < 1000; page += 1) {
    const sep = url.includes('?') ? '&' : '?';
    const items = await request(`${url}${sep}per_page=${perPage}&page=${page}`, { headers: { Authorization: auth } });
    if (!Array.isArray(items) || !items.length) break;
    all.push(...items);
    if (items.length < perPage) break;
  }
  return all;
}

function stripHtml(value) {
  return String(value || '').replace(/<\/?[^>]+(>|$)/g, '').trim();
}

function parseStock(manageStock, quantity) {
  if (manageStock !== true && manageStock !== 'true') return -1;
  const n = parseInt(quantity ?? 0, 10);
  return Number.isNaN(n) ? 0 : n;
}

function mapProduct(data) {
  const price = parseFloat(data.price);
  return {
    id: data.id,
    producto: data.name || 'Sin nombre',
    precio: Number.isNaN(price) ? 0 : price,
    stock_disponible: parseStock(data.manage_stock, data.stock_quantity),
    tipo_producto: data.type,
    link_pagina: data.permalink || '',
    descripcion: stripHtml(data.description),
    categorias: Array.isArray(data.categories) ? data.categories.map((c) => c.name).filter(Boolean) : [],
  };
}

function mapVariations(variations) {
  const lista = variations.map((v) => ({
    id: v.id,
    nombre: Array.isArray(v.attributes) && v.attributes.length
      ? v.attributes.map((a) => a.option).join(' - ')
      : (v.name || 'Variante sin nombre'),
    precio: Number(v.price || v.regular_price || 0),
    stock: parseStock(v.manage_stock, v.stock_quantity),
    stock_status: v.stock_status || 'outofstock',
  }));
  const managed = lista.some((v) => v.stock !== -1);
  return {
    stock_disponible: managed ? lista.reduce((acc, v) => acc + Math.max(v.stock, 0), 0) : -1,
    variantes: { lista },
  };
}

async function inTransaction(fn) {
  const client = await getPg().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function syncProductos() {
  const { base } = wcConfig();
  const raw = await fetchAllPages(`${base}/wp-json/wc/v3/products`, 100);
  const products = raw.filter((p) => p.type === 'simple' || p.type === 'variable').map(mapProduct);
  if (!products.length) throw new Error('WooCommerce devolvió 0 productos; no se toca la tabla');

  await inTransaction(async (db) => {
    for (const p of products) {
      await db.query(
        `INSERT INTO gmpromociones_lista_precios (id, producto, precio, stock_disponible, tipo_producto, link_pagina, descripcion, categorias)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (id) DO UPDATE SET producto = EXCLUDED.producto, precio = EXCLUDED.precio,
           stock_disponible = EXCLUDED.stock_disponible, tipo_producto = EXCLUDED.tipo_producto,
           link_pagina = EXCLUDED.link_pagina, descripcion = EXCLUDED.descripcion, categorias = EXCLUDED.categorias`,
        [p.id, p.producto, p.precio, p.stock_disponible, p.tipo_producto, p.link_pagina, p.descripcion, p.categorias],
      );
    }
    await db.query('DELETE FROM gmpromociones_lista_precios WHERE NOT (id = ANY($1::bigint[]))', [products.map((p) => p.id)]);
  });
  return { productos: products.length };
}

async function syncVariantes() {
  const { base } = wcConfig();
  const { rows } = await getPg().query("SELECT id FROM gmpromociones_lista_precios WHERE tipo_producto = 'variable'");
  let updated = 0;
  let failed = 0;
  let next = 0;
  // Pocas consultas en paralelo para no saturar WooCommerce (hay ~2000 productos variables).
  const CONCURRENCY = 4;
  async function worker() {
    while (next < rows.length) {
      const { id } = rows[next];
      next += 1;
      try {
        const variations = await fetchAllPages(`${base}/wp-json/wc/v3/products/${id}/variations`, 100);
        if (!variations.length) continue;
        const { stock_disponible, variantes } = mapVariations(variations);
        await getPg().query(
          'UPDATE gmpromociones_lista_precios SET stock_disponible = $2, variantes = $3 WHERE id = $1',
          [id, stock_disponible, JSON.stringify(variantes)],
        );
        updated += 1;
        if (updated % 200 === 0) console.log(`[sync] variantes: ${updated}/${rows.length}`);
      } catch (err) {
        failed += 1;
        console.error(`[sync] variantes de ${id}:`, err.message);
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return { variables: rows.length, actualizados: updated, errores: failed };
}

async function syncPrecios() {
  const url = getConfig().sync.preciosJsonUrl;
  const data = await request(url);
  const productos = data && Array.isArray(data.productos) ? data.productos : [];
  if (!productos.length) throw new Error('precios.json sin productos; no se toca la tabla');

  const seen = new Set();
  const duplicated = [];
  await inTransaction(async (db) => {
    await db.query('TRUNCATE TABLE productos_NewTable CASCADE');
    for (const p of productos) {
      if (!p.sku || seen.has(p.sku)) duplicated.push(p.sku || `(sin sku) ${p.nombre_producto}`);
      if (p.sku) seen.add(p.sku);
      await db.query(
        `WITH ins_producto AS (
            INSERT INTO productos_NewTable (sku, product_id, variation_id, nombre_producto, precio_base)
            VALUES ($1, $2::bigint, NULLIF($3::text, '')::bigint, $4, $5::numeric)
            ON CONFLICT (sku) DO UPDATE SET
                product_id = EXCLUDED.product_id, variation_id = EXCLUDED.variation_id,
                nombre_producto = EXCLUDED.nombre_producto, precio_base = EXCLUDED.precio_base,
                actualizado_en = CURRENT_TIMESTAMP
            RETURNING id
        )
        INSERT INTO tiers_NewTable (producto_id, etiqueta, cantidad_desde, cantidad_hasta, precio_unitario)
        SELECT p.id, tier->>'etiqueta',
               COALESCE(NULLIF(TRIM(tier->>'cantidad_desde'), ''), '1')::integer,
               NULLIF(TRIM(tier->>'cantidad_hasta'), '')::integer,
               NULLIF(TRIM(tier->>'precio_unitario'), '')::numeric
        FROM ins_producto p CROSS JOIN jsonb_array_elements($6::jsonb) AS tier`,
        [p.sku, p.product_id, p.variation_id ?? '', p.nombre_producto, p.precio_base, JSON.stringify(p.tiers || [])],
      );
    }
  });
  if (duplicated.length) console.warn(`[sync] precios: SKUs vacíos o duplicados: ${duplicated.join(', ')}`);
  return { productos: productos.length, duplicados: duplicated.length };
}

const JOBS = {
  productos: syncProductos,
  variantes: syncVariantes,
  precios: syncPrecios,
  buscador: () => require('../bot/search').syncSearchIndex(),
};

async function runJob(name) {
  const job = JOBS[name];
  if (!job) throw new Error(`Job desconocido: ${name}`);
  const started = Date.now();
  const result = await job();
  console.log(`[sync] ${name} OK en ${Date.now() - started} ms`, result);
  return result;
}

// Programa (o desprograma) los crons según la configuración del panel.
// Horarios por defecto equivalentes a n8n: 00:00 productos y precios, 00:30 variantes.
let tasks = [];

function applySchedule() {
  for (const task of tasks) task.stop();
  tasks = [];
  const { sync, timezone } = getConfig();
  if (!sync.enabled) {
    console.log('[sync] crons desactivados');
    return;
  }
  for (const [name, expr] of Object.entries(sync.crons)) {
    tasks.push(cron.schedule(expr, () => runJob(name).catch((err) => notifyError(err, `sync ${name}`)), { timezone }));
  }
  console.log('[sync] crons programados', sync.crons);
}

module.exports = { applySchedule, runJob, mapProduct, mapVariations, parseStock, stripHtml };
