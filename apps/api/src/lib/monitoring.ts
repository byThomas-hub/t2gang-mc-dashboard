import { readFile, statfs } from 'node:fs/promises';
import os from 'node:os';
import type { FastifyBaseLogger } from 'fastify';
import { METRIC_RANGE_MS, tpsFromMspt, type DiskUsage, type HostStats, type MetricPoint, type MetricRange, type MetricsResponse, type ServerEvent } from '@mcd/shared';
import type { Db } from '../db.js';
import { onAudit } from './audit.js';
import type { DockerClient } from './docker.js';
import { discordSafe, type Notifier } from './notify.js';
import { parseListResponse } from './rcon.js';
import type { ServerManager } from './servers.js';

const HOST = '_host';
const KEEP_METRICS_MS = 14 * 86400_000;
const KEEP_EVENTS_MS = 90 * 86400_000;
const TPS_ALERT_AFTER = 2 * 60_000;
const MEMORY_ALERT_AFTER = 5 * 60_000;
const DISK_ALERT_EVERY = 6 * 3600_000;

/** « Average time per tick: 0.5ms » (réponse de /tick query, Vanilla 1.20.3+ et Paper). */
export function parseTickQuery(text: string): { mspt: number; tps: number } | null {
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/\x1b\[[0-9;]*m|§./g, '');
  const m = /Average time per tick:\s*([\d.]+)\s*ms/i.exec(clean);
  if (!m) return null;
  const mspt = Number(m[1]);
  if (!Number.isFinite(mspt)) return null;
  // Jeu ralenti exprès (/tick rate) : on se base sur la cadence voulue
  const rate = Number(/Target tick rate:\s*([\d.]+)/i.exec(clean)?.[1] ?? 20);
  return { mspt, tps: Math.min(rate || 20, tpsFromMspt(mspt)) };
}

interface ServerWatch {
  running: boolean | null;
  startedAt: string | null;
  players: Set<string> | null;
  lowTpsSince: number | null;
  tpsAlerted: boolean;
  memHighSince: number | null;
  memAlerted: boolean;
}

/**
 * Relève toutes les 30 s : CPU, RAM, joueurs et TPS de chaque serveur, et les
 * ressources de la machine. Détecte démarrages, arrêts, plantages, connexions,
 * et prévient sur Discord (via le Notifier) quand quelque chose cloche.
 */
export class MonitoringService {
  private timer?: NodeJS.Timeout;
  private watch = new Map<string, ServerWatch>();
  /** Arrêt / redémarrage demandé (dashboard, tâche, agent) : jusqu'à quand ce n'est pas un plantage */
  private intentUntil = new Map<string, number>();
  private cpuPrev: { idle: number; total: number } | null = null;
  private lastHostCpu: number | null = null;
  private diskAlertAt = new Map<string, number>();
  private lastPrune = 0;
  private unsubscribe: () => void;
  private ticking = false;

  constructor(
    private db: Db,
    private docker: DockerClient,
    private servers: ServerManager,
    private notifier: Notifier,
    private log: FastifyBaseLogger,
    private disks: { label: string; path: string }[],
    private intervalMs = 30_000,
  ) {
    this.unsubscribe = onAudit((e) => {
      if (!e.serverId) return;
      const d = (e.details ?? {}) as { delaySeconds?: number };
      let until = 0;
      if (['start', 'stop', 'restart', 'kill'].includes(e.action)) until = e.at + 3 * 60_000;
      else if (e.action === 'stop_scheduled' || e.action === 'restart_scheduled') until = e.at + (Number(d.delaySeconds) || 0) * 1000 + 3 * 60_000;
      else if (e.action === 'server_config_updated' || e.action === 'backup_restored') until = e.at + 5 * 60_000;
      if (until) this.intentUntil.set(e.serverId, Math.max(until, this.intentUntil.get(e.serverId) ?? 0));
    });
  }

  /** Un arrêt est attendu (recréation par l'agent…) : pas d'alerte « plantage » d'ici là. */
  expectDowntime(serverId: string, ms: number) {
    this.intentUntil.set(serverId, Math.max(Date.now() + ms, this.intentUntil.get(serverId) ?? 0));
  }

  start() {
    this.cpuPrev = this.readCpu();
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref();
    setTimeout(() => void this.tick(), 5000).unref();
  }

  stop() {
    clearInterval(this.timer);
    this.unsubscribe();
  }

  async tick(now = Date.now()) {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const list = await this.docker.listServers().catch(() => []);
      for (const s of list) await this.sampleServer(s.id, now).catch((err: Error) => this.log.debug({ err: err.message, server: s.id }, 'relevé impossible'));
      await this.sampleHost(now).catch((err: Error) => this.log.debug({ err: err.message }, 'relevé machine impossible'));
      if (now - this.lastPrune > 3600_000) {
        this.lastPrune = now;
        this.db.prepare('DELETE FROM metrics WHERE t < ?').run(now - KEEP_METRICS_MS);
        this.db.prepare('DELETE FROM server_events WHERE t < ?').run(now - KEEP_EVENTS_MS);
      }
    } finally {
      this.ticking = false;
    }
  }

  // ── Serveurs ──────────────────────────────────────────────────────────
  private event(serverId: string, t: number, kind: ServerEvent['kind'], detail: string | null) {
    this.db.prepare('INSERT INTO server_events (server_id, t, kind, detail) VALUES (?, ?, ?, ?)').run(serverId, t, kind, detail);
  }

  async sampleServer(serverId: string, now = Date.now()) {
    const st = await this.servers.status(serverId);
    const w: ServerWatch = this.watch.get(serverId) ?? { running: null, startedAt: null, players: null, lowTpsSince: null, tpsAlerted: false, memHighSince: null, memAlerted: false };
    this.watch.set(serverId, w);
    const running = st.state === 'running';
    const intended = (this.intentUntil.get(serverId) ?? 0) > now;

    // Démarrage / arrêt / plantage
    if (w.running !== null) {
      if (!w.running && running) {
        this.event(serverId, now, 'start', null);
        this.notifier.notify({ event: 'server_start', title: 'Serveur démarré', description: st.version ? `Minecraft ${discordSafe(st.version)}` : undefined, serverId });
      } else if (w.running && !running) {
        const found = await this.docker.findServer(serverId).catch(() => null);
        const details = found ? await this.docker.inspect(found.containerId).catch(() => null) : null;
        const crashed = !intended && (st.state === 'restarting' || (details?.exitCode ?? 0) !== 0);
        const detail = crashed ? `code de sortie ${details?.exitCode ?? '?'}` : intended ? null : 'arrêté hors du dashboard';
        this.event(serverId, now, crashed ? 'crash' : 'stop', detail);
        this.notifier.notify(
          crashed
            ? { event: 'server_crash', title: 'Le serveur a planté', description: 'Il s’est arrêté sans que personne ne le demande. Regarde la console et les logs.', serverId }
            : { event: 'server_stop', title: 'Serveur arrêté', description: detail ?? undefined, serverId },
        );
      } else if (running && w.startedAt && st.startedAt && st.startedAt !== w.startedAt && !intended) {
        // Arrêté et relancé entre deux relevés (redémarrage automatique de Docker)
        this.event(serverId, now, 'crash', 'redémarré tout seul');
        this.notifier.notify({ event: 'server_crash', title: 'Le serveur a planté et redémarré tout seul', serverId });
      }
    }
    w.running = running;
    w.startedAt = st.startedAt;
    if (!running) {
      w.players = null;
      w.lowTpsSince = null;
      w.memHighSince = null;
      return;
    }

    // TPS (si RCON répond)
    let tick: { mspt: number; tps: number } | null = null;
    if (st.rconAvailable) tick = parseTickQuery(await this.servers.exec(serverId, 'tick query').catch(() => ''));

    const r = st.resources;
    this.db
      .prepare('INSERT INTO metrics (server_id, t, cpu, mem, mem_limit, players, tps, mspt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(serverId, now, r?.cpuPercent ?? null, r?.memoryUsedBytes ?? null, r?.memoryLimitBytes ?? null, st.players?.online ?? null, tick?.tps ?? null, tick?.mspt ?? null);

    // Connexions / déconnexions
    if (st.players) {
      const names = new Set(st.players.names);
      if (w.players) {
        for (const n of names) if (!w.players.has(n)) this.notifier.notify({ event: 'player_join', title: `${discordSafe(n, 40)} a rejoint le serveur`, description: `${names.size} joueur(s) en ligne`, serverId });
        for (const n of w.players) if (!names.has(n)) this.notifier.notify({ event: 'player_leave', title: `${discordSafe(n, 40)} a quitté le serveur`, description: `${names.size} joueur(s) en ligne`, serverId });
      }
      w.players = names;
    }

    // Santé : TPS bas, mémoire presque pleine (avec durée minimale pour éviter les fausses alertes)
    const th = this.notifier.thresholds;
    if (tick && tick.tps < th.tps) {
      w.lowTpsSince ??= now;
      if (!w.tpsAlerted && now - w.lowTpsSince >= TPS_ALERT_AFTER) {
        w.tpsAlerted = true;
        this.notifier.notify({ event: 'tps_low', title: `Le serveur rame : ${tick.tps} TPS`, description: `${tick.mspt} ms par tick depuis plus de 2 minutes (normal : 20 TPS, moins de 50 ms).`, serverId });
      }
    } else if (tick && tick.tps >= th.tps + 1) {
      w.lowTpsSince = null;
      w.tpsAlerted = false;
    }
    const memPct = r?.memoryUsedBytes && r.memoryLimitBytes ? (r.memoryUsedBytes / r.memoryLimitBytes) * 100 : null;
    if (memPct !== null && memPct >= th.memoryPercent) {
      w.memHighSince ??= now;
      if (!w.memAlerted && now - w.memHighSince >= MEMORY_ALERT_AFTER) {
        w.memAlerted = true;
        this.notifier.notify({ event: 'memory_high', title: `Mémoire presque pleine : ${Math.round(memPct)} %`, description: 'Le serveur risque de planter. Pense à augmenter la mémoire dans Paramètres › Hébergement.', serverId });
      }
    } else if (memPct !== null && memPct < th.memoryPercent - 5) {
      w.memHighSince = null;
      w.memAlerted = false;
    }
  }

  metrics(serverId: string, range: MetricRange, now = Date.now()): MetricsResponse {
    const span = METRIC_RANGE_MS[range];
    const from = now - span;
    const bucket = Math.max(this.intervalMs, Math.ceil(span / 300 / this.intervalMs) * this.intervalMs);
    const rows = this.db
      .prepare(
        `SELECT (t / ?) * ? AS b, AVG(cpu) AS cpu, AVG(mem) AS mem, MAX(mem_limit) AS memLimit, MAX(players) AS players, MIN(tps) AS tps, MAX(mspt) AS mspt
         FROM metrics WHERE server_id = ? AND t >= ? GROUP BY b ORDER BY b`,
      )
      .all(bucket, bucket, serverId, from) as unknown as { b: number; cpu: number | null; mem: number | null; memLimit: number | null; players: number | null; tps: number | null; mspt: number | null }[];
    const round = (v: number | null, d = 1) => (v === null ? null : Math.round(v * 10 ** d) / 10 ** d);
    const points: MetricPoint[] = rows.map((x) => ({
      t: x.b,
      cpu: round(x.cpu),
      mem: x.mem === null ? null : Math.round(x.mem),
      memLimit: x.memLimit,
      players: x.players,
      tps: round(x.tps),
      mspt: round(x.mspt, 2),
    }));
    const events = this.db.prepare('SELECT t, kind, detail FROM server_events WHERE server_id = ? AND t >= ? ORDER BY t').all(serverId, from) as unknown as ServerEvent[];
    return { range, points, events, interval: bucket / 1000 };
  }

  // ── Machine ───────────────────────────────────────────────────────────
  private readCpu() {
    let idle = 0;
    let total = 0;
    for (const c of os.cpus()) {
      idle += c.times.idle;
      total += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq;
    }
    return { idle, total };
  }

  private async memory(): Promise<{ used: number; total: number }> {
    // MemAvailable compte le cache disque comme libre (plus juste que os.freemem)
    const info = await readFile('/proc/meminfo', 'utf8').catch(() => null);
    const total = Number(/MemTotal:\s+(\d+)/.exec(info ?? '')?.[1] ?? 0) * 1024 || os.totalmem();
    const avail = Number(/MemAvailable:\s+(\d+)/.exec(info ?? '')?.[1] ?? 0) * 1024 || os.freemem();
    return { used: total - avail, total };
  }

  private async diskUsage(): Promise<DiskUsage[]> {
    const out: DiskUsage[] = [];
    const seen = new Set<string>();
    for (const d of this.disks) {
      const s = await statfs(d.path).catch(() => null);
      if (!s) continue;
      const total = s.blocks * s.bsize;
      const used = total - s.bavail * s.bsize;
      const key = `${s.blocks}-${s.bfree}`; // même disque monté deux fois : une seule ligne
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ label: d.label, used, total });
    }
    return out;
  }

  async sampleHost(now = Date.now()) {
    const cur = this.readCpu();
    if (this.cpuPrev && cur.total > this.cpuPrev.total) {
      this.lastHostCpu = Math.round((1 - (cur.idle - this.cpuPrev.idle) / (cur.total - this.cpuPrev.total)) * 1000) / 10;
    }
    this.cpuPrev = cur;
    const mem = await this.memory();
    this.db.prepare('INSERT INTO metrics (server_id, t, cpu, mem, mem_limit) VALUES (?, ?, ?, ?, ?)').run(HOST, now, this.lastHostCpu, mem.used, mem.total);

    const th = this.notifier.thresholds;
    for (const d of await this.diskUsage()) {
      const pct = (d.used / d.total) * 100;
      if (pct >= th.diskPercent && now - (this.diskAlertAt.get(d.label) ?? 0) > DISK_ALERT_EVERY) {
        this.diskAlertAt.set(d.label, now);
        this.notifier.notify({ event: 'disk_low', title: `Disque presque plein : ${Math.round(pct)} %`, description: `${d.label} : il reste ${Math.round((d.total - d.used) / 1024 ** 3)} Go. Les sauvegardes risquent d’échouer.` });
      }
    }
  }

  async host(range: MetricRange, now = Date.now()): Promise<HostStats> {
    const mem = await this.memory();
    const series = this.metrics(HOST, range, now);
    const load = os.loadavg();
    return {
      cpuPercent: this.lastHostCpu,
      cores: os.cpus().length,
      memUsed: mem.used,
      memTotal: mem.total,
      load: [Math.round(load[0]! * 100) / 100, Math.round(load[1]! * 100) / 100, Math.round(load[2]! * 100) / 100],
      uptimeSeconds: Math.round(os.uptime()),
      disks: await this.diskUsage(),
      points: series.points.map((p) => ({ t: p.t, cpu: p.cpu, mem: p.mem, memTotal: p.memLimit })),
    };
  }
}

export { parseListResponse };
