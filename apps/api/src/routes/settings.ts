import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { PathError } from '../lib/safe-path.js';
import type { Actor } from '../lib/servers.js';
import type { SettingsService } from '../lib/settings.js';

const manage = { kind: 'permission', permission: 'settings.manage' } as const;

export function registerSettingsRoutes(app: FastifyInstance, settings: SettingsService, packMaxBytes: number) {
  const sid = (req: FastifyRequest) => (req.params as { id: string }).id;
  const actor = (req: FastifyRequest): Actor => ({ userId: req.user!.id, username: req.user!.username, ip: req.ip });
  const handle = async <T>(reply: FastifyReply, fn: () => Promise<T>) => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof PathError) return reply.code(err.status).send({ error: 'settings', message: err.message });
      throw err;
    }
  };

  app.get('/api/servers/:id/settings', { config: { access: manage } }, (req, reply) => handle(reply, () => settings.get(sid(req))));

  app.patch('/api/servers/:id/settings', { config: { access: manage } }, (req, reply) =>
    handle(reply, async () => {
      const b = z.object({ changes: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])) }).safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: 'bad_request', message: 'Modifications invalides.' });
      return settings.update(sid(req), b.data.changes, actor(req));
    }),
  );

  // Mot de passe RCON : affiché seulement à la demande, et noté dans l'historique.
  app.post('/api/servers/:id/settings/rcon', { config: { access: manage } }, (req, reply) =>
    handle(reply, () => settings.rconInfo(sid(req), actor(req))),
  );

  // ── Icône ─────────────────────────────────────────────────────────────
  app.get('/api/servers/:id/icon', { config: { access: { kind: 'permission', permission: 'server.view' } } }, (req, reply) =>
    handle(reply, async () => {
      reply.type('image/png').header('cache-control', 'private, max-age=86400');
      return reply.send(await settings.iconStream(sid(req)));
    }),
  );

  app.post('/api/servers/:id/icon', { config: { access: manage } }, (req, reply) =>
    handle(reply, async () => {
      const file = await req.file({ limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
      if (!file) return reply.code(400).send({ error: 'bad_request', message: 'Image manquante.' });
      const buf = await file.toBuffer();
      await settings.setIcon(sid(req), buf, actor(req));
      return { ok: true };
    }),
  );

  app.delete('/api/servers/:id/icon', { config: { access: manage } }, (req, reply) =>
    handle(reply, async () => {
      await settings.removeIcon(sid(req), actor(req));
      return { ok: true };
    }),
  );

  // ── Pack de ressources ───────────────────────────────────────────────
  app.post('/api/servers/:id/resource-pack/upload', { config: { access: manage } }, (req, reply) =>
    handle(reply, async () => {
      const file = await req.file({ limits: { fileSize: packMaxBytes, files: 1 } });
      if (!file) return reply.code(400).send({ error: 'bad_request', message: 'Fichier manquant.' });
      if (!file.filename.toLowerCase().endsWith('.zip')) {
        file.file.resume();
        return reply.code(400).send({ error: 'bad_request', message: 'Un pack de ressources est un fichier .zip.' });
      }
      return settings.uploadPack(sid(req), file.file, actor(req));
    }),
  );

  app.post('/api/servers/:id/resource-pack/url', { config: { access: manage } }, (req, reply) =>
    handle(reply, async () => {
      const b = z.object({ url: z.string().max(2000) }).safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: 'bad_request', message: 'Adresse manquante.' });
      return settings.packFromUrl(sid(req), b.data.url, actor(req));
    }),
  );

  app.post('/api/servers/:id/resource-pack/prompt', { config: { access: manage } }, (req, reply) =>
    handle(reply, async () => {
      const b = z.object({ text: z.string().max(200) }).safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: 'bad_request', message: 'Message invalide.' });
      return settings.setPackPrompt(sid(req), b.data.text, actor(req));
    }),
  );

  app.delete('/api/servers/:id/resource-pack', { config: { access: manage } }, (req, reply) =>
    handle(reply, () => settings.removePack(sid(req), actor(req))),
  );

  // Téléchargement PUBLIC du pack : c'est le jeu des joueurs qui le récupère, sans session.
  // Seuls les fichiers nommés par leur SHA1 dans le dossier des packs sont servis.
  app.get('/api/public/packs/:id/:file', { config: { access: { kind: 'public' } } }, (req, reply) =>
    handle(reply, async () => {
      const { file } = req.params as { file: string };
      const m = /^([0-9a-f]{40})\.zip$/.exec(file);
      if (!m) return reply.code(404).send({ error: 'not_found', message: 'Introuvable.' });
      const pack = await settings.packStream(sid(req), m[1]!);
      reply.type('application/zip').header('content-length', pack.size).header('cache-control', 'public, max-age=31536000, immutable');
      return reply.send(pack.stream);
    }),
  );
}
