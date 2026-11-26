import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AUDIT_CATEGORIES, PLAYER_ACTIONS } from '@mcd/shared';
import type { Db } from '../db.js';
import { queryAudit } from '../lib/audit.js';
import type { LogFileService } from '../lib/log-files.js';
import type { PlayerService } from '../lib/players.js';
import { RconError } from '../lib/rcon.js';
import { PathError } from '../lib/safe-path.js';
import { ServerError, type Actor } from '../lib/servers.js';

const actorOf = (req: FastifyRequest): Actor => ({ userId: req.user!.id, username: req.user!.username, ip: req.ip });
const sid = (req: FastifyRequest) => (req.params as { id: string }).id;
const SID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/;

async function handle<T>(req: FastifyRequest, reply: FastifyReply, fn: () => Promise<T>) {
  if (!SID.test(sid(req))) return reply.code(400).send({ error: 'bad_request', message: 'Identifiant de serveur invalide.' });
  try {
    return await fn();
  } catch (err) {
    if (err instanceof PathError || err instanceof ServerError) return reply.code(err.status).send({ error: 'error', message: err.message });
    if (err instanceof RconError) return reply.code(400).send({ error: 'rcon', message: err.message });
    if (err instanceof z.ZodError) return reply.code(400).send({ error: 'bad_request', message: 'Requête invalide.' });
    throw err;
  }
}

export function registerPlayerRoutes(app: FastifyInstance, db: Db, players: PlayerService, logs: LogFileService) {
  // ── Joueurs ───────────────────────────────────────────────────────────
  app.get('/api/servers/:id/players', { config: { access: { kind: 'permission', permission: 'players.view' } } }, (req, reply) =>
    handle(req, reply, () => players.list(sid(req))),
  );

  app.post('/api/servers/:id/players/action', { config: { access: { kind: 'permission', permission: 'players.manage' } } }, (req, reply) =>
    handle(req, reply, async () => {
      const body = z
        .object({
          action: z.enum(PLAYER_ACTIONS),
          name: z.string().max(16).optional(),
          ip: z.string().max(45).optional(),
          reason: z.string().max(200).optional(),
          message: z.string().max(256).optional(),
        })
        .parse(req.body);
      return players.action(sid(req), body, actorOf(req));
    }),
  );

  // ── Logs ─────────────────────────────────────────────────────────────
  const LogQuery = z.object({ name: z.string().max(200), kind: z.enum(['log', 'crash']).default('log') });

  app.get('/api/servers/:id/logs', { config: { access: { kind: 'permission', permission: 'logs.read' } } }, (req, reply) =>
    handle(req, reply, async () => ({ files: await logs.list(sid(req)) })),
  );

  app.get('/api/servers/:id/logs/file', { config: { access: { kind: 'permission', permission: 'logs.read' } } }, (req, reply) =>
    handle(req, reply, () => {
      const q = LogQuery.parse(req.query);
      return logs.read(sid(req), q.kind, q.name);
    }),
  );

  app.get('/api/servers/:id/logs/download', { config: { access: { kind: 'permission', permission: 'logs.read' } } }, (req, reply) =>
    handle(req, reply, async () => {
      const q = LogQuery.parse(req.query);
      const f = await logs.openRaw(sid(req), q.kind, q.name);
      reply.header('content-disposition', `attachment; filename="${q.name.replace(/[^A-Za-z0-9._-]/g, '_')}"`);
      reply.type(q.name.endsWith('.gz') ? 'application/gzip' : 'text/plain; charset=utf-8').header('content-length', f.size);
      return reply.send(f.stream);
    }),
  );

  app.post('/api/servers/:id/logs/share', { config: { access: { kind: 'permission', permission: 'logs.share' } } }, (req, reply) =>
    handle(req, reply, () => {
      const b = LogQuery.parse(req.body);
      return logs.share(sid(req), b.kind, b.name, actorOf(req));
    }),
  );

  // ── Historique d'activité ────────────────────────────────────────────
  app.get('/api/audit', { config: { access: { kind: 'permission', permission: 'audit.read' } } }, async (req, reply) => {
    const q = z
      .object({
        category: z.enum(AUDIT_CATEGORIES).optional(),
        server: z.string().regex(SID).optional(),
        q: z.string().max(100).optional(),
        before: z.coerce.number().int().positive().optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
      })
      .safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'bad_request', message: 'Filtres invalides.' });
    return queryAudit(db, { category: q.data.category, serverId: q.data.server, q: q.data.q, before: q.data.before, limit: q.data.limit });
  });
}
