/**
 * Marketplace : plugins, mods et datapacks (Modrinth, puis CurseForge).
 * Les règles de compatibilité sont ici pour que l'API et l'interface disent la même chose.
 */
import type { ServerType } from './serverSpec.js';

export const CONTENT_KINDS = ['plugin', 'mod', 'datapack'] as const;
export type ContentKind = (typeof CONTENT_KINDS)[number];
export type ContentPlatform = 'modrinth' | 'curseforge';

export const CONTENT_KIND_LABELS: Record<ContentKind, { one: string; many: string }> = {
  plugin: { one: 'plugin', many: 'Plugins' },
  mod: { one: 'mod', many: 'Mods' },
  datapack: { one: 'datapack', many: 'Datapacks' },
};

export interface ContentTarget {
  kind: ContentKind;
  /** Chargeurs acceptés, du plus précis au plus général (noms Modrinth). */
  loaders: string[];
  /** Dossier dans les fichiers du serveur. */
  dir: string;
}

/**
 * Ce qu'un type de serveur accepte. Un datapack marche partout (dossier du monde).
 * Arclight accepte à la fois les mods (selon sa variante) et les plugins.
 */
export function contentTargets(type: ServerType, opts: { arclightType?: string | null; levelName?: string } = {}): ContentTarget[] {
  const level = opts.levelName && /^[^/\\]+$/.test(opts.levelName) && opts.levelName !== '..' ? opts.levelName : 'world';
  const datapack: ContentTarget = { kind: 'datapack', loaders: ['datapack'], dir: `${level}/datapacks` };
  const plugins = (loaders: string[]): ContentTarget => ({ kind: 'plugin', loaders, dir: 'plugins' });
  const mods = (loaders: string[]): ContentTarget => ({ kind: 'mod', loaders, dir: 'mods' });
  switch (type) {
    case 'PAPER':
      return [plugins(['paper', 'spigot', 'bukkit']), datapack];
    case 'PURPUR':
      return [plugins(['purpur', 'paper', 'spigot', 'bukkit']), datapack];
    case 'FOLIA':
      // Folia casse la plupart des plugins : seuls ceux marqués « folia »
      return [plugins(['folia']), datapack];
    case 'SPIGOT':
      return [plugins(['spigot', 'bukkit']), datapack];
    case 'FABRIC':
      return [mods(['fabric']), datapack];
    case 'QUILT':
      return [mods(['quilt', 'fabric']), datapack];
    case 'FORGE':
      return [mods(['forge']), datapack];
    case 'NEOFORGE':
      return [mods(['neoforge']), datapack];
    case 'ARCLIGHT': {
      const v = (opts.arclightType ?? 'NEOFORGE').toLowerCase();
      return [mods([v === 'fabric' ? 'fabric' : v === 'forge' ? 'forge' : 'neoforge']), plugins(['paper', 'spigot', 'bukkit']), datapack];
    }
    default:
      return [datapack];
  }
}

export interface MarketProfile {
  serverType: string;
  mcVersion: string | null;
  targets: ContentTarget[];
  curseforge: boolean;
  backups: boolean;
  running: boolean;
  /** Le serveur installe un modpack : itzg peut resynchroniser mods/ au démarrage */
  modpack: boolean;
}

export interface MarketHit {
  platform: ContentPlatform;
  id: string;
  slug: string;
  title: string;
  description: string;
  icon: string | null;
  author: string;
  downloads: number;
  updated: string;
  url: string;
  /** Déjà installé sur ce serveur (même projet) */
  installed: boolean;
}

export interface MarketDependency {
  projectId: string;
  versionId: string | null;
  type: 'required' | 'optional' | 'incompatible' | 'embedded';
}

export interface MarketVersion {
  id: string;
  name: string;
  versionNumber: string;
  mcVersions: string[];
  loaders: string[];
  date: string;
  channel: 'release' | 'beta' | 'alpha';
  fileName: string;
  size: number;
  /** null = l'auteur interdit le téléchargement par des applications tierces */
  downloadable: boolean;
  dependencies: MarketDependency[];
  /** Annonce la version de Minecraft du serveur (sinon : à tes risques) */
  compatible: boolean;
}

export interface InstalledContent {
  kind: ContentKind;
  fileName: string;
  /** false = désactivé (.disabled), le serveur l'ignore */
  enabled: boolean;
  size: number;
  mtime: string;
  /** Connu du marketplace (installé ici, ou reconnu par son empreinte) */
  source: {
    platform: ContentPlatform;
    projectId: string;
    versionId: string;
    title: string;
    slug: string;
    icon: string | null;
    versionName: string;
    url: string;
  } | null;
  update: { versionId: string; versionName: string } | null;
}

export interface InstallPlanItem {
  projectId: string;
  title: string;
  icon: string | null;
  versionId: string;
  versionName: string;
  fileName: string;
  size: number;
  reason: 'requested' | 'dependency';
  /** Remplace ce fichier (mise à jour) */
  replaces: string | null;
}

export interface InstallPlan {
  kind: ContentKind;
  items: InstallPlanItem[];
  /** Dépendances déjà présentes */
  satisfied: string[];
  warnings: string[];
  /** Une sauvegarde complète est faite avant (mods et datapacks touchent au monde) */
  backupFirst: boolean;
}

export interface MarketHistoryEntry {
  id: number;
  at: string;
  by: string;
  action: 'install' | 'update' | 'remove' | 'rollback';
  kind: ContentKind;
  summary: string;
  added: string[];
  removed: string[];
  backup: string | null;
  /** Peut encore être annulé (fichiers toujours en place, archive présente) */
  canRollback: boolean;
}

export interface MarketActionResult {
  summary: string;
  added: string[];
  removed: string[];
  backup: string | null;
  /** Le serveur tourne : il faut redémarrer pour appliquer */
  restartNeeded: boolean;
}

/** Nom de fichier acceptable dans plugins/, mods/ ou datapacks/. */
export function safeContentFileName(name: string): string | null {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(/[^A-Za-z0-9._+()[\] -]/g, '_').replace(/^[.\s]+/, '');
  if (!/\.(jar|zip)$/i.test(cleaned) || cleaned.length > 160 || cleaned.length < 5) return null;
  return cleaned;
}
