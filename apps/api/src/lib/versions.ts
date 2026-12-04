import { readFileSync } from 'node:fs';
import type { ServerType } from '@mcd/shared';

export const USER_AGENT = 'T2GANG-MC-Dashboard/1.0 (tableau de bord auto-hébergé)';

export interface VersionList {
  versions: { id: string; stable: boolean }[];
  /** Versions du chargeur (Forge, NeoForge…) par version de Minecraft, la plus récente d'abord. */
  loaders?: Record<string, string[]>;
  /** Chargeurs indépendants de la version de Minecraft (Fabric, Quilt). */
  globalLoaders?: string[];
}

const cache = new Map<string, { at: number; value: unknown }>();
const TTL = 3600_000;

async function getJson<T>(url: string): Promise<T> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < TTL) return hit.value as T;
  const res = await fetch(url, { headers: { 'user-agent': USER_AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${new URL(url).hostname} a répondu ${res.status}`);
  const value = url.endsWith('.xml') ? await res.text() : await res.json();
  cache.set(url, { at: Date.now(), value });
  return value as T;
}

const isStable = (v: string) => !/-|w\d/i.test(v);

async function mojang(): Promise<VersionList> {
  const d = await getJson<{ versions: { id: string; type: string }[] }>('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json');
  return {
    versions: d.versions.filter((v) => v.type === 'release' || v.type === 'snapshot').map((v) => ({ id: v.id, stable: v.type === 'release' })),
  };
}

async function paperLike(project: 'paper' | 'folia'): Promise<VersionList> {
  const d = await getJson<{ versions: Record<string, string[]> }>(`https://fill.papermc.io/v3/projects/${project}`);
  return { versions: Object.values(d.versions).flat().map((id) => ({ id, stable: isStable(id) })) };
}

async function purpur(): Promise<VersionList> {
  const d = await getJson<{ versions: string[] }>('https://api.purpurmc.org/v2/purpur');
  return { versions: [...d.versions].reverse().map((id) => ({ id, stable: isStable(id) })) };
}

async function fabricLike(kind: 'fabric' | 'quilt'): Promise<VersionList> {
  const base = kind === 'fabric' ? 'https://meta.fabricmc.net/v2' : 'https://meta.quiltmc.org/v3';
  const [games, loaders] = await Promise.all([
    getJson<{ version: string; stable?: boolean }[]>(`${base}/versions/game`),
    getJson<{ version: string; stable?: boolean }[]>(`${base}/versions/loader`),
  ]);
  return {
    versions: games.map((g) => ({ id: g.version, stable: g.stable ?? isStable(g.version) })),
    globalLoaders: loaders.filter((l) => l.stable !== false && !/beta|alpha|pre|rc/i.test(l.version)).map((l) => l.version).slice(0, 15),
  };
}

async function forge(): Promise<VersionList> {
  const d = await getJson<{ promos: Record<string, string> }>('https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json');
  const loaders: Record<string, string[]> = {};
  for (const [key, v] of Object.entries(d.promos)) {
    const m = /^(.+)-(latest|recommended)$/.exec(key);
    if (!m) continue;
    const list = (loaders[m[1]!] ??= []);
    if (m[2] === 'latest') list.unshift(v);
    else if (!list.includes(v)) list.push(v);
  }
  const versions = Object.keys(loaders)
    .sort((a, b) => cmp(b, a))
    .map((id) => ({ id, stable: true }));
  return { versions, loaders };
}

/** « 26.3.0.119 » → « 26.3 » ; « 21.1.268 » → « 1.21.1 » ; « 21.0.5 » → « 1.21 ». */
export function neoforgeToMc(v: string): string | null {
  const parts = v.split('-')[0]!.split('.').map(Number);
  if (parts.some(Number.isNaN) || parts.length < 3) return null;
  if (parts[0]! >= 26) {
    const mc = parts.slice(0, -1);
    while (mc.length > 2 && mc[mc.length - 1] === 0) mc.pop();
    return mc.join('.');
  }
  return parts[1] === 0 ? `1.${parts[0]}` : `1.${parts[0]}.${parts[1]}`;
}

async function neoforge(): Promise<VersionList> {
  const xml = await getJson<string>('https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml');
  const all = [...xml.matchAll(/<version>([^<]+)<\/version>/g)].map((m) => m[1]!);
  const loaders: Record<string, string[]> = {};
  for (const v of all) {
    const mc = neoforgeToMc(v);
    if (mc) (loaders[mc] ??= []).push(v);
  }
  for (const k of Object.keys(loaders)) loaders[k] = loaders[k]!.sort((a, b) => cmp(b, a)).slice(0, 15);
  return { versions: Object.keys(loaders).sort((a, b) => cmp(b, a)).map((id) => ({ id, stable: true })), loaders };
}

function cmp(a: string, b: string) {
  const pa = a.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

export async function versionsFor(type: ServerType): Promise<VersionList> {
  switch (type) {
    case 'VANILLA':
    case 'SPIGOT':
    case 'ARCLIGHT':
      return mojang();
    case 'PAPER':
      return paperLike('paper');
    case 'FOLIA':
      return paperLike('folia');
    case 'PURPUR':
      return purpur();
    case 'FABRIC':
      return fabricLike('fabric');
    case 'QUILT':
      return fabricLike('quilt');
    case 'FORGE':
      return forge();
    case 'NEOFORGE':
      return neoforge();
  }
}

// ── Modpacks ──────────────────────────────────────────────────────────
export interface ModpackHit {
  platform: 'modrinth' | 'curseforge';
  id: string;
  slug: string;
  title: string;
  description: string;
  icon: string | null;
  author: string;
  downloads: number;
  updated: string;
  mcVersions: string[];
  loaders: string[];
  url: string;
}

export interface ModpackVersion {
  id: string;
  name: string;
  mcVersions: string[];
  loaders: string[];
  date: string;
  channel: string;
}

const MR = 'https://api.modrinth.com/v2';

export async function searchModrinth(q: string, opts: { mc?: string; loader?: string; sort?: string; offset?: number }) {
  const facets: string[][] = [['project_type:modpack'], ['server_side:required', 'server_side:optional']];
  if (opts.mc) facets.push([`versions:${opts.mc}`]);
  if (opts.loader) facets.push([`categories:${opts.loader}`]);
  const sort = opts.sort === 'downloads' || opts.sort === 'updated' || opts.sort === 'newest' ? opts.sort : 'relevance';
  const p = new URLSearchParams({ query: q, facets: JSON.stringify(facets), index: sort, limit: '20', offset: String(opts.offset ?? 0) });
  const d = await getJson<{
    hits: { project_id: string; slug: string; title: string; description: string; icon_url: string | null; author: string; downloads: number; date_modified: string; versions: string[]; categories: string[] }[];
    total_hits: number;
  }>(`${MR}/search?${p}`);
  return {
    total: d.total_hits,
    hits: d.hits.map(
      (h): ModpackHit => ({
        platform: 'modrinth',
        id: h.project_id,
        slug: h.slug,
        title: h.title,
        description: h.description,
        icon: h.icon_url,
        author: h.author,
        downloads: h.downloads,
        updated: h.date_modified,
        mcVersions: h.versions.filter((v) => isStable(v)).slice(-6).reverse(),
        loaders: h.categories.filter((c) => ['fabric', 'forge', 'neoforge', 'quilt'].includes(c)),
        url: `https://modrinth.com/modpack/${h.slug}`,
      }),
    ),
  };
}

export async function modrinthVersions(slug: string): Promise<ModpackVersion[]> {
  const d = await getJson<{ id: string; name: string; version_number: string; game_versions: string[]; loaders: string[]; date_published: string; version_type: string }[]>(
    `${MR}/project/${encodeURIComponent(slug)}/version`,
  );
  return d.slice(0, 30).map((v) => ({ id: v.id, name: `${v.name} (${v.version_number})`, mcVersions: v.game_versions, loaders: v.loaders, date: v.date_published, channel: v.version_type }));
}

const CF = 'https://api.curseforge.com/v1';
const CF_LOADERS: Record<string, number> = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 };

async function cfGet<T>(path: string, key: string): Promise<T> {
  const res = await fetch(`${CF}${path}`, { headers: { 'x-api-key': key, accept: 'application/json', 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(15_000) });
  if (res.status === 403) throw new Error('Clé CurseForge refusée.');
  if (!res.ok) throw new Error(`CurseForge a répondu ${res.status}`);
  return (await res.json()) as T;
}

export async function searchCurseforge(key: string, q: string, opts: { mc?: string; loader?: string; sort?: string; offset?: number }) {
  const p = new URLSearchParams({ gameId: '432', classId: '4471', searchFilter: q, pageSize: '20', index: String(opts.offset ?? 0), sortOrder: 'desc' });
  p.set('sortField', opts.sort === 'updated' ? '3' : opts.sort === 'newest' ? '11' : '2');
  if (opts.mc) p.set('gameVersion', opts.mc);
  if (opts.loader && CF_LOADERS[opts.loader]) p.set('modLoaderType', String(CF_LOADERS[opts.loader]));
  const d = await cfGet<{
    data: { id: number; slug: string; name: string; summary: string; logo?: { thumbnailUrl: string }; authors: { name: string }[]; downloadCount: number; dateModified: string; latestFilesIndexes: { gameVersion: string; modLoader?: number }[]; links: { websiteUrl: string } }[];
    pagination: { totalCount: number };
  }>(`/mods/search?${p}`, key);
  const loaderName = (n?: number) => Object.entries(CF_LOADERS).find(([, v]) => v === n)?.[0];
  return {
    total: d.pagination.totalCount,
    hits: d.data.map(
      (m): ModpackHit => ({
        platform: 'curseforge',
        id: String(m.id),
        slug: m.slug,
        title: m.name,
        description: m.summary,
        icon: m.logo?.thumbnailUrl ?? null,
        author: m.authors[0]?.name ?? '',
        downloads: m.downloadCount,
        updated: m.dateModified,
        mcVersions: [...new Set(m.latestFilesIndexes.map((f) => f.gameVersion))].slice(0, 6),
        loaders: [...new Set(m.latestFilesIndexes.map((f) => loaderName(f.modLoader)).filter((x): x is string => Boolean(x)))],
        url: m.links.websiteUrl,
      }),
    ),
  };
}

export async function curseforgeFiles(key: string, modId: number): Promise<ModpackVersion[]> {
  const d = await cfGet<{ data: { id: number; displayName: string; gameVersions: string[]; fileDate: string; releaseType: number }[] }>(`/mods/${modId}/files?pageSize=30`, key);
  return d.data.map((f) => ({
    id: String(f.id),
    name: f.displayName,
    mcVersions: f.gameVersions.filter((v) => /^\d/.test(v)),
    loaders: f.gameVersions.filter((v) => /forge|fabric|quilt/i.test(v)).map((v) => v.toLowerCase()),
    date: f.fileDate,
    channel: f.releaseType === 1 ? 'release' : f.releaseType === 2 ? 'beta' : 'alpha',
  }));
}

/** Clé CurseForge relue à chaque usage (ajoutée plus tard sans redémarrer). */
export function curseforgeKey(file: string | undefined): string | null {
  if (!file) return null;
  try {
    const k = readFileSync(file, 'utf8').trim();
    return k.length > 10 ? k : null;
  } catch {
    return null;
  }
}

