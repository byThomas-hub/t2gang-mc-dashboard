import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Role } from '@mcd/shared';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb, type Db } from '../src/db.js';
import { createUser } from '../src/auth/users.js';
import { createSession } from '../src/auth/sessions.js';
import { audit } from '../src/lib/audit.js';
import { createFakeDocker, createFakeRcon } from './helpers.js';

const ORIGIN = 'https://mc.example.test';
const THOMAS = '3ec1d571-08f6-4ec7-b254-a595c959dba0';
const TEO = '11111111-2222-3333-4444-555555555555';

let base: string;
let app: FastifyInstance;
let db: Db;
let fake: ReturnType<typeof createFakeDocker>;
let rcon: ReturnType<typeof createFakeRcon>;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'mcd-players-'));
  const s = join(base, 'main');
  await mkdir(join(s, 'world', 'players', 'stats'), { recursive: true });
  await mkdir(join(s, 'logs'));
  await mkdir(join(s, 'crash-reports'));
  await writeFile(join(s, 'server.properties'), 'level-name=world\nwhite-list=true\nmax-players=20\n');
  await writeFile(join(s, 'usercache.json'), JSON.stringify([
    { uuid: THOMAS, name: 'ThomAzz', expiresOn: '2026-12-20 11:30:00 +0100' },
    { uuid: TEO, name: 'Teo', expiresOn: '2026-12-21 20:00:00 +0100' },
  ]));
  await writeFile(join(s, 'ops.json'), JSON.stringify([{ uuid: THOMAS, name: 'ThomAzz', level: 4, bypassesPlayerLimit: false }]));
  await writeFile(join(s, 'whitelist.json'), JSON.stringify([{ uuid: THOMAS, name: 'ThomAzz' }, { uuid: TEO, name: 'Teo' }]));
  await writeFile(join(s, 'banned-players.json'), JSON.stringify([{ uuid: 'aaaa', name: 'Griefer', created: '2026-11-20', source: 'ThomAzz', expires: 'forever', reason: 'TNT au spawn' }]));
  await writeFile(join(s, 'banned-ips.json'), '[]');
  await writeFile(join(s, 'world', 'players', 'stats', `${THOMAS}.json`), JSON.stringify({ stats: { 'minecraft:custom': { 'minecraft:play_time': 72000, 'minecraft:deaths': 2 } } }));
  await writeFile(join(s, 'logs', 'latest.log'), '[10:00:00] [Server thread/INFO]: Done\n[10:00:01] [Server thread/ERROR]: oups\n');
  await writeFile(join(s, 'logs', '2026-11-20-1.log.gz'), gzipSync('[09:00:00] [Server thread/INFO]: hier\n'));
  await writeFile(join(s, 'crash-reports', 'crash-2026-11-20_10.00.00-server.txt'), '---- Minecraft Crash Report ----\n');

  db = openDb(':memory:');
  fake = createFakeDocker();
  rcon = createFakeRcon();
  app = await buildApp({
    config: loadConfig({ NODE_ENV: 'test', PUBLIC_ORIGIN: ORIGIN, SERVERS_DIR: base }),
    db,
    docker: fake.docker,
    rconFactory: rcon.factory,
  });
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
  return {
    get: (url: string) => app.inject({ method: 'GET', url, headers }),
    post: (url: string, payload: object) => app.inject({ method: 'POST', url, payload, headers }),
  };
}

describe('joueurs', () => {
  it('fusionne cache, ops, liste blanche, bannis, stats et joueurs en ligne', async () => {
    const res = await (await as('viewer')).get('/api/servers/main/players');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.whitelistEnabled).toBe(true);
    const byName = Object.fromEntries(body.players.map((p: { name: string }) => [p.name, p]));
    expect(byName.ThomAzz).toMatchObject({ op: 4, whitelisted: true, playTimeSeconds: 3600, deaths: 2, online: false });
    expect(byName.ThomAzz.lastSeen).toBe('2026-11-20T10:30:00.000Z');
    expect(byName.Teo).toMatchObject({ whitelisted: true, online: true, op: null }); // en ligne d'après « list »
    expect(byName.Griefer.ban).toMatchObject({ reason: 'TNT au spawn', expires: null });
    expect(body.players[0].name).toBe('Teo'); // en ligne en premier
  });

  it('actions : lecteur refusé, modérateur autorisé et historisé', async () => {
    expect((await (await as('viewer')).post('/api/servers/main/players/action', { action: 'kick', name: 'Teo' })).statusCode).toBe(403);
    const mod = await as('moderator');
    const res = await mod.post('/api/servers/main/players/action', { action: 'ban', name: 'Griefer2', reason: 'Vol de diamants' });
    expect(res.statusCode).toBe(200);
    expect(rcon.sent).toContain('ban Griefer2 Vol de diamants');
    const row = db.prepare("SELECT action, details FROM audit_log WHERE category = 'players'").get() as { action: string; details: string };
    expect(row.action).toBe('ban');
    expect(JSON.parse(row.details)).toMatchObject({ player: 'Griefer2', reason: 'Vol de diamants' });
  });

  it('refuse les pseudos invalides et les injections', async () => {
    const mod = await as('moderator');
    for (const body of [
      { action: 'op', name: 'Teo; op Pirate' },
      { action: 'op', name: 'a'.repeat(17) },
      { action: 'kick', name: 'Teo', reason: 'bye\nop Pirate' },
      { action: 'msg', name: 'Teo', message: '' },
      { action: 'pardon-ip', ip: '1.2.3.4; stop' },
      { action: 'format-disque', name: 'Teo' },
    ]) {
      expect((await mod.post('/api/servers/main/players/action', body)).statusCode).toBe(400);
    }
    expect(rcon.sent.filter((c) => c !== 'list')).toEqual([]);
  });

  it('serveur arrêté : action refusée avec un message clair', async () => {
    fake.state.value = 'exited';
    const res = await (await as('moderator')).post('/api/servers/main/players/action', { action: 'whitelist-add', name: 'Teo' });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/arrêté/);
  });
});

describe('logs', () => {
  it('liste latest.log, les archives et les rapports de crash', async () => {
    const res = await (await as('viewer')).get('/api/servers/main/logs');
    const names = res.json().files.map((f: { name: string; kind: string }) => `${f.kind}:${f.name}`);
    expect(names[0]).toBe('log:latest.log');
    expect(names).toContain('log:2026-11-20-1.log.gz');
    expect(names).toContain('crash:crash-2026-11-20_10.00.00-server.txt');
  });

  it('lit un .log.gz décompressé, refuse les noms dangereux', async () => {
    const u = await as('viewer');
    const gz = await u.get('/api/servers/main/logs/file?name=2026-11-20-1.log.gz');
    expect(gz.json().content).toBe('[09:00:00] [Server thread/INFO]: hier\n');
    expect((await u.get('/api/servers/main/logs/file?name=..%2Fserver.properties')).statusCode).toBe(400);
    expect((await u.get('/api/servers/main/logs/file?name=server.properties')).statusCode).toBe(400);
    expect((await u.get('/api/servers/main/logs/file?name=absent.log')).statusCode).toBe(404);
  });

  it('partage mclo.gs : réservé à modérateur et admin', async () => {
    expect((await (await as('viewer')).post('/api/servers/main/logs/share', { name: 'latest.log' })).statusCode).toBe(403);
  });
});

describe('historique d’activité', () => {
  it('filtre, recherche et pagine ; réservé à modérateur et admin', async () => {
    for (let i = 0; i < 7; i++) audit(db, { category: 'server', action: 'restart', username: 'thomas', ip: '1.2.3.4', serverId: 'main' });
    audit(db, { category: 'players', action: 'ban', username: 'teo', details: { player: 'Griefer' }, serverId: 'main' });
    expect((await (await as('viewer')).get('/api/audit')).statusCode).toBe(403);
    const mod = await as('moderator');
    const page1 = (await mod.get('/api/audit?category=server&limit=5')).json();
    expect(page1.entries).toHaveLength(5);
    const page2 = (await mod.get(`/api/audit?category=server&limit=5&before=${page1.nextBefore}`)).json();
    expect(page2.entries).toHaveLength(2);
    expect(page2.nextBefore).toBeNull();
    const search = (await mod.get('/api/audit?q=Griefer')).json();
    expect(search.entries.map((e: { action: string }) => e.action)).toEqual(['ban']);
    expect((await mod.get('/api/audit?q=100%25')).statusCode).toBe(200); // « % » échappé
    expect((await mod.get('/api/audit?category=pirate')).statusCode).toBe(400);
  });
});
