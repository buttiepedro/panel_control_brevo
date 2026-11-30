const { test } = require('node:test');
const assert = require('node:assert/strict');
const catalog = require('../../bot/catalog');

const rows = [
  { producto: 'Botella Térmica Acero', id: 1, link_pagina: 'https://x/botella', tipo_producto: 'simple', stock_disponible: '25' },
  { producto: 'Lapicera Roller', id: 2, link_pagina: 'https://x/lapicera', tipo_producto: 'simple', stock_disponible: 'NO' },
  {
    producto: 'Mochila Friz', id: 3, link_pagina: 'https://x/mochila', tipo_producto: 'variable', stock_disponible: '4',
    lista_variantes: [
      { id: 31, nombre: 'Negra', stock: 4, stock_disponible: 'SI' },
      { id: 32, nombre: 'Roja', stock: 0, stock_disponible: 'NO' },
    ],
  },
  {
    producto: 'Mate Imperial', id: 4, link_pagina: 'https://x/mate', tipo_producto: 'variable', stock_disponible: '0',
    lista_variantes: [{ id: 41, nombre: 'Unico', stock: 0, stock_disponible: 'NO' }],
  },
];

test('lista_final incluye simples con stock numérico (bug de n8n) y solo variantes con stock', () => {
  const text = catalog.buildListaFinal(rows);
  assert.match(text, /Botella Térmica Acero \(ID: 1\)/);
  assert.doesNotMatch(text, /Lapicera/);
  assert.match(text, /\* Negra \(ID: 31\)/);
  assert.doesNotMatch(text, /Roja/);
  assert.doesNotMatch(text, /Mate Imperial/);
});

test('lista_final vacía devuelve aviso', () => {
  assert.equal(catalog.buildListaFinal([]), 'No hay productos con stock disponible.');
});

test('consultar_stock prioriza variante_id, luego producto_id, luego nombre sin tildes', () => {
  const byVariant = catalog.searchStock(rows, { variante_id: '32', producto_id: '1' });
  assert.equal(byVariant.resultados[0].id, 3);
  assert.deepEqual(byVariant.resultados[0].lista_variantes.map((v) => v.id), [32]);

  assert.equal(catalog.searchStock(rows, { producto_id: '2' }).resultados[0].producto, 'Lapicera Roller');

  const byName = catalog.searchStock(rows, { nombre: 'termica botella' });
  assert.equal(byName.encontrado, true);
  assert.equal(byName.resultados[0].id, 1);

  assert.equal(catalog.searchStock(rows, { nombre: 'paraguas' }).encontrado, false);
  assert.equal(catalog.searchStock(rows, {}).encontrado, false);
});

test('parámetros de precios: product_id pisa al nombre y se sanitizan números', () => {
  assert.deepEqual(catalog.normalizePriceParams({ product_id: 'ID 123', nombre_producto: 'x', cantidad: '100 unidades' }), {
    product_id: '123', nombre_producto: null, variation_id: null, cantidad: '100',
  });
  assert.equal(catalog.normalizePriceParams({ nombre_producto: 'Mate', cantidad: '' }).cantidad, null);
  assert.ok(catalog.normalizePriceParams({}).error);
});

const priceRow = (over) => ({
  sku: 'S1', product_id: 10, variation_id: null, nombre_producto: 'Vaso Guiro', nombre_variante: 'Vaso Guiro',
  cantidad_minima_requerida: 50, cantidad_desde: 50, precio_unitario: '1234.567', precio_total: null, aclaracion_precio: null,
  ...over,
});

test('precio con cantidad devuelve el total (en n8n siempre salía vacío)', () => {
  const grouped = catalog.groupPriceRows([priceRow({ cantidad_desde: 100, precio_total: '123456.7' })], '100');
  const result = catalog.formatPriceResult(grouped, '100');
  assert.equal(result.Total, '123456.7 + IVA');
  assert.equal(result['Precio Unitario'], '1234.57 + IVA');
  assert.equal(result['Cantidad solicitada'], 100);
});

test('cantidad menor al mínimo: sin total y con aclaración', () => {
  const sqlAviso = 'Aviso: El precio unitario mostrado corresponde a la compra mínima de 50 unidades.';
  const grouped = catalog.groupPriceRows([priceRow({ aclaracion_precio: sqlAviso })], '10');
  const result = catalog.formatPriceResult(grouped, '10');
  assert.equal(result.Total, null);
  assert.equal(result.aclaracion, sqlAviso);
});

test('sin cantidad con una sola escala igual devuelve la tabla (en n8n quedaba vacía)', () => {
  const grouped = catalog.groupPriceRows([priceRow({})], null);
  const result = catalog.formatPriceResult(grouped, null);
  assert.equal(result.Escalas.length, 1);
  assert.equal(result.Escalas[0].cantidad, 'Más de 50 unidades');
});

test('clasifica múltiples, demasiados y sin resultados', () => {
  const many = (n) => Array.from({ length: n }, (_, i) => priceRow({ product_id: i + 1 }));
  assert.equal(catalog.formatPriceResult(catalog.groupPriceRows(many(3), null), null).total_coincidencias, 3);
  const tooMany = catalog.formatPriceResult(catalog.groupPriceRows(many(7), null), null);
  assert.equal(tooMany['Opciones sugeridas'].length, 5);
  assert.deepEqual(catalog.formatPriceResult(catalog.groupPriceRows([], null), null), {
    Error: 'Lo siento no encontré el producto que mencionas',
  });
});

test('candidatos de link ignoran query, barra final y www', () => {
  const c = catalog.linkCandidates('https://www.gmpromociones.com.ar/producto/mochila-friz?utm=1');
  assert.ok(c.includes('https://www.gmpromociones.com.ar/producto/mochila-friz/'));
  assert.ok(c.includes('https://gmpromociones.com.ar/producto/mochila-friz/'));
  assert.deepEqual(catalog.linkCandidates(''), []);
  assert.deepEqual(catalog.formatLinkResult([]), { Respuesta: 'No encontré el producto que corresponde a ese link' });
});
