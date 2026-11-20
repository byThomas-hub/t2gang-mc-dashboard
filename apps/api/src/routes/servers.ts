import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  hasPermission,
  POWER_ACTIONS,
  type CommandResponse,
  type ConsoleServerMessage,
  type ServersResponse,
} from '@mcd/shared';
import type { Db } from '../db.js';
import type { DockerClient } from '../lib/docker.js';
import { RconError } from '../lib/rcon.js';
import { ServerError, type Actor, type ServerManager } from '../lib/servers.js';

const IdParams = z.object({ id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/) });
const PowerBody = z.object({
  action: z.enum(POWER_ACTIONS),
  delaySeconds: z.number().int().min(0).max(600).optional(),
});
const CommandBody = z.object({ command: z.string().min(1).max(1000) });
// eslint-disable-next-line no-control-regex
const SafeText = (max: number) => z.string().trim().max(max).refine((s) => !/[\x00-\x1f\x7f]/.test(s), 'caractères interdits');
const HostSchema = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .regex(/^[a-zA-Z0-9.:[\]-]+$/, 'adresse invalide');
const MetaBody = z
  .object({
    publicHost: HostSchema.optional(),
    customAddress: z.union([HostSchema, z.literal(''), z.null()]).optional(),
    restartMessage: SafeText(150).refine((s) => s.length > 0, 'message vide').optional(),
    stopMessage: SafeText(150).refine((s) => s.length > 0, 'message vide').optional(),
    countdownMode: z.enum(['tellraw', 'say']).optional(),
  })
  .strict();

const actorOf = (req: FastifyRequest): Actor => ({ userId: req.user!.id, username: req.user!.username, ip: req.ip });

function params(req: FastifyRequest) {
  const p = IdParams.safeParse(req.params);
  if (!p.success) throw new ServerError('Identifiant de serveur invalide.', 400);
  return p.data.id;
}

function sendError(reply: FastifyReply, err: unknown) {
  if (err instanceof ServerError) return reply.code(err.status).send({ error: 'server', message: err.message });
  if (err instanceof RconError) return reply.code(400).send({ error: 'rcon', message: err.message });
  throw err;
}

export function registerServerRoutes(app: FastifyInstance, db: Db, docker: DockerClient, servers: ServerManager) {
  app.get('/api/servers', { config: { access: { kind: 'permission', permission: 'server.view' } } }, async (req) => {
    try {
      return { dockerAvailable: true, servers: await docker.listServers() } satisfies ServersResponse;
    } catch (err) {
      req.log.warn({ err: (err as Error).message }, 'Docker injoignable');
      return { dockerAvailable: false, servers: [] } satisfies ServersResponse;
    }
  });

  app.get('/api/servers/:id/status', { config: { access: { kind: 'permission', permission: 'server.view' } } }, async (req, reply) => {
    try {
      return await servers.status(params(req));
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post('/api/servers/:id/power', { config: { access: { kind: 'permission', permission: 'server.power' } } }, async (req, reply) => {
    const body = PowerBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'bad_request', message: 'Action invalide.' });
    // L'arrêt forcé demande une permission à part (admin uniquement).
    if (body.data.action === 'kill' && !hasPermission(req.user!.role, 'server.kill')) {
      return reply.code(403).send({ error: 'forbidden', message: "Seul un administrateur peut forcer l'arrêt." });
    }
    try {
      return await servers.power(params(req), body.data.action, body.data.delaySeconds ?? 0, actorOf(req));
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post('/api/servers/:id/power/cancel', { config: { access: { kind: 'permission', permission: 'server.power' } } }, async (req, reply) => {
    try {
      await servers.cancel(params(req), actorOf(req));
      return { ok: true };
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post('/api/servers/:id/command', { config: { access: { kind: 'permission', permission: 'console.write' } } }, async (req, reply) => {
    const body = CommandBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'bad_request', message: 'Commande invalide.' });
    try {
      const response = await servers.command(params(req), body.data.command, actorOf(req));
      return { command: body.data.command, response } satisfies CommandResponse;
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.patch('/api/servers/:id/meta', { config: { access: { kind: 'permission', permission: 'settings.manage' } } }, async (req, reply) => {
    const body = MetaBody.safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send({ error: 'bad_request', message: body.error.issues[0]?.message ?? 'Valeurs invalides.' });
    }
    const update = { ...body.data, customAddress: body.data.customAddress === '' ? null : body.data.customAddress };
    try {
      await servers.updateMeta(params(req), update, actorOf(req));
      return { ok: true };
    } catch (err) {
      return sendError(reply, err);
    }
  });

  // ── Console en direct ────────────────────────────────────────────────
  // Lecture seule : les commandes passent par POST /command (CSRF + historique).
  app.get(
    '/api/servers/:id/console',
    { websocket: true, config: { access: { kind: 'permission', permission: 'console.read' } } },
    (socket, req) => {
      let serverId: string;
      try {
        serverId = params(req);
      } catch {
        socket.close(1008, 'serveur invalide');
        return;
      }
      const send = (msg: ConsoleServerMessage) => {
        if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg));
      };
      const { backlog, unsubscribe } = servers.logHub(serverId).subscribe((lines) => send({ type: 'lines', lines }));
      send({ type: 'backlog', lines: backlog });

      // La session peut expirer ou être fermée (déconnexion) : on revérifie chaque minute.
      const tokenHash = req.session!.token_hash;
      const check = setInterval(() => {
        const row = db.prepare('SELECT expires_at FROM sessions WHERE token_hash = ?').get(tokenHash) as { expires_at: number } | undefined;
        if (!row || row.expires_at <= Date.now()) socket.close(4001, 'session expirée');
      }, 60_000);
      // Ping régulier pour que Caddy et les mobiles ne coupent pas une console inactive
      const ping = setInterval(() => socket.ping(), 25_000);

      socket.on('message', () => undefined); // ignoré : pas de commandes par ici
      socket.on('close', () => {
        clearInterval(check);
        clearInterval(ping);
        unsubscribe();
      });
    },
  );
}
