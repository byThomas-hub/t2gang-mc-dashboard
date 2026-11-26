import type { FastifyBaseLogger } from 'fastify';
import {
  DEFAULT_RESTART_MESSAGE,
  DEFAULT_STOP_MESSAGE,
  type CountdownMode,
  type PendingPowerAction,
  type PowerAction,
  type ServerMetaUpdate,
  type ServerStatus,
} from '@mcd/shared';
import type { Db } from '../db.js';
import { audit } from './audit.js';
import type { DockerClient } from './docker.js';
import { LogHub } from './log-hub.js';
import { detectVersion, readAllLines } from './logs.js';
import { parseListResponse, sanitizeCommand } from './rcon.js';

export interface Rcon {
  send(command: string): Promise<string>;
  close(): void;
}
export type RconFactory = (host: string, port: number) => Rcon;

export interface Actor {
  userId: number;
  username: string;
  ip: string;
}

export class ServerError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

interface MetaRow {
  server_id: string;
  public_host: string | null;
  custom_address: string | null;
  restart_message: string | null;
  stop_message: string | null;
  countdown_mode: CountdownMode | null;
}

interface Pending extends PendingPowerAction {
  timers: NodeJS.Timeout[];
}

const MAX_DELAY = 600;

/** Paliers annoncés en jeu : 60, 30, 15, 10, 5, 4, 3, 2, 1 secondes (selon le délai choisi). */
export function countdownTicks(delay: number): number[] {
  return [...new Set([delay, 300, 120, 60, 30, 15, 10, 5, 4, 3, 2, 1].filter((t) => t > 0 && t <= delay))].sort(
    (a, b) => b - a,
  );
}

/** Commande en jeu pour un message de compte à rebours. JSON.stringify empêche toute injection. */
export function countdownCommand(mode: CountdownMode, template: string, seconds: number): string {
  const text = template.replace(/\$x/g, String(seconds));
  return mode === 'say' ? `say ${text}` : `tellraw @a ${JSON.stringify({ text, color: 'gold', bold: false })}`;
}

export class ServerManager {
  private rcons = new Map<string, Rcon>();
  private hubs = new Map<string, LogHub>();
  private pending = new Map<string, Pending>();
  private versionCache = new Map<string, string | null>();
  private statsCache = new Map<string, { at: number; value: ServerStatus['resources'] }>();

  constructor(
    private db: Db,
    private docker: DockerClient,
    private rconFactory: RconFactory,
    private defaults: { publicHost: string },
    private log: FastifyBaseLogger,
  ) {}

  // ── Réglages du dashboard par serveur ─────────────────────────────────
  private meta(serverId: string) {
    const row = this.db.prepare('SELECT * FROM server_meta WHERE server_id = ?').get(serverId) as MetaRow | undefined;
    return {
      publicHost: row?.public_host || this.defaults.publicHost,
      customAddress: row?.custom_address || null,
      restartMessage: row?.restart_message || DEFAULT_RESTART_MESSAGE,
      stopMessage: row?.stop_message || DEFAULT_STOP_MESSAGE,
      countdownMode: row?.countdown_mode || ('tellraw' as CountdownMode),
    };
  }

  async updateMeta(serverId: string, update: ServerMetaUpdate, actor: Actor) {
    await this.requireServer(serverId);
    const before = this.meta(serverId);
    const after = { ...before };
    if (update.publicHost !== undefined) after.publicHost = update.publicHost;
    if (update.customAddress !== undefined) after.customAddress = update.customAddress;
    if (update.restartMessage !== undefined) after.restartMessage = update.restartMessage;
    if (update.stopMessage !== undefined) after.stopMessage = update.stopMessage;
    if (update.countdownMode !== undefined) after.countdownMode = update.countdownMode;
    this.db
      .prepare(
        `INSERT INTO server_meta (server_id, public_host, custom_address, restart_message, stop_message, countdown_mode, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(server_id) DO UPDATE SET public_host = excluded.public_host, custom_address = excluded.custom_address,
           restart_message = excluded.restart_message, stop_message = excluded.stop_message,
           countdown_mode = excluded.countdown_mode, updated_at = excluded.updated_at`,
      )
      .run(serverId, after.publicHost, after.customAddress, after.restartMessage, after.stopMessage, after.countdownMode, Date.now());
    audit(this.db, {
      category: 'settings',
      action: 'server_meta_updated',
      serverId,
      userId: actor.userId,
      username: actor.username,
      ip: actor.ip,
      details: { before, after },
    });
  }

  // ── Accès aux conteneurs ──────────────────────────────────────────────
  private async requireServer(serverId: string) {
    const found = await this.docker.findServer(serverId);
    if (!found) throw new ServerError('Serveur introuvable.', 404);
    return found;
  }

  private rconFor(serverId: string, host: string, env: Record<string, string>): Rcon {
    const port = Number(env.RCON_PORT ?? 25575);
    const key = `${serverId}|${host}|${port}`;
    let client = this.rcons.get(key);
    if (!client) {
      for (const [k, c] of this.rcons) {
        if (k.startsWith(`${serverId}|`)) {
          c.close();
          this.rcons.delete(k);
        }
      }
      client = this.rconFactory(host, port);
      this.rcons.set(key, client);
    }
    return client;
  }

  private async rcon(serverId: string): Promise<Rcon> {
    const found = await this.requireServer(serverId);
    if (found.summary.state !== 'running') throw new ServerError('Le serveur est arrêté.', 409);
    const details = await this.docker.inspect(found.containerId);
    return this.rconFor(serverId, details.name, details.env);
  }

  logHub(serverId: string): LogHub {
    let hub = this.hubs.get(serverId);
    if (!hub) {
      hub = new LogHub(serverId, this.docker, this.log);
      this.hubs.set(serverId, hub);
    }
    return hub;
  }

  // ── Statut ────────────────────────────────────────────────────────────
  async status(serverId: string): Promise<ServerStatus> {
    const found = await this.requireServer(serverId);
    const d = await this.docker.inspect(found.containerId);
    const meta = this.meta(serverId);
    const running = d.state === 'running';

    const [resources, players, version] = await Promise.all([
      running ? this.resources(found.containerId, d) : Promise.resolve(null),
      running ? this.players(serverId, d) : Promise.resolve(null),
      running ? this.version(found.containerId, d) : Promise.resolve(null),
    ]);

    const pending = this.pending.get(serverId);
    return {
      id: serverId,
      name: found.summary.name,
      containerId: d.id.slice(0, 12),
      state: d.state,
      health: d.health,
      startedAt: d.startedAt,
      type: d.env.TYPE ?? 'VANILLA',
      version,
      requestedVersion: d.env.VERSION ?? 'LATEST',
      address: { host: meta.publicHost, port: d.hostPort, custom: meta.customAddress },
      resources,
      players: players ?? null,
      rconAvailable: players !== undefined && players !== null,
      pendingAction: pending ? { action: pending.action, executeAt: pending.executeAt, requestedBy: pending.requestedBy } : null,
      countdown: { restartMessage: meta.restartMessage, stopMessage: meta.stopMessage, mode: meta.countdownMode },
    };
  }

  private async resources(containerId: string, d: Awaited<ReturnType<DockerClient['inspect']>>) {
    const cached = this.statsCache.get(containerId);
    if (cached && Date.now() - cached.at < 2500) return cached.value;
    const s = await this.docker.stats(containerId).catch(() => null);
    const value: ServerStatus['resources'] = s
      ? {
          cpuPercent: Math.round(s.cpuPercent * 10) / 10,
          cpuCores: d.nanoCpus > 0 ? d.nanoCpus / 1e9 : s.cpuCores,
          memoryUsedBytes: s.memoryUsed,
          memoryAllocatedBytes: parseMemory(d.env.MAX_MEMORY ?? d.env.MEMORY),
          memoryLimitBytes: d.memoryLimit > 0 ? d.memoryLimit : s.memoryLimit,
        }
      : null;
    this.statsCache.set(containerId, { at: Date.now(), value });
    return value;
  }

  private async players(serverId: string, d: Awaited<ReturnType<DockerClient['inspect']>>) {
    try {
      const res = await this.rconFor(serverId, d.name, d.env).send('list');
      return parseListResponse(res);
    } catch {
      return null; // serveur en cours de démarrage : RCON pas encore prêt
    }
  }

  private async version(containerId: string, d: Awaited<ReturnType<DockerClient['inspect']>>) {
    const key = `${containerId}|${d.startedAt}`;
    if (this.versionCache.has(key) && this.versionCache.get(key)) return this.versionCache.get(key)!;
    try {
      // La version est annoncée dans les premières minutes après le démarrage.
      const since = d.startedAt ? new Date(d.startedAt) : new Date(Date.now() - 3600_000);
      const until = new Date(since.getTime() + 15 * 60_000);
      const stream = await this.docker.logs(containerId, {
        follow: false,
        since: String(Math.floor(since.getTime() / 1000)),
        until: String(Math.ceil(until.getTime() / 1000)),
      });
      const version = detectVersion(await readAllLines(stream, !d.tty));
      this.versionCache.set(key, version);
      return version;
    } catch {
      return null;
    }
  }

  // ── Commandes ─────────────────────────────────────────────────────────
  /** Commande RCON pour un usage interne (l'appelant journalise lui-même l'action). */
  async exec(serverId: string, command: string): Promise<string> {
    const cmd = sanitizeCommand(command);
    const rcon = await this.rcon(serverId);
    try {
      return await rcon.send(cmd);
    } catch (err) {
      throw new ServerError((err as Error).message, 502);
    }
  }

  async isRunning(serverId: string): Promise<boolean> {
    const found = await this.docker.findServer(serverId).catch(() => null);
    return found?.summary.state === 'running';
  }

  async command(serverId: string, command: string, actor: Actor): Promise<string> {
    const cmd = sanitizeCommand(command);
    const rcon = await this.rcon(serverId);
    audit(this.db, { category: 'console', action: 'command', serverId, userId: actor.userId, username: actor.username, ip: actor.ip, details: { command: cmd } });
    try {
      return await rcon.send(cmd);
    } catch (err) {
      throw new ServerError((err as Error).message, 502);
    }
  }

  // ── Démarrer / arrêter / redémarrer / tuer ────────────────────────────
  async power(serverId: string, action: PowerAction, delaySeconds: number, actor: Actor) {
    const found = await this.requireServer(serverId);
    const running = found.summary.state === 'running' || found.summary.state === 'restarting';
    if (action === 'start' && running) throw new ServerError('Le serveur est déjà démarré.', 409);
    if ((action === 'stop' || action === 'kill') && !running) throw new ServerError('Le serveur est déjà arrêté.', 409);

    const delay = Math.max(0, Math.min(MAX_DELAY, Math.floor(delaySeconds)));
    if (delay > 0 && (action === 'stop' || action === 'restart') && found.summary.state === 'running') {
      return this.schedule(serverId, action, delay, actor);
    }

    this.cancelPending(serverId); // une action immédiate remplace une action programmée
    audit(this.db, { category: 'server', action, serverId, userId: actor.userId, username: actor.username, ip: actor.ip });
    try {
      await this.docker.power(found.containerId, action);
    } catch (err) {
      throw new ServerError(`Docker a refusé l'action : ${(err as Error).message}`, 502);
    }
    this.statsCache.delete(found.containerId);
    return { scheduled: false as const };
  }

  private schedule(serverId: string, action: 'stop' | 'restart', delay: number, actor: Actor) {
    this.cancelPending(serverId);
    const meta = this.meta(serverId);
    const template = action === 'restart' ? meta.restartMessage : meta.stopMessage;
    const start = Date.now();
    const executeAt = new Date(start + delay * 1000).toISOString();
    const timers: NodeJS.Timeout[] = [];

    for (const t of countdownTicks(delay)) {
      timers.push(
        setTimeout(() => {
          this.rcon(serverId)
            .then((r) => r.send(countdownCommand(meta.countdownMode, template, t)))
            .catch(() => undefined);
        }, (delay - t) * 1000),
      );
    }
    timers.push(
      setTimeout(async () => {
        this.pending.delete(serverId);
        try {
          const found = await this.requireServer(serverId);
          await this.docker.power(found.containerId, action);
        } catch (err) {
          this.log.error({ serverId, action, err: (err as Error).message }, 'action programmée en échec');
        }
      }, delay * 1000),
    );
    for (const t of timers) t.unref();

    this.pending.set(serverId, { action, executeAt, requestedBy: actor.username, timers });
    audit(this.db, {
      category: 'server',
      action: `${action}_scheduled`,
      serverId,
      userId: actor.userId,
      username: actor.username,
      ip: actor.ip,
      details: { delaySeconds: delay },
    });
    return { scheduled: true as const, executeAt };
  }

  private cancelPending(serverId: string): Pending | undefined {
    const p = this.pending.get(serverId);
    if (p) {
      for (const t of p.timers) clearTimeout(t);
      this.pending.delete(serverId);
    }
    return p;
  }

  async cancel(serverId: string, actor: Actor) {
    const p = this.cancelPending(serverId);
    if (!p) throw new ServerError('Aucune action programmée.', 404);
    const meta = this.meta(serverId);
    const text = p.action === 'restart' ? 'Redémarrage annulé.' : 'Arrêt annulé.';
    this.rcon(serverId)
      .then((r) => r.send(meta.countdownMode === 'say' ? `say ${text}` : `tellraw @a ${JSON.stringify({ text, color: 'green' })}`))
      .catch(() => undefined);
    audit(this.db, { category: 'server', action: `${p.action}_cancelled`, serverId, userId: actor.userId, username: actor.username, ip: actor.ip });
  }

  close() {
    for (const p of this.pending.values()) for (const t of p.timers) clearTimeout(t);
    for (const r of this.rcons.values()) r.close();
    for (const h of this.hubs.values()) h.stop();
  }
}

/** « 4G », « 2048M », « 512m » → octets */
export function parseMemory(value: string | undefined): number | null {
  if (!value) return null;
  const m = /^(\d+(?:\.\d+)?)([kmgt])?b?$/i.exec(value.trim());
  if (!m) return null;
  const units: Record<string, number> = { k: 1024, m: 1024 ** 2, g: 1024 ** 3, t: 1024 ** 4 };
  return Math.round(Number(m[1]) * (units[(m[2] ?? '').toLowerCase()] ?? 1));
}
