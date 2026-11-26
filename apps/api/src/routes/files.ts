import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db.js';
import { ArchiveService, zipStream } from '../lib/archive.js';
import { audit } from '../lib/audit.js';
import { FileError, type FileService } from '../lib/files.js';
import { PathError } from '../lib/safe-path.js';

const access = { kind: 'permission', permission: 'files.manage' } as const;
const PathQuery = z.object({ path: z.string().max(1024).default('') });
const Rel = z.string().max(1024);

function contentDisposition(name: string) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export function registerFileRoutes(app: FastifyInstance, db: Db, files: FileService, uploadMaxBytes: number) {
  const archives = new ArchiveService(files);

  const sid = (req: FastifyRequest) => (req.params as { id: string }).id;
  const log = (req: FastifyRequest, action: string, details: Record<string, unknown>) =>
    audit(db, { category: 'files', action, serverId: sid(req), userId: req.user!.id, username: req.user!.username, ip: req.ip, details });

  const handle = async <T>(reply: FastifyReply, fn: () => Promise<T>) => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof PathError) return reply.code(err.status).send({ error: 'files', message: err.message });
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return reply.code(404).send({ error: 'files', message: 'Introuvable.' });
      if (code === 'ENOTEMPTY' || code === 'EEXIST') return reply.code(409).send({ error: 'files', message: 'Existe déjà.' });
      if (code === 'ENOSPC') return reply.code(507).send({ error: 'files', message: 'Disque plein !' });
      if (code === 'EACCES' || code === 'EPERM') return reply.code(403).send({ error: 'files', message: 'Accès refusé par le système.' });
      throw err;
    }
  };
  const body = <S extends z.ZodTypeAny>(schema: S, req: FastifyRequest): z.infer<S> => {
    const r = schema.safeParse(req.body);
    if (!r.success) throw new FileError(r.error.issues[0]?.message ?? 'Requête invalide.');
    return r.data;
  };

  app.get('/api/servers/:id/files', { config: { access } }, (req, reply) =>
    handle(reply, () => files.list(sid(req), PathQuery.parse(req.query).path)),
  );

  app.get('/api/servers/:id/files/size', { config: { access } }, (req, reply) =>
    handle(reply, () => files.size(sid(req), PathQuery.parse(req.query).path)),
  );

  app.get('/api/servers/:id/files/search', { config: { access } }, (req, reply) =>
    handle(reply, async () => {
      const q = z.object({ path: z.string().max(1024).default(''), q: z.string().max(100) }).parse(req.query);
      return { results: await files.search(sid(req), q.path, q.q) };
    }),
  );

  app.get('/api/servers/:id/files/content', { config: { access } }, (req, reply) =>
    handle(reply, () => files.read(sid(req), PathQuery.parse(req.query).path)),
  );

  app.put('/api/servers/:id/files/content', { config: { access }, bodyLimit: 6 * 1024 * 1024 }, (req, reply) =>
    handle(reply, async () => {
      const b = body(z.object({ path: Rel, content: z.string(), expectedMtime: z.string().optional(), force: z.boolean().optional() }), req);
      const res = await files.write(sid(req), b.path, b.content, { expectedMtime: b.expectedMtime, force: b.force });
      log(req, 'file_edited', { path: res.path, size: res.size, forced: Boolean(b.force) });
      return res;
    }),
  );

  app.post('/api/servers/:id/files/new', { config: { access } }, (req, reply) =>
    handle(reply, async () => {
      const b = body(z.object({ path: Rel }), req);
      const res = await files.write(sid(req), b.path, '', { create: true, force: true });
      log(req, 'file_created', { path: res.path });
      return res;
    }),
  );

  app.post('/api/servers/:id/files/mkdir', { config: { access } }, (req, reply) =>
    handle(reply, async () => {
      const res = await files.mkdir(sid(req), body(z.object({ path: Rel }), req).path);
      log(req, 'folder_created', { path: res.path });
      return res;
    }),
  );

  app.post('/api/servers/:id/files/move', { config: { access } }, (req, reply) =>
    handle(reply, async () => {
      const b = body(z.object({ from: Rel, to: Rel }), req);
      const res = await files.move(sid(req), b.from, b.to);
      log(req, 'moved', res);
      return res;
    }),
  );

  app.post('/api/servers/:id/files/delete', { config: { access } }, (req, reply) =>
    handle(reply, async () => {
      const b = body(z.object({ paths: z.array(Rel).min(1).max(500) }), req);
      const deleted = await files.trash(sid(req), b.paths, req.user!.username);
      log(req, 'deleted', { paths: deleted, toTrash: true });
      return { deleted };
    }),
  );

  app.get('/api/servers/:id/files/download', { config: { access } }, (req, reply) =>
    handle(reply, async () => {
      const f = await files.openRead(sid(req), PathQuery.parse(req.query).path);
      reply.header('content-disposition', contentDisposition(f.isDir ? `${f.name}.zip` : f.name));
      reply.header('x-content-type-options', 'nosniff');
      if (f.isDir) {
        reply.type('application/zip');
        return reply.send(await zipStream([{ abs: f.abs, name: f.name }]));
      }
      reply.type('application/octet-stream');
      reply.header('content-length', f.size);
      return reply.send(f.stream);
    }),
  );

  // Upload multiple (glisser-déposer). Taille maximale par fichier : UPLOAD_MAX_MB.
  app.post('/api/servers/:id/files/upload', { config: { access } }, (req, reply) =>
    handle(reply, async () => {
      const q = z.object({ path: z.string().max(1024).default(''), overwrite: z.enum(['0', '1']).default('0') }).parse(req.query);
      if (!req.isMultipart()) throw new FileError('Envoi de fichiers attendu.');
      const uploaded: string[] = [];
      const errors: string[] = [];
      for await (const part of req.files({ limits: { fileSize: uploadMaxBytes, files: 50 } })) {
        try {
          const res = await files.upload(sid(req), q.path, part.filename, part.file, { overwrite: q.overwrite === '1' });
          uploaded.push(res.path);
        } catch (err) {
          part.file.resume(); // vider le flux pour passer au fichier suivant
          if (err instanceof PathError) errors.push(err.message);
          else throw err;
        }
      }
      if (uploaded.length) log(req, 'uploaded', { paths: uploaded });
      return { uploaded, errors };
    }),
  );

  app.post('/api/servers/:id/files/compress', { config: { access } }, (req, reply) =>
    handle(reply, async () => {
      const b = body(z.object({ paths: z.array(Rel).min(1).max(500), name: z.string().min(1).max(120), format: z.enum(['zip', 'tar.gz']) }), req);
      const res = await archives.compress(sid(req), b.paths, b.name, b.format);
      log(req, 'compressed', { paths: b.paths, archive: res.path });
      return res;
    }),
  );

  app.post('/api/servers/:id/files/extract', { config: { access } }, (req, reply) =>
    handle(reply, async () => {
      const b = body(z.object({ path: Rel, dest: Rel }), req);
      const res = await archives.extract(sid(req), b.path, b.dest);
      log(req, 'extracted', { archive: b.path, dest: b.dest, files: res.files });
      return res;
    }),
  );

  // ── Corbeille ─────────────────────────────────────────────────────────
  app.get('/api/servers/:id/trash', { config: { access } }, (req, reply) =>
    handle(reply, async () => {
      await files.purgeOld(sid(req));
      return { items: await files.trashList(sid(req)) };
    }),
  );

  app.post('/api/servers/:id/trash/:tid/restore', { config: { access } }, (req, reply) =>
    handle(reply, async () => {
      const res = await files.restore(sid(req), (req.params as { tid: string }).tid);
      log(req, 'restored', res);
      return res;
    }),
  );

  app.delete('/api/servers/:id/trash/:tid', { config: { access } }, (req, reply) =>
    handle(reply, async () => {
      await files.purge(sid(req), (req.params as { tid: string }).tid);
      log(req, 'trash_item_purged', { id: (req.params as { tid: string }).tid });
      return { ok: true };
    }),
  );

  app.delete('/api/servers/:id/trash', { config: { access } }, (req, reply) =>
    handle(reply, async () => {
      await files.purge(sid(req));
      log(req, 'trash_emptied', {});
      return { ok: true };
    }),
  );
}
