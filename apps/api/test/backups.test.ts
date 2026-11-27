import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Role } from '@mcd/shared';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb, type Db } from '../src/db.js';
import { createUser } from '../src/auth/users.js';
import { createSession } from '../src/auth/sessions.js';
import { IncompleteBackupError, type ResticRunner } from '../src/lib/restic.js';
import { validateCron } from '../src/lib/scheduler.js';
import { createFakeDocker, createFakeRcon } from './helpers.js';

const ORIGIN = 'https://mc.example.test';

/** Faux restic : garde des snapshots en mémoire et enregistre chaque appel. */
function fakeRestic() {
  const calls: string[][] = [];
  const snaps: { id: string; short_id: string; time: string; tags: string[]; paths: string[] }[] = [];
  let n = 0;
  const state = { incomplete: false, unreadable: '/srv/servers/main/ops.json', files: 0 };
  const runner: ResticRunner = {
    async run(args) {
      calls.push(args);
      const cmd = args[0];
      if (cmd === 'cat' || cmd === 'init' || cmd === 'check' || cmd === 'prune' || cmd === 'copy') return '';
      if (cmd === 'stats') return '{"total_size": 1234}';
      if (cmd === 'backup') {
        n++;
        const id = `${String(n).padStart(8, 'a')}${'0'.repeat(56)}`;
        const tags: string[] = [];
        for (let i = 0; i < args.length; i++) if (args[i] === '--tag') tags.push(args[i + 1]!);
        snaps.push({ id, short_id: id.slice(0, 8), time: new Date(Date.now() + n * 1000).toISOString(), tags, paths: [args[args.length - 1]!] });
        if (state.incomplete) {
          throw new IncompleteBackupError(
            `{"message_type":"summary","snapshot_id":"${id.slice(0, 8)}","total_files_processed":${state.files}}`,
            `error: failed to save ${state.unreadable}: read: input/output error`,
          );
        }
        return `{"message_type":"status"}\n{"message_type":"summary","snapshot_id":"${id.slice(0, 8)}"}\n`;
      }
      if (cmd === 'snapshots') {
        const tagIdx = args.indexOf('--tag');
        if (tagIdx >= 0) return JSON.stringify(snaps.filter((s) => s.tags.includes(args[tagIdx + 1]!)));
        return JSON.stringify(snaps.filter((s) => s.id.startsWith(args[args.length - 1]!)));
      }
      if (cmd === 'forget') {
        const id = args[1]!;
        const i = snaps.findIndex((s) => s.id.startsWith(id));
        if (i >= 0) snaps.splice(i, 1);
        return '';
      }
      if (cmd === 'restore') {
        const target = args[args.indexOf('--target') + 1]!;
        await mkdir(join(target, 'world'), { recursive: true });
        await writeFile(join(target, 'world', 'level.dat'), 'ANCIEN MONDE');
        await writeFile(join(target, 'server.properties'), 'motd=ancien\n');
        return '';
      }
      if (cmd === 'ls') {
        const dir = args[args.length - 1]!;
        return [
          JSON.stringify({ struct_type: 'snapshot' }),
          JSON.stringify({ struct_type: 'node', name: 'world', path: `${dir}/world`, type: 'dir' }),
          JSON.stringify({ struct_type: 'node', name: 'server.properties', path: `${dir}/server.properties`, type: 'file', size: 12 }),
          JSON.stringify({ struct_type: 'node', name: 'level.dat', path: `${dir}/world/level.dat`, type: 'file', size: 5 }),
        ].join('\n');
      }
      throw new Error(`commande inattendue ${cmd}`);
    },
    stream(args) {
      calls.push(args);
      return Readable.from(['PK']);
    },
  };
  return { runner, calls, snaps, state };
}

let base: string;
let app: FastifyInstance;
let db: Db;
let restic: ReturnType<typeof fakeRestic>;
let docker: ReturnType<typeof createFakeDocker>;
let rcon: ReturnType<typeof createFakeRcon>;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'mcd-backups-'));
  await mkdir(join(base, 'main', 'world'), { recursive: true });
  await writeFile(join(base, 'main', 'world', 'level.dat'), 'MONDE ACTUEL');
  await writeFile(join(base, 'main', 'server.properties'), 'motd=actuel\n');
  db = openDb(':memory:');
  restic = fakeRestic();
  docker = createFakeDocker();
  rcon = createFakeRcon();
  app = await buildApp({
    config: loadConfig({ NODE_ENV: 'test', PUBLIC_ORIGIN: ORIGIN, SERVERS_DIR: base }),
    db,
    docker: docker.docker,
    rconFactory: rcon.factory,
    restic: restic.runner,
    startScheduler: false,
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
  return (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) => app.inject({ method, url, payload, headers });
}

const waitIdle = async (call: Awaited<ReturnType<typeof as>>) => {
  for (let i = 0; i < 50; i++) {
    const r = (await call('GET', '/api/servers/main/backups')).json();
    if (!r.job) return r;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error('opération jamais terminée');
};

describe('sauvegardes', () => {
  it('réservées à l’admin', async () => {
    for (const role of ['viewer', 'moderator'] as const) expect((await (await as(role))('GET', '/api/servers/main/backups')).statusCode).toBe(403);
  });

  it('sauvegarde manuelle : monde figé pendant la copie, exclusions, nom enregistré', async () => {
    const call = await as('admin');
    expect((await call('POST', '/api/servers/main/backups', { name: 'Avant le boss' })).statusCode).toBe(202);
    const r = await waitIdle(call);
    expect(r.snapshots).toHaveLength(1);
    expect(r.snapshots[0]).toMatchObject({ kind: 'manual', name: 'Avant le boss', createdBy: 'u-admin' });
    expect(rcon.sent).toEqual(expect.arrayContaining(['save-off', 'save-all flush', 'save-on']));
    const backup = restic.calls.find((c) => c[0] === 'backup')!;
    expect(backup).toContain(join(base, 'main', 'libraries'));
    expect(backup[backup.length - 1]).toBe(join(base, 'main'));
  });

  it('sauvegarde incomplète (fichiers illisibles) : refusée, supprimée, erreur claire', async () => {
    const call = await as('admin');
    restic.state.incomplete = true;
    await call('POST', '/api/servers/main/backups', { name: 'Ratée' });
    const r = await waitIdle(call);
    expect(r.snapshots).toHaveLength(0);
    expect(r.lastError).toMatch(/annulée.*illisible.*ops\.json/);
    expect(rcon.sent).toContain('save-on'); // l'écriture du monde est bien réactivée
  });

  it('fichier temporaire disparu : sauvegarde gardée avec un avertissement', async () => {
    const call = await as('admin');
    Object.assign(restic.state, { incomplete: true, unreadable: '/srv/servers/main/logs/latest.log.tmp', files: 48 });
    await call('POST', '/api/servers/main/backups', { name: 'Presque complète' });
    const r = await waitIdle(call);
    expect(r.snapshots).toHaveLength(1);
    expect(r.lastError).toMatch(/gardée.*non essentiel/);
  });

  it('fichier du monde illisible : sauvegarde jetée même si le reste est lu', async () => {
    const call = await as('admin');
    Object.assign(restic.state, { incomplete: true, unreadable: '/srv/servers/main/world/region/r.0.0.mca', files: 48 });
    await call('POST', '/api/servers/main/backups', { name: 'Monde abîmé' });
    const r = await waitIdle(call);
    expect(r.snapshots).toHaveLength(0);
    expect(r.lastError).toMatch(/annulée/);
  });

  it('quota de sauvegardes manuelles respecté', async () => {
    const call = await as('admin');
    await call('PATCH', '/api/servers/main/backups/settings', { autoEnabled: true, intervalHours: 1, retentionDays: 30, manualQuota: 1 });
    await call('POST', '/api/servers/main/backups', { name: 'une' });
    await waitIdle(call);
    const res = await call('POST', '/api/servers/main/backups', { name: 'deux' });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/Quota/);
  });

  it('refuse un identifiant de sauvegarde piégé', async () => {
    const call = await as('admin');
    expect((await call('DELETE', '/api/servers/main/backups/--all')).statusCode).toBe(400);
    expect((await call('POST', '/api/servers/main/backups/abc;rm/restore', {})).statusCode).toBe(400);
    expect(restic.calls.some((c) => c.includes('--all'))).toBe(false);
  });

  it('restauration : sauvegarde de sécurité, arrêt, remplacement (ancien à la corbeille), redémarrage', async () => {
    const call = await as('admin');
    await call('POST', '/api/servers/main/backups', { name: 'Référence' });
    const { snapshots } = await waitIdle(call);
    expect((await call('POST', `/api/servers/main/backups/${snapshots[0].id}/restore`, { paths: ['world'] })).statusCode).toBe(202);
    const after = await waitIdle(call);
    expect(after.snapshots.map((s: { kind: string }) => s.kind)).toContain('pre-restore');
    expect(await readFile(join(base, 'main', 'world', 'level.dat'), 'utf8')).toBe('ANCIEN MONDE');
    // seul « world » a été restauré
    expect(await readFile(join(base, 'main', 'server.properties'), 'utf8')).toBe('motd=actuel\n');
    expect(docker.state.calls).toEqual(['stop', 'start']);
    const trash = (await call('GET', '/api/servers/main/trash')).json().items;
    expect(trash[0].originalPath).toBe('world');
  });

  it('parcourir une sauvegarde : seulement les enfants directs', async () => {
    const call = await as('admin');
    await call('POST', '/api/servers/main/backups', { name: 'x' });
    const { snapshots } = await waitIdle(call);
    const res = await call('GET', `/api/servers/main/backups/${snapshots[0].id}/files`);
    expect(res.json().entries.map((e: { path: string }) => e.path)).toEqual(['world', 'server.properties']);
  });
});

describe('tâches planifiées', () => {
  it('cron validé', () => {
    expect(validateCron('0  6 * * *')).toBe('0 6 * * *');
    expect(() => validateCron('0 6 * *')).toThrow(/5 champs/);
    expect(() => validateCron('99 * * * *')).toThrow(/invalide/);
  });

  it('création, exécution et refus des commandes piégées', async () => {
    const call = await as('admin');
    expect((await (await as('moderator'))('GET', '/api/servers/main/schedules')).statusCode).toBe(403);
    const bad = await call('POST', '/api/servers/main/schedules', { name: 'x', cron: '0 6 * * *', action: 'command', payload: 'say a\nop pirate' });
    expect(bad.statusCode).toBe(400);
    const created = await call('POST', '/api/servers/main/schedules', { name: 'Annonce', cron: '0 6 * * *', action: 'message', payload: 'Bonjour le T2GANG !' });
    expect(created.statusCode).toBe(200);
    const task = created.json();
    expect(task.nextRun).toMatch(/T/);
    const run = await call('POST', `/api/servers/main/schedules/${task.id}/run`);
    expect(run.json().status).toBe('ok');
    expect(rcon.sent.some((c) => c.startsWith('tellraw @a') && c.includes('Bonjour le T2GANG !'))).toBe(true);
    const list = (await call('GET', '/api/servers/main/schedules')).json();
    expect(list.schedules[0].lastStatus).toBe('ok');
  });

  it('« seulement si en ligne » : ignorée quand le serveur est arrêté', async () => {
    const call = await as('admin');
    const task = (await call('POST', '/api/servers/main/schedules', { name: 'Save', cron: '0 * * * *', action: 'command', payload: 'save-all' })).json();
    docker.state.value = 'exited';
    expect((await call('POST', `/api/servers/main/schedules/${task.id}/run`)).json().status).toBe('skipped');
  });

  it('plage d’arrêt : ne coupe pas si quelqu’un joue, coupe si le serveur est vide', async () => {
    const { Scheduler } = await import('../src/lib/scheduler.js');
    const { ServerManager } = await import('../src/lib/servers.js');
    const { BackupService } = await import('../src/lib/backups.js');
    const { FileService } = await import('../src/lib/files.js');
    const mgr = new ServerManager(db, docker.docker, rcon.factory, { publicHost: 'x' }, app.log);
    const sched = new Scheduler(db, docker.docker, mgr, new BackupService(db, null, new FileService(base), mgr, base, null, app.log), app.log);
    sched.setWindow('main', { enabled: true, stopAt: '03:00', startAt: '10:00', days: [0, 1, 2, 3, 4, 5, 6], onlyIfEmpty: true }, { userId: 1, username: 't', ip: '' });
    await sched.windowStop('main'); // le faux RCON répond « 1 joueur en ligne »
    expect(docker.state.calls).toEqual([]);
    sched.setWindow('main', { enabled: true, stopAt: '03:00', startAt: '10:00', days: [1], onlyIfEmpty: false }, { userId: 1, username: 't', ip: '' });
    await sched.windowStop('main');
    await new Promise((r) => setTimeout(r, 50)); // la 1re annonce part au tick suivant
    expect(rcon.sent.some((c) => c.includes('Arrêt du serveur dans 60 s'))).toBe(true);
    sched.stop();
    mgr.close();
  });

  it('calendrier de fonctionnement validé', async () => {
    const call = await as('admin');
    expect((await call('PUT', '/api/servers/main/power-window', { enabled: true, stopAt: '25:00', startAt: '10:00', days: [1], onlyIfEmpty: true })).statusCode).toBe(400);
    expect((await call('PUT', '/api/servers/main/power-window', { enabled: true, stopAt: '03:00', startAt: '10:00', days: [0, 6, 6], onlyIfEmpty: true })).statusCode).toBe(200);
    expect((await call('GET', '/api/servers/main/schedules')).json().window).toEqual({ enabled: true, stopAt: '03:00', startAt: '10:00', days: [0, 6], onlyIfEmpty: true });
  });
});
