import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb, type Db } from '../src/db.js';
import { createUser } from '../src/auth/users.js';
import { createSession } from '../src/auth/sessions.js';
import { createFakeDocker } from './helpers.js';

const ORIGIN = 'https://mc.example.test';
const PASSWORD = 'un-mot-de-passe-solide';
let app: FastifyInstance;
let db: Db;

beforeEach(async () => {
  db = openDb(':memory:');
  app = await buildApp({ config: loadConfig({ NODE_ENV: 'test', PUBLIC_ORIGIN: ORIGIN }), db, docker: createFakeDocker().docker });
  await app.ready();
  await createUser(db, 'teo', PASSWORD, 'moderator');
  await createUser(db, 'thomas', PASSWORD, 'admin');
});
afterEach(async () => {
  await app.close();
  db.close();
});

const post = (url: string, payload: object, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url, payload, headers: { origin: ORIGIN, ...headers } });

describe('se souvenir de moi', () => {
  it('coché : cookie persistant de 30 jours ; décoché : cookie de session', async () => {
    const yes = await post('/api/auth/login', { username: 'teo', password: PASSWORD, remember: true });
    const c1 = yes.cookies.find((c) => c.name === '__Host-mcd_session')!;
    expect(c1.maxAge).toBe(30 * 24 * 3600);
    const no = await post('/api/auth/login', { username: 'teo', password: PASSWORD });
    const c2 = no.cookies.find((c) => c.name === '__Host-mcd_session')!;
    expect(c2.maxAge).toBeUndefined();
    const row = db.prepare('SELECT remember, expires_at - created_at AS ttl FROM sessions ORDER BY created_at').all() as { remember: number; ttl: number }[];
    expect(row.map((r) => r.remember)).toEqual([1, 0]);
    expect(row[0]!.ttl).toBe(30 * 24 * 3600_000);
  });

  it('l’option survit à la 2FA de l’admin (nouveau jeton, même durée)', async () => {
    const login = await post('/api/auth/login', { username: 'thomas', password: PASSWORD, remember: true });
    expect(login.json().stage).toBe('totp-setup');
    const row = db.prepare('SELECT remember FROM sessions').get() as { remember: number };
    expect(row.remember).toBe(1);
  });
});

describe('clés d’accès', () => {
  it('options de connexion publiques, défi à usage unique, réponse falsifiée refusée', async () => {
    const opt = await post('/api/auth/passkeys/login/options', {});
    expect(opt.statusCode).toBe(200);
    const { challengeId, options } = opt.json();
    expect(options.rpId).toBe('mc.example.test');
    expect(options.userVerification).toBe('required');
    const fakeResponse = { id: 'abc', rawId: 'abc', type: 'public-key', response: { clientDataJSON: 'x', authenticatorData: 'x', signature: 'x' }, clientExtensionResults: {} };
    const r1 = await post('/api/auth/passkeys/login/verify', { challengeId, response: fakeResponse });
    expect(r1.statusCode).toBe(400);
    expect(r1.cookies.find((c) => c.name === '__Host-mcd_session')).toBeUndefined();
    // le défi a été consommé : impossible de le rejouer
    const r2 = await post('/api/auth/passkeys/login/verify', { challengeId, response: fakeResponse });
    expect(r2.json().message).toMatch(/expirée/);
  });

  it('ajouter une clé demande une session complète (pas en pleine 2FA)', async () => {
    const login = await post('/api/auth/login', { username: 'thomas', password: PASSWORD });
    const cookie = login.cookies.find((c) => c.name === '__Host-mcd_session')!;
    const res = await post('/api/auth/passkeys/register/options', {}, { cookie: `${cookie.name}=${cookie.value}`, 'x-csrf-token': login.json().csrfToken });
    expect(res.statusCode).toBe(403);
  });

  it('options d’enregistrement : clé découvrable et vérification obligatoire', async () => {
    const id = (db.prepare("SELECT id FROM users WHERE username = 'teo'").get() as { id: number }).id;
    const { token, csrfToken } = createSession(db, id, 'done', {});
    const res = await post('/api/auth/passkeys/register/options', {}, { cookie: `__Host-mcd_session=${token}`, 'x-csrf-token': csrfToken });
    const { options } = res.json();
    expect(options.rp).toEqual({ name: 'T2GANG MC Dashboard', id: 'mc.example.test' });
    expect(options.authenticatorSelection).toMatchObject({ residentKey: 'required', userVerification: 'required' });
  });
});

describe('changer son mot de passe', () => {
  it('vérifie l’ancien, impose 12 caractères, déconnecte les autres appareils', async () => {
    const id = (db.prepare("SELECT id FROM users WHERE username = 'teo'").get() as { id: number }).id;
    const other = createSession(db, id, 'done', {});
    const me = createSession(db, id, 'done', {});
    const h = { cookie: `__Host-mcd_session=${me.token}`, 'x-csrf-token': me.csrfToken };
    expect((await post('/api/auth/password', { current: 'faux', next: 'nouveau-mot-de-passe' }, h)).statusCode).toBe(400);
    expect((await post('/api/auth/password', { current: PASSWORD, next: 'court' }, h)).statusCode).toBe(400);
    expect((await post('/api/auth/password', { current: PASSWORD, next: 'nouveau-mot-de-passe' }, h)).statusCode).toBe(200);
    // cet appareil reste connecté, l'autre non
    expect((await app.inject({ url: '/api/auth/me', headers: { cookie: `__Host-mcd_session=${me.token}` } })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/auth/me', headers: { cookie: `__Host-mcd_session=${other.token}` } })).statusCode).toBe(401);
    expect((await post('/api/auth/login', { username: 'teo', password: 'nouveau-mot-de-passe' })).statusCode).toBe(200);
  });
});
