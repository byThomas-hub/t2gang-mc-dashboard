import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import yazl from 'yazl';
import type { Role } from '@mcd/shared';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb, type Db } from '../src/db.js';
import { createUser } from '../src/auth/users.js';
import { createSession } from '../src/auth/sessions.js';
import { ArchiveService } from '../src/lib/archive.js';
import { checkFileName } from '../src/lib/file-policy.js';
import { FileService } from '../src/lib/files.js';
import { assertPublicHttpsUrl } from '../src/lib/net-guard.js';
import { PropertiesFile } from '../src/lib/properties.js';
import { normalizeRel } from '../src/lib/safe-path.js';
import { createFakeDocker, createFakeRcon } from './helpers.js';

const ORIGIN = 'https://mc.example.test';
let base: string;
let serversDir: string;
let outside: string;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'mcd-files-'));
  serversDir = join(base, 'servers');
  outside = join(base, 'secret');
  await mkdir(join(serversDir, 'main', 'plugins'), { recursive: true });
  await mkdir(outside);
  await writeFile(join(outside, 'passwd'), 'root:x:0:0');
  await writeFile(join(serversDir, 'main', 'server.properties'), '#Minecraft server properties\nmotd=A Minecraft Server\nlevel-type=minecraft\\:normal\nrcon.password=topsecret\nmax-players=20\nview-distance=10\n');
  await writeFile(join(serversDir, 'main', 'ops.json'), '[]');
});
afterEach(() => rm(base, { recursive: true, force: true }));

const svc = () => new FileService(serversDir);

describe('confinement des chemins', () => {
  it('normalizeRel ne remonte jamais au-dessus de la racine', () => {
    expect(normalizeRel('../../etc/passwd')).toBe('etc/passwd');
    expect(normalizeRel('/plugins/../ops.json')).toBe('ops.json');
    expect(normalizeRel('..\\..\\x')).toBe('x');
    expect(normalizeRel('')).toBe('');
    expect(() => normalizeRel('a\0b')).toThrow();
  });

  it('« .. » reste dans le serveur', async () => {
    await expect(svc().read('main', '../../secret/passwd')).rejects.toThrow(/introuvable/i);
  });

  it('un lien symbolique vers l’extérieur est refusé', async () => {
    await symlink(outside, join(serversDir, 'main', 'evil'));
    await expect(svc().read('main', 'evil/passwd')).rejects.toThrow(/hors du serveur/);
    await expect(svc().list('main', 'evil')).rejects.toThrow(/hors du serveur|Lien/);
    await expect(svc().write('main', 'evil/passwd', 'pwned')).rejects.toThrow();
    expect(await readFile(join(outside, 'passwd'), 'utf8')).toBe('root:x:0:0');
  });

  it('identifiant de serveur invalide', () => {
    expect(() => svc().jail('../main')).toThrow();
    expect(() => svc().jail('.corbeille')).toThrow();
  });
});

describe('règles de noms', () => {
  it('exécutables refusés, .jar seulement dans plugins/ et mods/', () => {
    expect(checkFileName('start.sh')).toMatch(/refusés/);
    expect(checkFileName('plugins/x.bat')).toMatch(/refusés/);
    expect(checkFileName('evil.jar')).toMatch(/plugins/);
    expect(checkFileName('config/evil.jar')).toMatch(/plugins/);
    expect(checkFileName('plugins/EssentialsX.jar')).toBeNull();
    expect(checkFileName('mods/fabric-api.jar')).toBeNull();
    expect(checkFileName('world/datapacks/pack.zip')).toBeNull();
    expect(checkFileName('a<b>.txt')).toMatch(/interdits/);
  });
});

describe('édition', () => {
  it('lit, vérifie la syntaxe, détecte un conflit, écrit de façon atomique', async () => {
    const s = svc();
    const f = await s.read('main', 'ops.json');
    await expect(s.write('main', 'ops.json', '[{', { expectedMtime: f.mtime })).rejects.toThrow(/JSON invalide/);
    const ok = await s.write('main', 'ops.json', '[{"name":"Teo"}]', { expectedMtime: f.mtime });
    // l'ancienne date de modification ne correspond plus : conflit
    await new Promise((r) => setTimeout(r, 15));
    await writeFile(join(serversDir, 'main', 'ops.json'), '[]');
    await expect(s.write('main', 'ops.json', '[]', { expectedMtime: ok.mtime })).rejects.toThrow(/modifié entre-temps/);
    await expect(s.write('main', 'config.yml', 'a: [', { create: true })).rejects.toThrow(/YAML invalide/);
    await expect(s.write('main', 'x.toml', 'a = ', { create: true })).rejects.toThrow(/TOML invalide/);
    await expect(s.write('main', 'run.sh', 'rm -rf /', { create: true })).rejects.toThrow(/refusés/);
  });

  it('refuse d’ouvrir un binaire', async () => {
    await writeFile(join(serversDir, 'main', 'level.dat'), Buffer.from([0x1f, 0x8b, 0, 0, 1]));
    await expect(svc().read('main', 'level.dat')).rejects.toThrow(/binaire/);
  });
});

describe('corbeille', () => {
  it('supprime vers la corbeille puis restaure', async () => {
    const s = svc();
    await s.trash('main', ['ops.json'], 'thomas');
    await expect(stat(join(serversDir, 'main', 'ops.json'))).rejects.toThrow();
    const items = await s.trashList('main');
    expect(items[0]).toMatchObject({ originalPath: 'ops.json', deletedBy: 'thomas', type: 'file' });
    await s.restore('main', items[0]!.id);
    expect(await readFile(join(serversDir, 'main', 'ops.json'), 'utf8')).toBe('[]');
    expect(await s.trashList('main')).toEqual([]);
    await expect(s.trash('main', [''], 'thomas')).rejects.toThrow(/racine/);
  });
});

describe('archives', () => {
  async function makeZip(entries: Record<string, string>, renames: [string, string][] = []) {
    const zip = new yazl.ZipFile();
    for (const [name, content] of Object.entries(entries)) zip.addBuffer(Buffer.from(content), name);
    zip.end();
    const chunks: Buffer[] = [];
    for await (const c of zip.outputStream) chunks.push(c as Buffer);
    let buf = Buffer.concat(chunks);
    // yazl refuse « .. » : on remplace le nom dans les octets (même longueur) pour simuler une archive piégée
    for (const [from, to] of renames) buf = Buffer.from(buf.toString('latin1').split(from).join(to), 'latin1');
    return buf;
  }

  it('compresse puis extrait (zip et tar.gz)', async () => {
    const s = svc();
    const a = new ArchiveService(s);
    await writeFile(join(serversDir, 'main', 'plugins', 'cfg.yml'), 'a: 1');
    for (const format of ['zip', 'tar.gz'] as const) {
      const { path } = await a.compress('main', ['plugins', 'ops.json'], `sauvegarde-${format.replace('.', '')}`, format);
      await a.extract('main', path, `extrait-${format.replace('.', '')}`);
      expect(await readFile(join(serversDir, 'main', `extrait-${format.replace('.', '')}`, 'plugins', 'cfg.yml'), 'utf8')).toBe('a: 1');
    }
  });

  it('zip slip : une entrée « ../ » est refusée et rien n’est écrit dehors', async () => {
    const buf = await makeZip({ 'zz/evil.txt': 'pwned' }, [['zz/evil.txt', '../evil.txt']]);
    await writeFile(join(serversDir, 'main', 'piege.zip'), buf);
    await expect(new ArchiveService(svc()).extract('main', 'piege.zip', 'out')).rejects.toThrow(/dangereuse|invalid|Entrée/i);
    await expect(stat(join(serversDir, 'evil.txt'))).rejects.toThrow();
  });

  it('un exécutable dans une archive est refusé', async () => {
    await writeFile(join(serversDir, 'main', 'x.zip'), await makeZip({ 'run.sh': 'echo' }));
    await expect(new ArchiveService(svc()).extract('main', 'x.zip', 'out')).rejects.toThrow(/refusés/);
  });
});

describe('server.properties', () => {
  it('conserve commentaires et ordre, gère les échappements', () => {
    const p = new PropertiesFile('#comment\nmotd=A Minecraft Server\nlevel-type=minecraft\\:normal\nb=1\n');
    expect(p.get('level-type')).toBe('minecraft:normal');
    p.set('motd', '§6T2GANG\n§7Hardcore é');
    p.set('new-key', 'x');
    const out = p.toString();
    expect(out.startsWith('#comment\nmotd=\\u00a76T2GANG\\n\\u00a77Hardcore \\u00e9\nlevel-type=minecraft\\:normal\nb=1\nnew-key=x\n')).toBe(true);
    expect(new PropertiesFile(out).get('motd')).toBe('§6T2GANG\n§7Hardcore é');
  });
});

describe('protection SSRF', () => {
  it('refuse http, les IP internes et les identifiants', async () => {
    await expect(assertPublicHttpsUrl('http://example.com/p.zip')).rejects.toThrow(/https/);
    await expect(assertPublicHttpsUrl('https://127.0.0.1/p.zip')).rejects.toThrow(/interne/);
    await expect(assertPublicHttpsUrl('https://169.254.169.254/latest')).rejects.toThrow(/interne/);
    await expect(assertPublicHttpsUrl('https://[::1]/p.zip')).rejects.toThrow(/interne/);
    await expect(assertPublicHttpsUrl('https://10.0.0.5/p.zip')).rejects.toThrow(/interne/);
    await expect(assertPublicHttpsUrl('https://user:pw@example.com/')).rejects.toThrow(/identifiants/);
  });
});

describe('API fichiers et paramètres', () => {
  let app: FastifyInstance;
  let db: Db;

  beforeEach(async () => {
    db = openDb(':memory:');
    app = await buildApp({
      config: loadConfig({ NODE_ENV: 'test', PUBLIC_ORIGIN: ORIGIN, SERVERS_DIR: serversDir }),
      db,
      docker: createFakeDocker().docker,
      rconFactory: createFakeRcon().factory,
    });
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
    db.close();
  });

  async function as(role: Role) {
    const id = await createUser(db, `u-${role}`, 'un-mot-de-passe-solide', role);
    const { token, csrfToken } = createSession(db, id, 'done', {});
    const headers = { cookie: `__Host-mcd_session=${token}`, origin: ORIGIN, 'x-csrf-token': csrfToken };
    return {
      headers,
      req: (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object | string, extra: Record<string, string> = {}) =>
        app.inject({ method, url, payload, headers: { ...headers, ...extra } }),
    };
  }

  it('modérateur et lecteur : aucun accès aux fichiers ni aux paramètres', async () => {
    for (const role of ['viewer', 'moderator'] as const) {
      const u = await as(role);
      expect((await u.req('GET', '/api/servers/main/files')).statusCode).toBe(403);
      expect((await u.req('GET', '/api/servers/main/settings')).statusCode).toBe(403);
    }
  });

  it('admin : liste, lecture, et refus de sortir du serveur via l’API', async () => {
    const u = await as('admin');
    const list = await u.req('GET', '/api/servers/main/files');
    expect(list.json().entries.map((e: { name: string }) => e.name)).toEqual(['plugins', 'ops.json', 'server.properties']);
    expect((await u.req('GET', '/api/servers/main/files/content?path=..%2F..%2Fsecret%2Fpasswd')).statusCode).toBe(404);
    expect((await u.req('GET', '/api/servers/..%2Fsecret/files')).statusCode).toBe(400);
  });

  it('upload multiple : refuse les exécutables, pas d’écrasement sans accord', async () => {
    const u = await as('admin');
    const boundary = '----mcd';
    const part = (name: string, content: string) =>
      `--${boundary}\r\nContent-Disposition: form-data; name="f"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n${content}\r\n`;
    const payload = part('Essentials.jar', 'JAR') + part('hack.sh', 'rm') + part('ops.json', '[]') + `--${boundary}--\r\n`;
    const res = await u.req('POST', '/api/servers/main/files/upload?path=plugins', payload, { 'content-type': `multipart/form-data; boundary=${boundary}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().uploaded).toEqual(['plugins/Essentials.jar', 'plugins/ops.json']);
    expect(res.json().errors[0]).toMatch(/hack\.sh/);
    const again = await u.req('POST', '/api/servers/main/files/upload?path=plugins', part('ops.json', '[1]') + `--${boundary}--\r\n`, {
      'content-type': `multipart/form-data; boundary=${boundary}`,
    });
    expect(again.json().errors[0]).toMatch(/existe déjà/);
  });

  it('paramètres : secrets masqués, valeurs validées, clés verrouillées', async () => {
    const u = await as('admin');
    const get = await u.req('GET', '/api/servers/main/settings');
    expect(get.statusCode).toBe(200);
    expect(get.json().properties['rcon.password']).toBeUndefined();
    expect(get.json().properties['level-type']).toBe('minecraft:normal');

    expect((await u.req('PATCH', '/api/servers/main/settings', { changes: { 'max-players': 99999 } })).statusCode).toBe(400);
    expect((await u.req('PATCH', '/api/servers/main/settings', { changes: { 'rcon.password': 'x' } })).statusCode).toBe(403);
    expect((await u.req('PATCH', '/api/servers/main/settings', { changes: { 'level-name': '../../etc' } })).statusCode).toBe(400);
    expect((await u.req('PATCH', '/api/servers/main/settings', { changes: { difficulty: 'nightmare' } })).statusCode).toBe(400);

    const ok = await u.req('PATCH', '/api/servers/main/settings', { changes: { 'max-players': 12, difficulty: 'hard', motd: '§cT2GANG\n§7Hardcore', hardcore: true } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().changed.sort()).toEqual(['difficulty', 'hardcore', 'max-players', 'motd']);
    expect(ok.json().restartRequired).toBe(true);
    const file = await readFile(join(serversDir, 'main', 'server.properties'), 'utf8');
    expect(file).toContain('rcon.password=topsecret');
    expect(file).toContain('max-players=12');
    expect(file).toContain('hardcore=true');
    const row = db.prepare("SELECT details FROM audit_log WHERE action = 'properties_updated'").get() as { details: string };
    expect(JSON.parse(row.details).changes).toContainEqual({ key: 'max-players', before: '20', after: '12' });
  });

  it('pack public : seulement des fichiers nommés par leur SHA1', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/public/packs/main/..%2F..%2Fserver.properties' });
    expect(res.statusCode).toBe(404);
    const res2 = await app.inject({ method: 'GET', url: `/api/public/packs/main/${'a'.repeat(40)}.zip` });
    expect(res2.statusCode).toBe(404);
  });

  it('icône : image redimensionnée en 64×64', async () => {
    const sharp = (await import('sharp')).default;
    const png = await sharp({ create: { width: 300, height: 200, channels: 4, background: '#ff7849' } }).png().toBuffer();
    const u = await as('admin');
    const boundary = '----icon';
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="icon"; filename="logo.png"\r\nContent-Type: image/png\r\n\r\n`),
      png,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const res = await app.inject({
      method: 'POST',
      url: '/api/servers/main/icon',
      payload,
      headers: { ...u.headers, 'content-type': `multipart/form-data; boundary=${boundary}` },
    });
    expect(res.statusCode).toBe(200);
    const meta = await sharp(join(serversDir, 'main', 'server-icon.png')).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([64, 64, 'png']);
  });
});
