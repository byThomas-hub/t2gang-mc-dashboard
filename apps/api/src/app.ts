import { existsSync } from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import { readSecretFile, type Config } from './config.js';
import type { Db } from './db.js';
import { registerGuard } from './auth/guard.js';
import { purgeExpiredSessions } from './auth/sessions.js';
import type { DockerClient } from './lib/docker.js';
import { RconClient } from './lib/rcon.js';
import { ServerManager, type RconFactory } from './lib/servers.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerServerRoutes } from './routes/servers.js';

export interface AppDeps {
  config: Config;
  db: Db;
  docker: DockerClient;
  /** Remplaçable dans les tests ; par défaut, vrai client RCON (mot de passe lu à chaque connexion). */
  rconFactory?: RconFactory;
}

export async function buildApp({ config, db, docker, rconFactory }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    // Seul le reverse proxy déclaré peut fournir l'IP du client (X-Forwarded-For).
    trustProxy: config.trustProxy === false ? false : config.trustProxy,
    bodyLimit: 1024 * 1024,
    logger:
      config.env === 'test'
        ? false
        : {
            level: config.logLevel,
            // Aucun secret dans les logs, même si un jour on journalise les en-têtes ou le corps.
            redact: {
              paths: [
                'req.headers.cookie',
                'req.headers.authorization',
                'req.headers["x-csrf-token"]',
                'res.headers["set-cookie"]',
                '*.password',
                '*.code',
                '*.secret',
                '*.token',
              ],
              censor: '[masqué]',
            },
          },
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'https:'],
        connectSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: config.cookieSecure ? [] : null,
      },
    },
    hsts: false, // géré par Caddy
  });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  await app.register(websocket, { options: { maxPayload: 4096 } });

  const servers = new ServerManager(
    db,
    docker,
    rconFactory ?? ((host, port) => new RconClient(host, port, () => readSecretFile(config.rconPasswordFile))),
    { publicHost: config.publicGameHost },
    app.log,
  );
  app.addHook('onClose', async () => servers.close());

  registerGuard(app, db, config);
  registerAuthRoutes(app, db, config);
  registerServerRoutes(app, db, docker, servers);

  app.get('/api/health', { config: { access: { kind: 'public' } } }, async () => ({ ok: true }));

  // En production, l'API sert aussi l'interface compilée (une seule origine = cookies simples).
  if (config.webDist && existsSync(config.webDist)) {
    await app.register(fastifyStatic, { root: config.webDist });
    app.setNotFoundHandler((req, reply) => {
      // Seules les navigations (pages de l'appli) reçoivent index.html ; un fichier
      // manquant (/assets/…, /icon.svg) reste une vraie 404.
      const isNavigation = req.method === 'GET' && !req.url.startsWith('/api') && !/\.[a-z0-9]+(\?|$)/i.test(req.url);
      if (isNavigation) return reply.sendFile('index.html');
      return reply.code(404).send({ error: 'not_found', message: 'Ressource introuvable.' });
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'not_found', message: 'Ressource introuvable.' }));
  }

  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    const status = err.statusCode ?? 500;
    if (status >= 500) req.log.error({ err }, 'Erreur interne');
    if (status === 429) {
      return reply.code(429).send({ error: 'rate_limited', message: 'Trop de tentatives, réessaie dans une minute.' });
    }
    return reply.code(status).send({
      error: status >= 500 ? 'internal' : 'bad_request',
      message: status >= 500 ? 'Erreur interne du dashboard.' : err.message,
    });
  });

  const purge = setInterval(() => purgeExpiredSessions(db), 15 * 60_000);
  purge.unref();
  app.addHook('onClose', async () => clearInterval(purge));

  return app;
}
