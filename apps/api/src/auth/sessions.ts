import { createHash, randomBytes } from 'node:crypto';
import type { AuthStage } from '@mcd/shared';
import type { Db } from '../db.js';

export interface SessionRow {
  token_hash: string;
  user_id: number;
  stage: AuthStage;
  csrf_token: string;
  pending_totp: string | null;
  ip: string | null;
  user_agent: string | null;
  created_at: number;
  last_seen_at: number;
  expires_at: number;
  remember: number;
}

const PENDING_TTL = 10 * 60_000; // 10 min pour finir la 2FA
const IDLE_TTL = 24 * 3600_000; // déconnexion après 24 h d'inactivité
const ABSOLUTE_TTL = 7 * 24 * 3600_000; // et au plus tard 7 jours après la connexion
/** « Se souvenir de moi » : 30 jours, inactivité comprise. */
export const REMEMBER_TTL = 30 * 24 * 3600_000;

const idleTtl = (remember: boolean) => (remember ? REMEMBER_TTL : IDLE_TTL);
const absoluteTtl = (remember: boolean) => (remember ? REMEMBER_TTL : ABSOLUTE_TTL);

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');

export function createSession(
  db: Db,
  userId: number,
  stage: AuthStage,
  meta: { ip?: string; userAgent?: string; remember?: boolean },
) {
  const token = newToken();
  const csrfToken = newToken();
  const now = Date.now();
  const remember = Boolean(meta.remember);
  const expires = stage === 'done' ? now + idleTtl(remember) : now + PENDING_TTL;
  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, stage, csrf_token, ip, user_agent, created_at, last_seen_at, expires_at, remember)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(hashToken(token), userId, stage, csrfToken, meta.ip ?? null, meta.userAgent?.slice(0, 300) ?? null, now, now, expires, remember ? 1 : 0);
  return { token, csrfToken, remember };
}

export function getSession(db: Db, token: string): SessionRow | undefined {
  const row = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(hashToken(token)) as SessionRow | undefined;
  if (!row) return undefined;
  const now = Date.now();
  if (row.expires_at <= now || (row.stage === 'done' && row.created_at + absoluteTtl(Boolean(row.remember)) <= now)) {
    destroySession(db, row.token_hash);
    return undefined;
  }
  return row;
}

/** Prolonge une session active (au plus une fois par minute pour limiter les écritures). */
export function touchSession(db: Db, row: SessionRow) {
  const now = Date.now();
  if (row.stage !== 'done' || now - row.last_seen_at < 60_000) return;
  const remember = Boolean(row.remember);
  const expires = Math.min(now + idleTtl(remember), row.created_at + absoluteTtl(remember));
  db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?').run(now, expires, row.token_hash);
}

/**
 * Passage à l'étape suivante : on émet un NOUVEAU jeton (et un nouveau jeton CSRF)
 * et on supprime l'ancien, pour qu'un jeton volé avant la 2FA ne serve à rien.
 */
export function elevateSession(db: Db, old: SessionRow, stage: AuthStage) {
  destroySession(db, old.token_hash);
  return createSession(db, old.user_id, stage, { ip: old.ip ?? undefined, userAgent: old.user_agent ?? undefined, remember: Boolean(old.remember) });
}

export function setPendingTotp(db: Db, tokenHash: string, secret: string) {
  db.prepare('UPDATE sessions SET pending_totp = ? WHERE token_hash = ?').run(secret, tokenHash);
}

export function destroySession(db: Db, tokenHash: string) {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}

export function purgeExpiredSessions(db: Db) {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
}
