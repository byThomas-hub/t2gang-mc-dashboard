import { createReadStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { createGunzip } from 'node:zlib';
import type { LogContent, LogFileInfo } from '@mcd/shared';
import type { Db } from '../db.js';
import { audit } from './audit.js';
import { FileError, type FileService } from './files.js';
import type { Actor } from './servers.js';

const MAX_READ = 20 * 1024 * 1024; // 20 Mo de texte au maximum dans le navigateur
const MCLOGS_MAX = 10 * 1024 * 1024;
const LOG_NAME = /^[A-Za-z0-9._-]+\.(log|log\.gz|txt)$/;

/** Fichiers de logs (logs/) et rapports de crash (crash-reports/) d'un serveur. */
export class LogFileService {
  constructor(
    private db: Db,
    private files: FileService,
  ) {}

  private dirOf(kind: 'log' | 'crash') {
    return kind === 'log' ? 'logs' : 'crash-reports';
  }

  async list(serverId: string): Promise<LogFileInfo[]> {
    const out: LogFileInfo[] = [];
    for (const kind of ['log', 'crash'] as const) {
      const listing = await this.files.list(serverId, this.dirOf(kind)).catch(() => null);
      for (const e of listing?.entries ?? []) {
        if (e.type !== 'file' || !LOG_NAME.test(e.name)) continue;
        out.push({ name: e.name, kind, size: e.size, mtime: e.mtime });
      }
    }
    // latest.log d'abord, puis du plus récent au plus ancien
    return out.sort((a, b) => (a.name === 'latest.log' ? -1 : b.name === 'latest.log' ? 1 : b.mtime.localeCompare(a.mtime)));
  }

  private async resolve(serverId: string, kind: 'log' | 'crash', name: string) {
    if (!LOG_NAME.test(name)) throw new FileError('Nom de fichier de log invalide.');
    const { abs } = await this.files.jail(serverId).resolve(`${this.dirOf(kind)}/${name}`);
    const st = await stat(abs).catch(() => null);
    if (!st?.isFile()) throw new FileError('Log introuvable.', 404);
    return { abs, size: st.size };
  }

  /** Texte du log. Un .gz est décompressé à la volée ; au-delà de 20 Mo on garde la fin. */
  async read(serverId: string, kind: 'log' | 'crash', name: string): Promise<LogContent> {
    const { abs, size } = await this.resolve(serverId, kind, name);
    let buf: Buffer;
    let truncated = false;
    if (name.endsWith('.gz')) {
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const c of createReadStream(abs).pipe(createGunzip()) as AsyncIterable<Buffer>) {
        chunks.push(c);
        total += c.length;
        // on garde une fenêtre glissante des 20 derniers Mo
        while (total - (chunks[0]?.length ?? 0) > MAX_READ) {
          total -= chunks.shift()!.length;
          truncated = true;
        }
      }
      buf = Buffer.concat(chunks);
    } else if (size > MAX_READ) {
      const fh = await open(abs, 'r');
      buf = Buffer.alloc(MAX_READ);
      await fh.read(buf, 0, MAX_READ, size - MAX_READ);
      await fh.close();
      truncated = true;
    } else {
      const fh = await open(abs, 'r');
      buf = Buffer.alloc(size);
      await fh.read(buf, 0, size, 0);
      await fh.close();
    }
    let content = buf.toString('utf8');
    if (truncated) content = content.slice(content.indexOf('\n') + 1); // pas de ligne coupée au début
    return { name, kind, content, truncated, size };
  }

  async openRaw(serverId: string, kind: 'log' | 'crash', name: string) {
    const { abs, size } = await this.resolve(serverId, kind, name);
    return { stream: createReadStream(abs), size };
  }

  /**
   * Publie un log sur mclo.gs (service public spécialisé Minecraft, qui masque
   * les adresses IP). L'utilisateur confirme dans l'interface : le lien est public.
   */
  async share(serverId: string, kind: 'log' | 'crash', name: string, actor: Actor) {
    const log = await this.read(serverId, kind, name);
    let content = log.content;
    if (Buffer.byteLength(content) > MCLOGS_MAX) content = content.slice(-MCLOGS_MAX);
    const res = await fetch('https://api.mclo.gs/1/log', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'T2GANG-MC-Dashboard/1.0' },
      body: new URLSearchParams({ content }),
      signal: AbortSignal.timeout(30_000),
    }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as { success?: boolean; url?: string; error?: string } | null;
    if (!res?.ok || !data?.success || !data.url) {
      throw new FileError(`mclo.gs n’a pas accepté le log${data?.error ? ` : ${data.error}` : ''}.`, 502);
    }
    audit(this.db, { category: 'logs', action: 'log_shared', serverId, userId: actor.userId, username: actor.username, ip: actor.ip, details: { file: `${this.dirOf(kind)}/${name}`, url: data.url } });
    return { url: data.url };
  }
}
