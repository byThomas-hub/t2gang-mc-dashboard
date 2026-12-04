import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { SERVER_SPEC_ID_RE, SERVER_TYPES, type ServerType } from '@mcd/shared';
import type { ServerAdminService } from '../lib/server-admin.js';
import { ConfigError, type ServerConfigService } from '../lib/server-config.js';
import { curseforgeFiles, curseforgeKey, modrinthVersions, searchCurseforge, searchModrinth, versionsFor } from '../lib/versions.js';
import type { Actor } from '../lib/servers.js';

const access = { kind: 'permission', permission: 'versions.manage' } as const;
const SID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/;
const actorOf = (req: FastifyRequest): Actor => ({ userId: req.user!.id, username: req.user!.username, ip: req.ip });

async function handle<T>(reply: FastifyReply, fn: () => Promise<T>) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ConfigError) return reply.code(err.status).send({ error: 'config', message: err.message });
    if (err instanceof z.ZodError) return reply.code(400).send({ error: 'bad_request', message: 'Requête invalide.' });
    // Erreur d'un service en amont (Mojang, Modrinth…) : message lisible
    return reply.code(502).send({ error: 'upstream', message: `Service externe indisponible : ${(err as Error).message}` });
  }
}

export function registerConfigRoutes(app: FastifyInstance, config: ServerConfigService, cfKeyFile: string | undefined) {
  app.get('/api/servers/:id/config', { config: { access } }, (req, reply) =>
    handle(reply, async () => {
      const id = (req.params as { id: string }).id;
      if (!SID.test(id)) throw new ConfigError('Serveur invalide.');
      return config.get(id);
    }),
  );

  app.patch('/api/servers/:id/config', { config: { access } }, (req, reply) =>
    handle(reply, async () => {
      const id = (req.params as { id: string }).id;
      if (!SID.test(id)) throw new ConfigError('Serveur invalide.');
      const b = z.object({ changes: z.record(z.string(), z.unknown()), confirmDowngrade: z.boolean().optional() }).parse(req.body);
      // On n'accepte que des champs connus ; l'identifiant ne se change pas
      const allowed = ['name', 'type', 'version', 'loaderVersion', 'arclightType', 'javaTag', 'memory', 'aikarFlags', 'jvmXXOpts', 'modpack', 'port', 'extraPorts'];
      const unknown = Object.keys(b.changes).filter((k) => !allowed.includes(k));
      if (unknown.length) throw new ConfigError(`Champ non modifiable : ${unknown.join(', ')}`);
      return config.update(id, b.changes, actorOf(req), { confirmDowngrade: b.confirmDowngrade });
    }),
  );

  app.get('/api/versions/:type', { config: { access } }, (req, reply) =>
    handle(reply, async () => {
      const type = (req.params as { type: string }).type.toUpperCase() as ServerType;
      if (!SERVER_TYPES.includes(type)) throw new ConfigError('Type inconnu.');
      return versionsFor(type);
    }),
  );

  const Search = z.object({
    platform: z.enum(['modrinth', 'curseforge']).default('modrinth'),
    q: z.string().max(100).default(''),
    mc: z.string().regex(/^[0-9][0-9a-z.-]{0,20}$/i).optional(),
    loader: z.enum(['fabric', 'forge', 'neoforge', 'quilt']).optional(),
    sort: z.enum(['relevance', 'downloads', 'updated', 'newest']).default('relevance'),
    offset: z.coerce.number().int().min(0).max(1000).default(0),
  });

  app.get('/api/modpacks/search', { config: { access } }, (req, reply) =>
    handle(reply, async () => {
      const q = Search.parse(req.query);
      const key = curseforgeKey(cfKeyFile);
      if (q.platform === 'curseforge') {
        if (!key) return { available: false, total: 0, hits: [] };
        return { available: true, ...(await searchCurseforge(key, q.q, q)) };
      }
      return { available: true, ...(await searchModrinth(q.q, q)) };
    }),
  );

  app.get('/api/modpacks/modrinth/:slug/versions', { config: { access } }, (req, reply) =>
    handle(reply, async () => {
      const slug = (req.params as { slug: string }).slug;
      if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(slug)) throw new ConfigError('Modpack invalide.');
      return { versions: await modrinthVersions(slug) };
    }),
  );

  app.get('/api/modpacks/curseforge/:id/files', { config: { access } }, (req, reply) =>
    handle(reply, async () => {
      const id = Number((req.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw new ConfigError('Modpack invalide.');
      const key = curseforgeKey(cfKeyFile);
      if (!key) throw new ConfigError('Pas de clé API CurseForge.', 409);
      return { versions: await curseforgeFiles(key, id) };
    }),
  );
}

export function registerServerAdminRoutes(app: FastifyInstance, admin: ServerAdminService) {
  const manage = { kind: 'permission', permission: 'servers.manage' } as const;
  app.get('/api/servers-admin', { config: { access: manage } }, (_req, reply) => handle(reply, async () => ({ servers: await admin.list() })));

  app.post('/api/servers-admin', { config: { access: manage, rateLimit: { max: 5, timeWindow: '1 minute' } } }, (req, reply) =>
    handle(reply, async () => {
      const b = z
        .object({
          id: z.string().regex(SERVER_SPEC_ID_RE),
          name: z.string().min(1).max(40),
          type: z.enum(SERVER_TYPES),
          version: z.string().max(20),
          memory: z.string().max(8),
          port: z.number().int().min(1024).max(65535).nullable().optional(),
          arclightType: z.enum(['NEOFORGE', 'FORGE', 'FABRIC']).nullable().optional(),
        })
        .parse(req.body);
      return admin.create(b, actorOf(req));
    }),
  );

  app.delete('/api/servers-admin/:id', { config: { access: manage, rateLimit: { max: 5, timeWindow: '1 minute' } } }, (req, reply) =>
    handle(reply, async () => {
      const id = (req.params as { id: string }).id;
      if (!SERVER_SPEC_ID_RE.test(id)) throw new ConfigError('Serveur invalide.');
      const b = z.object({ confirmName: z.string().max(40) }).parse(req.body);
      return admin.remove(id, b.confirmName, actorOf(req));
    }),
  );
}
