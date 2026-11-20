import type { Role } from '@mcd/shared';
import type { Db } from '../db.js';
import { hashPassword, validatePasswordStrength } from './password.js';

export interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  role: Role;
  totp_secret: string | null;
  totp_enabled: number;
  totp_last_step: number;
  failed_logins: number;
  locked_until: number;
  created_at: number;
  updated_at: number;
}

export const USERNAME_RE = /^[a-zA-Z0-9_.-]{3,32}$/;

export function findUserByName(db: Db, username: string): UserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE username = ?').get(username) as UserRow | undefined;
}

export function findUserById(db: Db, id: number): UserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
}

export function listUsers(db: Db): Pick<UserRow, 'id' | 'username' | 'role' | 'totp_enabled' | 'created_at'>[] {
  return db.prepare('SELECT id, username, role, totp_enabled, created_at FROM users ORDER BY id').all() as never;
}

export async function createUser(db: Db, username: string, password: string, role: Role): Promise<number> {
  if (!USERNAME_RE.test(username)) {
    throw new Error("Nom d'utilisateur invalide (3 à 32 caractères : lettres, chiffres, _ . -).");
  }
  const weak = validatePasswordStrength(password);
  if (weak) throw new Error(weak);
  if (findUserByName(db, username)) throw new Error('Cet utilisateur existe déjà.');
  const now = Date.now();
  const result = db
    .prepare('INSERT INTO users (username, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(username, await hashPassword(password), role, now, now);
  return Number(result.lastInsertRowid);
}

export async function setPassword(db: Db, userId: number, password: string) {
  const weak = validatePasswordStrength(password);
  if (weak) throw new Error(weak);
  db.prepare('UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = 0, updated_at = ? WHERE id = ?').run(
    await hashPassword(password),
    Date.now(),
    userId,
  );
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

/** Désactive la 2FA (téléphone perdu) : l'utilisateur devra la reconfigurer à la prochaine connexion. */
export function resetTotp(db: Db, userId: number) {
  db.prepare('UPDATE users SET totp_secret = NULL, totp_enabled = 0, totp_last_step = 0, updated_at = ? WHERE id = ?').run(
    Date.now(),
    userId,
  );
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

// ── Verrouillage après échecs répétés ────────────────────────────────
const MAX_FAILURES = 8;
const LOCK_MS = 15 * 60_000;

export function isLocked(user: UserRow, now = Date.now()): boolean {
  return user.locked_until > now;
}

export function recordFailure(db: Db, user: UserRow, now = Date.now()) {
  const failures = user.failed_logins + 1;
  const lockedUntil = failures >= MAX_FAILURES ? now + LOCK_MS : user.locked_until;
  db.prepare('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?').run(
    failures >= MAX_FAILURES ? 0 : failures,
    lockedUntil,
    user.id,
  );
}

export function clearFailures(db: Db, userId: number) {
  db.prepare('UPDATE users SET failed_logins = 0, locked_until = 0 WHERE id = ?').run(userId);
}
