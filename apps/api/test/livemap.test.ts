import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Role } from '@mcd/shared';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb, type Db } from '../src/db.js';
import { createUser } from '../src/auth/users.js';
import { createSession } from '../src/auth/sessions.js';
import { createFakeDocker } from './helpers.js';

const ORIGIN = 'https://mc.example.test';
let base: string;
let app: FastifyInstance;
let db: Db;
let fake: ReturnType<typeof createFakeDocker>;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'mcd-map-'));
  await mkdir(join(base, 'main'));
  db = openDb(':memory:');
  fake = createFakeDocker();
  app = await buildApp({ config: loadConfig({ NODE_ENV: 'test', PUBLIC_ORIGIN: ORIGIN, SERVERS_DIR: base }), db, docker: fake.docker, restic: null, agent: null, startScheduler: false });
  await app.ready();
});
afterEach(async () => {
  await app.close();
  db.close();
  await rm(base, { recursive: true, force: true });
});
async function as(role: Role) {
  const id = await createUser(db, `u-${role}`, 'un-mot-de-passe-solide', role);
  const { token, csrfToken } = createSession(db, id, 'done', {});
  const headers = { cookie: `__Host-mcd_session=${token}`, origin: ORIGIN, 'x-csrf-token': csrfToken };
  return (method: 'GET' | 'POST', url: string) => app.inject({ method, url, headers });
}

describe('livemap (BlueMap)', () => {
  it('Vanilla : pas de BlueMap possible', async () => {
    const res = await (await as('viewer'))('GET', '/api/servers/main/livemap-status');
    expect(res.json()).toMatchObject({ supported: false, installed: false, configPath: null });
  });

  it('détecte le plugin et sa configuration, accepte le téléchargement (admin seulement)', async () => {
    const inspect = fake.docker.inspect;
    fake.docker.inspect = async (id) => ({ ...(await inspect(id)), env: { TYPE: 'PAPER' } });
    await mkdir(join(base, 'main', 'plugins', 'BlueMap'), { recursive: true });
    await writeFile(join(base, 'main', 'plugins', 'bluemap-5.12-paper.jar'), 'x');
    await writeFile(join(base, 'main', 'plugins', 'BlueMap', 'core.conf'), '# Mojang EULA\naccept-download: false\nrender-thread-count: 1\n');
    const viewer = await as('viewer');
    expect((await viewer('GET', '/api/servers/main/livemap-status')).json()).toMatchObject({ supported: true, installed: true, configPath: 'plugins/BlueMap/core.conf', acceptDownload: false });
    expect((await viewer('POST', '/api/servers/main/livemap-accept')).statusCode).toBe(403);
    expect((await (await as('admin'))('POST', '/api/servers/main/livemap-accept')).statusCode).toBe(200);
    expect(await readFile(join(base, 'main', 'plugins', 'BlueMap', 'core.conf'), 'utf8')).toBe('# Mojang EULA\naccept-download: true\nrender-thread-count: 1\n');
  });

  it('relaie BlueMap tel quel (compression comprise) et autorise l’affichage dans le dashboard', async () => {
    const seen: string[] = [];
    const web = createServer((req, res) => {
      seen.push(req.url!);
      if (req.url!.startsWith('/maps/world/tiles/0/x1/z2.prbm')) {
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-encoding': 'gzip', 'set-cookie': 'pirate=1' });
        return res.end(gzipSync(Buffer.from('tuile')));
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html>BlueMap</html>');
    });
    await new Promise<void>((r) => web.listen(8100, '127.0.0.1', () => r()));
    try {
      const inspect = fake.docker.inspect;
      fake.docker.inspect = async (id) => ({ ...(await inspect(id)), name: '127.0.0.1' });
      const viewer = await as('viewer');
      const page = await viewer('GET', '/api/servers/main/livemap/');
      expect(page.statusCode).toBe(200);
      expect(page.body).toBe('<html>BlueMap</html>');
      expect(page.headers['x-frame-options']).toBe('SAMEORIGIN');
      expect(page.headers['content-security-policy']).toContain("frame-ancestors 'self'");
      const tile = await viewer('GET', '/api/servers/main/livemap/maps/world/tiles/0/x1/z2.prbm?v=3');
      expect(tile.headers['content-encoding']).toBe('gzip');
      expect(tile.headers['set-cookie']).toBeUndefined(); // jamais de cookie venant du serveur de jeu
      expect(seen).toEqual(['/', '/maps/world/tiles/0/x1/z2.prbm?v=3']);
    } finally {
      web.close();
    }
  });

  it('le relais refuse les chemins douteux et exige une connexion', async () => {
    const viewer = await as('viewer');
    for (const p of ['..%2F..%2Fetc%2Fpasswd', 'a/../../x', 'maps/%0d%0aSet-Cookie:x']) {
      expect([400, 404]).toContain((await viewer('GET', `/api/servers/main/livemap/${p}`)).statusCode);
    }
    expect((await app.inject({ method: 'GET', url: '/api/servers/main/livemap/index.html' })).statusCode).toBe(401);
  });
});
