import { Cron } from 'croner';
import type { FastifyBaseLogger } from 'fastify';
import { SCHEDULE_ACTIONS, type PowerWindow, type Schedule, type ScheduleAction, type ScheduleInput } from '@mcd/shared';
import type { Db } from '../db.js';
import { audit } from './audit.js';
import type { BackupService } from './backups.js';
import type { DockerClient } from './docker.js';
import { parseListResponse, sanitizeCommand } from './rcon.js';
import { countdownCommand, type Actor, type ServerManager } from './servers.js';

const SYSTEM: Actor = { userId: 0, username: 'tâche planifiée', ip: '' };
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f]/;

export class ScheduleError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

interface ScheduleRow {
  id: number;
  server_id: string;
  name: string;
  cron: string;
  action: ScheduleAction;
  payload: string;
  only_if_online: number;
  enabled: number;
  last_run_at: number | null;
  last_status: 'ok' | 'skipped' | 'error' | null;
  last_message: string | null;
}

/** Vérifie une expression cron à 5 champs (minute heure jour mois jour-de-semaine). */
export function validateCron(expr: string): string {
  const e = expr.trim().replace(/\s+/g, ' ');
  if (e.split(' ').length !== 5) throw new ScheduleError('Format attendu : 5 champs « minute heure jour mois jour-de-semaine ».');
  try {
    const c = new Cron(e, { paused: true, mode: '5-part' });
    const next = c.nextRun();
    c.stop();
    if (!next) throw new Error('jamais');
  } catch (err) {
    throw new ScheduleError(`Expression cron invalide : ${(err as Error).message}`);
  }
  return e;
}

/** Valide l'action et son paramètre (commande, message ou délai). */
export function validatePayload(action: ScheduleAction, payload: string): string {
  const p = payload.trim();
  switch (action) {
    case 'command':
      return sanitizeCommand(p);
    case 'message':
      if (!p || p.length > 200 || CONTROL.test(p)) throw new ScheduleError('Message : 1 à 200 caractères, sur une ligne.');
      return p;
    case 'restart':
    case 'stop': {
      const n = p === '' ? 60 : Number(p);
      if (!Number.isInteger(n) || n < 0 || n > 600) throw new ScheduleError('Compte à rebours : entre 0 et 600 secondes.');
      return String(n);
    }
    case 'backup':
      if (p.length > 80 || CONTROL.test(p)) throw new ScheduleError('Nom de sauvegarde : 80 caractères max.');
      return p;
    case 'start':
      return '';
  }
}

/**
 * Exécute tout ce qui est planifié : sauvegardes automatiques (et leur rotation,
 * copie externe, vérification), tâches des utilisateurs, plage d'arrêt quotidienne.
 */
export class Scheduler {
  private jobs: Cron[] = [];
  private windowJobs: Cron[] = [];
  private userJobs = new Map<number, Cron>();
  private refreshTimer?: NodeJS.Timeout;
  private serverIds: string[] = [];

  constructor(
    private db: Db,
    private docker: DockerClient,
    private servers: ServerManager,
    private backups: BackupService,
    private log: FastifyBaseLogger,
    private timezone = process.env.TZ || 'Europe/Paris',
  ) {}

  async start() {
    await this.refreshServers();
    this.reloadUserJobs();
    // La liste des serveurs est relue régulièrement : si Docker était injoignable au
    // démarrage (ou qu'un serveur est ajouté), les sauvegardes automatiques reprennent.
    this.refreshTimer = setInterval(() => void this.refreshServers(), 5 * 60_000);
    this.refreshTimer.unref();
  }

  private async refreshServers() {
    const ids = (await this.docker.listServers().catch(() => null))?.map((s) => s.id);
    if (!ids) return;
    if (ids.join(',') === this.serverIds.join(',') && this.jobs.length > 0) return;
    this.serverIds = ids;
    this.reloadSystemJobs();
    this.reloadWindowJobs();
  }

  stop() {
    for (const j of [...this.jobs, ...this.windowJobs, ...this.userJobs.values()]) j.stop();
    clearInterval(this.refreshTimer);
  }

  // ── Sauvegardes automatiques ─────────────────────────────────────────
  reloadSystemJobs() {
    for (const j of this.jobs) j.stop();
    this.jobs = [];
    if (!this.backups.available) return;
    const opts = { timezone: this.timezone, protect: true, mode: '5-part' as const };
    for (const id of this.serverIds) {
      const s = this.backups.settings(id);
      if (!s.autoEnabled) continue;
      const cron = s.intervalHours >= 24 ? '0 4 * * *' : `0 */${Math.max(1, s.intervalHours)} * * *`;
      this.jobs.push(
        new Cron(cron, opts, async () => {
          try {
            await this.backups.backup(id, { kind: 'auto', actor: { userId: 0, username: 'automatique', ip: '' } });
            await this.backups.rotate(id);
          } catch (err) {
            this.log.error({ serverId: id, err: (err as Error).message }, 'sauvegarde automatique ratée');
            return;
          }
          if (this.externalConfigured()) await this.backups.copyExternal().catch(() => undefined);
        }),
      );
    }
    // Nettoyage du dépôt chaque nuit, vérification d'intégrité chaque dimanche
    this.jobs.push(
      new Cron('30 4 * * *', opts, async () => {
        await this.backups.prune().catch((err: Error) => this.log.warn({ err: err.message }, 'nettoyage raté'));
      }),
    );
    this.jobs.push(
      new Cron('0 5 * * 0', opts, async () => {
        await this.backups.check().catch(() => undefined);
      }),
    );
  }

  private externalConfigured() {
    return Boolean(process.env.EXTERNAL_RESTIC_REPOSITORY);
  }

  // ── Tâches des utilisateurs ──────────────────────────────────────────
  private reloadUserJobs() {
    for (const j of this.userJobs.values()) j.stop();
    this.userJobs.clear();
    const rows = this.db.prepare('SELECT * FROM schedules WHERE enabled = 1').all() as unknown as ScheduleRow[];
    for (const row of rows) this.arm(row);
  }

  private arm(row: ScheduleRow) {
    this.userJobs.get(row.id)?.stop();
    this.userJobs.delete(row.id);
    if (!row.enabled) return;
    try {
      this.userJobs.set(row.id, new Cron(row.cron, { timezone: this.timezone, protect: true, mode: '5-part' }, () => void this.runTask(row.id)));
    } catch (err) {
      this.log.warn({ id: row.id, err: (err as Error).message }, 'tâche ignorée (cron invalide)');
    }
  }

  private toView(row: ScheduleRow): Schedule {
    return {
      id: row.id,
      name: row.name,
      cron: row.cron,
      action: row.action,
      payload: row.payload,
      onlyIfOnline: Boolean(row.only_if_online),
      enabled: Boolean(row.enabled),
      nextRun: row.enabled ? (this.userJobs.get(row.id)?.nextRun()?.toISOString() ?? null) : null,
      lastRunAt: row.last_run_at ? new Date(row.last_run_at).toISOString() : null,
      lastStatus: row.last_status,
      lastMessage: row.last_message,
    };
  }

  list(serverId: string): Schedule[] {
    return (this.db.prepare('SELECT * FROM schedules WHERE server_id = ? ORDER BY id').all(serverId) as unknown as ScheduleRow[]).map((r) => this.toView(r));
  }

  private get(serverId: string, id: number): ScheduleRow {
    const row = this.db.prepare('SELECT * FROM schedules WHERE id = ? AND server_id = ?').get(id, serverId) as ScheduleRow | undefined;
    if (!row) throw new ScheduleError('Tâche introuvable.', 404);
    return row;
  }

  private validate(input: ScheduleInput) {
    const name = input.name.trim();
    if (!name || name.length > 60 || CONTROL.test(name)) throw new ScheduleError('Nom : 1 à 60 caractères.');
    if (!SCHEDULE_ACTIONS.includes(input.action)) throw new ScheduleError('Action inconnue.');
    return { name, cron: validateCron(input.cron), action: input.action, payload: validatePayload(input.action, input.payload ?? '') };
  }

  create(serverId: string, input: ScheduleInput, actor: Actor): Schedule {
    const v = this.validate(input);
    const res = this.db
      .prepare('INSERT INTO schedules (server_id, name, cron, action, payload, only_if_online, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(serverId, v.name, v.cron, v.action, v.payload, input.onlyIfOnline === false ? 0 : 1, input.enabled === false ? 0 : 1, Date.now());
    const row = this.get(serverId, Number(res.lastInsertRowid));
    this.arm(row);
    audit(this.db, { category: 'schedules', action: 'schedule_created', serverId, userId: actor.userId, username: actor.username, ip: actor.ip, details: { name: v.name, cron: v.cron, action: v.action } });
    return this.toView(row);
  }

  update(serverId: string, id: number, input: ScheduleInput, actor: Actor): Schedule {
    this.get(serverId, id);
    const v = this.validate(input);
    this.db
      .prepare('UPDATE schedules SET name = ?, cron = ?, action = ?, payload = ?, only_if_online = ?, enabled = ? WHERE id = ?')
      .run(v.name, v.cron, v.action, v.payload, input.onlyIfOnline === false ? 0 : 1, input.enabled === false ? 0 : 1, id);
    const row = this.get(serverId, id);
    this.arm(row);
    audit(this.db, { category: 'schedules', action: 'schedule_updated', serverId, userId: actor.userId, username: actor.username, ip: actor.ip, details: { name: v.name, cron: v.cron, action: v.action, enabled: Boolean(row.enabled) } });
    return this.toView(row);
  }

  remove(serverId: string, id: number, actor: Actor) {
    const row = this.get(serverId, id);
    this.userJobs.get(id)?.stop();
    this.userJobs.delete(id);
    this.db.prepare('DELETE FROM schedules WHERE id = ?').run(id);
    audit(this.db, { category: 'schedules', action: 'schedule_deleted', serverId, userId: actor.userId, username: actor.username, ip: actor.ip, details: { name: row.name } });
  }

  /** Exécute une tâche (à l'heure prévue, ou tout de suite depuis l'interface). */
  async runTask(id: number, manual?: Actor): Promise<{ status: 'ok' | 'skipped' | 'error'; message: string }> {
    const row = this.db.prepare('SELECT * FROM schedules WHERE id = ?').get(id) as ScheduleRow | undefined;
    if (!row) return { status: 'error', message: 'Tâche introuvable.' };
    const actor = manual ?? SYSTEM;
    let status: 'ok' | 'skipped' | 'error' = 'ok';
    let message = '';
    try {
      const running = await this.servers.isRunning(row.server_id);
      if (row.only_if_online && !running && row.action !== 'start') {
        status = 'skipped';
        message = 'Serveur arrêté : tâche ignorée.';
      } else {
        message = await this.execute(row, running, actor);
      }
    } catch (err) {
      message = (err as Error).message;
      // Serveur allumé mais encore en train de démarrer : ce n'est pas une panne
      status = /RCON injoignable|ne répond pas/.test(message) ? 'skipped' : 'error';
      if (status === 'skipped') message = 'Serveur en cours de démarrage : tâche ignorée.';
    }
    this.db.prepare('UPDATE schedules SET last_run_at = ?, last_status = ?, last_message = ? WHERE id = ?').run(Date.now(), status, message.slice(0, 300), id);
    audit(this.db, {
      category: 'schedules',
      action: status === 'error' ? 'schedule_failed' : 'schedule_ran',
      serverId: row.server_id,
      userId: actor.userId || null,
      username: actor.username,
      ip: actor.ip,
      details: { name: row.name, status, message: message.slice(0, 200) },
    });
    return { status, message };
  }

  private async execute(row: ScheduleRow, running: boolean, actor: Actor): Promise<string> {
    const id = row.server_id;
    switch (row.action) {
      case 'command':
        return (await this.servers.exec(id, row.payload)) || 'Commande envoyée.';
      case 'message':
        if (!running) return 'Serveur arrêté : message non envoyé.';
        await this.servers.exec(id, countdownCommand('tellraw', row.payload, 0));
        return 'Message envoyé.';
      case 'restart':
      case 'stop': {
        if (!running) return 'Serveur déjà arrêté.';
        const res = await this.servers.power(id, row.action, Number(row.payload || 60), actor);
        return res.scheduled ? `Compte à rebours lancé (${row.payload} s).` : 'Fait.';
      }
      case 'start':
        if (running) return 'Serveur déjà démarré.';
        await this.servers.power(id, 'start', 0, actor);
        return 'Serveur démarré.';
      case 'backup': {
        const snap = await this.backups.backup(id, { kind: 'auto', name: row.payload || row.name, actor });
        return snap ? `Sauvegarde ${snap.shortId} créée.` : 'Sauvegarde créée.';
      }
    }
  }

  // ── Calendrier de fonctionnement ─────────────────────────────────────
  getWindow(serverId: string): PowerWindow {
    const row = this.db.prepare('SELECT * FROM power_windows WHERE server_id = ?').get(serverId) as
      | { enabled: number; stop_at: string; start_at: string; days: string; only_if_empty: number }
      | undefined;
    return {
      enabled: Boolean(row?.enabled),
      stopAt: row?.stop_at ?? '03:00',
      startAt: row?.start_at ?? '10:00',
      days: (row?.days ?? '0,1,2,3,4,5,6').split(',').filter(Boolean).map(Number),
      onlyIfEmpty: row ? Boolean(row.only_if_empty) : true,
    };
  }

  setWindow(serverId: string, w: PowerWindow, actor: Actor) {
    const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (!hhmm.test(w.stopAt) || !hhmm.test(w.startAt)) throw new ScheduleError('Heures au format HH:MM.');
    if (w.stopAt === w.startAt) throw new ScheduleError('L’heure d’arrêt et de démarrage doivent être différentes.');
    const days = [...new Set(w.days)].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
    this.db
      .prepare(
        `INSERT INTO power_windows (server_id, enabled, stop_at, start_at, days, only_if_empty) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(server_id) DO UPDATE SET enabled = excluded.enabled, stop_at = excluded.stop_at, start_at = excluded.start_at,
           days = excluded.days, only_if_empty = excluded.only_if_empty`,
      )
      .run(serverId, w.enabled ? 1 : 0, w.stopAt, w.startAt, days.join(','), w.onlyIfEmpty ? 1 : 0);
    audit(this.db, { category: 'schedules', action: 'power_window_updated', serverId, userId: actor.userId, username: actor.username, ip: actor.ip, details: { ...w, days } });
    if (!this.serverIds.includes(serverId)) this.serverIds.push(serverId);
    this.reloadWindowJobs();
  }

  /** Une tâche cron à l'heure d'arrêt et une à l'heure de réveil, pour chaque serveur. */
  private reloadWindowJobs() {
    for (const j of this.windowJobs) j.stop();
    this.windowJobs = [];
    for (const id of this.serverIds) {
      const w = this.getWindow(id);
      if (!w.enabled || w.days.length === 0) continue;
      const cronAt = (hhmm: string) => {
        const [h, m] = hhmm.split(':').map(Number);
        return `${m} ${h} * * ${w.days.join(',')}`;
      };
      const opts = { timezone: this.timezone, protect: true, mode: '5-part' as const };
      this.windowJobs.push(new Cron(cronAt(w.stopAt), opts, async () => void (await this.windowStop(id))));
      this.windowJobs.push(new Cron(cronAt(w.startAt), opts, async () => void (await this.windowStart(id))));
    }
  }

  /** Heure d'arrêt de la plage : arrêt avec une minute de compte à rebours (sauf si on joue). */
  async windowStop(id: string) {
    const actor = { userId: 0, username: 'calendrier', ip: '' };
    try {
      if (!(await this.servers.isRunning(id))) return;
      if (this.getWindow(id).onlyIfEmpty) {
        const list = parseListResponse(await this.servers.exec(id, 'list').catch(() => ''));
        if (list && list.online > 0) {
          this.log.info({ serverId: id }, 'plage d’arrêt : des joueurs sont connectés, on laisse tourner');
          return;
        }
      }
      await this.servers.power(id, 'stop', 60, actor);
    } catch (err) {
      this.log.warn({ serverId: id, err: (err as Error).message }, 'calendrier de fonctionnement (arrêt)');
    }
  }

  /** Heure de réveil : démarrage si le serveur est arrêté. */
  async windowStart(id: string) {
    try {
      if (!(await this.servers.isRunning(id))) await this.servers.power(id, 'start', 0, { userId: 0, username: 'calendrier', ip: '' });
    } catch (err) {
      this.log.warn({ serverId: id, err: (err as Error).message }, 'calendrier de fonctionnement (réveil)');
    }
  }
}
