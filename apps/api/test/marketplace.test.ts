import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Role, ServerSpec } from '@mcd/shared';
import { contentTargets, safeContentFileName } from '@mcd/shared';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb, type Db } from '../src/db.js';
import { createUser } from '../src/auth/users.js';
import { createSession } from '../src/auth/sessions.js';
import type { AgentClient } from '../src/lib/agent.js';
import type { MarketNet } from '../src/lib/market-sources.js';
import type { ResticRunner } from '../src/lib/restic.js';
import { createFakeDocker, createFakeRcon } from './helpers.js';

const ORIGIN = 'https://mc.example.test';
const sha1 = (s: string) => createHash('sha1').update(s).digest('hex');
const sha512 = (s: string) => createHash('sha512').update(s).digest('hex');

// ── Faux Modrinth ──────────────────────────────────────────────────────
const FILES: Record<string, string> = {
  'https://cdn.modrinth.com/data/AAAA/super-1.0.jar': 'super plugin v1',
  'https://cdn.modrinth.com/data/AAAA/super-2.0.jar': 'super plugin v2',
  'https://cdn.modrinth.com/data/BBBB/libcore-1.0.jar': 'lib core',
  'https://cdn.modrinth.com/data/MMMM/coolmod-1.0.jar': 'cool mod',
};
function mrVersion(id: string, project: string, num: string, file: string, deps: { project_id: string; dependency_type: string }[] = [], loaders = ['paper', 'spigot']) {
  const url = `https://cdn.modrinth.com/data/${project}/${file}`;
  return {
    id,
    project_id: project,
    name: `${project} ${num}`,
    version_number: num,
    game_versions: ['26.3'],
    loaders,
    date_published: `2026-11-0${num[0]}T00:00:00Z`,
    version_type: 'release',
    dependencies: deps.map((d) => ({ ...d, version_id: null })),
    files: [{ url, filename: file, primary: true, size: 10, hashes: { sha1: sha1(FILES[url]!), sha512: sha512(FILES[url]!) } }],
  };
}
const V = {
  super1: mrVersion('sup1', 'AAAA', '1.0', 'super-1.0.jar', [{ project_id: 'BBBB', dependency_type: 'required' }]),
  super2: mrVersion('sup2', 'AAAA', '2.0', 'super-2.0.jar', [{ project_id: 'BBBB', dependency_type: 'required' }]),
  lib1: mrVersion('lib1', 'BBBB', '1.0', 'libcore-1.0.jar'),
  mod1: mrVersion('mod1', 'MMMM', '1.0', 'coolmod-1.0.jar', [], ['fabric']),
};
const PROJECTS: Record<string, { id: string; slug: string; title: string; icon_url: string | null }> = {
  AAAA: { id: 'AAAA', slug: 'superplugin', title: 'SuperPlugin', icon_url: null },
  BBBB: { id: 'BBBB', slug: 'libcore', title: 'LibCore', icon_url: null },
  MMMM: { id: 'MMMM', slug: 'coolmod', title: 'CoolMod', icon_url: null },
  HAND: { id: 'HAND', slug: 'handmade', title: 'Ajouté à la main', icon_url: null },
};

function fakeNet() {
  const calls: string[] = [];
  const state = { tamper: false };
  const net: MarketNet = {
    async json<T>(url: string, init?: { method?: string; body?: unknown }) {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      const u = new URL(url);
      const path = u.pathname;
      const reply = (x: unknown) => x as T;
      if (u.hostname === 'api.curseforge.com') {
        if (/\/v1\/mods\/77$/.test(path)) return reply({ data: { id: 77, slug: 'secret', name: 'SecretMod', logo: null, links: { websiteUrl: 'https://www.curseforge.com/minecraft/bukkit-plugins/secret' } } });
        if (/\/v1\/mods\/77\/files$/.test(path))
          return reply({ data: [{ id: 5, modId: 77, displayName: 'Secret 1.0', fileName: 'secret.jar', downloadUrl: null, fileLength: 5, fileDate: '2026-11-01', releaseType: 1, gameVersions: ['26.3'], hashes: [], dependencies: [] }] });
      }
      if (path === '/v2/search') return reply({ total_hits: 1, hits: [{ project_id: 'AAAA', slug: 'superplugin', title: 'SuperPlugin', description: 'x', icon_url: '', author: 'moi', downloads: 9, date_modified: '2026-11-01' }] });
      let m = /^\/v2\/project\/(\w+)\/version$/.exec(path);
      if (m) {
        const loaders = JSON.parse(u.searchParams.get('loaders') ?? '[]') as string[];
        return reply(Object.values(V).filter((v) => v.project_id === m![1] && v.loaders.some((l) => loaders.includes(l))).sort((a, b) => b.version_number.localeCompare(a.version_number)));
      }
      m = /^\/v2\/version\/(\w+)$/.exec(path);
      if (m) return reply(Object.values(V).find((v) => v.id === m![1]));
      m = /^\/v2\/project\/(\w+)$/.exec(path);
      if (m) return reply(PROJECTS[m[1]!]);
      if (path === '/v2/projects') return reply((JSON.parse(u.searchParams.get('ids')!) as string[]).map((id) => PROJECTS[id]));
      if (path === '/v2/version_files') {
        const hashes = (init!.body as { hashes: string[] }).hashes;
        const hand = sha1('fichier ajouté à la main');
        return reply(hashes.includes(hand) ? { [hand]: { ...V.lib1, id: 'hand1', project_id: 'HAND', files: [] } } : {});
      }
      if (path === '/v2/version_files/update') {
        const hashes = (init!.body as { hashes: string[] }).hashes;
        const h1 = sha1(FILES['https://cdn.modrinth.com/data/AAAA/super-1.0.jar']!);
        return reply(hashes.includes(h1) ? { [h1]: V.super2 } : {});
      }
      throw new Error(`URL inattendue dans le test : ${url}`);
    },
    async download(url: string) {
      calls.push(`DL ${url}`);
      const content = FILES[url];
      if (content === undefined) throw new Error('404');
      return Buffer.from(state.tamper ? content + ' (modifié)' : content);
    },
  };
  return { net, calls, state };
}

function fakeAgent(spec: Partial<ServerSpec>) {
  const current: ServerSpec = {
    id: 'main',
    name: 'Serveur principal',
    type: 'PAPER',
    version: '26.3',
    loaderVersion: null,
    arclightType: null,
    javaTag: 'latest',
    memory: '2G',
    aikarFlags: false,
    jvmXXOpts: [],
    modpack: null,
    port: 25565,
    extraPorts: [],
    ...spec,
  };
  const agent: AgentClient = { list: async () => ({ servers: [current], curseforgeKey: false }), apply: async () => ({ ok: true }), remove: async () => ({ ok: true }) };
  return agent;
}

function fakeRestic() {
  const state = { fail: false, backups: 0 };
  const snaps: unknown[] = [];
  const runner: ResticRunner = {
    async run(args) {
      if (args[0] === 'backup') {
        if (state.fail) throw new Error('disque plein');
        state.backups++;
        const id = `${String(state.backups).padStart(8, 'c')}${'0'.repeat(56)}`;
        snaps.push({ id, short_id: id.slice(0, 8), time: new Date().toISOString(), tags: ['server:main', 'kind:pre-change'], paths: ['/x'], summary: { total_files_processed: 3 } });
        return `{"message_type":"summary","snapshot_id":"${id.slice(0, 8)}"}`;
      }
      if (args[0] === 'snapshots') {
        const want = args.find((a) => /^[0-9a-c]{8}$/.test(a));
        return JSON.stringify(want ? snaps.filter((x) => (x as { id: string }).id.startsWith(want)) : snaps);
      }
      return '';
    },
    stream: () => Readable.from([]),
  };
  return { runner, state };
}

let base: string;
let app: FastifyInstance;
let db: Db;
let net: ReturnType<typeof fakeNet>;
let restic: ReturnType<typeof fakeRestic>;

async function start(spec: Partial<ServerSpec> = {}) {
  base = await mkdtemp(join(tmpdir(), 'mcd-market-'));
  await mkdir(join(base, 'main'));
  await writeFile(join(base, 'main', 'server.properties'), 'level-name=world\n');
  const keyFile = join(base, 'cf.txt');
  await writeFile(keyFile, 'une-cle-curseforge-de-test');
  db = openDb(':memory:');
  net = fakeNet();
  restic = fakeRestic();
  app = await buildApp({
    config: loadConfig({ NODE_ENV: 'test', PUBLIC_ORIGIN: ORIGIN, SERVERS_DIR: base, CURSEFORGE_API_KEY_FILE: keyFile }),
    db,
    docker: createFakeDocker().docker,
    rconFactory: createFakeRcon().factory,
    restic: restic.runner,
    agent: fakeAgent(spec),
    marketNet: net.net,
    startScheduler: false,
  });
  await app.ready();
}

beforeEach(() => start());
afterEach(async () => {
  await app.close();
  db.close();
  await rm(base, { recursive: true, force: true });
});

async function as(role: Role) {
  const id = await createUser(db, `u-${role}-${Math.random()}`, 'un-mot-de-passe-solide', role);
  const { token, csrfToken } = createSession(db, id, 'done', {});
  const headers = { cookie: `__Host-mcd_session=${token}`, origin: ORIGIN, 'x-csrf-token': csrfToken };
  return (method: 'GET' | 'POST', url: string, payload?: object) => app.inject({ method, url, payload, headers });
}
const plugins = () => readdir(join(base, 'main', 'plugins')).catch(() => [] as string[]);

describe('règles de compatibilité', () => {
  it('chaque type de serveur a ses dossiers et chargeurs', () => {
    expect(contentTargets('PAPER').map((t) => t.kind)).toEqual(['plugin', 'datapack']);
    expect(contentTargets('VANILLA', { levelName: 'monde' })).toEqual([{ kind: 'datapack', loaders: ['datapack'], dir: 'monde/datapacks' }]);
    expect(contentTargets('VANILLA', { levelName: '../etc' })[0]!.dir).toBe('world/datapacks');
    expect(contentTargets('QUILT')[0]!.loaders).toEqual(['quilt', 'fabric']);
    expect(contentTargets('ARCLIGHT', { arclightType: 'FORGE' }).map((t) => `${t.kind}:${t.loaders[0]}`)).toEqual(['mod:forge', 'plugin:paper', 'datapack:datapack']);
  });
  it('noms de fichiers : pas de chemin, que des .jar / .zip', () => {
    expect(safeContentFileName('../../etc/passwd.jar')).toBe('passwd.jar');
    expect(safeContentFileName('script.sh')).toBeNull();
    expect(safeContentFileName('.htaccess.jar')).toBe('htaccess.jar');
  });
});

describe('marketplace', () => {
  it('réservé à l’admin', async () => {
    expect((await (await as('moderator'))('GET', '/api/servers/main/market/installed')).statusCode).toBe(403);
  });

  it('la recherche filtre sur le chargeur et la version du serveur', async () => {
    const res = await (await as('admin'))('GET', '/api/servers/main/market/search?kind=plugin&q=super');
    expect(res.statusCode).toBe(200);
    const facets = new URL(net.calls.find((c) => c.includes('/v2/search'))!.slice(4)).searchParams.get('facets')!;
    expect(JSON.parse(facets)).toEqual([['project_type:plugin'], ['categories:paper', 'categories:spigot', 'categories:bukkit'], ['server_side:required', 'server_side:optional'], ['versions:26.3']]);
    expect((await (await as('admin'))('GET', '/api/servers/main/market/search?kind=mod')).statusCode).toBe(409); // Paper : pas de mods
  });

  it('installe un plugin avec sa dépendance, vérifie les empreintes, journalise', async () => {
    const call = await as('admin');
    const plan = await call('POST', '/api/servers/main/market/plan', { kind: 'plugin', platform: 'modrinth', projectId: 'AAAA' });
    expect(plan.json().items.map((i: { title: string; reason: string }) => `${i.title}:${i.reason}`)).toEqual(['SuperPlugin:requested', 'LibCore:dependency']);
    expect(plan.json().backupFirst).toBe(false);

    const res = await call('POST', '/api/servers/main/market/install', { kind: 'plugin', platform: 'modrinth', projectId: 'AAAA' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ added: ['super-2.0.jar', 'libcore-1.0.jar'], removed: [], backup: null, restartNeeded: true });
    expect((await plugins()).sort()).toEqual(['libcore-1.0.jar', 'super-2.0.jar']);
    expect(await readFile(join(base, 'main', 'plugins', 'super-2.0.jar'), 'utf8')).toBe('super plugin v2');
    expect(net.calls.every((c) => !c.startsWith('DL') || c.startsWith('DL https://cdn.modrinth.com/'))).toBe(true);

    const installed = (await call('GET', '/api/servers/main/market/installed')).json();
    expect(installed.items.map((i: { source: { title: string } }) => i.source.title).sort()).toEqual(['LibCore', 'SuperPlugin']);
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'content_installed'").get()).toEqual({ n: 1 });
    expect((await call('POST', '/api/servers/main/market/install', { kind: 'plugin', platform: 'modrinth', projectId: 'AAAA' })).statusCode).toBe(409); // déjà là
  });

  it('empreinte incorrecte : rien n’est écrit', async () => {
    net.state.tamper = true;
    const res = await (await as('admin'))('POST', '/api/servers/main/market/install', { kind: 'plugin', platform: 'modrinth', projectId: 'BBBB' });
    expect(res.statusCode).toBe(502);
    expect(res.json().message).toMatch(/empreinte/);
    expect(await plugins()).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM content_history').get()).toEqual({ n: 0 });
  });

  it('mise à jour détectée, appliquée, puis annulée', async () => {
    const call = await as('admin');
    expect((await call('POST', '/api/servers/main/market/install', { kind: 'plugin', platform: 'modrinth', projectId: 'AAAA', versionId: 'sup1' })).statusCode).toBe(200);
    const check = (await call('GET', '/api/servers/main/market/installed?check=1')).json();
    expect(check.items.find((i: { fileName: string }) => i.fileName === 'super-1.0.jar').update).toEqual({ versionId: 'sup2', versionName: '2.0' });

    const up = await call('POST', '/api/servers/main/market/update', { kind: 'plugin', fileName: 'super-1.0.jar', versionId: 'sup2' });
    expect(up.statusCode).toBe(200);
    expect(up.json()).toMatchObject({ added: ['super-2.0.jar'], removed: ['super-1.0.jar'] });
    expect((await plugins()).sort()).toEqual(['libcore-1.0.jar', 'super-2.0.jar']);

    const history = (await call('GET', '/api/servers/main/market/history')).json().entries;
    expect(history[0]).toMatchObject({ action: 'update', canRollback: true });
    const rb = await call('POST', `/api/servers/main/market/history/${history[0].id}/rollback`);
    expect(rb.statusCode).toBe(200);
    expect((await plugins()).sort()).toEqual(['libcore-1.0.jar', 'super-1.0.jar']);
    const items = (await call('GET', '/api/servers/main/market/installed')).json().items;
    expect(items.find((i: { fileName: string }) => i.fileName === 'super-1.0.jar').source.versionId).toBe('sup1');
    // Déjà annulé : pas deux fois
    expect((await call('POST', `/api/servers/main/market/history/${history[0].id}/rollback`)).statusCode).toBe(409);
  });

  it('retirer (archivé), annuler le retrait, désactiver', async () => {
    const call = await as('admin');
    await call('POST', '/api/servers/main/market/install', { kind: 'plugin', platform: 'modrinth', projectId: 'BBBB' });
    const rm1 = await call('POST', '/api/servers/main/market/remove', { kind: 'plugin', fileName: 'libcore-1.0.jar' });
    expect(rm1.statusCode).toBe(200);
    expect(await plugins()).toEqual([]);
    const [entry] = (await call('GET', '/api/servers/main/market/history')).json().entries;
    expect((await call('POST', `/api/servers/main/market/history/${entry.id}/rollback`)).statusCode).toBe(200);
    expect(await plugins()).toEqual(['libcore-1.0.jar']);

    const t = await call('POST', '/api/servers/main/market/toggle', { kind: 'plugin', fileName: 'libcore-1.0.jar' });
    expect(t.json()).toMatchObject({ enabled: false });
    expect(await plugins()).toEqual(['libcore-1.0.jar.disabled']);
    const listed = (await call('GET', '/api/servers/main/market/installed')).json().items;
    expect(listed[0]).toMatchObject({ fileName: 'libcore-1.0.jar', enabled: false, source: { title: 'LibCore' } });
  });

  it('impossible de sortir du dossier', async () => {
    const call = await as('admin');
    for (const fileName of ['../server.properties', '..', 'a/../../x.jar']) {
      const res = await call('POST', '/api/servers/main/market/remove', { kind: 'plugin', fileName });
      expect([400, 404]).toContain(res.statusCode);
    }
    expect(await readFile(join(base, 'main', 'server.properties'), 'utf8')).toContain('level-name');
  });

  it('reconnaît un plugin ajouté à la main (par son empreinte)', async () => {
    await mkdir(join(base, 'main', 'plugins'), { recursive: true });
    await writeFile(join(base, 'main', 'plugins', 'truc.jar'), 'fichier ajouté à la main');
    await writeFile(join(base, 'main', 'plugins', 'inconnu.jar'), 'rien à voir');
    const items = (await (await as('admin'))('GET', '/api/servers/main/market/installed')).json().items;
    expect(items.find((i: { fileName: string }) => i.fileName === 'truc.jar').source).toMatchObject({ title: 'Ajouté à la main', platform: 'modrinth' });
    expect(items.find((i: { fileName: string }) => i.fileName === 'inconnu.jar').source).toBeNull();
  });

  it('CurseForge : un fichier dont l’auteur refuse la distribution n’est pas téléchargé', async () => {
    const res = await (await as('admin'))('POST', '/api/servers/main/market/install', { kind: 'plugin', platform: 'curseforge', projectId: '77' });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/n’autorise pas/);
    expect(net.calls.some((c) => c.startsWith('DL'))).toBe(false);
  });
});

describe('mods : sauvegarde obligatoire avant', () => {
  beforeEach(async () => {
    await app.close();
    db.close();
    await rm(base, { recursive: true, force: true });
    await start({ type: 'FABRIC', loaderVersion: '0.18.4' });
  });

  it('sauvegarde puis installation dans mods/', async () => {
    const res = await (await as('admin'))('POST', '/api/servers/main/market/install', { kind: 'mod', platform: 'modrinth', projectId: 'MMMM' });
    expect(res.statusCode).toBe(200);
    expect(restic.state.backups).toBe(1);
    expect(res.json().backup).toBe('ccccccc1');
    expect(await readdir(join(base, 'main', 'mods'))).toEqual(['coolmod-1.0.jar']);
  });

  it('si la sauvegarde échoue, rien n’est installé', async () => {
    restic.state.fail = true;
    const res = await (await as('admin'))('POST', '/api/servers/main/market/install', { kind: 'mod', platform: 'modrinth', projectId: 'MMMM' });
    expect(res.statusCode).toBe(500);
    expect(await readdir(join(base, 'main', 'mods')).catch(() => [])).toEqual([]);
  });

  it('une version pour un autre chargeur est refusée, même choisie à la main', async () => {
    const res = await (await as('admin'))('POST', '/api/servers/main/market/install', { kind: 'mod', platform: 'modrinth', projectId: 'AAAA', versionId: 'sup2' });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/faite pour paper/);
    const other = await (await as('admin'))('POST', '/api/servers/main/market/install', { kind: 'mod', platform: 'modrinth', projectId: 'MMMM', versionId: 'lib1' });
    expect(other.statusCode).toBe(400); // version d’un autre projet
  });

  it('un plugin Paper n’a pas de version pour Fabric', async () => {
    const res = await (await as('admin'))('POST', '/api/servers/main/market/install', { kind: 'plugin', platform: 'modrinth', projectId: 'AAAA' });
    expect(res.statusCode).toBe(409);
  });
});
