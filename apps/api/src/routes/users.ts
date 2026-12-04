import { randomInt } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ROLES, type UserAdminView } from '@mcd/shared';
import type { Db } from '../db.js';
import { createUser, findUserById, resetTotp, setPassword, USERNAME_RE, type UserRow } from '../auth/users.js';
import { audit } from '../lib/audit.js';

const access = { kind: 'permission', permission: 'users.manage' } as const;
const sensitive = { access, rateLimit: { max: 20, timeWindow: '1 minute' } };

class UsersError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

/** Mot de passe provisoire lisible (sans 0/O, 1/l) : 4 groupes de 4, ~80 bits. */
export function temporaryPassword(): string {
  const alphabet = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join('')).join('-');
}

async function handle<T>(reply: FastifyReply, fn: () => Promise<T> | T) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof UsersError) return reply.code(err.status).send({ error: 'users', message: err.message });
    if (err instanceof z.ZodError) return reply.code(400).send({ error: 'bad_request', message: 'Requête invalide.' });
    if (err instanceof Error && /utilisateur|mot de passe|caractères/i.test(err.message)) return reply.code(400).send({ error: 'users', message: err.message });
    throw err;
  }
}

export function registerUserRoutes(app: FastifyInstance, db: Db) {
  const actor = (req: FastifyRequest) => req.user!;
  const target = (req: FastifyRequest): UserRow => {
    const id = Number((req.params as { id: string }).id);
    const u = Number.isInteger(id) ? findUserById(db, id) : undefined;
    if (!u) throw new UsersError('Compte introuvable.', 404);
    return u;
  };
  const admins = () => (db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get() as { n: number }).n;
  const log = (req: FastifyRequest, action: string, u: Pick<UserRow, 'id' | 'username'>, details?: Record<string, unknown>) =>
    audit(db, { category: 'users', action, userId: actor(req).id, username: actor(req).username, ip: req.ip, details: { target: u.username, targetId: u.id, ...details } });

  app.get('/api/users', { config: { access } }, (req) => {
    const rows = db
      .prepare(
        `SELECT u.id, u.username, u.role, u.totp_enabled, u.created_at, u.locked_until,
           (SELECT COUNT(*) FROM webauthn_credentials w WHERE w.user_id = u.id) AS passkeys,
           (SELECT MAX(last_seen_at) FROM sessions s WHERE s.user_id = u.id AND s.stage = 'done') AS last_seen,
           (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.stage = 'done' AND s.expires_at > ?) AS sessions
         FROM users u ORDER BY u.id`,
      )
      .all(Date.now()) as { id: number; username: string; role: UserAdminView['role']; totp_enabled: number; created_at: number; locked_until: number; passkeys: number; last_seen: number | null; sessions: number }[];
    const users: UserAdminView[] = rows.map((r) => ({
      id: r.id,
      username: r.username,
      role: r.role,
      totpEnabled: Boolean(r.totp_enabled),
      passkeys: r.passkeys,
      createdAt: r.created_at,
      lastSeenAt: r.last_seen,
      sessions: r.sessions,
      locked: r.locked_until > Date.now(),
      isMe: r.id === req.user!.id,
    }));
    return { users };
  });

  // Création : mot de passe provisoire généré, montré UNE seule fois
  app.post('/api/users', { config: sensitive }, (req, reply) =>
    handle(reply, async () => {
      const b = z.object({ username: z.string().regex(USERNAME_RE), role: z.enum(ROLES) }).parse(req.body);
      const password = temporaryPassword();
      const id = await createUser(db, b.username, password, b.role);
      log(req, 'user_created', { id, username: b.username }, { role: b.role });
      return { id, username: b.username, temporaryPassword: password };
    }),
  );

  app.patch('/api/users/:id', { config: sensitive }, (req, reply) =>
    handle(reply, () => {
      const u = target(req);
      const b = z.object({ role: z.enum(ROLES) }).parse(req.body);
      if (u.id === actor(req).id) throw new UsersError('Tu ne peux pas changer ton propre rôle (demande à un autre admin).', 409);
      if (u.role === 'admin' && b.role !== 'admin' && admins() <= 1) throw new UsersError('Il faut garder au moins un administrateur.', 409);
      if (u.role === b.role) return { ok: true };
      db.prepare('UPDATE users SET role = ?, updated_at = ? WHERE id = ?').run(b.role, Date.now(), u.id);
      // Reconnexion obligatoire : un nouvel admin devra configurer sa 2FA
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
      log(req, 'user_role_changed', u, { before: u.role, after: b.role });
      return { ok: true };
    }),
  );

  app.post('/api/users/:id/password', { config: sensitive }, (req, reply) =>
    handle(reply, async () => {
      const u = target(req);
      if (u.id === actor(req).id) throw new UsersError('Pour ton propre mot de passe, passe par la page Mon compte.', 409);
      const password = temporaryPassword();
      await setPassword(db, u.id, password); // ferme aussi ses sessions
      log(req, 'password_reset', u, { via: 'admin' });
      return { temporaryPassword: password };
    }),
  );

  app.post('/api/users/:id/reset-2fa', { config: sensitive }, (req, reply) =>
    handle(reply, () => {
      const u = target(req);
      if (u.id === actor(req).id) throw new UsersError('Tu ne peux pas réinitialiser ta propre 2FA ici.', 409);
      resetTotp(db, u.id);
      const removed = db.prepare('DELETE FROM webauthn_credentials WHERE user_id = ?').run(u.id).changes;
      log(req, 'totp_reset', u, { via: 'admin', passkeysRemoved: removed });
      return { ok: true };
    }),
  );

  app.post('/api/users/:id/logout', { config: sensitive }, (req, reply) =>
    handle(reply, () => {
      const u = target(req);
      if (u.id === actor(req).id) throw new UsersError('Utilise « Se déconnecter » pour toi-même.', 409);
      const n = db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id).changes;
      db.prepare('UPDATE users SET failed_logins = 0, locked_until = 0 WHERE id = ?').run(u.id);
      log(req, 'user_logged_out', u, { sessions: n });
      return { ok: true, sessions: n };
    }),
  );

  app.delete('/api/users/:id', { config: sensitive }, (req, reply) =>
    handle(reply, () => {
      const u = target(req);
      if (u.id === actor(req).id) throw new UsersError('Tu ne peux pas supprimer ton propre compte.', 409);
      if (u.role === 'admin' && admins() <= 1) throw new UsersError('Il faut garder au moins un administrateur.', 409);
      db.prepare('DELETE FROM users WHERE id = ?').run(u.id); // sessions et clés d'accès suivent (ON DELETE CASCADE)
      db.prepare('DELETE FROM webauthn_credentials WHERE user_id = ?').run(u.id);
      log(req, 'user_deleted', u, { role: u.role });
      return { ok: true };
    }),
  );
}
