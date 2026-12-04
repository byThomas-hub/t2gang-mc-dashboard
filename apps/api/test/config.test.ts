import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Role, ServerSpec } from '@mcd/shared';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb, type Db } from '../src/db.js';
import { createUser } from '../src/auth/users.js';
import { createSession } from '../src/auth/sessions.js';
import type { AgentClient } from '../src/lib/agent.js';
import type { ResticRunner } from '../src/lib/restic.js';
import { neoforgeToMc } from '../src/lib/versions.js';
import { createFakeDocker, createFakeRcon } from './helpers.js';

const ORIGIN = 'https://mc.example.test';
const SPEC: ServerSpec = {
  id: 'main',
  name: 'Serveur principal',
  type: 'VANILLA',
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
};

function fakeAgent() {
  const applied: ServerSpec[] = [];
  let current = { ...SPEC };
  const agent: AgentClient = {
    list: async () => ({ servers: [current], curseforgeKey: false }),
    apply: async (spec) => {
      applied.push(spec);
      current = spec;
      return { ok: true };
    },
  };
  return { agent, applied };
}

/** restic minimal : chaque sauvegarde réussit (ou échoue si fail = true). */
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
let agent: ReturnType<typeof fakeAgent>;
let restic: ReturnType<typeof fakeRestic>;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'mcd-config-'));
  await mkdir(join(base, 'main'));
  db = openDb(':memory:');
  agent = fakeAgent();
  restic = fakeRestic();
  app = await buildApp({
    config: loadConfig({ NODE_ENV: 'test', PUBLIC_ORIGIN: ORIGIN, SERVERS_DIR: base }),
    db,
    docker: createFakeDocker().docker,
    rconFactory: createFakeRcon().factory,
    restic: restic.runner,
    agent: agent.agent,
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
  return (method: 'GET' | 'PATCH', url: string, payload?: object) => app.inject({ method, url, payload, headers });
}

describe('changer de version / de type', () => {
  it('réservé à l’admin', async () => {
    expect((await (await as('moderator'))('GET', '/api/servers/main/config')).statusCode).toBe(403);
  });

  it('sauvegarde « avant changement » PUIS application par l’agent', async () => {
    const call = await as('admin');
    const res = await call('PATCH', '/api/servers/main/config', { changes: { type: 'FABRIC', loaderVersion: '0.18.4' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().changed).toEqual(['type', 'loaderVersion']);
    expect(restic.state.backups).toBe(1);
    expect(agent.applied[0]).toMatchObject({ type: 'FABRIC', loaderVersion: '0.18.4', version: '26.3' });
    const row = db.prepare("SELECT details FROM audit_log WHERE action = 'server_config_updated'").get() as { details: string };
    expect(JSON.parse(row.details).changes).toContainEqual({ key: 'type', before: 'VANILLA', after: 'FABRIC' });
  });

  it('si la sauvegarde échoue, rien n’est modifié', async () => {
    restic.state.fail = true;
    const res = await (await as('admin'))('PATCH', '/api/servers/main/config', { changes: { version: '26.2' }, confirmDowngrade: true });
    expect(res.statusCode).toBe(500);
    expect(res.json().message).toMatch(/rien n’a été modifié/);
    expect(agent.applied).toEqual([]);
  });

  it('retour à une version plus ancienne : confirmation obligatoire', async () => {
    const call = await as('admin');
    const res = await call('PATCH', '/api/servers/main/config', { changes: { version: '1.21.11' } });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/Retour en arrière/);
    expect(agent.applied).toEqual([]);
    expect((await call('PATCH', '/api/servers/main/config', { changes: { version: '1.21.11', javaTag: 'java21' }, confirmDowngrade: true })).statusCode).toBe(200);
  });

  it('quitter Paper pour Vanilla : confirmation obligatoire (le monde n’est plus lisible)', async () => {
    const call = await as('admin');
    expect((await call('PATCH', '/api/servers/main/config', { changes: { type: 'PAPER' } })).statusCode).toBe(200);
    const back = await call('PATCH', '/api/servers/main/config', { changes: { type: 'VANILLA' } });
    expect(back.statusCode).toBe(409);
    expect(back.json().message).toMatch(/Retour en arrière \(PAPER → VANILLA\).*restaure plutôt/);
    expect(agent.applied.map((s) => s.type)).toEqual(['PAPER']);
    // Paper → Purpur reste possible sans confirmation
    expect((await call('PATCH', '/api/servers/main/config', { changes: { type: 'PURPUR' } })).statusCode).toBe(200);
  });

  it('mémoire / Java / Aikar : pas de sauvegarde (le monde n’est pas touché)', async () => {
    const res = await (await as('admin'))('PATCH', '/api/servers/main/config', { changes: { memory: '4G', aikarFlags: true } });
    expect(res.statusCode).toBe(200);
    expect(restic.state.backups).toBe(0);
    expect(agent.applied[0]).toMatchObject({ memory: '4G', aikarFlags: true });
  });

  it('refuse les champs inconnus, les valeurs invalides et CurseForge sans clé', async () => {
    const call = await as('admin');
    expect((await call('PATCH', '/api/servers/main/config', { changes: { id: 'autre' } })).statusCode).toBe(400);
    expect((await call('PATCH', '/api/servers/main/config', { changes: { environment: { PRIVILEGED: 'true' } } })).statusCode).toBe(400);
    expect((await call('PATCH', '/api/servers/main/config', { changes: { memory: '128G' } })).statusCode).toBe(400);
    expect((await call('PATCH', '/api/servers/main/config', { changes: { modpack: { platform: 'curseforge', slug: 'atm10', fileId: null } } })).statusCode).toBe(400);
    expect(agent.applied).toEqual([]);
  });
});

describe('versions NeoForge', () => {
  it('numéro NeoForge → version de Minecraft', () => {
    expect(neoforgeToMc('26.3.0.119')).toBe('26.3');
    expect(neoforgeToMc('26.1.2.130')).toBe('26.1.2');
    expect(neoforgeToMc('21.1.268')).toBe('1.21.1');
    expect(neoforgeToMc('21.0.5-beta')).toBe('1.21');
    expect(neoforgeToMc('20.4.237')).toBe('1.20.4');
  });
});
