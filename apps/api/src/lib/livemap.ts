import { request } from 'node:http';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import type { FastifyReply } from 'fastify';
import type { LivemapStatus } from '@mcd/shared';
import type { Db } from '../db.js';
import { audit } from './audit.js';
import type { DockerClient } from './docker.js';
import type { FileService } from './files.js';
import type { Actor } from './servers.js';

const BLUEMAP_PORT = 8100;
const CONFIGS = ['plugins/BlueMap/core.conf', 'config/bluemap/core.conf'];
const PLUGIN_DIRS = ['plugins', 'mods'];

export class LivemapError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

/**
 * Carte en direct (BlueMap). Le serveur web de BlueMap (port 8100) n'est PAS publié :
 * le dashboard le relaie, derrière la connexion (seuls les comptes connectés le voient).
 */
export class LivemapService {
  constructor(
    private db: Db,
    private files: FileService,
    private docker: DockerClient,
  ) {}

  private async target(serverId: string) {
    const found = await this.docker.findServer(serverId);
    if (!found) throw new LivemapError('Serveur introuvable.', 404);
    const d = await this.docker.inspect(found.containerId);
    return { host: d.name, running: d.state === 'running', type: d.env.TYPE ?? 'VANILLA' };
  }

  private async configPath(serverId: string): Promise<string | null> {
    const jail = this.files.jail(serverId);
    for (const rel of CONFIGS) {
      const { abs } = await jail.resolve(rel);
      if (await readFile(abs, 'utf8').then(() => true, () => false)) return rel;
    }
    return null;
  }

  async status(serverId: string): Promise<LivemapStatus> {
    const t = await this.target(serverId);
    const jail = this.files.jail(serverId);
    let installed = false;
    for (const dir of PLUGIN_DIRS) {
      const { abs } = await jail.resolve(dir);
      const names = await readdir(abs).catch(() => [] as string[]);
      if (names.some((n) => /^bluemap.*\.jar$/i.test(n))) installed = true;
    }
    const configPath = await this.configPath(serverId);
    let acceptDownload: boolean | null = null;
    if (configPath) {
      const { abs } = await jail.resolve(configPath);
      const m = /^\s*accept-download\s*:\s*(true|false)/m.exec(await readFile(abs, 'utf8'));
      acceptDownload = m ? m[1] === 'true' : null;
    }
    const reachable = t.running && installed ? await this.ping(t.host) : false;
    return { supported: t.type !== 'VANILLA', serverType: t.type, installed, configPath, acceptDownload, running: t.running, reachable };
  }

  private ping(host: string): Promise<boolean> {
    return new Promise((resolve) => {
      const req = request({ host, port: BLUEMAP_PORT, path: '/', method: 'GET', timeout: 2000 }, (res) => {
        res.resume();
        resolve((res.statusCode ?? 500) < 500);
      });
      req.on('error', () => resolve(false));
      req.on('timeout', () => (req.destroy(), resolve(false)));
      req.end();
    });
  }

  /** BlueMap télécharge les textures du jeu chez Mojang : il faut l'accepter (une fois). */
  async acceptDownload(serverId: string, actor: Actor) {
    const rel = await this.configPath(serverId);
    if (!rel) throw new LivemapError('Configuration de BlueMap introuvable : démarre le serveur une fois avec BlueMap installé.', 409);
    const { abs } = await this.files.jail(serverId).resolve(rel);
    const text = await readFile(abs, 'utf8');
    if (!/^\s*accept-download\s*:/m.test(text)) throw new LivemapError('Réglage « accept-download » introuvable dans core.conf.', 409);
    await writeFile(abs, text.replace(/^(\s*accept-download\s*:\s*)false/m, '$1true'));
    audit(this.db, { category: 'settings', action: 'livemap_enabled', serverId, userId: actor.userId, username: actor.username, ip: actor.ip });
    return { ok: true };
  }

  /** Relaie une requête GET vers le serveur web de BlueMap (flux brut, compression comprise). */
  async proxy(serverId: string, path: string, query: string, reply: FastifyReply) {
    // Chemin propre : pas de « .. », caractères simples seulement
    if (path.length > 300 || !/^[A-Za-z0-9/_.\-~%@]*$/.test(path) || path.split('/').some((seg) => seg === '..' || seg === '.')) {
      throw new LivemapError('Chemin invalide.');
    }
    if (query.length > 300 || /[\r\n]/.test(query)) throw new LivemapError('Paramètres invalides.');
    const t = await this.target(serverId);
    if (!t.running) throw new LivemapError('Le serveur est arrêté : la carte n’est pas disponible.', 503);

    return new Promise<void>((resolve) => {
      const req = request({ host: t.host, port: BLUEMAP_PORT, path: `/${path}${query ? `?${query}` : ''}`, method: 'GET', timeout: 15_000, headers: { 'accept-encoding': 'gzip' } }, (res) => {
        const headers: Record<string, string> = {};
        for (const h of ['content-type', 'content-encoding', 'content-length', 'cache-control', 'etag', 'last-modified']) {
          const v = res.headers[h];
          if (typeof v === 'string') headers[h] = v;
        }
        reply
          .code(res.statusCode ?? 502)
          .headers(headers)
          // La carte s'affiche dans le dashboard (même origine) et a besoin de WebGL / workers
          .header('x-frame-options', 'SAMEORIGIN')
          .header('content-security-policy', "default-src 'self'; img-src 'self' data: blob:; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; connect-src 'self'; frame-ancestors 'self'")
          .send(res);
        res.on('end', () => resolve());
        res.on('error', () => resolve());
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', () => {
        if (!reply.sent) void reply.code(502).send({ error: 'livemap', message: 'BlueMap ne répond pas (premier démarrage en cours ?).' });
        resolve();
      });
      req.end();
    });
  }
}
