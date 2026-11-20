import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createDockerClient } from './lib/docker.js';

const config = loadConfig();
const db = openDb(config.dataDir);
const docker = createDockerClient(config.dockerHost);
const app = await buildApp({ config, db, docker });

const userCount = (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
if (userCount === 0) {
  app.log.warn(
    "Aucun compte. Crée l'administrateur : docker compose exec -it dashboard node apps/api/dist/cli.js create-user <nom> admin",
  );
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    await app.close();
    db.close();
    process.exit(0);
  });
}

await app.listen({ port: config.port, host: config.host });
