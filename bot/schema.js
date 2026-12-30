// Tablas del bot en Postgres. Se crean al arrancar si no existen (idempotente).
// Mismo esquema que usaba n8n, así se puede migrar o importar datos sin cambios.
const { getConfig } = require('./config');
const { getPg } = require('./clients/stores');

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS gmpromociones_lista_precios (
  id bigint PRIMARY KEY,
  producto text NOT NULL,
  precio numeric NOT NULL DEFAULT 0,
  descripcion text,
  link_pagina text,
  stock_disponible integer,
  tipo_producto text,
  variantes jsonb
);
CREATE INDEX IF NOT EXISTS gmpromociones_lista_precios_link_idx ON gmpromociones_lista_precios (link_pagina);
ALTER TABLE gmpromociones_lista_precios ADD COLUMN IF NOT EXISTS categorias text[];

CREATE TABLE IF NOT EXISTS productos_NewTable (
  id serial PRIMARY KEY,
  sku text UNIQUE,
  product_id bigint,
  variation_id bigint,
  nombre_producto text,
  precio_base numeric,
  actualizado_en timestamp DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS productos_newtable_product_idx ON productos_NewTable (product_id, variation_id);

CREATE TABLE IF NOT EXISTS tiers_NewTable (
  id serial PRIMARY KEY,
  producto_id integer REFERENCES productos_NewTable(id) ON DELETE CASCADE,
  etiqueta text,
  cantidad_desde integer,
  cantidad_hasta integer,
  precio_unitario numeric
);
CREATE INDEX IF NOT EXISTS tiers_newtable_producto_idx ON tiers_NewTable (producto_id);
`;

// Índice del buscador de productos con IA (bot/search.js): un vector de significado por
// producto (pgvector) y el nombre normalizado para la búsqueda por texto (pg_trgm).
const SEARCH_SQL = `
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE TABLE IF NOT EXISTS productos_busqueda (
  product_id bigint PRIMARY KEY,
  nombre_norm text NOT NULL,
  texto text NOT NULL,
  hash text NOT NULL,
  modelo text NOT NULL,
  embedding vector(1536) NOT NULL,
  actualizado_en timestamp DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS productos_busqueda_embedding_idx ON productos_busqueda USING hnsw (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS productos_busqueda_nombre_idx ON productos_busqueda USING gin (nombre_norm gin_trgm_ops);
`;

function memorySql(table) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table)) throw new Error(`Nombre de tabla inválido: ${table}`);
  return `
CREATE TABLE IF NOT EXISTS ${table} (
  id serial PRIMARY KEY,
  session_id varchar(255) NOT NULL,
  message jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS ${table}_session_idx ON ${table} (session_id, id);`;
}

// Devuelve false si no hay Postgres configurado.
async function ensureSchema() {
  const cfg = getConfig();
  if (!cfg.postgresUrl) return false;
  await getPg().query(SCHEMA_SQL + memorySql(cfg.memoryTables.comercial));
  // Si el Postgres no tiene pgvector, el bot sigue andando con la lista completa.
  try {
    await getPg().query(SEARCH_SQL);
  } catch (err) {
    console.error('[bot] no se pudo crear el índice del buscador (¿falta pgvector?):', err.message);
  }
  return true;
}

module.exports = { ensureSchema, SCHEMA_SQL, SEARCH_SQL, memorySql };
