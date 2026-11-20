import { createServer, type Server } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Role } from '@mcd/shared';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb, type Db } from '../src/db.js';
import { createUser } from '../src/auth/users.js';
import { createSession } from '../src/auth/sessions.js';
import { LogDecoder } from '../src/lib/logs.js';
import { parseListResponse, RconClient, sanitizeCommand } from '../src/lib/rcon.js';
import { countdownCommand, countdownTicks, parseMemory, ServerManager } from '../src/lib/servers.js';
import { createFakeDocker, createFakeRcon } from './helpers.js';

const ORIGIN = 'https://mc.example.test';

let app: FastifyInstance;
let db: Db;
let fake: ReturnType<typeof createFakeDocker>;
let rcon: ReturnType<typeof createFakeRcon>;

beforeEach(async () => {
  db = openDb(':memory:');
  fake = createFakeDocker();
  rcon = createFakeRcon();
  app = await buildApp({
    config: loadConfig({ NODE_ENV: 'test', PUBLIC_ORIGIN: ORIGIN, PUBLIC_GAME_HOST: 'mc.example.test' }),
    db,
    docker: fake.docker,
    rconFactory: rcon.factory,
  });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  db.close();
});

/** Session complète (2FA faite) pour un rôle donné. */
async function as(role: Role) {
  const id = await createUser(db, `user-${role}`, 'un-mot-de-passe-solide', role);
  const { token, csrfToken } = createSession(db, id, 'done', {});
  const cookie = `__Host-mcd_session=${token}`;
  return {
    get: (url: string) => app.inject({ method: 'GET', url, headers: { cookie } }),
    post: (url: string, payload: object = {}, method: 'POST' | 'PATCH' = 'POST') =>
      app.inject({ method, url, payload, headers: { cookie, origin: ORIGIN, 'x-csrf-token': csrfToken } }),
    cookie,
  };
}

describe('statut', () => {
  it('agrège Docker, stats et RCON', async () => {
    const res = await (await as('viewer')).get('/api/servers/main/status');
    expect(res.statusCode).toBe(200);
    const s = res.json();
    expect(s.state).toBe('running');
    expect(s.address).toEqual({ host: 'mc.example.test', port: 25565, custom: null });
    expect(s.players).toEqual({ online: 1, max: 20, names: ['Teo'] });
    expect(s.resources.cpuPercent).toBe(42.4);
    expect(s.resources.memoryAllocatedBytes).toBe(2 * 1024 ** 3);
    expect(s.containerId).toBe('abcdef123456');
  });

  it('serveur inconnu → 404, identifiant bizarre → 400', async () => {
    const u = await as('viewer');
    expect((await u.get('/api/servers/autre/status')).statusCode).toBe(404);
    expect((await u.get('/api/servers/..%2Fetc/status')).statusCode).toBe(400);
  });
});

describe('démarrer / arrêter / tuer', () => {
  it('lecteur : aucune action', async () => {
    const res = await (await as('viewer')).post('/api/servers/main/power', { action: 'restart' });
    expect(res.statusCode).toBe(403);
    expect(fake.state.calls).toEqual([]);
  });

  it('modérateur : redémarrer oui, arrêt forcé non', async () => {
    const u = await as('moderator');
    expect((await u.post('/api/servers/main/power', { action: 'restart' })).statusCode).toBe(200);
    expect((await u.post('/api/servers/main/power', { action: 'kill' })).statusCode).toBe(403);
    expect(fake.state.calls).toEqual(['restart']);
  });

  it('admin : arrêt forcé, puis refus de ré-arrêter un serveur arrêté', async () => {
    const u = await as('admin');
    expect((await u.post('/api/servers/main/power', { action: 'kill' })).statusCode).toBe(200);
    expect((await u.post('/api/servers/main/power', { action: 'stop' })).statusCode).toBe(409);
    expect((await u.post('/api/servers/main/power', { action: 'start' })).statusCode).toBe(200);
    expect(fake.state.calls).toEqual(['kill', 'start']);
    const logged = db.prepare("SELECT action, username FROM audit_log WHERE category = 'server'").all();
    expect(logged).toEqual([
      { action: 'kill', username: 'user-admin' },
      { action: 'start', username: 'user-admin' },
    ]);
  });

  it('action différée : programmée, visible dans le statut, annulable', async () => {
    const u = await as('moderator');
    const res = await u.post('/api/servers/main/power', { action: 'restart', delaySeconds: 10 });
    expect(res.json().scheduled).toBe(true);
    expect((await u.get('/api/servers/main/status')).json().pendingAction.action).toBe('restart');
    expect((await u.post('/api/servers/main/power/cancel')).statusCode).toBe(200);
    expect((await u.get('/api/servers/main/status')).json().pendingAction).toBeNull();
    expect(fake.state.calls).toEqual([]);
  });

  it('refuse un délai hors limites', async () => {
    const u = await as('admin');
    expect((await u.post('/api/servers/main/power', { action: 'stop', delaySeconds: 99999 })).statusCode).toBe(400);
  });
});

describe('compte à rebours', () => {
  it('paliers annoncés', () => {
    expect(countdownTicks(10)).toEqual([10, 5, 4, 3, 2, 1]);
    expect(countdownTicks(60)).toEqual([60, 30, 15, 10, 5, 4, 3, 2, 1]);
  });

  it('message $x, sans injection possible dans tellraw', () => {
    expect(countdownCommand('say', 'Redémarrage dans $x s', 5)).toBe('say Redémarrage dans 5 s');
    const cmd = countdownCommand('tellraw', 'a"},{"text":"pirate', 3);
    const json = JSON.parse(cmd.replace('tellraw @a ', ''));
    expect(json.text).toBe('a"},{"text":"pirate');
  });

  it('envoie les messages en jeu puis exécute l’action', async () => {
    vi.useFakeTimers();
    try {
      const { docker, state } = createFakeDocker();
      const r = createFakeRcon();
      const mgr = new ServerManager(db, docker, r.factory, { publicHost: 'x' }, app.log);
      await mgr.power('main', 'restart', 10, { userId: 1, username: 'thomas', ip: '1.2.3.4' });
      await vi.advanceTimersByTimeAsync(10_500);
      const announces = r.sent.filter((c) => c.startsWith('tellraw'));
      expect(announces).toHaveLength(6);
      expect(announces[0]).toContain('Redémarrage du serveur dans 10 s');
      expect(announces[5]).toContain('dans 1 s');
      expect(state.calls).toEqual(['restart']);
      mgr.close();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('commandes console', () => {
  it('lecteur : interdit ; modérateur : envoyée et historisée', async () => {
    expect((await (await as('viewer')).post('/api/servers/main/command', { command: 'list' })).statusCode).toBe(403);
    const res = await (await as('moderator')).post('/api/servers/main/command', { command: '/say salut' });
    expect(res.json().response).toBe('ok: say salut');
    const row = db.prepare("SELECT details FROM audit_log WHERE category = 'console'").get() as { details: string };
    expect(JSON.parse(row.details).command).toBe('say salut');
  });

  it('refuse les retours à la ligne (pas de 2e commande cachée)', async () => {
    const res = await (await as('admin')).post('/api/servers/main/command', { command: 'say a\nop pirate' });
    expect(res.statusCode).toBe(400);
    expect(rcon.sent).not.toContain('op pirate');
  });

  it('serveur arrêté → 409', async () => {
    fake.state.value = 'exited';
    expect((await (await as('admin')).post('/api/servers/main/command', { command: 'list' })).statusCode).toBe(409);
  });
});

describe('adresse et messages', () => {
  it('admin modifie l’adresse affichée ; modérateur ne peut pas', async () => {
    expect(
      (await (await as('moderator')).post('/api/servers/main/meta', { customAddress: 't2gang.mine.fun' }, 'PATCH')).statusCode,
    ).toBe(403);
    const admin = await as('admin');
    expect((await admin.post('/api/servers/main/meta', { customAddress: 't2gang.mine.fun' }, 'PATCH')).statusCode).toBe(200);
    expect((await admin.get('/api/servers/main/status')).json().address.custom).toBe('t2gang.mine.fun');
    expect((await admin.post('/api/servers/main/meta', { customAddress: 'a b;rm' }, 'PATCH')).statusCode).toBe(400);
    expect((await admin.post('/api/servers/main/meta', { restartMessage: 'ligne1\nligne2' }, 'PATCH')).statusCode).toBe(400);
  });
});

describe('console en direct (WebSocket)', () => {
  it('refuse une connexion venant d’un autre site', async () => {
    const u = await as('viewer');
    await expect(
      app.injectWS('/api/servers/main/console', { headers: { cookie: u.cookie, origin: 'https://evil.example' } }),
    ).rejects.toThrow();
  });

  it('refuse sans session', async () => {
    await expect(app.injectWS('/api/servers/main/console', { headers: { origin: ORIGIN } })).rejects.toThrow();
  });

  it('envoie l’historique des logs', async () => {
    fake.state.logLines = ['2026-11-20T10:00:00.000000000Z [10:00:00] [Server thread/INFO]: Done (1.2s)!'];
    const u = await as('viewer');
    const messages: { type: string; lines?: { text: string }[] }[] = [];
    // Écouteur branché dès l'ouverture : le serveur envoie l'historique tout de suite.
    const ws = await app.injectWS(
      '/api/servers/main/console',
      { headers: { cookie: u.cookie, origin: ORIGIN } },
      { onInit: (s) => s.on('message', (m: Buffer) => messages.push(JSON.parse(m.toString()))) },
    );
    await vi.waitFor(() => expect(messages.flatMap((m) => m.lines ?? []).map((l) => l.text)).toContain('[10:00:00] [Server thread/INFO]: Done (1.2s)!'));
    ws.terminate();
  });
});

describe('utilitaires', () => {
  it('sanitizeCommand', () => {
    expect(sanitizeCommand('  /whitelist add Teo ')).toBe('whitelist add Teo');
    expect(() => sanitizeCommand('')).toThrow();
    expect(() => sanitizeCommand('say \u0000')).toThrow();
  });

  it('parseListResponse', () => {
    expect(parseListResponse('There are 2 of a max of 20 players online: Teo, Thomas')).toEqual({ online: 2, max: 20, names: ['Teo', 'Thomas'] });
    expect(parseListResponse('There are 0 of a max of 20 players online: ')).toEqual({ online: 0, max: 20, names: [] });
  });

  it('parseMemory', () => {
    expect(parseMemory('4G')).toBe(4 * 1024 ** 3);
    expect(parseMemory('512m')).toBe(512 * 1024 ** 2);
    expect(parseMemory('n’importe quoi')).toBeNull();
  });

  it('LogDecoder : flux multiplexé découpé n’importe où, couleurs ANSI retirées', () => {
    const frame = (s: string) => {
      const body = Buffer.from(s);
      const h = Buffer.alloc(8);
      h[0] = 1;
      h.writeUInt32BE(body.length, 4);
      return Buffer.concat([h, body]);
    };
    const all = Buffer.concat([
      frame('2026-11-20T10:00:00Z \x1b[32m[INFO]\x1b[0m hello\n2026-11-20T10:00:01Z sec'),
      frame('ond\n'),
    ]);
    const d = new LogDecoder(true);
    const lines = [...d.push(all.subarray(0, 5)), ...d.push(all.subarray(5, 30)), ...d.push(all.subarray(30))];
    expect(lines.map((l) => l.text)).toEqual(['[INFO] hello', 'second']);
  });

  it('LogDecoder : flux TTY avec fins de ligne \\r\\n (cas réel de itzg)', () => {
    const d = new LogDecoder(false);
    const raw = '2026-11-20T09:24:44.011579677Z [10:24:44] [RCON Listener #1/INFO]: started\r\n2026-11-20T09:24:56Z > \x1b[0mlist\r\n';
    const lines = d.push(new TextEncoder().encode(raw));
    expect(lines).toEqual([
      { ts: '2026-11-20T09:24:44.011579677Z', text: '[10:24:44] [RCON Listener #1/INFO]: started' },
      { ts: '2026-11-20T09:24:56Z', text: 'list' },
    ]);
  });
});

describe('client RCON (contre un faux serveur TCP)', () => {
  let server: Server;
  let port: number;
  const received: string[] = [];

  beforeEach(async () => {
    received.length = 0;
    server = createServer((sock) => {
      let buf = Buffer.alloc(0);
      sock.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        while (buf.length >= 4 && buf.length >= 4 + buf.readInt32LE(0)) {
          const len = buf.readInt32LE(0);
          const id = buf.readInt32LE(4);
          const type = buf.readInt32LE(8);
          const body = buf.subarray(12, 4 + len - 2).toString();
          buf = buf.subarray(4 + len);
          received.push(body);
          const reply = (rid: number, text: string) => {
            const p = Buffer.from(text);
            const out = Buffer.alloc(14 + p.length);
            out.writeInt32LE(10 + p.length, 0);
            out.writeInt32LE(rid, 4);
            out.writeInt32LE(type === 3 ? 2 : 0, 8);
            p.copy(out, 12);
            sock.write(out);
          };
          if (type === 3) reply(body === 'secret' ? id : -1, '');
          else reply(id, `réponse à ${body}`);
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as { port: number }).port;
  });

  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  it('s’authentifie et enchaîne les commandes', async () => {
    const c = new RconClient('127.0.0.1', port, () => 'secret');
    expect(await c.send('list')).toBe('réponse à list');
    expect(await c.send('/say salut')).toBe('réponse à say salut');
    expect(received).toEqual(['secret', 'list', 'say salut']);
    c.close();
  });

  it('mauvais mot de passe : erreur claire', async () => {
    const c = new RconClient('127.0.0.1', port, () => 'faux');
    await expect(c.send('list')).rejects.toThrow('Mot de passe RCON refusé');
    c.close();
  });
});
