import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { ROLE_PERMISSIONS, type AuthStage, type LoginResponse, type MeResponse } from '@mcd/shared';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import { audit } from '../lib/audit.js';
import { getDummyHash, verifyPassword } from '../auth/password.js';
import { createSession, destroySession, elevateSession, REMEMBER_TTL, setPendingTotp } from '../auth/sessions.js';
import { buildEnrollment, generateTotpSecret, verifyTotp } from '../auth/totp.js';
import { clearFailures, findUserByName, isLocked, recordFailure, type UserRow } from '../auth/users.js';
import { sessionCookieName } from '../auth/guard.js';

const LoginBody = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(256),
  remember: z.boolean().optional(),
});
const CodeBody = z.object({ code: z.string().trim().min(6).max(10) });

const RATE_LIMIT = { max: 5, timeWindow: '1 minute' };

/** Les admins DOIVENT avoir la 2FA ; pour les autres rôles elle est facultative. */
function stageAfterPassword(user: UserRow): AuthStage {
  if (user.totp_enabled) return 'totp-verify';
  if (user.role === 'admin') return 'totp-setup';
  return 'done';
}

export function registerAuthRoutes(app: FastifyInstance, db: Db, config: Config) {
  const cookieName = sessionCookieName(config.cookieSecure);

  // Sans « se souvenir de moi » : cookie de session, effacé à la fermeture du navigateur.
  const setCookie = (reply: FastifyReply, token: string, remember: boolean) =>
    reply.setCookie(cookieName, token, {
      path: '/',
      httpOnly: true,
      secure: config.cookieSecure,
      sameSite: 'strict',
      ...(remember ? { maxAge: REMEMBER_TTL / 1000 } : {}),
    });

  app.post(
    '/api/auth/login',
    { config: { access: { kind: 'public' }, rateLimit: RATE_LIMIT } },
    async (req, reply) => {
      const body = LoginBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'bad_request', message: 'Identifiants manquants.' });
      const { username, password, remember = false } = body.data;
      const user = findUserByName(db, username);
      const fail = () =>
        reply.code(401).send({ error: 'bad_credentials', message: 'Identifiant ou mot de passe incorrect.' });

      if (!user) {
        await verifyPassword(await getDummyHash(), password); // même durée qu'un vrai essai
        audit(db, { category: 'auth', action: 'login_failed', username, ip: req.ip, details: { reason: 'unknown_user' } });
        return fail();
      }
      if (isLocked(user)) {
        audit(db, { category: 'auth', action: 'login_locked', userId: user.id, username: user.username, ip: req.ip });
        return reply
          .code(429)
          .send({ error: 'locked', message: 'Trop de tentatives : compte bloqué 15 minutes.' });
      }
      if (!(await verifyPassword(user.password_hash, password))) {
        recordFailure(db, user);
        audit(db, { category: 'auth', action: 'login_failed', userId: user.id, username: user.username, ip: req.ip });
        return fail();
      }

      if (req.session) destroySession(db, req.session.token_hash);
      const stage = stageAfterPassword(user);
      if (stage === 'done') clearFailures(db, user.id);
      const { token, csrfToken } = createSession(db, user.id, stage, { ip: req.ip, userAgent: req.headers['user-agent'], remember });
      setCookie(reply, token, remember);
      if (stage === 'done') audit(db, { category: 'auth', action: 'login', userId: user.id, username: user.username, ip: req.ip });
      return { stage, csrfToken } satisfies LoginResponse;
    },
  );

  app.get('/api/auth/me', { config: { access: { kind: 'pending', stages: ['totp-setup', 'totp-verify', 'done'] } } }, async (req) => {
    const user = req.user!;
    const session = req.session!;
    return {
      stage: session.stage,
      csrfToken: session.csrf_token,
      user: {
        id: user.id,
        username: user.username,
        role: user.role,
        totpEnabled: Boolean(user.totp_enabled),
        permissions: [...ROLE_PERMISSIONS[user.role]],
      },
    } satisfies MeResponse;
  });

  // ── Configuration de la 2FA (premier passage d'un admin) ──────────────
  app.post('/api/auth/totp/setup', { config: { access: { kind: 'pending', stages: ['totp-setup'] }, rateLimit: RATE_LIMIT } }, async (req) => {
    const secret = generateTotpSecret();
    setPendingTotp(db, req.session!.token_hash, secret);
    return buildEnrollment(secret, req.user!.username);
  });

  app.post(
    '/api/auth/totp/confirm',
    { config: { access: { kind: 'pending', stages: ['totp-setup'] }, rateLimit: RATE_LIMIT } },
    async (req, reply) => {
      const body = CodeBody.safeParse(req.body);
      const session = req.session!;
      const user = req.user!;
      if (!body.success || !session.pending_totp) {
        return reply.code(400).send({ error: 'bad_request', message: "Génère d'abord le QR code, puis saisis le code à 6 chiffres." });
      }
      const step = verifyTotp(session.pending_totp, body.data.code, 0);
      if (step === null) return reply.code(401).send({ error: 'bad_code', message: 'Code incorrect. Vérifie l’heure de ton téléphone.' });

      db.prepare('UPDATE users SET totp_secret = ?, totp_enabled = 1, totp_last_step = ?, updated_at = ? WHERE id = ?').run(
        session.pending_totp,
        step,
        Date.now(),
        user.id,
      );
      clearFailures(db, user.id);
      const { token, csrfToken, remember } = elevateSession(db, session, 'done');
      setCookie(reply, token, remember);
      audit(db, { category: 'auth', action: 'totp_enabled', userId: user.id, username: user.username, ip: req.ip });
      audit(db, { category: 'auth', action: 'login', userId: user.id, username: user.username, ip: req.ip });
      return { stage: 'done', csrfToken } satisfies LoginResponse;
    },
  );

  // ── Vérification 2FA à chaque connexion ───────────────────────────────
  app.post(
    '/api/auth/totp/verify',
    { config: { access: { kind: 'pending', stages: ['totp-verify'] }, rateLimit: RATE_LIMIT } },
    async (req, reply) => {
      const body = CodeBody.safeParse(req.body);
      const user = req.user!;
      if (!body.success || !user.totp_secret) return reply.code(400).send({ error: 'bad_request', message: 'Code manquant.' });
      if (isLocked(user)) {
        return reply.code(429).send({ error: 'locked', message: 'Trop de tentatives : compte bloqué 15 minutes.' });
      }
      const step = verifyTotp(user.totp_secret, body.data.code, user.totp_last_step);
      if (step === null) {
        recordFailure(db, user);
        audit(db, { category: 'auth', action: 'totp_failed', userId: user.id, username: user.username, ip: req.ip });
        return reply.code(401).send({ error: 'bad_code', message: 'Code incorrect ou déjà utilisé.' });
      }
      db.prepare('UPDATE users SET totp_last_step = ? WHERE id = ?').run(step, user.id);
      clearFailures(db, user.id);
      const { token, csrfToken, remember } = elevateSession(db, req.session!, 'done');
      setCookie(reply, token, remember);
      audit(db, { category: 'auth', action: 'login', userId: user.id, username: user.username, ip: req.ip });
      return { stage: 'done', csrfToken } satisfies LoginResponse;
    },
  );

  app.post('/api/auth/logout', { config: { access: { kind: 'pending', stages: ['totp-setup', 'totp-verify', 'done'] } } }, async (req, reply) => {
    destroySession(db, req.session!.token_hash);
    reply.clearCookie(cookieName, { path: '/', secure: config.cookieSecure, httpOnly: true, sameSite: 'strict' });
    return { ok: true };
  });
}
