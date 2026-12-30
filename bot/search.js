// Buscador de productos con IA para el asesor comercial (modo "buscador").
//
// Reemplaza a mandar el catálogo entero en el prompt: cada producto se guarda como un
// vector de significado (embedding, pgvector) y se busca combinando:
//   - significado: "una birome" encuentra lapiceras aunque ninguna se llame así;
//   - texto (pg_trgm): nombres exactos o modelos ("Belt Dome", "Tronador").
// Los dos rankings se combinan con Reciprocal Rank Fusion.
const crypto = require('crypto');
const llm = require('./clients/llm');
const stores = require('./clients/stores');
const { getConfig } = require('./config');
const catalog = require('./catalog');

const RRF_K = 60;
const CANDIDATES = 40;
const MAX_RESULTS = 20;
const MAX_VARIANTS = 8;

const ENTITIES = { '&amp;': '&', '&quot;': '"', '&#39;': "'", '&lt;': '<', '&gt;': '>', '&nbsp;': ' ' };

function decodeEntities(value) {
  return String(value ?? '').replace(/&(amp|quot|#39|lt|gt|nbsp);/g, (m) => ENTITIES[m] || m);
}

function normalizeText(value) {
  return decodeEntities(value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function variantNames(variantes) {
  const lista = variantes && Array.isArray(variantes.lista) ? variantes.lista : [];
  return [...new Set(lista.map((v) => String(v.nombre || '').trim()).filter(Boolean))];
}

// Texto que representa al producto para el embedding: nombre, categorías, variantes y el
// comienzo de la descripción (lo que un cliente podría usar para pedirlo).
function buildSearchText(row) {
  const parts = [decodeEntities(row.producto)];
  const cats = (row.categorias || []).map(decodeEntities).filter(Boolean);
  if (cats.length) parts.push(`Categoría: ${cats.join(', ')}`);
  const variants = variantNames(row.variantes);
  if (variants.length) parts.push(`Variantes: ${variants.slice(0, 15).join(', ')}`);
  const desc = decodeEntities(row.descripcion).replace(/\s+/g, ' ').trim();
  if (desc) parts.push(desc.slice(0, 400));
  return parts.join('. ');
}

function hashText(text, model) {
  return crypto.createHash('sha1').update(`${model}\n${text}`).digest('hex');
}

const toVector = (values) => `[${values.join(',')}]`;

// ---------------------------------------------------------------- índice

// Recalcula solo los productos nuevos o que cambiaron (por hash) y borra los que ya no
// existen. Lo corre el sync nocturno después de productos y variantes.
async function syncSearchIndex() {
  const model = getConfig().llm.modelEmbeddings;
  const pg = stores.getPg();
  const { rows } = await pg.query(
    'SELECT id, producto, categorias, descripcion, variantes FROM gmpromociones_lista_precios',
  );
  if (!rows.length) throw new Error('El catálogo está vacío; corré primero el sync de productos');

  const { rows: existing } = await pg.query('SELECT product_id, hash FROM productos_busqueda');
  const known = new Map(existing.map((r) => [String(r.product_id), r.hash]));

  const pending = [];
  for (const row of rows) {
    const texto = buildSearchText(row);
    const hash = hashText(texto, model);
    if (known.get(String(row.id)) !== hash) {
      pending.push({ id: row.id, texto, hash, nombre: normalizeText(`${row.producto} ${(row.categorias || []).join(' ')}`) });
    }
  }

  for (let i = 0; i < pending.length; i += 100) {
    const batch = pending.slice(i, i + 100);
    const vectors = await llm.embed(batch.map((p) => p.texto));
    for (let j = 0; j < batch.length; j += 1) {
      const p = batch[j];
      await pg.query(
        `INSERT INTO productos_busqueda (product_id, nombre_norm, texto, hash, modelo, embedding, actualizado_en)
         VALUES ($1, $2, $3, $4, $5, $6::vector, CURRENT_TIMESTAMP)
         ON CONFLICT (product_id) DO UPDATE SET nombre_norm = EXCLUDED.nombre_norm, texto = EXCLUDED.texto,
           hash = EXCLUDED.hash, modelo = EXCLUDED.modelo, embedding = EXCLUDED.embedding, actualizado_en = CURRENT_TIMESTAMP`,
        [p.id, p.nombre, p.texto, p.hash, model, toVector(vectors[j])],
      );
    }
  }

  const { rowCount: removed } = await pg.query(
    'DELETE FROM productos_busqueda WHERE NOT (product_id = ANY($1::bigint[]))',
    [rows.map((r) => r.id)],
  );
  return { productos: rows.length, recalculados: pending.length, borrados: removed };
}

async function indexStatus() {
  const { rows } = await stores.getPg().query(
    'SELECT count(*)::int AS productos, max(actualizado_en) AS actualizado FROM productos_busqueda',
  );
  return rows[0];
}

// ---------------------------------------------------------------- búsqueda

// Combina rankings: cada aparición suma 1 / (k + posición).
function fuseRankings(...rankings) {
  const scores = new Map();
  for (const ranking of rankings) {
    ranking.forEach((id, index) => {
      const key = String(id);
      scores.set(key, (scores.get(key) || 0) + 1 / (RRF_K + index + 1));
    });
  }
  return [...scores.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

// Resultado compacto para el asesor: lo justo para elegir y después consultar stock/precio por ID.
function formatSearchProduct(row) {
  const tipo = String(row.tipo_producto || '').toLowerCase();
  const result = {
    id: row.id,
    producto: decodeEntities(row.producto),
    categorias: (row.categorias || []).map(decodeEntities),
    link: row.link_pagina,
  };
  if (tipo === 'variable' && Array.isArray(row.lista_variantes)) {
    const withStock = row.lista_variantes.filter(catalog.hasStock);
    result.disponible = withStock.length ? 'Sí' : 'No';
    if (withStock.length) {
      result.variantes_con_stock = withStock.slice(0, MAX_VARIANTS).map((v) => ({ id: v.id, nombre: v.nombre }));
      if (withStock.length > MAX_VARIANTS) result.mas_variantes = withStock.length - MAX_VARIANTS;
    }
  } else {
    result.disponible = catalog.hasStock(row) ? 'Sí' : 'No';
  }
  return result;
}

async function searchProducts({ consulta, incluir_sin_stock: includeOutOfStock = false, cantidad_resultados: limit } = {}) {
  const query = String(consulta || '').trim();
  if (!query) return { encontrado: false, mensaje: 'Indicá qué producto buscar en "consulta".' };
  const max = Math.min(Math.max(parseInt(limit, 10) || 12, 1), MAX_RESULTS);
  const pg = stores.getPg();

  const [vector] = await llm.embed([query]);
  const norm = normalizeText(query);
  const [semantic, text] = await Promise.all([
    pg.query(
      'SELECT product_id FROM productos_busqueda ORDER BY embedding <=> $1::vector LIMIT $2',
      [toVector(vector), CANDIDATES],
    ),
    pg.query(
      `SELECT product_id FROM productos_busqueda
        WHERE $1 <% nombre_norm OR nombre_norm LIKE '%' || $1 || '%'
        ORDER BY word_similarity($1, nombre_norm) DESC LIMIT $2`,
      [norm, CANDIDATES],
    ),
  ]);

  const ranked = fuseRankings(semantic.rows.map((r) => r.product_id), text.rows.map((r) => r.product_id));
  if (!ranked.length) return { encontrado: false, mensaje: 'No hay productos parecidos a esa búsqueda en el catálogo.' };

  const { rows } = await pg.query(`${catalog.LISTA_SQL} WHERE p.id = ANY($1::bigint[])`, [ranked]);
  const byId = new Map(rows.map((r) => [String(r.id), r]));
  let products = ranked.map((id) => byId.get(id)).filter(Boolean).map(formatSearchProduct);
  const total = products.length;
  if (!includeOutOfStock) products = products.filter((p) => p.disponible === 'Sí');
  products = products.slice(0, max);

  if (!products.length) {
    return {
      encontrado: false,
      mensaje: 'Hay productos parecidos pero ninguno con stock. Repetí la búsqueda con incluir_sin_stock=true para verlos.',
      coincidencias_sin_stock: total,
    };
  }
  return {
    encontrado: true,
    nota: 'Ordenados del más al menos parecido a la búsqueda. Puede haber resultados que no correspondan: elegí solo los que tengan sentido.',
    productos: products,
  };
}

// Índice de categorías para el prompt: qué familias de productos existen y cuántos hay con stock.
async function categoryIndex() {
  const rows = await catalog.fetchListaRows();
  const counts = new Map();
  for (const row of rows) {
    if (!formatSearchProduct(row).disponible.startsWith('S')) continue;
    for (const cat of row.categorias || []) {
      const name = decodeEntities(cat).trim();
      if (name) counts.set(name, (counts.get(name) || 0) + 1);
    }
  }
  if (!counts.size) return 'Sin categorías cargadas.';
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'es'))
    .map(([name, n]) => `${name} (${n})`)
    .join(' · ');
}

module.exports = {
  buildSearchText,
  hashText,
  normalizeText,
  decodeEntities,
  fuseRankings,
  formatSearchProduct,
  syncSearchIndex,
  indexStatus,
  searchProducts,
  categoryIndex,
};
