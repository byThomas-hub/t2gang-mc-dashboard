import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import { audit } from '../lib/audit.js';
import { PasskeyError, PasskeyService } from '../auth/passkeys.js';
import { hashPassword, validatePasswordStrength, verifyPassword } from '../auth/password.js';
import { createSession, REMEMBER_TTL } from '../auth/sessions.js';
import { findUserById } from '../auth/users.js';
import { sessionCookieName } from '../auth/guard.js';

const RATE_LIMIT = { max: 10, timeWindow: '1 minute' };
const NAME = z.string().trim().min(1).max(60);
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f]/;

export function registerPasskeyRoutes(app: FastifyInstance, db: Db, config: Config) {
  const passkeys = new PasskeyService(db, config.publicOrigin);
  const cookieName = sessionCookieName(config.cookieSecure);
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof PasskeyError) return reply.code(400).send({ error: 'passkey', message: err.message });
    throw err;
  };

  // ── Gestion de ses propres clés (session complète) ───────────────────
  app.get('/api/auth/passkeys', { config: { access: { kind: 'authenticated' } } }, async (req) => ({ passkeys: passkeys.list(req.user!.id) }));

  app.post('/api/auth/passkeys/register/options', { config: { access: { kind: 'authenticated' }, rateLimit: RATE_LIMIT } }, async (req) =>
    passkeys.registrationOptions(req.user!),
  );

  app.post('/api/auth/passkeys/register/verify', { config: { access: { kind: 'authenticated' }, rateLimit: RATE_LIMIT } }, async (req, reply) => {
    const b = z.object({ challengeId: z.string().max(64), name: NAME, response: z.record(z.string(), z.unknown()) }).safeParse(req.body);
    if (!b.success || CONTROL.test(b.data.name)) return reply.code(400).send({ error: 'bad_request', message: 'Requête invalide.' });
    try {
      const res = await passkeys.register(req.user!, b.data.challengeId, b.data.response as unknown as RegistrationResponseJSON, b.data.name);
      audit(db, { category: 'auth', action: 'passkey_added', userId: req.user!.id, username: req.user!.username, ip: req.ip, details: { name: b.data.name } });
      return res;
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.patch('/api/auth/passkeys/:pid', { config: { access: { kind: 'authenticated' } } }, async (req, reply) => {
    const b = z.object({ name: NAME }).safeParse(req.body);
    if (!b.success || CONTROL.test(b.data.name)) return reply.code(400).send({ error: 'bad_request', message: 'Nom invalide.' });
    if (!passkeys.rename(req.user!.id, (req.params as { pid: string }).pid, b.data.name)) return reply.code(404).send({ error: 'not_found', message: 'Clé introuvable.' });
    return { ok: true };
  });

  app.delete('/api/auth/passkeys/:pid', { config: { access: { kind: 'authenticated' } } }, async (req, reply) => {
    if (!passkeys.remove(req.user!.id, (req.params as { pid: string }).pid)) return reply.code(404).send({ error: 'not_found', message: 'Clé introuvable.' });
    audit(db, { category: 'auth', action: 'passkey_removed', userId: req.user!.id, username: req.user!.username, ip: req.ip });
    return { ok: true };
  });

  // ── Connexion par clé d'accès (sans mot de passe) ────────────────────
  app.post('/api/auth/passkeys/login/options', { config: { access: { kind: 'public' }, rateLimit: RATE_LIMIT } }, async () => passkeys.loginOptions());

  app.post('/api/auth/passkeys/login/verify', { config: { access: { kind: 'public' }, rateLimit: RATE_LIMIT } }, async (req, reply) => {
    const b = z.object({ challengeId: z.string().max(64), remember: z.boolean().optional(), response: z.record(z.string(), z.unknown()) }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'bad_request', message: 'Requête invalide.' });
    try {
      const { userId, credentialName } = await passkeys.login(b.data.challengeId, b.data.response as unknown as AuthenticationResponseJSON);
      const user = findUserById(db, userId);
      if (!user) return reply.code(401).send({ error: 'unauthenticated', message: 'Compte introuvable.' });
      if (req.session) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.session.token_hash);
      const remember = Boolean(b.data.remember);
      // Clé vérifiée par biométrie ou code de l'appareil = double authentification : session complète.
      const { token, csrfToken } = createSession(db, user.id, 'done', { ip: req.ip, userAgent: req.headers['user-agent'], remember });
      reply.setCookie(cookieName, token, {
        path: '/',
        httpOnly: true,
        secure: config.cookieSecure,
        sameSite: 'strict',
        ...(remember ? { maxAge: REMEMBER_TTL / 1000 } : {}),
      });
      audit(db, { category: 'auth', action: 'login', userId: user.id, username: user.username, ip: req.ip, details: { method: 'passkey', key: credentialName } });
      return { stage: 'done', csrfToken };
    } catch (err) {
      audit(db, { category: 'auth', action: 'login_failed', ip: req.ip, details: { method: 'passkey', reason: (err as Error).message } });
      return fail(reply, err);
    }
  });

  // ── Changer son mot de passe (en connaissant l'ancien) ───────────────
  app.post('/api/auth/password', { config: { access: { kind: 'authenticated' }, rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = z.object({ current: z.string().min(1).max(256), next: z.string().min(1).max(256) }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'bad_request', message: 'Requête invalide.' });
    const user = req.user!;
    if (!(await verifyPassword(user.password_hash, b.data.current))) {
      return reply.code(400).send({ error: 'bad_password', message: 'Mot de passe actuel incorrect.' });
    }
    const weak = validatePasswordStrength(b.data.next);
    if (weak) return reply.code(400).send({ error: 'weak_password', message: weak });
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(await hashPassword(b.data.next), Date.now(), user.id);
    // Déconnecte tous les autres appareils, garde celui-ci
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(user.id, req.session!.token_hash);
    audit(db, { category: 'users', action: 'password_reset', userId: user.id, username: user.username, ip: req.ip, details: { via: 'dashboard' } });
    return { ok: true };
  });
}
