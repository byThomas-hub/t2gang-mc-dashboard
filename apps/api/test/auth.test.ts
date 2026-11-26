import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { Secret, TOTP } from 'otpauth';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb, type Db } from '../src/db.js';
import { createUser } from '../src/auth/users.js';
import { createFakeDocker } from './helpers.js';

const ORIGIN = 'https://mc.example.test';
const PASSWORD = 'un-mot-de-passe-solide';

const { docker: fakeDocker } = createFakeDocker();

let app: FastifyInstance;
let db: Db;

async function makeApp(extra?: (app: FastifyInstance) => void) {
  db = openDb(':memory:');
  const config = loadConfig({ NODE_ENV: 'test', PUBLIC_ORIGIN: ORIGIN, TRUST_PROXY: '127.0.0.1' });
  app = await buildApp({ config, db, docker: fakeDocker });
  extra?.(app);
  await app.ready();
}

/** Petit « navigateur » : garde le cookie de session et le jeton CSRF. */
class Client {
  cookie?: string;
  csrf?: string;
  constructor(private ip = '203.0.113.10') {}

  async req(method: 'GET' | 'POST', url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.inject({
      method,
      url,
      payload: body as object,
      headers: {
        'x-forwarded-for': this.ip,
        ...(method !== 'GET' ? { origin: ORIGIN } : {}),
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(this.csrf && method !== 'GET' ? { 'x-csrf-token': this.csrf } : {}),
        ...headers,
      },
    });
    const set = res.cookies.find((c) => c.name === '__Host-mcd_session');
    if (set) this.cookie = set.value ? `${set.name}=${set.value}` : undefined;
    const json = safeJson(res);
    if (json && typeof json.csrfToken === 'string') this.csrf = json.csrfToken;
    return res;
  }

  login(username: string, password = PASSWORD) {
    return this.req('POST', '/api/auth/login', { username, password });
  }
}

function safeJson(res: LightMyRequestResponse): Record<string, unknown> | undefined {
  try {
    return res.json();
  } catch {
    return undefined;
  }
}

const codeFor = (secret: string, offsetMs = 0) =>
  new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' }).generate({
    timestamp: Date.now() + offsetMs,
  });

/** Connexion admin complète (configuration 2FA comprise). Renvoie le secret TOTP. */
async function enrollAdmin(c: Client) {
  await c.login('thomas');
  const setup = await c.req('POST', '/api/auth/totp/setup');
  const secret = setup.json().secret as string;
  const confirm = await c.req('POST', '/api/auth/totp/confirm', { code: codeFor(secret) });
  expect(confirm.statusCode).toBe(200);
  return secret;
}

beforeEach(async () => {
  await makeApp((a) => {
    a.get('/api/test/admin-only', { config: { access: { kind: 'permission', permission: 'users.manage' } } }, async () => ({ ok: true }));
  });
  await createUser(db, 'thomas', PASSWORD, 'admin');
  await createUser(db, 'teo', PASSWORD, 'moderator');
  await createUser(db, 'pote', PASSWORD, 'viewer');
});

afterEach(async () => {
  await app.close();
  db.close();
});

describe('sécurité par défaut', () => {
  it('refuse de démarrer si une route /api ne déclare pas son accès', async () => {
    const db2 = openDb(':memory:');
    const config = loadConfig({ NODE_ENV: 'test', PUBLIC_ORIGIN: ORIGIN });
    const a = await buildApp({ config, db: db2, docker: fakeDocker });
    expect(() => a.get('/api/oubli', async () => ({}))).toThrow(/config.access/);
    await a.close();
  });

  it('health est public, le reste demande une connexion', async () => {
    const c = new Client();
    expect((await c.req('GET', '/api/health')).statusCode).toBe(200);
    expect((await c.req('GET', '/api/servers')).statusCode).toBe(401);
  });
});

describe('connexion', () => {
  it('mauvais mot de passe ou compte inconnu : même erreur 401', async () => {
    const a = await new Client().login('thomas', 'pas-le-bon-mot-de-passe');
    const b = await new Client('203.0.113.11').login('inconnu');
    expect(a.statusCode).toBe(401);
    expect(b.statusCode).toBe(401);
    expect(a.json().message).toBe(b.json().message);
  });

  it('cookie de session HttpOnly, Secure, SameSite=Strict, préfixe __Host-', async () => {
    const res = await new Client().login('thomas');
    const cookie = res.cookies.find((c) => c.name === '__Host-mcd_session')!;
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.secure).toBe(true);
    expect(cookie.sameSite).toBe('Strict');
    expect(cookie.path).toBe('/');
  });

  it('limite les tentatives par IP (IP réelle lue derrière le proxy de confiance)', async () => {
    const c = new Client('198.51.100.7');
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await c.login('thomas', 'mauvais-mot-de-passe')).statusCode);
    expect(codes.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(codes[5]).toBe(429);
    // une autre IP n'est pas bloquée
    expect((await new Client('198.51.100.8').login('pote')).statusCode).toBe(200);
  });

  it('enregistre l’IP réelle dans l’historique', async () => {
    await new Client('192.0.2.44').login('pote');
    const row = db.prepare("SELECT ip FROM audit_log WHERE action = 'login'").get() as { ip: string };
    expect(row.ip).toBe('192.0.2.44');
  });
});

describe('2FA obligatoire pour l’admin', () => {
  it('admin sans 2FA : bloqué partout tant que la 2FA n’est pas configurée', async () => {
    const c = new Client();
    const login = await c.login('thomas');
    expect(login.json().stage).toBe('totp-setup');
    expect((await c.req('GET', '/api/servers')).statusCode).toBe(403);
    expect((await c.req('GET', '/api/test/admin-only')).json().error).toBe('totp_required');
    expect((await c.req('GET', '/api/auth/me')).json().stage).toBe('totp-setup');
    // ne peut pas sauter l'étape en appelant verify
    expect((await c.req('POST', '/api/auth/totp/verify', { code: '123456' })).statusCode).toBe(403);
  });

  it('configuration puis accès complet, avec un nouveau jeton de session', async () => {
    const c = new Client();
    await c.login('thomas');
    const pendingCookie = c.cookie;
    await enrollAdmin(c);
    expect(c.cookie).not.toBe(pendingCookie);
    const servers = await c.req('GET', '/api/servers');
    expect(servers.statusCode).toBe(200);
    expect(servers.json().servers[0].id).toBe('main');
    // l'ancien jeton (avant 2FA) ne sert plus à rien
    const old = new Client();
    old.cookie = pendingCookie;
    expect((await old.req('GET', '/api/auth/me')).statusCode).toBe(401);
  });

  it('connexion suivante : code demandé, mauvais code refusé, code rejoué refusé', async () => {
    const secret = await enrollAdmin(new Client());
    const c = new Client();
    expect((await c.login('thomas')).json().stage).toBe('totp-verify');
    expect((await c.req('GET', '/api/servers')).statusCode).toBe(403);
    expect((await c.req('POST', '/api/auth/totp/verify', { code: '000000' })).statusCode).toBe(401);
    // le code déjà utilisé pendant la configuration est refusé (anti-rejeu)
    expect((await c.req('POST', '/api/auth/totp/verify', { code: codeFor(secret) })).statusCode).toBe(401);
    const ok = await c.req('POST', '/api/auth/totp/verify', { code: codeFor(secret, 30_000) });
    expect(ok.statusCode).toBe(200);
    expect((await c.req('GET', '/api/servers')).statusCode).toBe(200);
  });
});

describe('CSRF', () => {
  it('refuse une requête POST venant d’une autre origine (même sur /login)', async () => {
    const c = new Client();
    const res = await c.req('POST', '/api/auth/login', { username: 'pote', password: PASSWORD }, { origin: 'https://evil.example' });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('bad_origin');
  });

  it('refuse une requête POST connectée sans jeton CSRF', async () => {
    const c = new Client();
    await c.login('pote');
    c.csrf = undefined;
    const res = await c.req('POST', '/api/auth/logout');
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('bad_csrf');
  });
});

describe('rôles vérifiés côté serveur', () => {
  it('lecteur et modérateur voient les serveurs mais pas les routes admin', async () => {
    for (const name of ['pote', 'teo']) {
      const c = new Client();
      expect((await c.login(name)).json().stage).toBe('done');
      expect((await c.req('GET', '/api/servers')).statusCode).toBe(200);
      const res = await c.req('GET', '/api/test/admin-only');
      expect(res.statusCode).toBe(403);
      expect(res.json().error).toBe('forbidden');
    }
  });

  it('l’admin (2FA faite) accède aux routes admin', async () => {
    const c = new Client();
    await enrollAdmin(c);
    expect((await c.req('GET', '/api/test/admin-only')).statusCode).toBe(200);
  });

  it('déconnexion : la session est détruite', async () => {
    const c = new Client();
    await c.login('pote');
    const cookie = c.cookie;
    expect((await c.req('POST', '/api/auth/logout')).statusCode).toBe(200);
    const again = new Client();
    again.cookie = cookie;
    expect((await again.req('GET', '/api/auth/me')).statusCode).toBe(401);
  });
});

describe('interface (pages de l’application)', () => {
  it('un lien direct avec un paramètre contenant un point renvoie la page, pas une 404', async () => {
    const { mkdtemp, writeFile, mkdir } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dist = await mkdtemp(join(tmpdir(), 'mcd-web-'));
    await mkdir(join(dist, 'assets'));
    await writeFile(join(dist, 'index.html'), '<!doctype html><title>app</title>');
    const db2 = openDb(':memory:');
    const a = await buildApp({ config: loadConfig({ NODE_ENV: 'test', PUBLIC_ORIGIN: ORIGIN, WEB_DIST: dist }), db: db2, docker: fakeDocker });
    expect((await a.inject({ url: '/fichiers?fichier=ops.json' })).statusCode).toBe(200);
    expect((await a.inject({ url: '/parametres' })).body).toContain('<title>app</title>');
    expect((await a.inject({ url: '/assets/absent.js' })).statusCode).toBe(404);
    await a.close();
  });
});
