import type { ContentKind, ContentPlatform, MarketDependency, MarketVersion } from '@mcd/shared';
import { fetchPublic } from './net-guard.js';
import { USER_AGENT } from './versions.js';

/**
 * Accès réseau du marketplace, remplaçable dans les tests.
 * Seules ces adresses sont appelées : api.modrinth.com, api.curseforge.com,
 * et pour les fichiers, les CDN des deux plateformes (liste blanche).
 */
export interface MarketNet {
  json<T>(url: string, init?: { method?: 'GET' | 'POST'; body?: unknown; headers?: Record<string, string> }): Promise<T>;
  download(url: string, maxBytes: number): Promise<Buffer>;
}

export const DOWNLOAD_HOSTS = ['cdn.modrinth.com', 'edge.forgecdn.net', 'mediafilez.forgecdn.net', 'media.forgecdn.net'];

export class UpstreamError extends Error {
  constructor(
    message: string,
    public status = 502,
  ) {
    super(message);
  }
}

const cache = new Map<string, { at: number; value: unknown }>();
const TTL = 5 * 60_000;

export const defaultMarketNet: MarketNet = {
  async json<T>(url: string, init: { method?: 'GET' | 'POST'; body?: unknown; headers?: Record<string, string> } = {}) {
    const method = init.method ?? 'GET';
    const cacheKey = method === 'GET' ? url : null;
    const hit = cacheKey ? cache.get(cacheKey) : undefined;
    if (hit && Date.now() - hit.at < TTL) return hit.value as T;
    const res = await fetch(url, {
      method,
      headers: { 'user-agent': USER_AGENT, accept: 'application/json', ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    const host = new URL(url).hostname;
    if (res.status === 404) throw new UpstreamError('Introuvable sur la plateforme.', 404);
    if (res.status === 403 && host.includes('curseforge')) throw new UpstreamError('Clé CurseForge refusée.', 502);
    if (!res.ok) throw new UpstreamError(`${host} a répondu ${res.status}`);
    const value = (await res.json()) as T;
    if (cacheKey) {
      if (cache.size > 500) cache.clear();
      cache.set(cacheKey, { at: Date.now(), value });
    }
    return value;
  },
  async download(url: string, maxBytes: number) {
    const chunks: Uint8Array[] = [];
    await fetchPublic(url, maxBytes, (c) => chunks.push(c), { allowHosts: DOWNLOAD_HOSTS });
    return Buffer.concat(chunks);
  },
};

/** Version complète (avec de quoi télécharger et vérifier le fichier). */
export interface SourceVersion extends MarketVersion {
  projectId: string;
  url: string | null;
  sha1: string | null;
  sha512: string | null;
}

export interface SourceProject {
  platform: ContentPlatform;
  id: string;
  slug: string;
  title: string;
  icon: string | null;
  url: string;
}

export interface SearchOptions {
  kind: ContentKind;
  q: string;
  loaders: string[];
  mc: string | null;
  sort: 'relevance' | 'downloads' | 'updated' | 'newest';
  offset: number;
}

export interface SearchHit {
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
}

// ── Modrinth ──────────────────────────────────────────────────────────
const MR = 'https://api.modrinth.com/v2';
const mrPage = (kind: ContentKind, slug: string) => `https://modrinth.com/${kind}/${slug}`;

interface MrVersion {
  id: string;
  project_id: string;
  name: string;
  version_number: string;
  game_versions: string[];
  loaders: string[];
  date_published: string;
  version_type: 'release' | 'beta' | 'alpha';
  dependencies: { project_id: string | null; version_id: string | null; dependency_type: MarketDependency['type'] }[];
  files: { url: string; filename: string; primary: boolean; size: number; hashes: { sha1?: string; sha512?: string } }[];
}

function fromMr(v: MrVersion): SourceVersion {
  const f = v.files.find((x) => x.primary) ?? v.files[0];
  return {
    id: v.id,
    projectId: v.project_id,
    name: v.name,
    versionNumber: v.version_number,
    mcVersions: v.game_versions,
    loaders: v.loaders,
    date: v.date_published,
    channel: v.version_type,
    fileName: f?.filename ?? '',
    size: f?.size ?? 0,
    downloadable: Boolean(f),
    compatible: true,
    url: f?.url ?? null,
    sha1: f?.hashes.sha1 ?? null,
    sha512: f?.hashes.sha512 ?? null,
    dependencies: v.dependencies
      .filter((d) => d.project_id || d.version_id)
      .map((d) => ({ projectId: d.project_id ?? '', versionId: d.version_id, type: d.dependency_type })),
  };
}

export class ModrinthSource {
  constructor(private net: MarketNet) {}

  async search(o: SearchOptions): Promise<{ total: number; hits: SearchHit[] }> {
    const facets: string[][] = [[`project_type:${o.kind}`], o.loaders.map((l) => `categories:${l}`)];
    if (o.kind !== 'datapack') facets.push(['server_side:required', 'server_side:optional']);
    if (o.mc) facets.push([`versions:${o.mc}`]);
    const p = new URLSearchParams({ query: o.q, facets: JSON.stringify(facets), index: o.sort, limit: '20', offset: String(o.offset) });
    const d = await this.net.json<{
      hits: { project_id: string; slug: string; title: string; description: string; icon_url: string | null; author: string; downloads: number; date_modified: string }[];
      total_hits: number;
    }>(`${MR}/search?${p}`);
    return {
      total: d.total_hits,
      hits: d.hits.map((h) => ({
        platform: 'modrinth',
        id: h.project_id,
        slug: h.slug,
        title: h.title,
        description: h.description,
        icon: h.icon_url || null,
        author: h.author,
        downloads: h.downloads,
        updated: h.date_modified,
        url: mrPage(o.kind, h.slug),
      })),
    };
  }

  async versions(projectId: string, loaders: string[], mc: string | null): Promise<SourceVersion[]> {
    const p = new URLSearchParams({ loaders: JSON.stringify(loaders) });
    if (mc) p.set('game_versions', JSON.stringify([mc]));
    const d = await this.net.json<MrVersion[]>(`${MR}/project/${encodeURIComponent(projectId)}/version?${p}`);
    return d.map(fromMr);
  }

  async version(versionId: string): Promise<SourceVersion> {
    return fromMr(await this.net.json<MrVersion>(`${MR}/version/${encodeURIComponent(versionId)}`));
  }

  async project(projectId: string, kind: ContentKind): Promise<SourceProject> {
    const p = await this.net.json<{ id: string; slug: string; title: string; icon_url: string | null }>(`${MR}/project/${encodeURIComponent(projectId)}`);
    return { platform: 'modrinth', id: p.id, slug: p.slug, title: p.title, icon: p.icon_url || null, url: mrPage(kind, p.slug) };
  }

  async projects(ids: string[], kind: ContentKind): Promise<SourceProject[]> {
    if (ids.length === 0) return [];
    const d = await this.net.json<{ id: string; slug: string; title: string; icon_url: string | null }[]>(`${MR}/projects?ids=${encodeURIComponent(JSON.stringify(ids))}`);
    return d.map((p) => ({ platform: 'modrinth', id: p.id, slug: p.slug, title: p.title, icon: p.icon_url || null, url: mrPage(kind, p.slug) }));
  }

  /** Reconnaît des fichiers par leur empreinte SHA-1 (y compris ceux ajoutés à la main). */
  async identify(sha1s: string[]): Promise<Map<string, SourceVersion>> {
    if (sha1s.length === 0) return new Map();
    const d = await this.net.json<Record<string, MrVersion>>(`${MR}/version_files`, { method: 'POST', body: { hashes: sha1s, algorithm: 'sha1' } });
    return new Map(Object.entries(d).map(([h, v]) => [h, fromMr(v)]));
  }

  /** Dernière version compatible pour chaque fichier (par empreinte). */
  async latest(sha1s: string[], loaders: string[], mc: string | null): Promise<Map<string, SourceVersion>> {
    if (sha1s.length === 0) return new Map();
    const body: Record<string, unknown> = { hashes: sha1s, algorithm: 'sha1', loaders };
    if (mc) body.game_versions = [mc];
    const d = await this.net.json<Record<string, MrVersion>>(`${MR}/version_files/update`, { method: 'POST', body });
    return new Map(Object.entries(d).map(([h, v]) => [h, fromMr(v)]));
  }
}

// ── CurseForge ────────────────────────────────────────────────────────
const CF = 'https://api.curseforge.com/v1';
const CF_CLASS: Record<ContentKind, number> = { plugin: 5, mod: 6, datapack: 6945 };
const CF_LOADER: Record<string, number> = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 };
const CF_RELATION: Record<number, MarketDependency['type']> = { 1: 'embedded', 2: 'optional', 3: 'required', 5: 'incompatible' };

interface CfFile {
  id: number;
  modId: number;
  displayName: string;
  fileName: string;
  downloadUrl: string | null;
  fileLength: number;
  fileDate: string;
  releaseType: number;
  gameVersions: string[];
  hashes: { value: string; algo: number }[];
  dependencies: { modId: number; relationType: number }[];
}

function fromCf(f: CfFile): SourceVersion {
  return {
    id: String(f.id),
    projectId: String(f.modId),
    name: f.displayName,
    versionNumber: f.displayName,
    mcVersions: f.gameVersions.filter((v) => /^\d/.test(v)),
    loaders: f.gameVersions.filter((v) => /^(forge|fabric|quilt|neoforge)$/i.test(v)).map((v) => v.toLowerCase()),
    date: f.fileDate,
    channel: f.releaseType === 1 ? 'release' : f.releaseType === 2 ? 'beta' : 'alpha',
    fileName: f.fileName,
    size: f.fileLength,
    // L'auteur a refusé la distribution par des applications tierces : on respecte
    downloadable: Boolean(f.downloadUrl),
    compatible: true,
    url: f.downloadUrl,
    sha1: f.hashes.find((h) => h.algo === 1)?.value ?? null,
    sha512: null,
    dependencies: f.dependencies
      .filter((d) => CF_RELATION[d.relationType])
      .map((d) => ({ projectId: String(d.modId), versionId: null, type: CF_RELATION[d.relationType]! })),
  };
}

export class CurseforgeSource {
  constructor(
    private net: MarketNet,
    private key: string,
  ) {}

  private get<T>(path: string) {
    return this.net.json<T>(`${CF}${path}`, { headers: { 'x-api-key': this.key } });
  }

  async search(o: SearchOptions): Promise<{ total: number; hits: SearchHit[] }> {
    const p = new URLSearchParams({ gameId: '432', classId: String(CF_CLASS[o.kind]), searchFilter: o.q, pageSize: '20', index: String(o.offset), sortOrder: 'desc' });
    p.set('sortField', o.sort === 'updated' ? '3' : o.sort === 'newest' ? '11' : o.sort === 'downloads' ? '6' : '2');
    if (o.mc) p.set('gameVersion', o.mc);
    const loader = o.kind === 'mod' ? o.loaders.map((l) => CF_LOADER[l]).find(Boolean) : undefined;
    if (loader) p.set('modLoaderType', String(loader));
    const d = await this.get<{
      data: { id: number; slug: string; name: string; summary: string; logo?: { thumbnailUrl: string } | null; authors: { name: string }[]; downloadCount: number; dateModified: string; links: { websiteUrl: string } }[];
      pagination: { totalCount: number };
    }>(`/mods/search?${p}`);
    return {
      total: Math.min(d.pagination.totalCount, 10_000),
      hits: d.data.map((m) => ({
        platform: 'curseforge',
        id: String(m.id),
        slug: m.slug,
        title: m.name,
        description: m.summary,
        icon: m.logo?.thumbnailUrl ?? null,
        author: m.authors[0]?.name ?? '',
        downloads: m.downloadCount,
        updated: m.dateModified,
        url: m.links.websiteUrl,
      })),
    };
  }

  async versions(projectId: string, kind: ContentKind, loaders: string[], mc: string | null): Promise<SourceVersion[]> {
    const p = new URLSearchParams({ pageSize: '50' });
    if (mc) p.set('gameVersion', mc);
    const loader = kind === 'mod' ? loaders.map((l) => CF_LOADER[l]).find(Boolean) : undefined;
    if (loader) p.set('modLoaderType', String(loader));
    const d = await this.get<{ data: CfFile[] }>(`/mods/${Number(projectId)}/files?${p}`);
    return d.data
      .map(fromCf)
      .filter((v) => kind !== 'mod' || v.loaders.length === 0 || v.loaders.some((l) => loaders.includes(l)))
      .sort((a, b) => b.date.localeCompare(a.date));
  }

  async version(projectId: string, fileId: string): Promise<SourceVersion> {
    const d = await this.get<{ data: CfFile }>(`/mods/${Number(projectId)}/files/${Number(fileId)}`);
    return fromCf(d.data);
  }

  async project(projectId: string): Promise<SourceProject> {
    const d = await this.get<{ data: { id: number; slug: string; name: string; logo?: { thumbnailUrl: string } | null; links: { websiteUrl: string } } }>(`/mods/${Number(projectId)}`);
    const m = d.data;
    return { platform: 'curseforge', id: String(m.id), slug: m.slug, title: m.name, icon: m.logo?.thumbnailUrl ?? null, url: m.links.websiteUrl };
  }
}

/** Meilleure version : la plus récente stable, sinon la plus récente tout court. */
export function pickBest(versions: SourceVersion[]): SourceVersion | null {
  const usable = versions.filter((v) => v.fileName);
  return usable.find((v) => v.channel === 'release') ?? usable[0] ?? null;
}
