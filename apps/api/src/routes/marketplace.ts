import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CONTENT_KINDS } from '@mcd/shared';
import { MarketError, UpstreamError, type MarketplaceService } from '../lib/marketplace.js';
import { PathError } from '../lib/safe-path.js';
import { ServerError, type Actor } from '../lib/servers.js';
import { ConfigError } from '../lib/server-config.js';

const access = { kind: 'permission', permission: 'marketplace.manage' } as const;
const SID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/;
const actorOf = (req: FastifyRequest): Actor => ({ userId: req.user!.id, username: req.user!.username, ip: req.ip });

const Kind = z.enum(CONTENT_KINDS);
const Platform = z.enum(['modrinth', 'curseforge']);
// Identifiants Modrinth (base62) ou CurseForge (numériques)
const ProjectId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const FileName = z.string().min(1).max(200);

function sid(req: FastifyRequest) {
  const id = (req.params as { id: string }).id;
  if (!SID.test(id)) throw new MarketError('Serveur invalide.');
  return id;
}

async function handle<T>(reply: FastifyReply, fn: () => Promise<T>) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof MarketError || err instanceof ConfigError) return reply.code(err.status).send({ error: 'marketplace', message: err.message });
    if (err instanceof ServerError || err instanceof PathError) return reply.code(err.status).send({ error: 'marketplace', message: err.message });
    if (err instanceof z.ZodError) return reply.code(400).send({ error: 'bad_request', message: 'Requête invalide.' });
    if (err instanceof UpstreamError) return reply.code(err.status).send({ error: 'upstream', message: err.message });
    return reply.code(502).send({ error: 'upstream', message: `Service externe indisponible : ${(err as Error).message}` });
  }
}

export function registerMarketplaceRoutes(app: FastifyInstance, market: MarketplaceService) {
  const write = { access, rateLimit: { max: 20, timeWindow: '1 minute' } };

  app.get('/api/servers/:id/market/installed', { config: { access } }, (req, reply) =>
    handle(reply, async () => {
      const q = z.object({ check: z.enum(['0', '1']).default('0') }).parse(req.query);
      return market.installed(sid(req), { checkUpdates: q.check === '1' });
    }),
  );

  app.get('/api/servers/:id/market/search', { config: { access } }, (req, reply) =>
    handle(reply, async () => {
      const q = z
        .object({
          kind: Kind,
          platform: Platform.default('modrinth'),
          q: z.string().max(100).default(''),
          sort: z.enum(['relevance', 'downloads', 'updated', 'newest']).default('relevance'),
          offset: z.coerce.number().int().min(0).max(2000).default(0),
          any: z.enum(['0', '1']).default('0'),
        })
        .parse(req.query);
      return market.search(sid(req), { kind: q.kind, platform: q.platform, q: q.q, sort: q.sort, offset: q.offset, anyVersion: q.any === '1' });
    }),
  );

  app.get('/api/servers/:id/market/versions', { config: { access } }, (req, reply) =>
    handle(reply, async () => {
      const q = z.object({ kind: Kind, platform: Platform, project: ProjectId, any: z.enum(['0', '1']).default('0') }).parse(req.query);
      return { versions: await market.versions(sid(req), q.kind, q.platform, q.project, q.any === '1') };
    }),
  );

  const Install = z.object({ kind: Kind, platform: Platform, projectId: ProjectId, versionId: ProjectId.nullable().optional() });

  app.post('/api/servers/:id/market/plan', { config: { access } }, (req, reply) =>
    handle(reply, async () => {
      const { _versions, _projects, ...plan } = await market.plan(sid(req), Install.parse(req.body));
      return plan;
    }),
  );

  app.post('/api/servers/:id/market/install', { config: write }, (req, reply) => handle(reply, () => market.install(sid(req), Install.parse(req.body), actorOf(req))));

  const OnFile = z.object({ kind: Kind, fileName: FileName });
  app.post('/api/servers/:id/market/update', { config: write }, (req, reply) =>
    handle(reply, async () => {
      const b = OnFile.extend({ versionId: ProjectId.nullable().optional() }).parse(req.body);
      return market.update(sid(req), b.kind, b.fileName, b.versionId ?? null, actorOf(req));
    }),
  );
  app.post('/api/servers/:id/market/remove', { config: write }, (req, reply) =>
    handle(reply, async () => {
      const b = OnFile.parse(req.body);
      return market.remove(sid(req), b.kind, b.fileName, actorOf(req));
    }),
  );
  app.post('/api/servers/:id/market/toggle', { config: write }, (req, reply) =>
    handle(reply, async () => {
      const b = OnFile.parse(req.body);
      return market.toggle(sid(req), b.kind, b.fileName, actorOf(req));
    }),
  );

  app.get('/api/servers/:id/market/history', { config: { access } }, (req, reply) => handle(reply, async () => ({ entries: await market.history(sid(req)) })));

  app.post('/api/servers/:id/market/history/:hid/rollback', { config: write }, (req, reply) =>
    handle(reply, async () => {
      const hid = Number((req.params as { hid: string }).hid);
      if (!Number.isInteger(hid) || hid <= 0) throw new MarketError('Entrée invalide.');
      return market.rollback(sid(req), hid, actorOf(req));
    }),
  );
}
