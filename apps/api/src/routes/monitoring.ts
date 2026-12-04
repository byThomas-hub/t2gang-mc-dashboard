import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { METRIC_RANGES, NOTIFY_EVENTS } from '@mcd/shared';
import type { MonitoringService } from '../lib/monitoring.js';
import { NotifyError, type Notifier } from '../lib/notify.js';
import type { Actor } from '../lib/servers.js';

const SID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/;
const actorOf = (req: FastifyRequest): Actor => ({ userId: req.user!.id, username: req.user!.username, ip: req.ip });

async function handle(reply: FastifyReply, fn: () => unknown) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof NotifyError) return reply.code(err.status).send({ error: 'notify', message: err.message });
    if (err instanceof z.ZodError) return reply.code(400).send({ error: 'bad_request', message: 'Requête invalide.' });
    throw err;
  }
}

export function registerMonitoringRoutes(app: FastifyInstance, monitoring: MonitoringService, notifier: Notifier) {
  const Range = z.object({ range: z.enum(METRIC_RANGES).default('1h') });

  app.get('/api/servers/:id/metrics', { config: { access: { kind: 'permission', permission: 'server.view' } } }, (req, reply) =>
    handle(reply, () => {
      const id = (req.params as { id: string }).id;
      if (!SID.test(id)) return reply.code(400).send({ error: 'bad_request', message: 'Serveur invalide.' });
      return monitoring.metrics(id, Range.parse(req.query).range);
    }),
  );

  app.get('/api/servers/:id/crashes', { config: { access: { kind: 'permission', permission: 'logs.read' } } }, (req, reply) =>
    handle(reply, () => {
      const id = (req.params as { id: string }).id;
      if (!SID.test(id)) return reply.code(400).send({ error: 'bad_request', message: 'Serveur invalide.' });
      return { crashes: monitoring.crashes(id) };
    }),
  );
  app.post('/api/servers/:id/crashes/analyze', { config: { access: { kind: 'permission', permission: 'logs.read' }, rateLimit: { max: 6, timeWindow: '1 minute' } } }, (req, reply) =>
    handle(reply, () => {
      const id = (req.params as { id: string }).id;
      if (!SID.test(id)) return reply.code(400).send({ error: 'bad_request', message: 'Serveur invalide.' });
      return monitoring.analyze(id);
    }),
  );

  app.get('/api/host', { config: { access: { kind: 'permission', permission: 'servers.manage' } } }, (req, reply) => handle(reply, () => monitoring.host(Range.parse(req.query).range)));

  const admin = { kind: 'permission', permission: 'settings.manage' } as const;
  app.get('/api/notifications', { config: { access: admin } }, () => notifier.settings());

  app.put('/api/notifications', { config: { access: admin } }, (req, reply) =>
    handle(reply, () => {
      const b = z
        .object({
          webhook: z.string().max(300).nullable().optional(),
          events: z.partialRecord(z.enum(NOTIFY_EVENTS), z.boolean()).optional(),
          thresholds: z.object({ tps: z.number().optional(), memoryPercent: z.number().optional(), diskPercent: z.number().optional() }).optional(),
        })
        .parse(req.body);
      return notifier.update(b, actorOf(req));
    }),
  );

  app.post('/api/notifications/test', { config: { access: admin, rateLimit: { max: 5, timeWindow: '1 minute' } } }, (req, reply) => handle(reply, () => notifier.test(actorOf(req))));
}
