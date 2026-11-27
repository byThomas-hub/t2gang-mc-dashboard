import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { SCHEDULE_ACTIONS } from '@mcd/shared';
import { BackupError, type BackupService } from '../lib/backups.js';
import { RconError } from '../lib/rcon.js';
import { PathError } from '../lib/safe-path.js';
import { ScheduleError, type Scheduler } from '../lib/scheduler.js';
import { ServerError, type Actor } from '../lib/servers.js';

const SID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/;
const backupsAccess = { kind: 'permission', permission: 'backups.manage' } as const;
const schedulesAccess = { kind: 'permission', permission: 'schedules.manage' } as const;
const actorOf = (req: FastifyRequest): Actor => ({ userId: req.user!.id, username: req.user!.username, ip: req.ip });
const sid = (req: FastifyRequest) => (req.params as { id: string }).id;

async function handle<T>(req: FastifyRequest, reply: FastifyReply, fn: () => Promise<T> | T) {
  if (!SID.test(sid(req))) return reply.code(400).send({ error: 'bad_request', message: 'Identifiant de serveur invalide.' });
  try {
    return await fn();
  } catch (err) {
    if (err instanceof BackupError || err instanceof ScheduleError || err instanceof ServerError || err instanceof PathError) {
      return reply.code(err.status).send({ error: 'error', message: err.message });
    }
    if (err instanceof RconError) return reply.code(400).send({ error: 'error', message: err.message });
    if (err instanceof z.ZodError) return reply.code(400).send({ error: 'bad_request', message: err.issues[0]?.message ?? 'Requête invalide.' });
    throw err;
  }
}

/** Lance une opération longue en arrière-plan ; l'interface suit son avancement via GET. */
function background(req: FastifyRequest, fn: () => Promise<unknown>) {
  fn().catch((err: Error) => req.log.warn({ err: err.message }, 'opération de sauvegarde en échec'));
}

export function registerBackupRoutes(app: FastifyInstance, backups: BackupService, scheduler: Scheduler) {
  // ── Sauvegardes ───────────────────────────────────────────────────────
  app.get('/api/servers/:id/backups', { config: { access: backupsAccess } }, (req, reply) => handle(req, reply, () => backups.overview(sid(req))));

  app.post('/api/servers/:id/backups', { config: { access: backupsAccess } }, (req, reply) =>
    handle(req, reply, async () => {
      const b = z.object({ name: z.string().trim().min(1).max(80) }).parse(req.body);
      // On vérifie le quota tout de suite, puis la sauvegarde continue en arrière-plan
      const id = sid(req);
      const started = backups.backup(id, { kind: 'manual', name: b.name, actor: actorOf(req) });
      await Promise.race([started, new Promise((r) => setTimeout(r, 300))]);
      background(req, () => started);
      return reply.code(202).send({ started: true });
    }),
  );

  app.delete('/api/servers/:id/backups/:snap', { config: { access: backupsAccess } }, (req, reply) =>
    handle(req, reply, async () => {
      await backups.remove(sid(req), (req.params as { snap: string }).snap, actorOf(req));
      return { ok: true };
    }),
  );

  app.get('/api/servers/:id/backups/:snap/files', { config: { access: backupsAccess } }, (req, reply) =>
    handle(req, reply, async () => {
      const q = z.object({ path: z.string().max(1024).default('') }).parse(req.query);
      return { entries: await backups.browse(sid(req), (req.params as { snap: string }).snap, q.path) };
    }),
  );

  app.get('/api/servers/:id/backups/:snap/download', { config: { access: backupsAccess } }, (req, reply) =>
    handle(req, reply, async () => {
      const q = z.object({ path: z.string().max(1024).default('') }).parse(req.query);
      const d = await backups.download(sid(req), (req.params as { snap: string }).snap, q.path, actorOf(req));
      reply.header('content-disposition', `attachment; filename="${d.name.replace(/[^A-Za-z0-9._-]/g, '_')}"`).type('application/zip');
      return reply.send(d.stream);
    }),
  );

  app.post('/api/servers/:id/backups/:snap/restore', { config: { access: backupsAccess } }, (req, reply) =>
    handle(req, reply, async () => {
      const b = z.object({ paths: z.array(z.string().max(512)).max(20).default([]) }).parse(req.body ?? {});
      const id = sid(req);
      const snap = (req.params as { snap: string }).snap;
      const started = backups.restore(id, snap, b.paths, actorOf(req));
      await Promise.race([started, new Promise((r) => setTimeout(r, 300))]);
      background(req, () => started);
      return reply.code(202).send({ started: true });
    }),
  );

  app.patch('/api/servers/:id/backups/settings', { config: { access: backupsAccess } }, (req, reply) =>
    handle(req, reply, () => {
      const s = z
        .object({
          autoEnabled: z.boolean(),
          intervalHours: z.number().int().refine((n) => [1, 2, 3, 4, 6, 12, 24].includes(n), 'Intervalle : 1, 2, 3, 4, 6, 12 ou 24 heures.'),
          retentionDays: z.number().int().min(1).max(365),
          manualQuota: z.number().int().min(1).max(200),
        })
        .parse(req.body);
      backups.updateSettings(sid(req), s, actorOf(req));
      scheduler.reloadSystemJobs();
      return { ok: true };
    }),
  );

  app.post('/api/servers/:id/backups/check', { config: { access: backupsAccess } }, (req, reply) =>
    handle(req, reply, () => {
      background(req, () => backups.check(actorOf(req)));
      return reply.code(202).send({ started: true });
    }),
  );

  app.post('/api/servers/:id/backups/copy', { config: { access: backupsAccess } }, (req, reply) =>
    handle(req, reply, async () => {
      const started = backups.copyExternal(actorOf(req));
      await Promise.race([started, new Promise((r) => setTimeout(r, 300))]);
      background(req, () => started);
      return reply.code(202).send({ started: true });
    }),
  );

  // ── Tâches planifiées ─────────────────────────────────────────────────
  const Input = z.object({
    name: z.string().max(60),
    cron: z.string().max(100),
    action: z.enum(SCHEDULE_ACTIONS),
    payload: z.string().max(1000).optional(),
    onlyIfOnline: z.boolean().optional(),
    enabled: z.boolean().optional(),
  });
  const tid = (req: FastifyRequest) => {
    const n = Number((req.params as { tid: string }).tid);
    if (!Number.isInteger(n) || n <= 0) throw new ScheduleError('Tâche invalide.');
    return n;
  };

  app.get('/api/servers/:id/schedules', { config: { access: schedulesAccess } }, (req, reply) =>
    handle(req, reply, () => ({ schedules: scheduler.list(sid(req)), window: scheduler.getWindow(sid(req)) })),
  );
  app.post('/api/servers/:id/schedules', { config: { access: schedulesAccess } }, (req, reply) =>
    handle(req, reply, () => scheduler.create(sid(req), Input.parse(req.body), actorOf(req))),
  );
  app.put('/api/servers/:id/schedules/:tid', { config: { access: schedulesAccess } }, (req, reply) =>
    handle(req, reply, () => scheduler.update(sid(req), tid(req), Input.parse(req.body), actorOf(req))),
  );
  app.delete('/api/servers/:id/schedules/:tid', { config: { access: schedulesAccess } }, (req, reply) =>
    handle(req, reply, () => {
      scheduler.remove(sid(req), tid(req), actorOf(req));
      return { ok: true };
    }),
  );
  app.post('/api/servers/:id/schedules/:tid/run', { config: { access: schedulesAccess } }, (req, reply) =>
    handle(req, reply, async () => {
      const id = tid(req);
      if (!scheduler.list(sid(req)).some((s) => s.id === id)) throw new ScheduleError('Tâche introuvable.', 404);
      return scheduler.runTask(id, actorOf(req));
    }),
  );

  app.put('/api/servers/:id/power-window', { config: { access: schedulesAccess } }, (req, reply) =>
    handle(req, reply, () => {
      const w = z
        .object({
          enabled: z.boolean(),
          stopAt: z.string().max(5),
          startAt: z.string().max(5),
          days: z.array(z.number().int()).max(7),
          onlyIfEmpty: z.boolean(),
        })
        .parse(req.body);
      scheduler.setWindow(sid(req), w, actorOf(req));
      return { ok: true };
    }),
  );
}
