// Resumen del replay del buscador: veredictos del juez, precios encontrados y tokens.
//   node scripts/replay-resumen.js <salida.jsonl> [botruns.jsonl]
// Con botruns.jsonl compara además los tokens contra el modo lista (cuando el registro
// original los tenga; si no, usa los ~186.000 tokens por llamada medidos en diciembre).
const fs = require('fs');

const LISTA_TOKENS_POR_LLAMADA = 186000;

const [file] = process.argv.slice(2);
const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const ok = rows.filter((r) => !r.error && r.juez);
const pct = (n, d) => (d ? `${((100 * n) / d).toFixed(0)}%` : '-');

function block(label, list) {
  const n = list.length;
  const count = (fn) => list.filter(fn).length;
  const calls = list.reduce((a, r) => a + ((r.usage && r.usage.calls) || 0), 0);
  const input = list.reduce((a, r) => a + ((r.usage && r.usage.input) || 0), 0);
  const cached = list.reduce((a, r) => a + ((r.usage && r.usage.cached) || 0), 0);
  console.log(`\n== ${label} (${n})`);
  console.log(`juez: buscador mejor ${pct(count((r) => r.juez.mejor === 'buscador'), n)} · empate ${pct(count((r) => r.juez.mejor === 'empate'), n)} · original mejor ${pct(count((r) => r.juez.mejor === 'original'), n)}`);
  console.log(`errores graves: original ${count((r) => r.juez.grave_original)} · buscador ${count((r) => r.juez.grave_buscador)}`);
  const pricedNew = count((r) => r.consulto_precio_buscador);
  console.log(`precio: fallaba en el original ${count((r) => r.precio_fallido_original)} · falla con buscador ${count((r) => r.precio_fallido_buscador)} (de ${pricedNew} que consultaron precio)`);
  if (n) {
    console.log(`tokens por respuesta (buscador): ${Math.round(input / n)} de entrada (${pct(cached, input)} cacheados), ${(calls / n).toFixed(1)} llamadas`);
    console.log(`tokens por respuesta (lista, estimado): ${Math.round((LISTA_TOKENS_POR_LLAMADA * calls) / n)} → ${pct(input, LISTA_TOKENS_POR_LLAMADA * calls)} del modo lista`);
  }
}

console.log(`filas ${rows.length} · con error ${rows.length - ok.length}`);
block('Todas', ok);
block('Precio fallido en el original', ok.filter((r) => r.grupo === 'precio_fallido'));
block('Al azar', ok.filter((r) => r.grupo === 'azar'));

const worse = ok.filter((r) => r.juez.mejor === 'original' || r.juez.grave_buscador);
console.log(`\n== Casos donde el buscador quedó peor o con error grave (${worse.length}), primeros 25`);
for (const r of worse.slice(0, 25)) {
  console.log(`\n- [${r.grupo}] CLIENTE: ${r.input.replace(/\s+/g, ' ').slice(0, 160)}`);
  console.log(`  ORIGINAL: ${String(r.original).replace(/\s+/g, ' ').slice(0, 220)}`);
  console.log(`  BUSCADOR: ${String(r.buscador).replace(/\s+/g, ' ').slice(0, 220)}`);
  console.log(`  JUEZ: ${r.juez.motivo}`);
}
