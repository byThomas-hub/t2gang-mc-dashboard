import { isIP } from 'node:net';
import { PLAYER_NAME_RE, type ConsoleLine, type PlayerActionRequest, type PlayerInfo, type PlayersResponse } from '@mcd/shared';
import type { Db } from '../db.js';
import { audit } from './audit.js';
import { FileError, type FileService } from './files.js';
import { PropertiesFile } from './properties.js';
import { parseListResponse } from './rcon.js';
import { ServerError, type Actor, type ServerManager } from './servers.js';

// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f]/;

/**
 * Qui est en ligne, et depuis quand : on suit les lignes de connexion et
 * déconnexion dans le flux des logs du serveur.
 */
class Presence {
  online = new Map<string, string>(); // pseudo → ISO de connexion

  constructor(servers: ServerManager, serverId: string) {
    const { backlog } = servers.logHub(serverId).subscribe((lines) => this.ingest(lines));
    this.ingest(backlog);
  }

  ingest(lines: ConsoleLine[]) {
    for (const { ts, text } of lines) {
      if (/Starting minecraft server|Stopping (the )?server/i.test(text)) {
        this.online.clear();
        continue;
      }
      let m = /: (?:System chat: )?([A-Za-z0-9_]{1,16}) joined the game/.exec(text);
      if (m) {
        this.online.set(m[1]!, ts);
        continue;
      }
      m = /: (?:System chat: )?([A-Za-z0-9_]{1,16}) left the game/.exec(text);
      if (m) this.online.delete(m[1]!);
    }
  }
}

interface JsonPlayer {
  uuid?: string;
  name?: string;
}

export class PlayerService {
  private presence = new Map<string, Presence>();

  constructor(
    private db: Db,
    private files: FileService,
    private servers: ServerManager,
  ) {}

  private presenceFor(serverId: string) {
    let p = this.presence.get(serverId);
    if (!p) {
      p = new Presence(this.servers, serverId);
      this.presence.set(serverId, p);
    }
    return p;
  }

  private async json<T>(serverId: string, path: string, fallback: T): Promise<T> {
    try {
      return JSON.parse((await this.files.read(serverId, path)).content) as T;
    } catch {
      return fallback;
    }
  }

  /** Temps de jeu et morts : world/players/stats (26.x) ou world/stats (anciennes versions). */
  private async stats(serverId: string, world: string) {
    const out = new Map<string, { play: number | null; deaths: number | null }>();
    for (const dir of [`${world}/players/stats`, `${world}/stats`]) {
      const listing = await this.files.list(serverId, dir).catch(() => null);
      if (!listing) continue;
      for (const e of listing.entries.filter((x) => x.name.endsWith('.json')).slice(0, 1000)) {
        const data = await this.json<{ stats?: Record<string, Record<string, number>> }>(serverId, e.path, {});
        const custom = data.stats?.['minecraft:custom'] ?? {};
        const ticks = custom['minecraft:play_time'] ?? custom['minecraft:play_one_minute'];
        out.set(e.name.replace(/\.json$/, '').toLowerCase(), {
          play: typeof ticks === 'number' ? Math.round(ticks / 20) : null,
          deaths: typeof custom['minecraft:deaths'] === 'number' ? custom['minecraft:deaths'] : 0,
        });
      }
      if (out.size) break;
    }
    return out;
  }

  async list(serverId: string): Promise<PlayersResponse> {
    const presence = this.presenceFor(serverId);
    const propsText = await this.files.read(serverId, 'server.properties').then((f) => f.content).catch(() => '');
    const props = new PropertiesFile(propsText);
    const world = (props.get('level-name') || 'world').replace(/\.\./g, '');

    const [cache, ops, whitelist, banned, bannedIps, stats] = await Promise.all([
      this.json<(JsonPlayer & { expiresOn?: string })[]>(serverId, 'usercache.json', []),
      this.json<(JsonPlayer & { level?: number })[]>(serverId, 'ops.json', []),
      this.json<JsonPlayer[]>(serverId, 'whitelist.json', []),
      this.json<(JsonPlayer & { reason?: string; source?: string; created?: string; expires?: string })[]>(serverId, 'banned-players.json', []),
      this.json<{ ip: string; reason?: string; source?: string; created?: string }[]>(serverId, 'banned-ips.json', []),
      this.stats(serverId, world),
    ]);

    const running = await this.servers.isRunning(serverId);
    let onlineNames: string[] = [];
    let max: number | null = Number(props.get('max-players')) || null;
    if (running) {
      try {
        const parsed = parseListResponse(await this.servers.exec(serverId, 'list'));
        if (parsed) {
          onlineNames = parsed.names;
          max = parsed.max;
        }
      } catch {
        /* RCON pas encore prêt */
      }
    }

    // Fusion de toutes les sources, clé = UUID si connu, sinon pseudo
    const byKey = new Map<string, PlayerInfo>();
    const keyOf = (p: JsonPlayer) => (p.uuid ?? p.name ?? '').toLowerCase();
    const get = (p: JsonPlayer): PlayerInfo | null => {
      if (!p.name && !p.uuid) return null;
      const k = keyOf(p);
      let info = byKey.get(k);
      if (!info) {
        // le même joueur peut apparaître avec seulement son pseudo dans une liste
        info = [...byKey.values()].find((x) => p.name && x.name.toLowerCase() === p.name.toLowerCase());
      }
      if (!info) {
        info = { uuid: p.uuid ?? null, name: p.name ?? '?', online: false, onlineSince: null, op: null, whitelisted: false, ban: null, playTimeSeconds: null, deaths: null, lastSeen: null };
        byKey.set(k, info);
      }
      if (!info.uuid && p.uuid) info.uuid = p.uuid;
      if (info.name === '?' && p.name) info.name = p.name;
      return info;
    };

    for (const c of cache) {
      const info = get(c);
      if (info && c.expiresOn) {
        // usercache garde chaque joueur un mois après sa dernière connexion
        // « 2026-12-20 11:30:00 +0100 » → « 2026-12-20T11:30:00+01:00 »
        const d = new Date(c.expiresOn.replace(/^(\S+) (\S+) ([+-]\d{2})(\d{2})$/, '$1T$2$3:$4'));
        if (!Number.isNaN(d.getTime())) info.lastSeen = new Date(d.getTime() - 30 * 86400_000).toISOString();
      }
    }
    for (const o of ops) {
      const info = get(o);
      if (info) info.op = o.level ?? 4;
    }
    for (const w of whitelist) {
      const info = get(w);
      if (info) info.whitelisted = true;
    }
    for (const b of banned) {
      const info = get(b);
      if (info) info.ban = { reason: b.reason ?? '', source: b.source ?? '', created: b.created ?? null, expires: b.expires && b.expires !== 'forever' ? b.expires : null };
    }
    for (const name of onlineNames) {
      const info = get({ name });
      if (info) {
        info.online = true;
        info.onlineSince = presence.online.get(name) ?? null;
      }
    }
    for (const info of byKey.values()) {
      const s = info.uuid ? stats.get(info.uuid.toLowerCase()) : undefined;
      if (s) {
        info.playTimeSeconds = s.play;
        info.deaths = s.deaths;
      }
    }

    const players = [...byKey.values()].sort(
      (a, b) => Number(b.online) - Number(a.online) || (b.lastSeen ?? '').localeCompare(a.lastSeen ?? '') || a.name.localeCompare(b.name),
    );
    return {
      running,
      whitelistEnabled: props.get('white-list') === 'true',
      max,
      players,
      bannedIps: bannedIps.map((b) => ({ ip: b.ip, reason: b.reason ?? '', created: b.created ?? null, source: b.source ?? '' })),
    };
  }

  /** Action rapide sur un joueur, toujours par RCON (le serveur applique et enregistre lui-même). */
  async action(serverId: string, req: PlayerActionRequest, actor: Actor) {
    const name = req.name?.trim() ?? '';
    const needsName = !['whitelist-on', 'whitelist-off', 'pardon-ip'].includes(req.action);
    if (needsName && !PLAYER_NAME_RE.test(name)) throw new FileError('Pseudo invalide (lettres, chiffres et _ ; 16 caractères max).');
    const reason = (req.reason ?? '').trim();
    const message = (req.message ?? '').trim();
    if (reason.length > 200 || CONTROL.test(reason)) throw new FileError('Raison : 200 caractères max, sur une ligne.');
    if (message.length > 256 || CONTROL.test(message)) throw new FileError('Message : 256 caractères max, sur une ligne.');

    let cmd: string;
    switch (req.action) {
      case 'op':
        cmd = `op ${name}`;
        break;
      case 'deop':
        cmd = `deop ${name}`;
        break;
      case 'whitelist-add':
        cmd = `whitelist add ${name}`;
        break;
      case 'whitelist-remove':
        cmd = `whitelist remove ${name}`;
        break;
      case 'whitelist-on':
        cmd = 'whitelist on';
        break;
      case 'whitelist-off':
        cmd = 'whitelist off';
        break;
      case 'kick':
        cmd = reason ? `kick ${name} ${reason}` : `kick ${name}`;
        break;
      case 'ban':
        cmd = reason ? `ban ${name} ${reason}` : `ban ${name}`;
        break;
      case 'pardon':
        cmd = `pardon ${name}`;
        break;
      case 'pardon-ip': {
        const ip = req.ip?.trim() ?? '';
        if (!isIP(ip)) throw new FileError('Adresse IP invalide.');
        cmd = `pardon-ip ${ip}`;
        break;
      }
      case 'msg':
        if (!message) throw new FileError('Message vide.');
        cmd = `tell ${name} ${message}`;
        break;
      default:
        throw new FileError('Action inconnue.');
    }

    if (!(await this.servers.isRunning(serverId))) {
      throw new ServerError('Le serveur est arrêté : démarre-le pour appliquer cette action.', 409);
    }
    const response = await this.servers.exec(serverId, cmd);
    audit(this.db, {
      category: 'players',
      action: req.action,
      serverId,
      userId: actor.userId,
      username: actor.username,
      ip: actor.ip,
      details: { player: name || undefined, ip: req.ip, reason: reason || undefined, message: message || undefined, response: response.slice(0, 300) },
    });
    return { response };
  }
}
