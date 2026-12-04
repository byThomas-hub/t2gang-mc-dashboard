import { existsSync } from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import multipart from '@fastify/multipart';
import { readSecretFile, type Config } from './config.js';
import type { Db } from './db.js';
import { registerGuard } from './auth/guard.js';
import { purgeExpiredSessions } from './auth/sessions.js';
import type { DockerClient } from './lib/docker.js';
import { RconClient } from './lib/rcon.js';
import { ServerManager, type RconFactory } from './lib/servers.js';
import { FileService } from './lib/files.js';
import { SettingsService } from './lib/settings.js';
import { registerFileRoutes } from './routes/files.js';
import { registerSettingsRoutes } from './routes/settings.js';
import { PlayerService } from './lib/players.js';
import { LogFileService } from './lib/log-files.js';
import { registerPlayerRoutes } from './routes/players.js';
import { registerPasskeyRoutes } from './routes/passkeys.js';
import { BackupService } from './lib/backups.js';
import { createResticRunner, type ResticRunner } from './lib/restic.js';
import { Scheduler } from './lib/scheduler.js';
import { registerBackupRoutes } from './routes/backups.js';
import { createAgentClient, type AgentClient } from './lib/agent.js';
import { ServerConfigService } from './lib/server-config.js';
import { registerConfigRoutes, registerServerAdminRoutes } from './routes/config.js';
import { ServerAdminService } from './lib/server-admin.js';
import { MarketplaceService } from './lib/marketplace.js';
import { defaultMarketNet, type MarketNet } from './lib/market-sources.js';
import { curseforgeKey } from './lib/versions.js';
import { registerMarketplaceRoutes } from './routes/marketplace.js';
import { MonitoringService } from './lib/monitoring.js';
import { Notifier, type WebhookPoster } from './lib/notify.js';
import { registerMonitoringRoutes } from './routes/monitoring.js';
import { registerUserRoutes } from './routes/users.js';
import { LivemapService } from './lib/livemap.js';
import { registerLivemapRoutes } from './routes/livemap.js';
import { dirname } from 'node:path';
import { registerAuthRoutes } from './routes/auth.js';
import { registerServerRoutes } from './routes/servers.js';

export interface AppDeps {
  config: Config;
  db: Db;
  docker: DockerClient;
  /** Remplaçable dans les tests ; par défaut, vrai client RCON (mot de passe lu à chaque connexion). */
  rconFactory?: RconFactory;
  /** Remplaçable dans les tests ; par défaut restic si RESTIC_REPOSITORY est configuré. */
  restic?: ResticRunner | null;
  /** false dans les tests : pas de tâches qui tournent toutes seules. */
  startScheduler?: boolean;
  /** Remplaçable dans les tests ; par défaut l'agent configuré par AGENT_URL. */
  agent?: AgentClient | null;
  /** Remplaçable dans les tests : accès Modrinth / CurseForge. */
  marketNet?: MarketNet;
  /** Remplaçable dans les tests : envoi vers Discord. */
  webhookPoster?: WebhookPoster;
}

export async function buildApp({ config, db, docker, rconFactory, restic, startScheduler = true, agent, marketNet, webhookPoster }: AppDeps): Promise<FastifyInstance> {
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
  // Les limites précises sont fixées par route (taille par fichier, nombre de fichiers).
  await app.register(multipart, { limits: { fileSize: config.uploadMaxBytes, files: 50, fields: 10, parts: 60 } });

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
  registerPasskeyRoutes(app, db, config);
  registerUserRoutes(app, db);
  registerServerRoutes(app, db, docker, servers);

  const files = new FileService(config.serversDir);
  registerFileRoutes(app, db, files, config.uploadMaxBytes);
  registerSettingsRoutes(app, new SettingsService(db, files, docker, config.serversDir, config.publicOrigin), 250 * 1024 * 1024);
  registerPlayerRoutes(app, db, new PlayerService(db, files, servers), new LogFileService(db, files));

  const runner = restic !== undefined ? restic : config.restic ? createResticRunner(config.restic) : null;
  const backups = new BackupService(db, runner, files, servers, config.serversDir, config.externalRepository, app.log);
  const scheduler = new Scheduler(db, docker, servers, backups, app.log);
  registerBackupRoutes(app, backups, scheduler);

  const agentClient = agent !== undefined ? agent : config.agent ? createAgentClient(config.agent.url, readSecretFile(config.agent.tokenFile)) : null;
  const serverConfig = new ServerConfigService(db, agentClient, backups);
  registerConfigRoutes(app, serverConfig, config.curseforgeKeyFile);
  registerServerAdminRoutes(app, new ServerAdminService(db, agentClient, backups, config.serversDir));
  registerMarketplaceRoutes(
    app,
    new MarketplaceService(db, files, servers, backups, agentClient ? serverConfig : null, config.serversDir, marketNet ?? defaultMarketNet, () => curseforgeKey(config.curseforgeKeyFile)),
  );
  const notifier = new Notifier(db, app.log, webhookPoster);
  const disks = [
    { label: 'Serveurs', path: config.serversDir },
    ...(config.restic && config.restic.repository.startsWith('/') ? [{ label: 'Sauvegardes', path: dirname(config.restic.repository) }] : []),
    { label: 'Dashboard', path: config.dataDir === ':memory:' ? config.serversDir : config.dataDir },
  ];
  const monitoring = new MonitoringService(db, docker, servers, notifier, files, app.log, disks);
  serverConfig.onApplying = (id) => monitoring.expectDowntime(id, 10 * 60_000);
  registerMonitoringRoutes(app, monitoring, notifier);
  registerLivemapRoutes(app, new LivemapService(db, files, docker));
  app.addHook('onClose', async () => (monitoring.stop(), notifier.close()));
  if (startScheduler && config.env !== 'test') {
    app.addHook('onReady', async () => {
      void scheduler.start();
      monitoring.start();
    });
  }
  app.addHook('onClose', async () => scheduler.stop());

  app.get('/api/health', { config: { access: { kind: 'public' } } }, async () => ({ ok: true }));

  // En production, l'API sert aussi l'interface compilée (une seule origine = cookies simples).
  if (config.webDist && existsSync(config.webDist)) {
    await app.register(fastifyStatic, { root: config.webDist });
    app.setNotFoundHandler((req, reply) => {
      // Seules les navigations (pages de l'appli) reçoivent index.html ; un fichier
      // manquant (/assets/…, /icon.svg) reste une vraie 404.
      // (on ne regarde que le chemin : « /fichiers?fichier=ops.json » est bien une page)
      const pathname = req.url.split('?')[0] ?? '';
      const isNavigation = req.method === 'GET' && !pathname.startsWith('/api') && !/\.[a-z0-9]+$/i.test(pathname);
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
