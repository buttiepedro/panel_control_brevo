const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const search = require('../../bot/search');
const stores = require('../../bot/clients/stores');
const llm = require('../../bot/clients/llm');
const settings = require('../../bot/settings');

const originals = [];
function stub(obj, key, fn) {
  originals.push([obj, key, obj[key]]);
  obj[key] = fn;
}

beforeEach(() => settings.setForTests({ modelEmbeddings: 'text-embedding-3-small' }));
afterEach(() => {
  while (originals.length) {
    const [obj, key, value] = originals.pop();
    obj[key] = value;
  }
});

test('buildSearchText junta nombre, categorías, variantes y descripción', () => {
  const text = search.buildSearchText({
    producto: 'Bolígrafo Metal &amp; Touch',
    categorias: ['Lapiceras', 'Escritura'],
    variantes: { lista: [{ nombre: 'Azul' }, { nombre: 'Rojo' }, { nombre: 'Azul' }] },
    descripcion: '  Lapicera   metálica con puntero ',
  });
  assert.equal(text, 'Bolígrafo Metal & Touch. Categoría: Lapiceras, Escritura. Variantes: Azul, Rojo. Lapicera metálica con puntero');
});

test('hashText cambia con el texto y con el modelo', () => {
  const a = search.hashText('mate', 'm1');
  assert.equal(a, search.hashText('mate', 'm1'));
  assert.notEqual(a, search.hashText('mate ', 'm1'));
  assert.notEqual(a, search.hashText('mate', 'm2'));
});

test('normalizeText saca acentos, entidades y espacios', () => {
  assert.equal(search.normalizeText('  Bolígrafo&nbsp;ÉCO  '), 'boligrafo eco');
});

test('fuseRankings premia lo que aparece en ambos rankings', () => {
  const ranked = search.fuseRankings([1, 2, 3], [3, 4]);
  assert.deepEqual(ranked.slice(0, 1), ['3']);
  assert.deepEqual(new Set(ranked), new Set(['1', '2', '3', '4']));
});

test('formatSearchProduct informa disponibilidad y solo variantes con stock', () => {
  const variable = search.formatSearchProduct({
    id: 10,
    producto: 'Mate Tronador',
    categorias: ['Mates'],
    link_pagina: 'https://x/mate',
    tipo_producto: 'variable',
    lista_variantes: [
      { id: 11, nombre: 'Negro', stock_disponible: 'SI' },
      { id: 12, nombre: 'Rojo', stock_disponible: 'NO' },
    ],
  });
  assert.equal(variable.disponible, 'Sí');
  assert.deepEqual(variable.variantes_con_stock, [{ id: 11, nombre: 'Negro' }]);

  const simple = search.formatSearchProduct({ id: 20, producto: 'Llavero', tipo_producto: 'simple', stock_disponible: 'NO' });
  assert.equal(simple.disponible, 'No');
  assert.equal(simple.variantes_con_stock, undefined);
});

function fakePg(handlers) {
  return {
    async query(sql, params) {
      for (const [match, fn] of handlers) if (sql.includes(match)) return fn(params);
      throw new Error(`SQL inesperado: ${sql.slice(0, 60)}`);
    },
  };
}

test('searchProducts combina significado y texto, filtra sin stock y respeta el orden', async () => {
  const calls = {};
  stub(llm, 'embed', async (texts) => { calls.embed = texts; return [[0.1, 0.2]]; });
  stub(stores, 'getPg', () => fakePg([
    ['embedding <=>', (params) => { calls.vector = params[0]; return { rows: [{ product_id: 1 }, { product_id: 2 }, { product_id: 3 }] }; }],
    ['word_similarity', (params) => { calls.text = params[0]; return { rows: [{ product_id: 3 }] }; }],
    ['WHERE p.id = ANY', () => ({
      rows: [
        { id: 1, producto: 'Lapicera Eco', tipo_producto: 'simple', stock_disponible: '50', link_pagina: 'l1' },
        { id: 2, producto: 'Lapicera Agotada', tipo_producto: 'simple', stock_disponible: 'NO', link_pagina: 'l2' },
        { id: 3, producto: 'Bolígrafo Metal', tipo_producto: 'simple', stock_disponible: '10', link_pagina: 'l3' },
      ],
    })],
  ]));

  const result = await search.searchProducts({ consulta: 'Biromé' });
  assert.deepEqual(calls.embed, ['Biromé']);
  assert.equal(calls.vector, '[0.1,0.2]');
  assert.equal(calls.text, 'birome');
  assert.equal(result.encontrado, true);
  assert.deepEqual(result.productos.map((p) => p.id), [3, 1]);

  const withOut = await search.searchProducts({ consulta: 'birome', incluir_sin_stock: true });
  assert.deepEqual(withOut.productos.map((p) => p.id), [3, 1, 2]);
});

test('searchProducts avisa cuando solo hay coincidencias sin stock', async () => {
  stub(llm, 'embed', async () => [[0]]);
  stub(stores, 'getPg', () => fakePg([
    ['embedding <=>', () => ({ rows: [{ product_id: 2 }] })],
    ['word_similarity', () => ({ rows: [] })],
    ['WHERE p.id = ANY', () => ({ rows: [{ id: 2, producto: 'X', tipo_producto: 'simple', stock_disponible: 'NO' }] })],
  ]));
  const result = await search.searchProducts({ consulta: 'x' });
  assert.equal(result.encontrado, false);
  assert.equal(result.coincidencias_sin_stock, 1);
});

test('searchProducts sin consulta no llama a OpenAI', async () => {
  stub(llm, 'embed', async () => { throw new Error('no debería llamarse'); });
  const result = await search.searchProducts({ consulta: '  ' });
  assert.equal(result.encontrado, false);
});

test('syncSearchIndex recalcula solo lo que cambió y borra lo que ya no existe', async () => {
  const model = 'text-embedding-3-small';
  const unchanged = { id: 1, producto: 'Mate', categorias: ['Mates'], descripcion: '', variantes: null };
  const unchangedHash = search.hashText(search.buildSearchText(unchanged), model);
  const inserted = [];
  let deleteParams;
  stub(llm, 'embed', async (texts) => texts.map(() => [1, 0]));
  stub(stores, 'getPg', () => fakePg([
    ['FROM gmpromociones_lista_precios', () => ({
      rows: [unchanged, { id: 2, producto: 'Termo', categorias: ['Termos'], descripcion: 'Acero', variantes: null }],
    })],
    ['SELECT product_id, hash', () => ({ rows: [{ product_id: '1', hash: unchangedHash }, { product_id: '9', hash: 'x' }] })],
    ['INSERT INTO productos_busqueda', (params) => { inserted.push(params); return { rowCount: 1 }; }],
    ['DELETE FROM productos_busqueda', (params) => { deleteParams = params; return { rowCount: 1 }; }],
  ]));

  const result = await search.syncSearchIndex();
  assert.deepEqual(result, { productos: 2, recalculados: 1, borrados: 1 });
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0][0], 2);
  assert.equal(inserted[0][1], 'termo termos');
  assert.equal(inserted[0][5], '[1,0]');
  assert.deepEqual(deleteParams[0], [1, 2]);
});

test('categoryIndex cuenta solo productos con stock, de mayor a menor', async () => {
  stub(stores, 'getPg', () => fakePg([
    ['FROM gmpromociones_lista_precios p', () => ({
      rows: [
        { id: 1, producto: 'A', tipo_producto: 'simple', stock_disponible: '5', categorias: ['Mates', 'Kits'] },
        { id: 2, producto: 'B', tipo_producto: 'simple', stock_disponible: '3', categorias: ['Mates'] },
        { id: 3, producto: 'C', tipo_producto: 'simple', stock_disponible: 'NO', categorias: ['Paraguas'] },
      ],
    })],
  ]));
  assert.equal(await search.categoryIndex(), 'Mates (2) · Kits (1)');
});
