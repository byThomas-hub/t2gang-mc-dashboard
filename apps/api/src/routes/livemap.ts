import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { LivemapError, type LivemapService } from '../lib/livemap.js';

const SID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/;

async function handle(reply: FastifyReply, fn: () => unknown) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof LivemapError) return reply.code(err.status).send({ error: 'livemap', message: err.message });
    throw err;
  }
}

export function registerLivemapRoutes(app: FastifyInstance, livemap: LivemapService) {
  const view = { kind: 'permission', permission: 'server.view' } as const;
  const sid = (req: FastifyRequest) => {
    const id = (req.params as { id: string }).id;
    if (!SID.test(id)) throw new LivemapError('Serveur invalide.');
    return id;
  };

  app.get('/api/servers/:id/livemap-status', { config: { access: view } }, (req, reply) => handle(reply, () => livemap.status(sid(req))));

  app.post('/api/servers/:id/livemap-accept', { config: { access: { kind: 'permission', permission: 'settings.manage' } } }, (req, reply) =>
    handle(reply, () => livemap.acceptDownload(sid(req), { userId: req.user!.id, username: req.user!.username, ip: req.ip })),
  );

  // La carte elle-même (BlueMap), relayée derrière la connexion
  const proxy = (req: FastifyRequest, reply: FastifyReply) =>
    handle(reply, async () => {
      const path = (req.params as { '*': string })['*'] ?? '';
      const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : '';
      await livemap.proxy(sid(req), path, q, reply);
      return reply;
    });
  app.get('/api/servers/:id/livemap/', { config: { access: view } }, proxy);
  app.get('/api/servers/:id/livemap/*', { config: { access: view } }, proxy);
}
