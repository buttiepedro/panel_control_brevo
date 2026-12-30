// Ejecución manual: npm run sync -- productos|variantes|precios|buscador|all
// Toma MONGODB_URI del entorno solo para leer la configuración guardada en el panel.
require('dotenv').config();
const mongoose = require('mongoose');
const { runJob } = require('./index');
const { closeStores } = require('../bot/clients/stores');
const settings = require('../bot/settings');
const { ensureSchema } = require('../bot/schema');

async function main() {
  await mongoose.connect(process.env.MONGODB_URI);
  await settings.load();
  await ensureSchema();
  const arg = process.argv[2] || 'all';
  const jobs = arg === 'all' ? ['productos', 'variantes', 'precios', 'buscador'] : [arg];
  for (const job of jobs) await runJob(job);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeStores();
    await mongoose.disconnect();
  });
