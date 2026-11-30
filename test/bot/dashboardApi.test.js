const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const settings = require('../../bot/settings');
const dashboardApi = require('../../bot/clients/dashboardApi');

const realFetch = global.fetch;
afterEach(() => {
  global.fetch = realFetch;
  settings.setForTests({});
  dashboardApi.resetTokenCache();
});

function fakeApi(routes) {
  const calls = [];
  global.fetch = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ path, headers: init.headers });
    const body = routes[path];
    return new Response(JSON.stringify(body), { status: body === undefined ? 404 : 200, headers: { 'content-type': 'application/json' } });
  };
  return calls;
}

test('manda x-api-key en el login y en cada llamada, y filtra FAQs inactivas en orden', async () => {
  settings.setForTests({ dashboardApiUrl: 'https://dash.test', dashboardApiPassword: 'pw', dashboardApiKey: 'k123' });
  const calls = fakeApi({
    '/auth/login': { token: 'T' },
    '/faqs/': [
      { question: 'b', answer: '2', order: 2, active: true },
      { question: 'oculta', answer: 'x', order: 0, active: false },
      { question: 'a', answer: '1', order: 1 },
    ],
    '/business/': { name: 'GM' },
  });
  const faqs = await dashboardApi.getFaqs();
  assert.deepEqual(faqs.map((f) => f.question), ['a', 'b']);
  assert.equal((await dashboardApi.getBusiness()).name, 'GM');
  for (const c of calls) assert.equal(c.headers['x-api-key'], 'k123', c.path);
  assert.equal(calls.find((c) => c.path === '/faqs/').headers.Authorization, 'Bearer T');
  assert.equal(calls.filter((c) => c.path === '/auth/login').length, 1, 'reutiliza el token');
});

test('sin API key falla con un mensaje claro', async () => {
  settings.setForTests({ dashboardApiUrl: 'https://dash.test' });
  fakeApi({});
  await assert.rejects(dashboardApi.getFaqs(), /API key de dashboard-api/);
});
