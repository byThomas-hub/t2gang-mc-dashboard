import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  contentTargets,
  safeContentFileName,
  SERVER_TYPES,
  type ContentKind,
  type ContentPlatform,
  type ContentTarget,
  type InstallPlan,
  type InstallPlanItem,
  type InstalledContent,
  type MarketActionResult,
  type MarketHistoryEntry,
  type MarketHit,
  type MarketProfile,
  type MarketVersion,
  type ServerType,
} from '@mcd/shared';
import type { Db } from '../db.js';
import { audit } from './audit.js';
import type { BackupService } from './backups.js';
import { CurseforgeSource, ModrinthSource, pickBest, UpstreamError, type MarketNet, type SourceProject, type SourceVersion } from './market-sources.js';
import { PropertiesFile } from './properties.js';
import type { ServerConfigService } from './server-config.js';
import type { FileService } from './files.js';
import type { Actor, ServerManager } from './servers.js';

export class MarketError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

const MAX_FILE_BYTES = 256 * 1024 * 1024;
const MAX_DEPENDENCIES = 15;
const ARCHIVE_DIR = '.marketplace';
const ARCHIVE_DAYS = 30;
const DISABLED = '.disabled';

interface ItemRow {
  server_id: string;
  kind: ContentKind;
  file_name: string;
  platform: ContentPlatform;
  project_id: string;
  version_id: string;
  title: string;
  slug: string;
  icon: string | null;
  version_name: string;
  url: string;
  sha1: string | null;
  installed_at: string;
}

interface HistoryRow {
  id: number;
  server_id: string;
  at: string;
  by: string;
  action: MarketHistoryEntry['action'];
  kind: ContentKind;
  summary: string;
  added: string;
  removed: string;
  tracking: string;
  backup: string | null;
  rolled_back: number;
}

interface Profile extends MarketProfile {
  type: ServerType;
}

async function exists(p: string) {
  return lstat(p).then(
    () => true,
    () => false,
  );
}

const sha1Of = (buf: Buffer) => createHash('sha1').update(buf).digest('hex');
const sha512Of = (buf: Buffer) => createHash('sha512').update(buf).digest('hex');

/**
 * Marketplace : chercher, installer (avec dépendances), mettre à jour, retirer, annuler.
 * - Fichiers téléchargés seulement depuis les CDN Modrinth / CurseForge, empreinte vérifiée.
 * - Chaque fichier remplacé ou retiré est archivé : on peut annuler.
 * - Mods et datapacks touchent au monde : sauvegarde complète obligatoire avant.
 */
export class MarketplaceService {
  private busy = new Set<string>();
  /** Empreintes déjà demandées à Modrinth (null = inconnue) */
  private identified = new Map<string, SourceVersion | null>();
  /** Empreintes déjà calculées (chemin + taille + date) : on ne relit pas les jars à chaque fois */
  private hashCache = new Map<string, string>();
  private modrinth: ModrinthSource;

  constructor(
    private db: Db,
    private files: FileService,
    private servers: ServerManager,
    private backups: BackupService,
    private config: ServerConfigService | null,
    private serversDir: string,
    private net: MarketNet,
    private curseforgeKey: () => string | null,
  ) {
    this.modrinth = new ModrinthSource(net);
  }

  private curseforge(): CurseforgeSource {
    const key = this.curseforgeKey();
    if (!key) throw new MarketError('Pas de clé API CurseForge (secrets/curseforge_api_key.txt).', 409);
    return new CurseforgeSource(this.net, key);
  }

  // ── Profil du serveur ─────────────────────────────────────────────────
  async profile(serverId: string): Promise<Profile> {
    let type: ServerType = 'VANILLA';
    let mc: string | null = null;
    let arclight: string | null = null;
    let modpack = false;
    const spec = this.config ? await this.config.get(serverId).then((r) => r.spec).catch(() => null) : null;
    const status = await this.servers.status(serverId);
    if (spec) {
      type = spec.type;
      arclight = spec.arclightType;
      modpack = spec.modpack !== null;
      mc = /^\d/.test(spec.version) ? spec.version : null;
    } else {
      type = (SERVER_TYPES as readonly string[]).includes(status.type) ? (status.type as ServerType) : 'VANILLA';
      mc = /^\d/.test(status.requestedVersion) ? status.requestedVersion : null;
    }
    // La version réellement lancée (lue dans les logs) fait foi si « LATEST »
    if (!mc && status.version && /^\d/.test(status.version)) mc = status.version;
    const levelName = await this.levelName(serverId);
    return {
      type,
      serverType: type,
      mcVersion: mc,
      targets: contentTargets(type, { arclightType: arclight, levelName }),
      curseforge: this.curseforgeKey() !== null,
      backups: this.backups.available,
      running: status.state === 'running',
      modpack,
    };
  }

  private async levelName(serverId: string): Promise<string> {
    try {
      const { abs } = await this.files.jail(serverId).resolve('server.properties');
      return new PropertiesFile(await readFile(abs, 'utf8')).get('level-name') || 'world';
    } catch {
      return 'world';
    }
  }

  private target(p: Profile, kind: ContentKind): ContentTarget {
    const t = p.targets.find((x) => x.kind === kind);
    if (!t) throw new MarketError(`Un serveur ${p.type} n’accepte pas les ${kind}s.`, 409);
    return t;
  }

  // ── Recherche ─────────────────────────────────────────────────────────
  async search(
    serverId: string,
    o: { kind: ContentKind; platform: ContentPlatform; q: string; sort: 'relevance' | 'downloads' | 'updated' | 'newest'; offset: number; anyVersion: boolean },
  ): Promise<{ total: number; hits: MarketHit[]; available: boolean }> {
    const p = await this.profile(serverId);
    const t = this.target(p, o.kind);
    const opts = { kind: o.kind, q: o.q, loaders: t.loaders, mc: o.anyVersion ? null : p.mcVersion, sort: o.sort, offset: o.offset };
    if (o.platform === 'curseforge' && !this.curseforgeKey()) return { total: 0, hits: [], available: false };
    const res = o.platform === 'curseforge' ? await this.curseforge().search(opts) : await this.modrinth.search(opts);
    const installed = new Set(this.rows(serverId, o.kind).filter((r) => r.platform === o.platform).map((r) => r.project_id));
    return { available: true, total: res.total, hits: res.hits.map((h) => ({ ...h, installed: installed.has(h.id) })) };
  }

  /** Versions pour le bon chargeur ; avec anyVersion, aussi celles qui n'annoncent pas la version du serveur. */
  async versions(serverId: string, kind: ContentKind, platform: ContentPlatform, projectId: string, anyVersion = false): Promise<MarketVersion[]> {
    const p = await this.profile(serverId);
    const t = this.target(p, kind);
    const list = await this.sourceVersions(platform, projectId, kind, t, anyVersion ? null : p.mcVersion);
    return list.map(({ url: _u, sha1: _s, sha512: _x, projectId: _p, ...v }) => ({ ...v, compatible: !p.mcVersion || v.mcVersions.length === 0 || v.mcVersions.includes(p.mcVersion) }));
  }

  private sourceVersions(platform: ContentPlatform, projectId: string, kind: ContentKind, t: ContentTarget, mc: string | null) {
    return platform === 'curseforge' ? this.curseforge().versions(projectId, kind, t.loaders, mc) : this.modrinth.versions(projectId, t.loaders, mc);
  }

  private project(platform: ContentPlatform, projectId: string, kind: ContentKind): Promise<SourceProject> {
    return platform === 'curseforge' ? this.curseforge().project(projectId) : this.modrinth.project(projectId, kind);
  }

  // ── Contenu installé ──────────────────────────────────────────────────
  private rows(serverId: string, kind?: ContentKind): ItemRow[] {
    return (
      kind
        ? this.db.prepare('SELECT * FROM content_items WHERE server_id = ? AND kind = ?').all(serverId, kind)
        : this.db.prepare('SELECT * FROM content_items WHERE server_id = ?').all(serverId)
    ) as unknown as ItemRow[];
  }

  private async dirOf(serverId: string, t: ContentTarget) {
    const { abs } = await this.files.jail(serverId).resolve(t.dir);
    return abs;
  }

  /** Fichiers présents dans le dossier d'un type de contenu. */
  private async scan(serverId: string, t: ContentTarget) {
    const dir = await this.dirOf(serverId, t);
    const names = await readdir(dir).catch(() => [] as string[]);
    const out: { name: string; base: string; enabled: boolean; abs: string; size: number; mtime: string; isDir: boolean }[] = [];
    for (const name of names) {
      if (name.startsWith('.')) continue;
      const abs = join(dir, name);
      const s = await lstat(abs).catch(() => null);
      if (!s || s.isSymbolicLink()) continue;
      const enabled = !name.endsWith(DISABLED);
      const base = enabled ? name : name.slice(0, -DISABLED.length);
      if (t.kind === 'datapack') {
        if (!s.isDirectory() && !/\.zip$/i.test(base)) continue;
      } else if (!s.isFile() || !/\.jar$/i.test(base)) continue;
      out.push({ name, base, enabled, abs, size: s.isDirectory() ? 0 : s.size, mtime: s.mtime.toISOString(), isDir: s.isDirectory() });
    }
    return out;
  }

  async installed(serverId: string, opts: { checkUpdates?: boolean } = {}): Promise<{ profile: MarketProfile; items: InstalledContent[]; checked: boolean }> {
    const p = await this.profile(serverId);
    const items: InstalledContent[] = [];
    for (const t of p.targets) {
      const found = await this.scan(serverId, t);
      const rows = new Map(this.rows(serverId, t.kind).map((r) => [r.file_name, r]));
      // Fichiers supprimés à la main : on oublie leur suivi
      for (const name of rows.keys()) {
        if (!found.some((f) => f.base === name)) this.db.prepare('DELETE FROM content_items WHERE server_id = ? AND kind = ? AND file_name = ?').run(serverId, t.kind, name);
      }

      // Empreintes : reconnaître les fichiers ajoutés à la main (Modrinth)
      const hashes = new Map<string, string>();
      for (const f of found) {
        if (f.isDir || f.size > MAX_FILE_BYTES) continue;
        const known = rows.get(f.base);
        if (known?.sha1 && !opts.checkUpdates) continue;
        hashes.set(f.base, await this.hashFile(f.abs, f.size, f.mtime));
      }
      await this.identifyUnknown(serverId, t, found, rows, hashes).catch(() => undefined);

      let updates = new Map<string, { versionId: string; versionName: string }>();
      if (opts.checkUpdates) updates = await this.findUpdates(t, p.mcVersion, rows, hashes);

      for (const f of found) {
        const r = rows.get(f.base);
        items.push({
          kind: t.kind,
          fileName: f.base,
          enabled: f.enabled,
          size: f.size,
          mtime: f.mtime,
          source: r
            ? { platform: r.platform, projectId: r.project_id, versionId: r.version_id, title: r.title, slug: r.slug, icon: r.icon, versionName: r.version_name, url: r.url }
            : null,
          update: updates.get(f.base) ?? null,
        });
      }
    }
    items.sort((a, b) => a.kind.localeCompare(b.kind) || (a.source?.title ?? a.fileName).localeCompare(b.source?.title ?? b.fileName, 'fr'));
    return { profile: p, items, checked: Boolean(opts.checkUpdates) };
  }

  private async hashFile(abs: string, size: number, mtime: string) {
    const key = `${abs}|${size}|${mtime}`;
    const hit = this.hashCache.get(key);
    if (hit) return hit;
    const h = createHash('sha1');
    for await (const chunk of createReadStream(abs)) h.update(chunk as Buffer);
    const value = h.digest('hex');
    if (this.hashCache.size > 2000) this.hashCache.clear();
    this.hashCache.set(key, value);
    return value;
  }

  private async identifyUnknown(serverId: string, t: ContentTarget, found: { base: string }[], rows: Map<string, ItemRow>, hashes: Map<string, string>) {
    const unknown = found.filter((f) => !rows.has(f.base) && hashes.has(f.base));
    const ask = [...new Set(unknown.map((f) => hashes.get(f.base)!).filter((h) => !this.identified.has(h)))];
    if (ask.length) {
      const res = await this.modrinth.identify(ask);
      for (const h of ask) this.identified.set(h, res.get(h) ?? null);
    }
    const hits = unknown.map((f) => ({ f, v: this.identified.get(hashes.get(f.base)!) })).filter((x): x is { f: { base: string }; v: SourceVersion } => Boolean(x.v));
    if (!hits.length) return;
    const projects = new Map((await this.modrinth.projects([...new Set(hits.map((h) => h.v.projectId))], t.kind)).map((p) => [p.id, p]));
    for (const { f, v } of hits) {
      const proj = projects.get(v.projectId);
      if (!proj) continue;
      const row = this.trackRow(serverId, t.kind, f.base, proj, v, hashes.get(f.base)!);
      rows.set(f.base, row);
    }
  }

  private async findUpdates(t: ContentTarget, mc: string | null, rows: Map<string, ItemRow>, hashes: Map<string, string>) {
    const out = new Map<string, { versionId: string; versionName: string }>();
    // Modrinth : une seule requête pour tout le dossier
    const mr = [...rows.values()].filter((r) => r.platform === 'modrinth' && hashes.has(r.file_name));
    if (mr.length) {
      const latest = await this.modrinth.latest(mr.map((r) => hashes.get(r.file_name)!), t.loaders, mc).catch(() => new Map<string, SourceVersion>());
      for (const r of mr) {
        const v = latest.get(hashes.get(r.file_name)!);
        if (v && v.id !== r.version_id) out.set(r.file_name, { versionId: v.id, versionName: v.versionNumber });
      }
    }
    // CurseForge : projet par projet
    const cf = [...rows.values()].filter((r) => r.platform === 'curseforge');
    if (cf.length && this.curseforgeKey()) {
      const src = this.curseforge();
      for (const r of cf) {
        const best = pickBest(await src.versions(r.project_id, t.kind, t.loaders, mc).catch(() => []));
        if (best && best.id !== r.version_id && best.downloadable) out.set(r.file_name, { versionId: best.id, versionName: best.name });
      }
    }
    return out;
  }

  private trackRow(serverId: string, kind: ContentKind, fileName: string, proj: SourceProject, v: SourceVersion, sha1: string | null): ItemRow {
    const row: ItemRow = {
      server_id: serverId,
      kind,
      file_name: fileName,
      platform: proj.platform,
      project_id: proj.id,
      version_id: v.id,
      title: proj.title,
      slug: proj.slug,
      icon: proj.icon,
      version_name: v.versionNumber,
      url: proj.url,
      sha1,
      installed_at: new Date().toISOString(),
    };
    this.putRow(row);
    return row;
  }

  private putRow(r: ItemRow) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO content_items (server_id, kind, file_name, platform, project_id, version_id, title, slug, icon, version_name, url, sha1, installed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(r.server_id, r.kind, r.file_name, r.platform, r.project_id, r.version_id, r.title, r.slug, r.icon, r.version_name, r.url, r.sha1, r.installed_at);
  }

  // ── Plan d'installation (dépendances comprises) ─────────────────────────
  async plan(serverId: string, req: { kind: ContentKind; platform: ContentPlatform; projectId: string; versionId?: string | null }): Promise<InstallPlan & { _versions: SourceVersion[]; _projects: SourceProject[] }> {
    const p = await this.profile(serverId);
    const t = this.target(p, req.kind);
    const { items: present } = await this.installed(serverId);
    const tracked = this.rows(serverId, req.kind);
    const byProject = new Map(tracked.filter((r) => r.platform === req.platform).map((r) => [r.project_id, r]));
    const fileNames = new Set(present.filter((i) => i.kind === req.kind).map((i) => i.fileName));

    const items: InstallPlanItem[] = [];
    const versions: SourceVersion[] = [];
    const projects: SourceProject[] = [];
    const satisfied: string[] = [];
    const warnings: string[] = [];
    const seen = new Set<string>();

    const compatible = (v: SourceVersion) =>
      (req.platform === 'curseforge' && req.kind !== 'mod') || v.loaders.length === 0 || v.loaders.some((l) => t.loaders.includes(l));

    const resolve = async (projectId: string, versionId: string | null, reason: InstallPlanItem['reason']) => {
      if (seen.has(projectId)) return;
      seen.add(projectId);
      if (items.length >= MAX_DEPENDENCIES) throw new MarketError('Trop de dépendances : installe ce contenu à la main.', 422);

      let v: SourceVersion | null = null;
      if (versionId) {
        v = req.platform === 'curseforge' ? await this.curseforge().version(projectId, versionId) : await this.modrinth.version(versionId);
        if (v.projectId !== projectId) throw new MarketError('Cette version n’appartient pas à ce projet.', 400);
        const mcOk = !p.mcVersion || v.mcVersions.length === 0 || v.mcVersions.includes(p.mcVersion);
        if (!compatible(v)) {
          // Mauvais chargeur (ex. un mod Fabric dans plugins/) : jamais
          if (reason === 'requested') throw new MarketError(`Cette version est faite pour ${v.loaders.join(', ')}, pas pour ${p.type}.`, 409);
          v = null;
        } else if (!mcOk) {
          if (reason === 'requested') warnings.push(`La version choisie n’annonce pas Minecraft ${p.mcVersion} : elle peut ne pas fonctionner.`);
          else v = null; // dépendance : on prend plutôt la meilleure version compatible
        }
      }
      if (!v) v = pickBest(await this.sourceVersions(req.platform, projectId, req.kind, t, p.mcVersion));
      const proj = await this.project(req.platform, projectId, req.kind);
      if (!v) throw new MarketError(`${proj.title} : aucune version compatible avec ${p.type}${p.mcVersion ? ` ${p.mcVersion}` : ''}.`, 409);
      if (!v.downloadable || !v.url) {
        throw new MarketError(`${proj.title} : l’auteur n’autorise pas le téléchargement par des applications tierces. Télécharge-le sur ${proj.url} et ajoute-le avec le gestionnaire de fichiers.`, 409);
      }
      const name = safeContentFileName(v.fileName);
      if (!name) throw new MarketError(`${proj.title} : nom de fichier inattendu (${v.fileName}).`, 422);

      const current = byProject.get(projectId);
      if (current && current.version_id === v.id) {
        if (reason === 'requested') throw new MarketError(`${proj.title} est déjà installé dans cette version.`, 409);
        satisfied.push(proj.title);
        return;
      }
      if (current && reason === 'dependency') {
        satisfied.push(proj.title);
        return;
      }
      items.push({
        projectId,
        title: proj.title,
        icon: proj.icon,
        versionId: v.id,
        versionName: v.versionNumber,
        fileName: name,
        size: v.size,
        reason,
        replaces: current?.file_name ?? (fileNames.has(name) ? name : null),
      });
      versions.push(v);
      projects.push(proj);

      for (const d of v.dependencies) {
        let depProject = d.projectId;
        if (!depProject && d.versionId && req.platform === 'modrinth') depProject = (await this.modrinth.version(d.versionId)).projectId;
        if (!depProject) continue;
        if (d.type === 'required') await resolve(depProject, d.versionId, 'dependency');
        else if (d.type === 'incompatible' && byProject.has(depProject)) warnings.push(`${proj.title} est indiqué incompatible avec ${byProject.get(depProject)!.title}, déjà installé.`);
      }
    };

    await resolve(req.projectId, req.versionId ?? null, 'requested');
    if (p.modpack && req.kind === 'mod') warnings.push('Ce serveur installe un modpack : au démarrage, le modpack peut remettre le dossier mods/ comme il le veut.');

    // Dépendances installées à la main mais reconnues ailleurs (ex. une autre plateforme) : pas de doublon de fichier
    for (const it of items) {
      const dup = items.filter((o) => o.fileName.toLowerCase() === it.fileName.toLowerCase());
      if (dup.length > 1) throw new MarketError(`Deux fichiers portent le même nom (${it.fileName}).`, 409);
    }

    return { kind: req.kind, items, satisfied, warnings, backupFirst: req.kind !== 'plugin', _versions: versions, _projects: projects };
  }

  // ── Actions ───────────────────────────────────────────────────────────
  private async lock<T>(serverId: string, fn: () => Promise<T>): Promise<T> {
    if (this.busy.has(serverId)) throw new MarketError('Une opération du marketplace est déjà en cours sur ce serveur.', 409);
    this.busy.add(serverId);
    try {
      return await fn();
    } finally {
      this.busy.delete(serverId);
    }
  }

  private archiveDir(serverId: string, historyId: number) {
    this.files.jail(serverId); // valide l'identifiant
    return join(this.serversDir, ARCHIVE_DIR, serverId, String(historyId));
  }

  private async backupBefore(serverId: string, kind: ContentKind, label: string, actor: Actor): Promise<string | null> {
    if (kind === 'plugin') return null;
    if (!this.backups.available) {
      throw new MarketError('Les sauvegardes ne sont pas configurées : refusé, car une sauvegarde est obligatoire avant de toucher aux mods ou aux datapacks.', 409);
    }
    const snap = await this.backups.backup(serverId, { kind: 'pre-change', name: `Avant : ${label}`, actor }).catch((err: Error) => {
      throw new MarketError(`Sauvegarde avant changement impossible, rien n’a été modifié : ${err.message}`, 500);
    });
    if (!snap) throw new MarketError('La sauvegarde avant changement n’a pas pu être retrouvée : rien n’a été modifié.', 500);
    return snap.shortId;
  }

  private newHistory(serverId: string, actor: Actor, action: MarketHistoryEntry['action'], kind: ContentKind, summary: string): number {
    const r = this.db
      .prepare(`INSERT INTO content_history (server_id, at, by, action, kind, summary, added, removed, tracking) VALUES (?, ?, ?, ?, ?, ?, '[]', '[]', '{}')`)
      .run(serverId, new Date().toISOString(), actor.username, action, kind, summary);
    return Number(r.lastInsertRowid);
  }

  private finishHistory(id: number, added: string[], removed: string[], tracking: { added: ItemRow[]; removed: ItemRow[] }, backup: string | null) {
    this.db
      .prepare('UPDATE content_history SET added = ?, removed = ?, tracking = ?, backup = ? WHERE id = ?')
      .run(JSON.stringify(added), JSON.stringify(removed), JSON.stringify(tracking), backup, id);
  }

  async install(serverId: string, req: { kind: ContentKind; platform: ContentPlatform; projectId: string; versionId?: string | null }, actor: Actor): Promise<MarketActionResult & { plan: InstallPlan }> {
    return this.lock(serverId, async () => {
      const plan = await this.plan(serverId, req);
      const { _versions: versions, _projects: projects, ...publicPlan } = plan;
      if (plan.items.length === 0) throw new MarketError('Rien à installer.', 409);
      const isUpdate = plan.items[0]!.replaces !== null && this.rows(serverId, req.kind).some((r) => r.file_name === plan.items[0]!.replaces);
      const main = plan.items[0]!;
      const summary = `${isUpdate ? 'Mise à jour' : 'Installation'} de ${main.title} ${main.versionName}${plan.items.length > 1 ? ` (+ ${plan.items.length - 1} dépendance${plan.items.length > 2 ? 's' : ''})` : ''}`;

      // 1. Tout télécharger et vérifier AVANT de toucher au serveur
      const buffers: Buffer[] = [];
      for (const v of versions) {
        const buf = await this.net.download(v.url!, MAX_FILE_BYTES).catch((err: Error) => {
          throw new MarketError(`Téléchargement de ${v.fileName} impossible : ${err.message}`, 502);
        });
        if (v.sha512 ? sha512Of(buf) !== v.sha512 : v.sha1 ? sha1Of(buf) !== v.sha1 : true) {
          throw new MarketError(`${v.fileName} : empreinte incorrecte ou absente, fichier refusé.`, 502);
        }
        buffers.push(buf);
      }

      // 2. Sauvegarde (mods, datapacks)
      const backup = await this.backupBefore(serverId, req.kind, summary.toLowerCase(), actor);

      // 3. Écriture, avec retour en arrière si quelque chose échoue
      const t = this.target(await this.profile(serverId), req.kind);
      const dir = await this.dirOf(serverId, t);
      await mkdir(dir, { recursive: true });
      const hid = this.newHistory(serverId, actor, isUpdate ? 'update' : 'install', req.kind, summary);
      const archive = this.archiveDir(serverId, hid);
      const added: string[] = [];
      const removed: string[] = [];
      const tracking = { added: [] as ItemRow[], removed: [] as ItemRow[] };
      const undo: (() => Promise<void>)[] = [];
      try {
        for (let i = 0; i < plan.items.length; i++) {
          const it = plan.items[i]!;
          if (it.replaces) {
            for (const old of [it.replaces, it.replaces + DISABLED]) {
              const from = join(dir, old);
              if (!(await exists(from))) continue;
              await mkdir(archive, { recursive: true });
              await rename(from, join(archive, old));
              undo.push(() => rename(join(archive, old), from));
              removed.push(old);
            }
            const oldRow = this.rows(serverId, req.kind).find((r) => r.file_name === it.replaces);
            if (oldRow) {
              tracking.removed.push(oldRow);
              this.db.prepare('DELETE FROM content_items WHERE server_id = ? AND kind = ? AND file_name = ?').run(serverId, req.kind, oldRow.file_name);
              undo.push(async () => this.putRow(oldRow));
            }
          }
          const dest = join(dir, it.fileName);
          if (await exists(dest)) {
            await mkdir(archive, { recursive: true });
            await rename(dest, join(archive, it.fileName));
            undo.push(() => rename(join(archive, it.fileName), dest));
            removed.push(it.fileName);
          }
          const tmp = join(dir, `.mcd-${randomBytes(6).toString('hex')}.part`);
          await writeFile(tmp, buffers[i]!, { mode: 0o644 });
          await rename(tmp, dest);
          undo.push(() => rm(dest, { force: true }));
          added.push(it.fileName);
          const row = this.trackRow(serverId, req.kind, it.fileName, projects[i]!, versions[i]!, sha1Of(buffers[i]!));
          tracking.added.push(row);
          undo.push(async () => void this.db.prepare('DELETE FROM content_items WHERE server_id = ? AND kind = ? AND file_name = ?').run(serverId, req.kind, it.fileName));
        }
      } catch (err) {
        for (const u of undo.reverse()) await u().catch(() => undefined);
        this.db.prepare('DELETE FROM content_history WHERE id = ?').run(hid);
        throw new MarketError(`Installation interrompue, tout a été remis comme avant : ${(err as Error).message}`, 500);
      }
      this.finishHistory(hid, added, removed, tracking, backup);
      await this.pruneArchives(serverId);
      audit(this.db, {
        category: 'marketplace',
        action: isUpdate ? 'content_updated' : 'content_installed',
        serverId,
        userId: actor.userId,
        username: actor.username,
        ip: actor.ip,
        details: { kind: req.kind, platform: req.platform, items: plan.items.map((i) => `${i.title} ${i.versionName}`), removed, backup },
      });
      return { plan: publicPlan, summary, added, removed, backup, restartNeeded: await this.servers.isRunning(serverId) };
    });
  }

  /** Mise à jour d'un contenu suivi vers sa dernière version compatible. */
  async update(serverId: string, kind: ContentKind, fileName: string, versionId: string | null, actor: Actor) {
    const row = this.rows(serverId, kind).find((r) => r.file_name === fileName);
    if (!row) throw new MarketError('Ce fichier n’est pas suivi par le marketplace : impossible de savoir d’où il vient.', 404);
    // La version annoncée comme mise à jour (sinon : celle que la vérification trouve maintenant)
    let target = versionId;
    if (!target) {
      const { items } = await this.installed(serverId, { checkUpdates: true });
      target = items.find((i) => i.kind === kind && i.fileName === fileName)?.update?.versionId ?? null;
      if (!target) throw new MarketError('Déjà à jour.', 409);
    }
    return this.install(serverId, { kind, platform: row.platform, projectId: row.project_id, versionId: target }, actor);
  }

  private async findFile(serverId: string, kind: ContentKind, fileName: string) {
    const t = this.target(await this.profile(serverId), kind);
    const base = fileName.endsWith(DISABLED) ? fileName.slice(0, -DISABLED.length) : fileName;
    if (!base || base.includes('/') || base.includes('\\') || base.startsWith('.')) throw new MarketError('Nom de fichier invalide.');
    const f = (await this.scan(serverId, t)).find((x) => x.base === base);
    if (!f) throw new MarketError('Fichier introuvable.', 404);
    return { t, f, dir: await this.dirOf(serverId, t) };
  }

  async remove(serverId: string, kind: ContentKind, fileName: string, actor: Actor): Promise<MarketActionResult> {
    return this.lock(serverId, async () => {
      const { f, dir } = await this.findFile(serverId, kind, fileName);
      const row = this.rows(serverId, kind).find((r) => r.file_name === f.base);
      const summary = `Retrait de ${row?.title ?? f.base}`;
      const backup = await this.backupBefore(serverId, kind, summary.toLowerCase(), actor);
      const hid = this.newHistory(serverId, actor, 'remove', kind, summary);
      const archive = this.archiveDir(serverId, hid);
      await mkdir(archive, { recursive: true });
      await rename(join(dir, f.name), join(archive, f.name));
      if (row) this.db.prepare('DELETE FROM content_items WHERE server_id = ? AND kind = ? AND file_name = ?').run(serverId, kind, f.base);
      this.finishHistory(hid, [], [f.name], { added: [], removed: row ? [row] : [] }, backup);
      audit(this.db, { category: 'marketplace', action: 'content_removed', serverId, userId: actor.userId, username: actor.username, ip: actor.ip, details: { kind, file: f.name, backup } });
      return { summary, added: [], removed: [f.name], backup, restartNeeded: await this.servers.isRunning(serverId) };
    });
  }

  /** Active / désactive un plugin ou un mod sans le supprimer (suffixe .disabled). */
  async toggle(serverId: string, kind: ContentKind, fileName: string, actor: Actor) {
    if (kind === 'datapack') throw new MarketError('Un datapack se désactive en jeu (/datapack disable) ou en le retirant.');
    return this.lock(serverId, async () => {
      const { f, dir } = await this.findFile(serverId, kind, fileName);
      const to = f.enabled ? f.base + DISABLED : f.base;
      if (await exists(join(dir, to))) throw new MarketError('Un fichier du même nom existe déjà.', 409);
      await rename(join(dir, f.name), join(dir, to));
      audit(this.db, { category: 'marketplace', action: 'content_toggled', serverId, userId: actor.userId, username: actor.username, ip: actor.ip, details: { kind, file: f.base, enabled: !f.enabled } });
      return { enabled: !f.enabled, restartNeeded: await this.servers.isRunning(serverId) };
    });
  }

  // ── Historique et annulation ──────────────────────────────────────────
  async history(serverId: string): Promise<MarketHistoryEntry[]> {
    this.files.jail(serverId);
    const rows = this.db.prepare('SELECT * FROM content_history WHERE server_id = ? ORDER BY id DESC LIMIT 50').all(serverId) as unknown as HistoryRow[];
    const p = await this.profile(serverId).catch(() => null);
    const out: MarketHistoryEntry[] = [];
    for (const r of rows) {
      const added = JSON.parse(r.added) as string[];
      const removed = JSON.parse(r.removed) as string[];
      let canRollback = false;
      if (!r.rolled_back && p && p.targets.some((t) => t.kind === r.kind)) canRollback = await this.rollbackPossible(serverId, r, added, removed, p).catch(() => false);
      out.push({ id: r.id, at: r.at, by: r.by, action: r.action, kind: r.kind, summary: r.summary, added, removed, backup: r.backup, canRollback });
    }
    return out;
  }

  private async rollbackPossible(serverId: string, r: HistoryRow, added: string[], removed: string[], p: Profile) {
    const dir = await this.dirOf(serverId, this.target(p, r.kind));
    const archive = this.archiveDir(serverId, r.id);
    for (const a of added) if (!(await exists(join(dir, a))) && !(await exists(join(dir, a + DISABLED)))) return false;
    for (const x of removed) {
      if (!(await exists(join(archive, x)))) return false;
      if (!added.includes(x) && (await exists(join(dir, x)))) return false;
    }
    return added.length + removed.length > 0;
  }

  async rollback(serverId: string, historyId: number, actor: Actor): Promise<MarketActionResult> {
    return this.lock(serverId, async () => {
      const r = this.db.prepare('SELECT * FROM content_history WHERE id = ? AND server_id = ?').get(historyId, serverId) as unknown as HistoryRow | undefined;
      if (!r) throw new MarketError('Entrée d’historique introuvable.', 404);
      if (r.rolled_back) throw new MarketError('Ce changement a déjà été annulé.', 409);
      const p = await this.profile(serverId);
      const added = JSON.parse(r.added) as string[];
      const removed = JSON.parse(r.removed) as string[];
      if (!(await this.rollbackPossible(serverId, r, added, removed, p))) {
        throw new MarketError('Impossible d’annuler : les fichiers ont changé depuis (ou l’archive a expiré).', 409);
      }
      const tracking = JSON.parse(r.tracking) as { added: ItemRow[]; removed: ItemRow[] };
      const summary = `Annulation : ${r.summary.charAt(0).toLowerCase()}${r.summary.slice(1)}`;
      const backup = await this.backupBefore(serverId, r.kind, summary.toLowerCase(), actor);
      const dir = await this.dirOf(serverId, this.target(p, r.kind));
      const oldArchive = this.archiveDir(serverId, r.id);
      const hid = this.newHistory(serverId, actor, 'rollback', r.kind, summary);
      const archive = this.archiveDir(serverId, hid);
      await mkdir(archive, { recursive: true });
      await mkdir(dir, { recursive: true });

      // Ce qui avait été ajouté part à l'archive (et reste récupérable)…
      const nowRemoved: string[] = [];
      for (const a of added) {
        const name = (await exists(join(dir, a))) ? a : a + DISABLED;
        await rename(join(dir, name), join(archive, name));
        nowRemoved.push(name);
        this.db.prepare('DELETE FROM content_items WHERE server_id = ? AND kind = ? AND file_name = ?').run(serverId, r.kind, a);
      }
      // … et ce qui avait été retiré revient
      for (const x of removed) await rename(join(oldArchive, x), join(dir, x));
      for (const row of tracking.removed) this.putRow({ ...row, server_id: serverId });

      this.db.prepare('UPDATE content_history SET rolled_back = 1 WHERE id = ?').run(r.id);
      this.finishHistory(hid, removed, nowRemoved, { added: tracking.removed, removed: tracking.added }, backup);
      audit(this.db, {
        category: 'marketplace',
        action: 'content_rolled_back',
        serverId,
        userId: actor.userId,
        username: actor.username,
        ip: actor.ip,
        details: { kind: r.kind, of: r.summary, restored: removed, removed: nowRemoved, backup },
      });
      return { summary, added: removed, removed: nowRemoved, backup, restartNeeded: await this.servers.isRunning(serverId) };
    });
  }

  /** Les archives (fichiers remplacés ou retirés) sont gardées 30 jours. */
  private async pruneArchives(serverId: string) {
    const root = join(this.serversDir, ARCHIVE_DIR, serverId);
    const limit = new Date(Date.now() - ARCHIVE_DAYS * 86400_000).toISOString();
    const old = this.db.prepare('SELECT id FROM content_history WHERE server_id = ? AND at < ?').all(serverId, limit) as { id: number }[];
    for (const { id } of old) await rm(join(root, String(id)), { recursive: true, force: true });
    const entries = await readdir(root).catch(() => [] as string[]);
    for (const e of entries) {
      const s = await stat(join(root, e)).catch(() => null);
      if (s && s.mtime.toISOString() < limit) await rm(join(root, e), { recursive: true, force: true });
    }
  }
}

export { UpstreamError };
