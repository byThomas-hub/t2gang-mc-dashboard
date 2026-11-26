import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { cp, lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, posix } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import type { DirListing, FileContent, FileEntry, TrashItem } from '@mcd/shared';
import { checkFileName, checkSyntax } from './file-policy.js';
import { Jail, PathError, SERVER_ID_RE } from './safe-path.js';

const MAX_EDIT_BYTES = 5 * 1024 * 1024;
const TRASH_DIR = '.corbeille';
const TRASH_DAYS = 30;

export class FileError extends PathError {}

async function exists(p: string) {
  try {
    await lstat(p);
    return true;
  } catch {
    return false;
  }
}

/** Déplace en gérant le cas où source et destination sont sur deux disques différents. */
async function moveAcross(from: string, to: string) {
  try {
    await rename(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    await cp(from, to, { recursive: true, preserveTimestamps: true, errorOnExist: true });
    await rm(from, { recursive: true, force: true });
  }
}

/**
 * Fichiers d'un serveur : tout passe par une « prison » (Jail) qui empêche de sortir
 * du dossier du serveur. La corbeille est rangée à côté des serveurs (même disque,
 * donc la suppression et la restauration sont instantanées).
 */
export class FileService {
  constructor(private serversDir: string) {}

  jail(serverId: string): Jail {
    if (!SERVER_ID_RE.test(serverId)) throw new FileError('Identifiant de serveur invalide.');
    return new Jail(join(this.serversDir, serverId));
  }

  private trashRoot(serverId: string) {
    if (!SERVER_ID_RE.test(serverId)) throw new FileError('Identifiant de serveur invalide.');
    return join(this.serversDir, TRASH_DIR, serverId);
  }

  // ── Lecture ───────────────────────────────────────────────────────────
  async list(serverId: string, path: string): Promise<DirListing> {
    const { abs, rel } = await this.jail(serverId).resolve(path);
    const st = await stat(abs).catch(() => null);
    if (!st) throw new FileError('Dossier introuvable.', 404);
    if (!st.isDirectory()) throw new FileError('Ce n’est pas un dossier.');
    const dirents = await readdir(abs, { withFileTypes: true });
    const entries: FileEntry[] = [];
    for (const d of dirents) {
      const full = join(abs, d.name);
      const s = await lstat(full).catch(() => null);
      if (!s) continue;
      entries.push({
        name: d.name,
        path: rel ? `${rel}/${d.name}` : d.name,
        type: s.isSymbolicLink() ? 'symlink' : s.isDirectory() ? 'dir' : 'file',
        size: s.isDirectory() ? 0 : s.size,
        mtime: s.mtime.toISOString(),
      });
    }
    entries.sort((a, b) => (a.type === 'dir') === (b.type === 'dir') ? a.name.localeCompare(b.name, 'fr', { numeric: true }) : a.type === 'dir' ? -1 : 1);
    return { path: rel, entries };
  }

  /** Taille d'un dossier (récursive, plafonnée pour rester rapide). */
  async size(serverId: string, path: string): Promise<{ bytes: number; files: number; truncated: boolean }> {
    const { abs } = await this.jail(serverId).resolve(path);
    let bytes = 0;
    let files = 0;
    let truncated = false;
    const started = Date.now();
    const walk = async (dir: string) => {
      if (truncated) return;
      for (const d of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (files > 500_000 || Date.now() - started > 15_000) {
          truncated = true;
          return;
        }
        const full = join(dir, d.name);
        if (d.isDirectory()) await walk(full);
        else if (d.isFile()) {
          files++;
          bytes += (await lstat(full).catch(() => ({ size: 0 }))).size;
        }
      }
    };
    const st = await stat(abs).catch(() => null);
    if (!st) throw new FileError('Introuvable.', 404);
    if (st.isDirectory()) await walk(abs);
    else {
      bytes = st.size;
      files = 1;
    }
    return { bytes, files, truncated };
  }

  async read(serverId: string, path: string): Promise<FileContent> {
    const { abs, rel } = await this.jail(serverId).resolve(path);
    const st = await stat(abs).catch(() => null);
    if (!st || !st.isFile()) throw new FileError('Fichier introuvable.', 404);
    if (st.size > MAX_EDIT_BYTES) throw new FileError('Fichier trop gros pour l’éditeur (5 Mo max). Télécharge-le.', 413);
    const buf = await readFile(abs);
    if (buf.subarray(0, 8192).includes(0)) throw new FileError('Fichier binaire : télécharge-le plutôt.', 415);
    return { path: rel, content: buf.toString('utf8'), mtime: st.mtime.toISOString(), size: st.size };
  }

  /** Flux de lecture pour le téléchargement d'un fichier. */
  async openRead(serverId: string, path: string): Promise<{ stream: Readable; name: string; size: number; isDir: boolean; abs: string }> {
    const { abs } = await this.jail(serverId).resolve(path);
    const st = await stat(abs).catch(() => null);
    if (!st) throw new FileError('Introuvable.', 404);
    if (st.isDirectory()) return { stream: null as never, name: basename(abs), size: 0, isDir: true, abs };
    return { stream: createReadStream(abs), name: basename(abs), size: st.size, isDir: false, abs };
  }

  async search(serverId: string, path: string, query: string): Promise<FileEntry[]> {
    const q = query.trim().toLowerCase();
    if (q.length < 2) throw new FileError('Tape au moins 2 caractères.');
    const jail = this.jail(serverId);
    const { abs: start, rel: startRel } = await jail.resolve(path);
    const results: FileEntry[] = [];
    const started = Date.now();
    const walk = async (dir: string, rel: string, depth: number) => {
      if (results.length >= 200 || depth > 12 || Date.now() - started > 8000) return;
      for (const d of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const childRel = rel ? `${rel}/${d.name}` : d.name;
        const full = join(dir, d.name);
        if (d.name.toLowerCase().includes(q)) {
          const s = await lstat(full).catch(() => null);
          if (s) {
            results.push({
              name: d.name,
              path: childRel,
              type: s.isSymbolicLink() ? 'symlink' : s.isDirectory() ? 'dir' : 'file',
              size: s.isDirectory() ? 0 : s.size,
              mtime: s.mtime.toISOString(),
            });
          }
          if (results.length >= 200) return;
        }
        if (d.isDirectory()) await walk(full, childRel, depth + 1);
      }
    };
    await walk(start, startRel, 0);
    return results;
  }

  // ── Écriture ──────────────────────────────────────────────────────────
  /**
   * Enregistre un fichier texte : vérifie la syntaxe, refuse si le fichier a changé
   * entre-temps (sauf `force`), puis écrit de façon atomique (fichier temporaire + renommage).
   */
  async write(serverId: string, path: string, content: string, opts: { expectedMtime?: string; force?: boolean; create?: boolean } = {}) {
    const { abs, rel } = await this.jail(serverId).resolve(path);
    if (!rel) throw new FileError('Chemin invalide.');
    const nameError = checkFileName(rel);
    if (nameError) throw new FileError(nameError);
    if (Buffer.byteLength(content) > MAX_EDIT_BYTES) throw new FileError('Contenu trop gros (5 Mo max).', 413);

    const st = await stat(abs).catch(() => null);
    if (opts.create && st) throw new FileError('Un fichier porte déjà ce nom.', 409);
    if (!opts.create && !st) throw new FileError('Fichier introuvable.', 404);
    if (st && !st.isFile()) throw new FileError('Ce n’est pas un fichier.');
    if (st && opts.expectedMtime && !opts.force && st.mtime.toISOString() !== opts.expectedMtime) {
      throw new FileError('Le fichier a été modifié entre-temps (par le serveur ?). Recharge-le ou force l’enregistrement.', 409);
    }
    if (!opts.force) {
      const syntax = checkSyntax(rel, content);
      if (syntax) throw new FileError(syntax, 422);
    }
    const tmp = join(dirname(abs), `.${basename(abs)}.mcd-${randomBytes(4).toString('hex')}`);
    await writeFile(tmp, content, { mode: st ? st.mode & 0o777 : 0o664 });
    await rename(tmp, abs);
    const after = await stat(abs);
    return { path: rel, mtime: after.mtime.toISOString(), size: after.size };
  }

  async mkdir(serverId: string, path: string) {
    const { abs, rel } = await this.jail(serverId).resolve(path);
    if (!rel) throw new FileError('Chemin invalide.');
    const nameError = checkFileName(rel);
    if (nameError && !nameError.includes('.jar')) throw new FileError(nameError);
    if (await exists(abs)) throw new FileError('Ce nom existe déjà.', 409);
    await mkdir(abs, { recursive: true });
    return { path: rel };
  }

  /** Renommer ou déplacer (la destination ne doit pas exister). */
  async move(serverId: string, from: string, to: string) {
    const jail = this.jail(serverId);
    const src = await jail.resolve(from);
    const dst = await jail.resolve(to);
    if (!src.rel || !dst.rel) throw new FileError('Impossible de déplacer la racine du serveur.');
    if (!(await exists(src.abs))) throw new FileError('Élément introuvable.', 404);
    if (await exists(dst.abs)) throw new FileError('La destination existe déjà.', 409);
    if (dst.rel === src.rel || dst.rel.startsWith(src.rel + '/')) throw new FileError('Impossible de déplacer un dossier dans lui-même.');
    const st = await lstat(src.abs);
    if (!st.isDirectory()) {
      const nameError = checkFileName(dst.rel);
      if (nameError) throw new FileError(nameError);
    }
    await mkdir(dirname(dst.abs), { recursive: true });
    await rename(src.abs, dst.abs);
    return { from: src.rel, to: dst.rel };
  }

  /** Écrit un fichier envoyé (flux) : nom vérifié, pas d'écrasement sauf demande, écriture atomique. */
  async upload(serverId: string, dir: string, filename: string, data: Readable, opts: { overwrite?: boolean } = {}) {
    const safeName = basename(filename.replace(/\\/g, '/'));
    const target = posix.join(dir || '', safeName);
    const { abs, rel } = await this.jail(serverId).resolve(target);
    const nameError = checkFileName(rel);
    if (nameError) throw new FileError(`${safeName} : ${nameError}`);
    const existing = await lstat(abs).catch(() => null);
    if (existing && !opts.overwrite) throw new FileError(`${safeName} existe déjà.`, 409);
    if (existing?.isDirectory()) throw new FileError(`${safeName} est un dossier.`, 409);
    await mkdir(dirname(abs), { recursive: true });
    const tmp = join(dirname(abs), `.${safeName}.mcd-upload-${randomBytes(4).toString('hex')}`);
    try {
      await pipeline(data, createWriteStream(tmp, { mode: 0o664 }));
      if ((data as Readable & { truncated?: boolean }).truncated) throw new FileError(`${safeName} dépasse la taille maximale autorisée.`, 413);
      await rename(tmp, abs);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
    return { path: rel };
  }

  // ── Corbeille ─────────────────────────────────────────────────────────
  async trash(serverId: string, paths: string[], by: string): Promise<string[]> {
    const jail = this.jail(serverId);
    const root = this.trashRoot(serverId);
    const done: string[] = [];
    for (const p of paths) {
      const { abs, rel } = await jail.resolve(p);
      if (!rel) throw new FileError('Impossible de supprimer la racine du serveur.');
      const st = await lstat(abs).catch(() => null);
      if (!st) continue;
      const id = `${Date.now()}-${randomBytes(3).toString('hex')}`;
      const slot = join(root, id);
      await mkdir(slot, { recursive: true });
      await moveAcross(abs, join(slot, 'contenu'));
      const meta: Omit<TrashItem, 'id'> = {
        originalPath: rel,
        type: st.isDirectory() ? 'dir' : 'file',
        size: st.isDirectory() ? 0 : st.size,
        deletedAt: new Date().toISOString(),
        deletedBy: by,
      };
      await writeFile(join(slot, 'meta.json'), JSON.stringify(meta));
      done.push(rel);
    }
    return done;
  }

  async trashList(serverId: string): Promise<TrashItem[]> {
    const root = this.trashRoot(serverId);
    const ids = await readdir(root).catch(() => []);
    const items: TrashItem[] = [];
    for (const id of ids) {
      try {
        const meta = JSON.parse(await readFile(join(root, id, 'meta.json'), 'utf8')) as Omit<TrashItem, 'id'>;
        items.push({ id, ...meta });
      } catch {
        /* entrée abîmée : ignorée */
      }
    }
    return items.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
  }

  async restore(serverId: string, id: string) {
    if (!/^\d+-[0-9a-f]{6}$/.test(id)) throw new FileError('Élément de corbeille invalide.');
    const slot = join(this.trashRoot(serverId), id);
    const meta = JSON.parse(await readFile(join(slot, 'meta.json'), 'utf8').catch(() => {
      throw new FileError('Élément introuvable dans la corbeille.', 404);
    })) as Omit<TrashItem, 'id'>;
    const { abs, rel } = await this.jail(serverId).resolve(meta.originalPath);
    if (await exists(abs)) throw new FileError(`« ${rel} » existe de nouveau : renomme-le avant de restaurer.`, 409);
    await mkdir(dirname(abs), { recursive: true });
    await moveAcross(join(slot, 'contenu'), abs);
    await rm(slot, { recursive: true, force: true });
    return { path: rel };
  }

  async purge(serverId: string, id?: string) {
    const root = this.trashRoot(serverId);
    if (id) {
      if (!/^\d+-[0-9a-f]{6}$/.test(id)) throw new FileError('Élément de corbeille invalide.');
      await rm(join(root, id), { recursive: true, force: true });
    } else {
      await rm(root, { recursive: true, force: true });
    }
  }

  /** Vide automatiquement ce qui est dans la corbeille depuis plus de 30 jours. */
  async purgeOld(serverId: string) {
    const limit = Date.now() - TRASH_DAYS * 86400_000;
    for (const item of await this.trashList(serverId)) {
      if (new Date(item.deletedAt).getTime() < limit) await this.purge(serverId, item.id);
    }
  }
}
