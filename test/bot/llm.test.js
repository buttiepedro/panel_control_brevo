const { test } = require('node:test');
const assert = require('node:assert/strict');
const { toResponsesInput, fromResponsesOutput } = require('../../bot/clients/llm');

test('convierte la conversación a la Responses API', () => {
  const raw = [{ type: 'reasoning', id: 'r1', encrypted_content: 'x' }, { type: 'function_call', call_id: 'c1', name: 'consultar_stock', arguments: '{}' }];
  const { instructions, input } = toResponsesInput([
    { role: 'system', content: 'SYS' },
    { role: 'user', content: 'hola' },
    { role: 'assistant', content: 'buenas' },
    { role: 'user', content: 'stock?' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', function: { name: 'consultar_stock', arguments: '{}' } }], rawItems: raw },
    { role: 'tool', tool_call_id: 'c1', content: '{"ok":1}' },
  ]);
  assert.equal(instructions, 'SYS');
  assert.deepEqual(input.slice(0, 3), [
    { role: 'user', content: 'hola' }, { role: 'assistant', content: 'buenas' }, { role: 'user', content: 'stock?' },
  ]);
  assert.deepEqual(input.slice(3, 5), raw, 'reenvía razonamiento y llamada tal cual');
  assert.deepEqual(input[5], { type: 'function_call_output', call_id: 'c1', output: '{"ok":1}' });
});

test('sin items crudos reconstruye la llamada a herramienta', () => {
  const { input } = toResponsesInput([
    { role: 'assistant', content: null, tool_calls: [{ id: 'c9', function: { name: 'x', arguments: '{"a":1}' } }] },
  ]);
  assert.deepEqual(input, [{ type: 'function_call', call_id: 'c9', name: 'x', arguments: '{"a":1}' }]);
});

test('interpreta texto y llamadas a herramientas de la salida', () => {
  const out = [
    { type: 'reasoning', id: 'r' },
    { type: 'function_call', call_id: 'c1', name: 'consultar_precios', arguments: '{"cantidad":"50"}' },
    { type: 'message', content: [{ type: 'output_text', text: 'Hola ' }, { type: 'output_text', text: 'mundo' }] },
  ];
  const r = fromResponsesOutput(out);
  assert.equal(r.content, 'Hola mundo');
  assert.deepEqual(r.tool_calls, [{ id: 'c1', type: 'function', function: { name: 'consultar_precios', arguments: '{"cantidad":"50"}' } }]);
  assert.equal(r.rawItems, out);
});
