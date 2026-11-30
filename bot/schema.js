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
  return true;
}

module.exports = { ensureSchema, SCHEMA_SQL, memorySql };
