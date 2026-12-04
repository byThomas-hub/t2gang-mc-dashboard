import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Role } from '@mcd/shared';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb, type Db } from '../src/db.js';
import { createUser } from '../src/auth/users.js';
import { createSession } from '../src/auth/sessions.js';
import { audit } from '../src/lib/audit.js';
import { MonitoringService, parseTickQuery } from '../src/lib/monitoring.js';
import { discordSafe, Notifier } from '../src/lib/notify.js';
import { ServerManager, type Rcon } from '../src/lib/servers.js';
import { createFakeDocker } from './helpers.js';
import { FileService } from '../src/lib/files.js';

const ORIGIN = 'https://mc.example.test';
const HOOK = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_ABCDEFG-123';
const silent = { debug: () => undefined, warn: () => undefined, error: () => undefined, info: () => undefined } as never;

describe('lecture de /tick query', () => {
  it('lit la réponse réelle de Minecraft 26.3 (avec codes couleur)', () => {
    const real =
      'The game is running normallyTarget tick rate: 20.0 per second.\n\x1b[0mAverage time per tick: 0.5ms (Target: 50.0ms)Percentiles: P50: 0.4ms P95: 1.1ms P99: 1.7ms. Sample: 100';
    expect(parseTickQuery(real)).toEqual({ mspt: 0.5, tps: 20 });
    expect(parseTickQuery('Average time per tick: 80.0ms (Target: 50.0ms)')).toEqual({ mspt: 80, tps: 12.5 });
    expect(parseTickQuery('Unknown command')).toBeNull();
  });
  it('neutralise les mentions et le markdown venant des joueurs', () => {
    expect(discordSafe('@everyone **hack**')).toBe('@​everyone \\*\\*hack\\*\\*');
  });
});

/** Banc d'essai : faux Docker + faux RCON pilotables, Discord intercepté. */
function bench() {
  const db = openDb(':memory:');
  const fake = createFakeDocker();
  const rcon = { players: ['Teo'], mspt: 0.5 };
  const factory = (): Rcon => ({
    send: async (cmd: string) => {
      if (cmd === 'list') return `There are ${rcon.players.length} of a max of 20 players online: ${rcon.players.join(', ')}`;
      if (cmd === 'tick query') return `Target tick rate: 20.0 per second.\nAverage time per tick: ${rcon.mspt}ms (Target: 50.0ms)`;
      return '';
    },
    close: () => undefined,
  });
  const servers = new ServerManager(db, fake.docker, factory, { publicHost: 'play.test' }, silent);
  const posts: { url: string; body: { embeds: { title: string }[]; allowed_mentions: unknown } }[] = [];
  const reply = { status: 204 };
  const notifier = new Notifier(db, silent, async (url, body) => (posts.push({ url, body: body as never }), reply), 0);
  notifier.update({ webhook: HOOK, events: { player_leave: true } }, { userId: 1, username: 'thomas', ip: '' });
  const files = new FileService(join(tmpdir(), 'mcd-none'));
  const monitoring = new MonitoringService(db, fake.docker, servers, notifier, files, silent, [], 30_000);
  const titles = () => posts.flatMap((p) => p.body.embeds.map((e) => e.title));
  const settle = () => new Promise((r) => setTimeout(r, 20));
  return { db, fake, rcon, monitoring, notifier, posts, titles, settle, reply, close: () => (monitoring.stop(), notifier.close(), db.close()) };
}

describe('monitoring', () => {
  let b: ReturnType<typeof bench>;
  beforeEach(() => {
    b = bench();
  });
  afterEach(() => b.close());

  it('enregistre CPU, RAM, joueurs et TPS', async () => {
    await b.monitoring.sampleServer('main', 1_000_000);
    b.rcon.mspt = 100;
    await b.monitoring.sampleServer('main', 1_030_000);
    const m = b.monitoring.metrics('main', '1h', 1_060_000);
    expect(m.points.length).toBe(2);
    expect(m.points[0]).toMatchObject({ cpu: 42.4, mem: 1024 ** 3, players: 1, tps: 20, mspt: 0.5 });
    expect(m.points[1]).toMatchObject({ tps: 10, mspt: 100 });
  });

  it('connexions, arrêt voulu, plantage : prévient Discord', async () => {
    await b.monitoring.sampleServer('main', 1); // premier relevé : on apprend l'état, sans notifier
    b.rcon.players = ['Teo', 'ThomAzz'];
    await b.monitoring.sampleServer('main', 2);
    b.rcon.players = ['ThomAzz'];
    await b.monitoring.sampleServer('main', 3);

    // Arrêt demandé depuis le dashboard : « arrêté », pas « planté »
    audit(b.db, { category: 'server', action: 'stop', serverId: 'main', username: 'thomas' });
    b.fake.state.value = 'exited';
    await b.monitoring.sampleServer('main', Date.now());
    b.fake.state.value = 'running';
    await b.monitoring.sampleServer('main', Date.now());
    // Plantage : arrêt que personne n'a demandé, code de sortie ≠ 0
    const inspect = b.fake.docker.inspect;
    b.fake.docker.inspect = async (id) => ({ ...(await inspect(id)), exitCode: 137 });
    b.fake.state.value = 'exited';
    await b.monitoring.sampleServer('main', Date.now() + 4 * 60_000);
    await b.settle();

    // (« thomas a arrêté le serveur » n'est pas envoyé : désactivé par défaut)
    expect(b.titles()).toEqual(['ThomAzz a rejoint le serveur', 'Teo a quitté le serveur', 'Serveur arrêté', 'Serveur démarré', 'Le serveur a planté']);
    const kinds = (b.db.prepare('SELECT kind FROM server_events ORDER BY id').all() as { kind: string }[]).map((r) => r.kind);
    expect(kinds).toEqual(['stop', 'start', 'crash']);
    expect(b.posts.every((p) => JSON.stringify(p.body.allowed_mentions) === '{"parse":[]}')).toBe(true);
  });

  it('plantage en boucle : diagnostic enregistré, une alerte pour le 1er plantage puis une seule « en boucle »', async () => {
    b.fake.state.logLines = ['[10:05:00] [ServerMain/ERROR]: java.lang.OutOfMemoryError: Java heap space'];
    const inspect = b.fake.docker.inspect;
    let started = 0;
    b.fake.docker.inspect = async (id) => ({ ...(await inspect(id)), startedAt: `2026-12-04T10:0${started}:00Z` });
    const t0 = Date.now();
    await b.monitoring.sampleServer('main', t0);
    for (let i = 1; i <= 5; i++) {
      started = i; // Docker relance le conteneur, qui replante
      await b.monitoring.sampleServer('main', t0 + i * 30_000);
    }
    await b.settle();
    const crashTitles = b.titles().filter((t) => /planté|boucle/.test(t));
    expect(crashTitles).toEqual(['Le serveur a planté et redémarré tout seul', 'Le serveur plante en boucle']);
    expect(b.posts[0]!.body.embeds[0]).toMatchObject({ description: expect.stringContaining('Mémoire insuffisante') });
    const crashes = b.monitoring.crashes('main');
    expect(crashes[0]).toMatchObject({ cause: 'out-of-memory', source: 'logs' });
    const m = b.monitoring.metrics('main', '1h', t0 + 200_000);
    expect(m.events.find((e) => e.kind === 'crash')?.crash?.title).toBe('Mémoire insuffisante');
  });

  it('TPS bas pendant plus de 2 minutes : une seule alerte', async () => {
    b.rcon.mspt = 100; // 10 TPS
    for (let i = 0; i <= 6; i++) await b.monitoring.sampleServer('main', 1_000_000 + i * 30_000);
    await b.settle();
    expect(b.titles().filter((t) => t.startsWith('Le serveur rame'))).toEqual(['Le serveur rame : 10 TPS']);
  });

  it('événement désactivé ou webhook absent : rien n’est envoyé', async () => {
    b.notifier.update({ events: { player_join: false } }, { userId: 1, username: 'thomas', ip: '' });
    await b.monitoring.sampleServer('main', 1);
    b.rcon.players = ['Teo', 'Nouveau'];
    await b.monitoring.sampleServer('main', 2);
    await b.settle();
    expect(b.titles()).toEqual([]);
  });

  it('les événements du journal partent sur Discord (sauvegarde ratée)', async () => {
    audit(b.db, { category: 'backups', action: 'backup_failed', serverId: 'main', username: 'système', details: { error: 'disque plein @everyone' } });
    await b.settle();
    expect(b.posts[0]!.body.embeds[0]).toMatchObject({ title: 'Sauvegarde ratée', description: 'disque plein @​everyone' });
  });

  it('webhook refusé par Discord : l’erreur est gardée pour l’afficher', async () => {
    b.reply.status = 404;
    await expect(b.notifier.test({ userId: 1, username: 'thomas', ip: '' })).rejects.toThrow(/Webhook refusé/);
    expect(b.notifier.settings().lastError).toMatch(/Webhook refusé/);
  });
});

describe('routes', () => {
  let base: string;
  let app: FastifyInstance;
  let db: Db;
  const posts: unknown[] = [];
  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'mcd-mon-'));
    await mkdir(join(base, 'main'));
    db = openDb(':memory:');
    app = await buildApp({
      config: loadConfig({ NODE_ENV: 'test', PUBLIC_ORIGIN: ORIGIN, SERVERS_DIR: base }),
      db,
      docker: createFakeDocker().docker,
      restic: null,
      agent: null,
      startScheduler: false,
      webhookPoster: async (_u, body) => (posts.push(body), { status: 204 }),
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
    return (method: 'GET' | 'PUT' | 'POST', url: string, payload?: object) => app.inject({ method, url, payload, headers });
  }

  it('graphiques visibles par tous, réglages Discord réservés à l’admin', async () => {
    const viewer = await as('viewer');
    expect((await viewer('GET', '/api/servers/main/metrics?range=24h')).statusCode).toBe(200);
    expect((await viewer('GET', '/api/notifications')).statusCode).toBe(403);
    expect((await viewer('GET', '/api/host')).statusCode).toBe(403);
    expect((await viewer('GET', '/api/servers/main/metrics?range=1an')).statusCode).toBe(400);
  });

  it('le webhook n’est jamais renvoyé ni journalisé, et seule une adresse Discord est acceptée', async () => {
    const admin = await as('admin');
    expect((await admin('PUT', '/api/notifications', { webhook: 'https://evil.example/api/webhooks/1/x' })).statusCode).toBe(400);
    expect((await admin('PUT', '/api/notifications', { webhook: 'http://169.254.169.254/latest' })).statusCode).toBe(400);
    const res = await admin('PUT', '/api/notifications', { webhook: HOOK, thresholds: { tps: 12 } });
    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(res.json())).not.toContain('abcdefghijklmnopqrstuvwxyz');
    expect(res.json()).toMatchObject({ webhookSet: true, thresholds: { tps: 12, memoryPercent: 90 } });
    expect(JSON.stringify((await admin('GET', '/api/notifications')).json())).not.toContain('abcdefghijklmnop');
    const logged = db.prepare("SELECT details FROM audit_log WHERE action = 'notifications_updated'").all() as { details: string }[];
    expect(logged.map((l) => l.details).join()).not.toContain('discord.com');
    expect((await admin('POST', '/api/notifications/test')).statusCode).toBe(200);
    expect(posts.length).toBe(1);
  });

  it('machine : CPU, RAM, disques', async () => {
    const res = await (await as('admin'))('GET', '/api/host?range=1h');
    expect(res.statusCode).toBe(200);
    expect(res.json().memTotal).toBeGreaterThan(0);
    expect(res.json().disks.length).toBeGreaterThan(0);
  });
});
