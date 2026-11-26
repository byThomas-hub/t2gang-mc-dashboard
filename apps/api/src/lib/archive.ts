import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, readdir, rm } from 'node:fs/promises';
import { dirname, join, posix, relative } from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import * as tar from 'tar';
import yauzl from 'yauzl';
import yazl from 'yazl';
import type { ArchiveFormat } from '@mcd/shared';
import { checkFileName } from './file-policy.js';
import { FileError, type FileService } from './files.js';
import { normalizeRel } from './safe-path.js';

const MAX_ENTRIES = 200_000;
const MAX_TOTAL_BYTES = 20 * 1024 ** 3; // 20 Go décompressés maximum (bombe zip)

/** Liste récursive des fichiers d'un dossier : [chemin absolu, chemin dans l'archive]. */
async function walkFiles(abs: string, prefix: string, out: [string, string][]) {
  const st = await lstat(abs);
  if (st.isSymbolicLink()) return; // jamais de lien dans une archive
  if (st.isDirectory()) {
    for (const name of await readdir(abs)) await walkFiles(join(abs, name), prefix ? `${prefix}/${name}` : name, out);
  } else if (st.isFile()) {
    out.push([abs, prefix]);
  }
  if (out.length > MAX_ENTRIES) throw new FileError('Trop de fichiers à compresser.', 413);
}

/** Flux zip d'un ou plusieurs éléments (téléchargement d'un dossier). */
export async function zipStream(items: { abs: string; name: string }[]): Promise<Readable> {
  const files: [string, string][] = [];
  for (const it of items) await walkFiles(it.abs, it.name, files);
  const zip = new yazl.ZipFile();
  for (const [abs, name] of files) zip.addReadStream(createReadStream(abs), name);
  zip.end();
  const out = new PassThrough();
  zip.outputStream.pipe(out);
  return out;
}

export class ArchiveService {
  constructor(private files: FileService) {}

  /** Compresse des éléments d'un même dossier en une archive placée dans ce dossier. */
  async compress(serverId: string, paths: string[], destName: string, format: ArchiveFormat) {
    if (paths.length === 0) throw new FileError('Rien à compresser.');
    const jail = this.files.jail(serverId);
    const resolved = await Promise.all(paths.map((p) => jail.resolve(p)));
    if (resolved.some((r) => !r.rel)) throw new FileError('Impossible de compresser la racine entière : sélectionne des éléments.');
    const parent = posix.dirname(resolved[0]!.rel);
    const ext = format === 'zip' ? '.zip' : '.tar.gz';
    const name = destName.endsWith(ext) ? destName : `${destName}${ext}`;
    const dest = await jail.resolve(parent === '.' ? name : `${parent}/${name}`);
    const nameError = checkFileName(dest.rel);
    if (nameError) throw new FileError(nameError);
    if (await lstat(dest.abs).catch(() => null)) throw new FileError('Une archive porte déjà ce nom.', 409);

    try {
      if (format === 'zip') {
        await pipeline(await zipStream(resolved.map((r) => ({ abs: r.abs, name: posix.basename(r.rel) }))), createWriteStream(dest.abs));
      } else {
        const cwd = dirname(resolved[0]!.abs);
        await tar.c(
          { gzip: true, file: dest.abs, cwd, portable: true, follow: false, filter: (_p, st) => !('isSymbolicLink' in st && st.isSymbolicLink()) },
          resolved.map((r) => relative(cwd, r.abs)),
        );
      }
    } catch (err) {
      await rm(dest.abs, { force: true });
      throw err;
    }
    return { path: dest.rel };
  }

  /**
   * Extrait une archive dans un dossier du serveur. Chaque entrée est vérifiée :
   * pas de chemin qui sort du dossier (« zip slip »), pas de lien symbolique,
   * pas d'exécutable, et une taille totale plafonnée (bombe de décompression).
   */
  async extract(serverId: string, archivePath: string, destDir: string) {
    const jail = this.files.jail(serverId);
    const archive = await jail.resolve(archivePath);
    const dest = await jail.resolve(destDir);
    const lower = archive.rel.toLowerCase();
    await mkdir(dest.abs, { recursive: true });

    /** Vérifie une entrée et renvoie son chemin relatif à la racine du serveur. */
    const checkEntry = (name: string, isDir = false): string => {
      if (name.startsWith('/') || /^[a-zA-Z]:/.test(name) || /(^|[\\/])\.\.([\\/]|$)/.test(name)) {
        throw new FileError(`Entrée d’archive dangereuse refusée : ${name}`);
      }
      const rel = normalizeRel(name);
      if (!rel) throw new FileError(`Entrée d’archive invalide : ${name}`);
      const full = dest.rel ? `${dest.rel}/${rel}` : rel;
      if (!isDir) {
        const err = checkFileName(full);
        if (err) throw new FileError(`${rel} : ${err}`);
      }
      return full;
    };

    if (lower.endsWith('.zip')) return this.extractZip(serverId, archive.abs, checkEntry);
    if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz') || lower.endsWith('.tar')) {
      return this.extractTar(archive.abs, dest.abs, checkEntry);
    }
    throw new FileError('Formats acceptés : .zip, .tar.gz, .tgz, .tar.');
  }

  private extractZip(serverId: string, file: string, checkEntry: (n: string, isDir?: boolean) => string): Promise<{ files: number }> {
    const jail = this.files.jail(serverId);
    return new Promise((resolve, reject) => {
      yauzl.open(file, { lazyEntries: true, strictFileNames: true, validateEntrySizes: true }, (err, zip) => {
        if (err || !zip) return reject(new FileError(`Archive zip illisible : ${err?.message ?? 'inconnue'}`));
        let count = 0;
        let total = 0;
        const fail = (e: unknown) => {
          zip.close();
          reject(e);
        };
        zip.on('error', fail);
        zip.on('end', () => resolve({ files: count }));
        zip.on('entry', (entry: yauzl.Entry) => {
          (async () => {
            if (++count > MAX_ENTRIES) throw new FileError('Archive avec trop de fichiers.', 413);
            total += entry.uncompressedSize;
            if (total > MAX_TOTAL_BYTES) throw new FileError('Archive trop volumineuse une fois décompressée.', 413);
            // Les liens symboliques sont refusés (attribut Unix S_IFLNK)
            if (((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000) throw new FileError(`Lien symbolique refusé : ${entry.fileName}`);
            const isDir = entry.fileName.endsWith('/');
            const target = await jail.resolve(checkEntry(entry.fileName, isDir));
            if (isDir) {
              await mkdir(target.abs, { recursive: true });
              zip.readEntry();
              return;
            }
            if (await lstat(target.abs).catch(() => null)) throw new FileError(`« ${target.rel} » existe déjà : extraction annulée.`, 409);
            await mkdir(dirname(target.abs), { recursive: true });
            const stream = await new Promise<Readable>((res, rej) => zip.openReadStream(entry, (e, s) => (e || !s ? rej(e) : res(s))));
            await pipeline(stream, createWriteStream(target.abs, { mode: 0o664 }));
            zip.readEntry();
          })().catch(fail);
        });
        zip.readEntry();
      });
    });
  }

  private async extractTar(file: string, destAbs: string, checkEntry: (n: string, isDir?: boolean) => string) {
    // 1re passe : on vérifie TOUTES les entrées avant d'écrire quoi que ce soit.
    let count = 0;
    let total = 0;
    let problem: Error | null = null;
    await tar.t({
      file,
      onReadEntry: (entry) => {
        if (problem) return;
        try {
          if (++count > MAX_ENTRIES) throw new FileError('Archive avec trop de fichiers.', 413);
          total += entry.size ?? 0;
          if (total > MAX_TOTAL_BYTES) throw new FileError('Archive trop volumineuse une fois décompressée.', 413);
          if (entry.type !== 'File' && entry.type !== 'Directory' && entry.type !== 'OldFile') {
            throw new FileError(`Entrée refusée (${entry.type}) : ${entry.path}`);
          }
          checkEntry(entry.path, entry.type === 'Directory');
        } catch (err) {
          problem = err as Error;
        }
      },
    });
    if (problem) throw problem;
    // 2e passe : extraction, sans liens, sans écraser, sans conserver les droits d'origine
    await tar.x({
      file,
      cwd: destAbs,
      keep: true,
      preservePaths: false,
      noChmod: true,
      preserveOwner: false,
      filter: (_p, entry) => 'type' in entry && (entry.type === 'File' || entry.type === 'Directory' || entry.type === 'OldFile'),
    });
    return { files: count };
  }
}
