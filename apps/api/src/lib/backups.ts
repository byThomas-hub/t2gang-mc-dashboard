import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readdir, rename, rm } from 'node:fs/promises';
import { join, posix } from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import type { BackupEntry, BackupJob, BackupKind, BackupSettings, BackupSnapshot, BackupsResponse } from '@mcd/shared';
import type { Db } from '../db.js';
import { audit } from './audit.js';
import type { FileService } from './files.js';
import { IncompleteBackupError, ResticError, type ResticRunner } from './restic.js';
import { normalizeRel, SERVER_ID_RE } from './safe-path.js';
import type { Actor, ServerManager } from './servers.js';

/** Ce qui n'est pas sauvegardé : retéléchargé automatiquement par l'image itzg. */
const EXCLUDES = ['.cache', 'libraries', 'versions', '*.jar', '.rcon-cli.env', '.rcon-cli.yaml', 'logs/*.log.gz'];
const SNAPSHOT_ID = /^[0-9a-f]{8,64}$/;

export class BackupError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

interface ResticSnapshot {
  id: string;
  short_id: string;
  time: string;
  tags?: string[];
  paths: string[];
  summary?: { total_bytes_processed?: number; data_added?: number; total_files_processed?: number };
}

const SYSTEM: Actor = { userId: 0, username: 'automatique', ip: '' };

/**
 * Sauvegardes avec restic : chiffrées, dédupliquées (une sauvegarde horaire ne
 * stocke que ce qui a changé), vérifiables, et copiables vers un stockage externe.
 */
export class BackupService {
  private job: BackupJob | null = null;
  private lastError: string | null = null;
  private initialized: Promise<void> | null = null;
  private sizeCache: { at: number; bytes: number | null } = { at: 0, bytes: null };

  constructor(
    private db: Db,
    private restic: ResticRunner | null,
    private files: FileService,
    private servers: ServerManager,
    private serversDir: string,
    private external: string | null,
    private log: FastifyBaseLogger,
  ) {}

  get available() {
    return this.restic !== null;
  }

  private r(): ResticRunner {
    if (!this.restic) throw new BackupError('Les sauvegardes ne sont pas configurées (RESTIC_REPOSITORY).', 503);
    return this.restic;
  }

  private root(serverId: string) {
    if (!SERVER_ID_RE.test(serverId)) throw new BackupError('Serveur invalide.');
    return join(this.serversDir, serverId);
  }

  private kvGet(key: string): string | null {
    return (this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null;
  }
  private kvSet(key: string, value: string | null) {
    if (value === null) this.db.prepare('DELETE FROM kv WHERE key = ?').run(key);
    else this.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  /** Crée le dépôt au premier usage. */
  private ensureRepo(): Promise<void> {
    this.initialized ??= (async () => {
      try {
        await this.r().run(['cat', 'config'], { timeoutMs: 60_000 });
      } catch {
        await this.r().run(['init'], { timeoutMs: 120_000 });
        this.log.info('Dépôt de sauvegardes créé');
      }
    })().catch((err) => {
      this.initialized = null;
      throw err;
    });
    return this.initialized;
  }

  /** Une seule opération longue à la fois (sauvegarde, restauration, vérification…). */
  private async exclusive<T>(job: Omit<BackupJob, 'startedAt'>, fn: () => Promise<T>): Promise<T> {
    if (this.job) throw new BackupError(`Une opération est déjà en cours : ${this.job.label}.`, 409);
    this.job = { ...job, startedAt: new Date().toISOString() };
    try {
      return await fn();
    } finally {
      this.job = null;
    }
  }

  // ── Réglages ──────────────────────────────────────────────────────────
  settings(serverId: string): BackupSettings {
    const row = this.db.prepare('SELECT * FROM backup_settings WHERE server_id = ?').get(serverId) as
      | { auto_enabled: number; interval_hours: number; retention_days: number; manual_quota: number }
      | undefined;
    return {
      autoEnabled: row ? Boolean(row.auto_enabled) : true,
      intervalHours: row?.interval_hours ?? 1,
      retentionDays: row?.retention_days ?? 30,
      manualQuota: row?.manual_quota ?? 20,
    };
  }

  updateSettings(serverId: string, s: BackupSettings, actor: Actor) {
    this.root(serverId);
    this.db
      .prepare(
        `INSERT INTO backup_settings (server_id, auto_enabled, interval_hours, retention_days, manual_quota) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(server_id) DO UPDATE SET auto_enabled = excluded.auto_enabled, interval_hours = excluded.interval_hours,
           retention_days = excluded.retention_days, manual_quota = excluded.manual_quota`,
      )
      .run(serverId, s.autoEnabled ? 1 : 0, s.intervalHours, s.retentionDays, s.manualQuota);
    audit(this.db, { category: 'backups', action: 'backup_settings_updated', serverId, userId: actor.userId || null, username: actor.username, ip: actor.ip, details: { ...s } });
  }

  // ── Liste ─────────────────────────────────────────────────────────────
  async list(serverId: string): Promise<BackupSnapshot[]> {
    if (!this.restic) return [];
    await this.ensureRepo();
    const raw = JSON.parse((await this.r().run(['snapshots', '--json', '--tag', `server:${serverId}`], { timeoutMs: 120_000 })) || '[]') as ResticSnapshot[] | null;
    const meta = new Map(
      (this.db.prepare('SELECT * FROM backups WHERE server_id = ?').all(serverId) as { snapshot_id: string; kind: BackupKind; name: string | null; created_by: string | null }[]).map((m) => [
        m.snapshot_id,
        m,
      ]),
    );
    return (raw ?? [])
      .map((s): BackupSnapshot => {
        const m = meta.get(s.id);
        const kindTag = s.tags?.find((t) => t.startsWith('kind:'))?.slice(5) as BackupKind | undefined;
        return {
          id: s.id,
          shortId: s.short_id,
          time: s.time,
          kind: m?.kind ?? kindTag ?? 'manual',
          name: m?.name ?? null,
          createdBy: m?.created_by ?? null,
          sizeBytes: s.summary?.total_bytes_processed ?? null,
          addedBytes: s.summary?.data_added ?? null,
          files: s.summary?.total_files_processed ?? null,
        };
      })
      .sort((a, b) => b.time.localeCompare(a.time));
  }

  async overview(serverId: string): Promise<BackupsResponse> {
    const snapshots = await this.list(serverId).catch((err: Error) => {
      this.lastError = err.message;
      return [];
    });
    if (this.restic && Date.now() - this.sizeCache.at > 10 * 60_000 && !this.job) {
      this.sizeCache = { at: Date.now(), bytes: this.sizeCache.bytes };
      this.r()
        .run(['stats', '--mode', 'raw-data', '--json'], { timeoutMs: 300_000 })
        .then((out) => (this.sizeCache = { at: Date.now(), bytes: (JSON.parse(out) as { total_size?: number }).total_size ?? null }))
        .catch(() => undefined);
    }
    return {
      available: this.available,
      snapshots,
      job: this.job,
      lastError: this.lastError,
      settings: this.settings(serverId),
      repo: {
        sizeBytes: this.sizeCache.bytes,
        external: {
          configured: Boolean(this.external),
          target: this.external ? this.external.replace(/\/\/[^@/]*@/, '//***@') : null,
          lastCopyAt: this.kvGet('external.lastCopyAt'),
          lastCopyError: this.kvGet('external.lastCopyError'),
        },
        lastCheckAt: this.kvGet('check.lastAt'),
        lastCheckOk: this.kvGet('check.ok') === null ? null : this.kvGet('check.ok') === '1',
      },
    };
  }

  // ── Sauvegarder ───────────────────────────────────────────────────────
  async backup(serverId: string, opts: { kind: BackupKind; name?: string | null; actor: Actor }): Promise<BackupSnapshot | null> {
    const root = this.root(serverId);
    if (opts.kind === 'manual') {
      const quota = this.settings(serverId).manualQuota;
      const manual = (this.db.prepare("SELECT COUNT(*) AS n FROM backups WHERE server_id = ? AND kind = 'manual'").get(serverId) as { n: number }).n;
      if (manual >= quota) throw new BackupError(`Quota de ${quota} sauvegardes manuelles atteint : supprime-en une ou augmente le quota.`, 409);
    }
    return this.exclusive({ kind: 'backup', label: opts.kind === 'auto' ? 'sauvegarde automatique' : `sauvegarde « ${opts.name ?? opts.kind} »`, by: opts.actor.username }, () =>
      this.doBackup(serverId, root, opts),
    );
  }

  private async doBackup(serverId: string, root: string, opts: { kind: BackupKind; name?: string | null; actor: Actor }) {
    await this.ensureRepo();
    const running = await this.servers.isRunning(serverId);
    // Monde cohérent : on suspend l'écriture automatique le temps de la copie
    if (running) {
      await this.servers.exec(serverId, 'save-off').catch(() => undefined);
      await this.servers.exec(serverId, 'save-all flush').catch(() => undefined);
    }
    try {
      const args = ['backup', '--json', '--host', 'mc-dashboard', '--tag', `server:${serverId}`, '--tag', `kind:${opts.kind}`];
      for (const e of EXCLUDES) args.push('--exclude', posix.join(root, e));
      args.push(root);
      let out: string;
      let warning: string | null = null;
      try {
        out = await this.r().run(args);
      } catch (err) {
        if (err instanceof IncompleteBackupError) {
          const partial = /"snapshot_id":"([0-9a-f]+)"/.exec(err.stdout)?.[1];
          const files = Number(/"total_files_processed":(\d+)/.exec(err.stdout)?.[1] ?? 0);
          // Un fichier du monde illisible (ou rien du tout) : la sauvegarde ne vaut rien, on la supprime.
          const critical = files === 0 || err.unreadable.length === 0 || err.unreadable.some((p) => /\.(mca|dat|dat_old)$|level\.dat/.test(p));
          if (critical || !partial) {
            if (partial) await this.r().run(['forget', partial]).catch(() => undefined);
            throw new BackupError(`Sauvegarde annulée : ${err.message} Rien n’a été gardé.`, 500);
          }
          // Sinon (fichier temporaire disparu pendant la copie…) : on garde, avec un avertissement.
          warning = `Sauvegarde gardée, mais ${err.unreadable.length} fichier(s) non essentiel(s) illisible(s) : ${err.unreadable.slice(0, 3).join(', ')}.`;
          out = err.stdout;
        } else {
          throw err;
        }
      }
      const summary = out
        .split('\n')
        .map((l) => {
          try {
            return JSON.parse(l) as { message_type?: string; snapshot_id?: string };
          } catch {
            return null;
          }
        })
        .find((l) => l?.message_type === 'summary');
      const id = summary?.snapshot_id;
      if (!id) throw new BackupError('restic n’a pas renvoyé de sauvegarde.');
      // L'identifiant complet de la sauvegarde
      const full = (JSON.parse(await this.r().run(['snapshots', '--json', id])) as ResticSnapshot[])[0];
      this.db
        .prepare('INSERT INTO backups (snapshot_id, server_id, kind, name, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(full?.id ?? id, serverId, opts.kind, opts.name ?? null, opts.actor.username, Date.now());
      this.lastError = warning;
      audit(this.db, {
        category: 'backups',
        action: 'backup_created',
        serverId,
        userId: opts.actor.userId || null,
        username: opts.actor.username,
        ip: opts.actor.ip,
        details: { kind: opts.kind, name: opts.name ?? undefined, snapshot: id, warning: warning ?? undefined },
      });
      return (await this.list(serverId)).find((s) => s.id.startsWith(id)) ?? null;
    } catch (err) {
      this.lastError = (err as Error).message;
      audit(this.db, { category: 'backups', action: 'backup_failed', serverId, username: opts.actor.username, details: { kind: opts.kind, error: this.lastError } });
      throw err instanceof BackupError ? err : new BackupError(`Sauvegarde ratée : ${(err as Error).message}`, 500);
    } finally {
      if (running) await this.servers.exec(serverId, 'save-on').catch(() => undefined);
    }
  }

  /** Rotation des sauvegardes automatiques : toutes les heures sur 2 jours, puis une par jour. */
  async rotate(serverId: string) {
    const s = this.settings(serverId);
    await this.r().run([
      'forget',
      '--tag',
      `server:${serverId},kind:auto`,
      '--keep-within-hourly',
      '2d',
      '--keep-within-daily',
      `${s.retentionDays}d`,
    ]);
    // Les « avant restauration / avant changement » sont gardées 30 jours
    await this.r().run(['forget', '--tag', `server:${serverId},kind:pre-restore`, '--tag', `server:${serverId},kind:pre-change`, '--keep-within', '30d']);
    await this.syncMeta(serverId);
  }

  async prune() {
    await this.exclusive({ kind: 'prune', label: 'nettoyage du dépôt', by: null }, () => this.r().run(['prune'], { timeoutMs: 6 * 3600_000 }));
  }

  /** Retire de la base les métadonnées des snapshots qui n'existent plus. */
  private async syncMeta(serverId: string) {
    const ids = new Set((await this.list(serverId)).map((s) => s.id));
    for (const row of this.db.prepare('SELECT snapshot_id FROM backups WHERE server_id = ?').all(serverId) as { snapshot_id: string }[]) {
      if (!ids.has(row.snapshot_id)) this.db.prepare('DELETE FROM backups WHERE snapshot_id = ?').run(row.snapshot_id);
    }
  }

  private async requireSnapshot(serverId: string, id: string) {
    if (!SNAPSHOT_ID.test(id)) throw new BackupError('Sauvegarde invalide.');
    const snap = (await this.list(serverId)).find((s) => s.id === id || s.shortId === id);
    if (!snap) throw new BackupError('Sauvegarde introuvable.', 404);
    return snap;
  }

  async remove(serverId: string, id: string, actor: Actor) {
    const snap = await this.requireSnapshot(serverId, id);
    await this.exclusive({ kind: 'prune', label: 'suppression', by: actor.username }, () => this.r().run(['forget', snap.id]));
    this.db.prepare('DELETE FROM backups WHERE snapshot_id = ?').run(snap.id);
    audit(this.db, { category: 'backups', action: 'backup_deleted', serverId, userId: actor.userId, username: actor.username, ip: actor.ip, details: { snapshot: snap.shortId, name: snap.name } });
  }

  // ── Parcourir / télécharger ──────────────────────────────────────────
  async browse(serverId: string, id: string, path: string): Promise<BackupEntry[]> {
    const snap = await this.requireSnapshot(serverId, id);
    const rel = normalizeRel(path);
    const target = posix.join(this.root(serverId), rel);
    const out = await this.r().run(['ls', '--json', snap.id, target], { timeoutMs: 300_000 });
    const entries: BackupEntry[] = [];
    for (const line of out.split('\n')) {
      if (!line.trim()) continue;
      const n = JSON.parse(line) as { struct_type?: string; name?: string; path?: string; type?: string; size?: number };
      if (n.struct_type !== 'node' || !n.path || posix.dirname(n.path) !== target) continue;
      entries.push({ name: n.name!, path: rel ? `${rel}/${n.name}` : n.name!, type: n.type === 'dir' ? 'dir' : 'file', size: n.size ?? null });
    }
    return entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
  }

  async download(serverId: string, id: string, path: string, actor: Actor) {
    const snap = await this.requireSnapshot(serverId, id);
    const rel = normalizeRel(path);
    audit(this.db, { category: 'backups', action: 'backup_downloaded', serverId, userId: actor.userId, username: actor.username, ip: actor.ip, details: { snapshot: snap.shortId, path: rel || '/' } });
    return {
      stream: this.r().stream(['dump', '--archive', 'zip', snap.id, posix.join(this.root(serverId), rel)]),
      name: `sauvegarde-${serverId}-${snap.time.slice(0, 16).replace(/[:T]/g, '-')}${rel ? '-' + rel.replace(/\//g, '_') : ''}.zip`,
    };
  }

  // ── Restaurer ─────────────────────────────────────────────────────────
  /**
   * Restaure tout ou partie d'une sauvegarde :
   * 1. sauvegarde « avant restauration » de l'état actuel ;
   * 2. arrêt du serveur s'il tourne ;
   * 3. restauration dans un dossier temporaire, puis remplacement (l'ancien va à la corbeille) ;
   * 4. redémarrage si le serveur tournait.
   */
  async restore(serverId: string, id: string, paths: string[], actor: Actor) {
    const snap = await this.requireSnapshot(serverId, id);
    // Garde-fou : jamais de restauration depuis une sauvegarde vide
    if (snap.files === 0) throw new BackupError('Cette sauvegarde ne contient aucun fichier : restauration refusée.', 409);
    const root = this.root(serverId);
    const rels = paths.map((p) => normalizeRel(p)).filter(Boolean);
    if (rels.some((r) => r.split('/').length > 4)) throw new BackupError('Choisis un dossier ou fichier proche de la racine.');

    // 1. filet de sécurité (hors file d'attente : elle passe d'abord)
    await this.backup(serverId, { kind: 'pre-restore', name: `Avant restauration du ${new Date(snap.time).toLocaleString('fr-FR')}`, actor });

    return this.exclusive({ kind: 'restore', label: `restauration de ${snap.shortId}`, by: actor.username }, async () => {
      const wasRunning = await this.servers.isRunning(serverId);
      const tmp = join(this.serversDir, '.restauration', `${serverId}-${randomBytes(4).toString('hex')}`);
      try {
        if (wasRunning) await this.servers.power(serverId, 'stop', 0, actor);
        await mkdir(tmp, { recursive: true });
        const args = ['restore', `${snap.id}:${root}`, '--target', tmp];
        for (const r of rels) args.push('--include', `/${r}`);
        await this.r().run(args);

        // Ce qui est remplacé : les chemins demandés, ou tout ce que contient la sauvegarde
        const targets = rels.length ? rels : await readdir(tmp);
        const missing: string[] = [];
        for (const t of targets) {
          const restored = join(tmp, t);
          if (!(await lstat(restored).catch(() => null))) {
            missing.push(t);
            continue;
          }
          const { abs } = await this.files.jail(serverId).resolve(t);
          if (await lstat(abs).catch(() => null)) await this.files.trash(serverId, [t], `${actor.username} (restauration)`);
          await mkdir(join(abs, '..'), { recursive: true });
          await rename(restored, abs);
        }
        audit(this.db, {
          category: 'backups',
          action: 'backup_restored',
          serverId,
          userId: actor.userId,
          username: actor.username,
          ip: actor.ip,
          details: { snapshot: snap.shortId, paths: rels.length ? rels : ['(tout)'], missing: missing.length ? missing : undefined },
        });
        return { restored: targets.filter((t) => !missing.includes(t)), missing };
      } catch (err) {
        audit(this.db, { category: 'backups', action: 'backup_restore_failed', serverId, userId: actor.userId, username: actor.username, ip: actor.ip, details: { snapshot: snap.shortId, error: (err as Error).message } });
        throw err instanceof BackupError ? err : new BackupError(`Restauration ratée : ${(err as Error).message}. La sauvegarde « avant restauration » permet de revenir en arrière.`, 500);
      } finally {
        await rm(tmp, { recursive: true, force: true });
        if (wasRunning) await this.servers.power(serverId, 'start', 0, actor).catch(() => undefined);
      }
    });
  }

  // ── Copie externe et vérification ────────────────────────────────────
  async copyExternal(actor: Actor = SYSTEM) {
    if (!this.external) throw new BackupError('Aucun stockage externe configuré (EXTERNAL_RESTIC_REPOSITORY).');
    const external = this.external;
    return this.exclusive({ kind: 'copy', label: 'copie vers le stockage externe', by: actor.username }, async () => {
      try {
        await this.ensureRepo();
        const local = process.env.RESTIC_REPOSITORY ?? '';
        const pw = process.env.RESTIC_PASSWORD_FILE ?? '';
        try {
          await this.r().run(['cat', 'config'], { repo: external, timeoutMs: 120_000 });
        } catch {
          // même découpage des données que le dépôt local : la copie reste dédupliquée
          await this.r().run(['init', '--from-repo', local, '--from-password-file', pw, '--copy-chunker-params'], { repo: external, timeoutMs: 300_000 });
        }
        await this.r().run(['copy', '--from-repo', local, '--from-password-file', pw], { repo: external });
        this.kvSet('external.lastCopyAt', new Date().toISOString());
        this.kvSet('external.lastCopyError', null);
        audit(this.db, { category: 'backups', action: 'backup_copied', userId: actor.userId || null, username: actor.username, ip: actor.ip });
      } catch (err) {
        const msg = (err as Error).message;
        this.kvSet('external.lastCopyError', msg);
        audit(this.db, { category: 'backups', action: 'backup_copy_failed', username: actor.username, details: { error: msg } });
        throw new BackupError(`Copie externe ratée : ${msg}`, 502);
      }
    });
  }

  /** Vérifie l'intégrité du dépôt (et relit une partie des données). */
  async check(actor: Actor = SYSTEM) {
    return this.exclusive({ kind: 'check', label: 'vérification d’intégrité', by: actor.username }, async () => {
      let ok = true;
      let message = 'Dépôt intact.';
      try {
        await this.ensureRepo();
        await this.r().run(['check', '--read-data-subset', '5%'], { timeoutMs: 6 * 3600_000 });
        if (this.external) await this.r().run(['check', '--read-data-subset', '2%'], { repo: this.external, timeoutMs: 6 * 3600_000 });
      } catch (err) {
        ok = false;
        message = (err as ResticError).message;
      }
      this.kvSet('check.lastAt', new Date().toISOString());
      this.kvSet('check.ok', ok ? '1' : '0');
      audit(this.db, { category: 'backups', action: 'backup_checked', userId: actor.userId || null, username: actor.username, ip: actor.ip, details: { ok, message } });
      return { ok, message };
    });
  }
}
