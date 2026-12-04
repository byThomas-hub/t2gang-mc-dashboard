import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Role } from '@mcd/shared';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb, type Db } from '../src/db.js';
import { createUser, findUserByName } from '../src/auth/users.js';
import { createSession } from '../src/auth/sessions.js';
import { verifyPassword } from '../src/auth/password.js';
import { createFakeDocker } from './helpers.js';

const ORIGIN = 'https://mc.example.test';
let base: string;
let app: FastifyInstance;
let db: Db;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'mcd-users-'));
  await mkdir(join(base, 'main'));
  db = openDb(':memory:');
  app = await buildApp({ config: loadConfig({ NODE_ENV: 'test', PUBLIC_ORIGIN: ORIGIN, SERVERS_DIR: base }), db, docker: createFakeDocker().docker, restic: null, agent: null, startScheduler: false });
  await app.ready();
});
afterEach(async () => {
  await app.close();
  db.close();
  await rm(base, { recursive: true, force: true });
});

async function as(name: string, role: Role) {
  const id = await createUser(db, name, 'un-mot-de-passe-solide', role);
  const { token, csrfToken } = createSession(db, id, 'done', {});
  const headers = { cookie: `__Host-mcd_session=${token}`, origin: ORIGIN, 'x-csrf-token': csrfToken };
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => app.inject({ method, url, payload, headers });
  return { id, call };
}

describe('gestion des comptes', () => {
  it('réservée à l’admin', async () => {
    const mod = await as('modo', 'moderator');
    expect((await mod.call('GET', '/api/users')).statusCode).toBe(403);
    expect((await mod.call('POST', '/api/users', { username: 'pirate', role: 'admin' })).statusCode).toBe(403);
  });

  it('création avec mot de passe provisoire montré une fois, puis connexion possible', async () => {
    const admin = await as('thomas', 'admin');
    const res = await admin.call('POST', '/api/users', { username: 'copain', role: 'viewer' });
    expect(res.statusCode).toBe(200);
    const pwd = res.json().temporaryPassword as string;
    expect(pwd).toMatch(/^[a-zA-Z2-9]{4}(-[a-zA-Z2-9]{4}){3}$/);
    expect(await verifyPassword(findUserByName(db, 'copain')!.password_hash, pwd)).toBe(true);
    const list = (await admin.call('GET', '/api/users')).json().users;
    expect(list.map((u: { username: string }) => u.username)).toEqual(['thomas', 'copain']);
    expect(JSON.stringify(list)).not.toMatch(/hash|secret/);
    expect((await admin.call('POST', '/api/users', { username: 'copain', role: 'viewer' })).statusCode).toBe(400);
  });

  it('changer de rôle ferme les sessions du compte ; jamais son propre rôle', async () => {
    const admin = await as('thomas', 'admin');
    const teo = await as('teo', 'moderator');
    expect((await admin.call('PATCH', `/api/users/${teo.id}`, { role: 'admin' })).statusCode).toBe(200);
    expect((await teo.call('GET', '/api/auth/me')).statusCode).toBe(401); // doit se reconnecter (et configurer sa 2FA)
    expect((await admin.call('PATCH', `/api/users/${admin.id}`, { role: 'viewer' })).statusCode).toBe(409);
  });

  it('on garde toujours au moins un admin, on ne se supprime pas soi-même', async () => {
    const admin = await as('thomas', 'admin');
    const other = await as('teo', 'moderator');
    expect((await admin.call('DELETE', `/api/users/${admin.id}`)).statusCode).toBe(409);
    expect((await admin.call('DELETE', `/api/users/${other.id}`)).statusCode).toBe(200);
    expect(findUserByName(db, 'teo')).toBeUndefined();
  });

  it('nouveau mot de passe provisoire et réinitialisation 2FA : sessions fermées, journalisé', async () => {
    const admin = await as('thomas', 'admin');
    const teo = await as('teo', 'moderator');
    const res = await admin.call('POST', `/api/users/${teo.id}/password`);
    expect(res.json().temporaryPassword).toBeTruthy();
    expect((await teo.call('GET', '/api/auth/me')).statusCode).toBe(401);
    expect((await admin.call('POST', `/api/users/${teo.id}/reset-2fa`)).statusCode).toBe(200);
    const actions = (db.prepare("SELECT action, details FROM audit_log WHERE category = 'users' ORDER BY id").all() as { action: string; details: string }[]).map((r) => r.action);
    expect(actions).toEqual(['password_reset', 'totp_reset']);
    const details = (db.prepare("SELECT details FROM audit_log WHERE action = 'password_reset'").get() as { details: string }).details;
    expect(details).not.toContain(res.json().temporaryPassword);
  });
});
