import type { Db } from '../db.js';

export type AuditCategory = 'auth' | 'server' | 'console' | 'files' | 'settings' | 'players' | 'backups' | 'users';

export interface AuditEntry {
  category: AuditCategory;
  action: string;
  userId?: number | null;
  username?: string | null;
  ip?: string | null;
  serverId?: string | null;
  /** Ne JAMAIS y mettre de secret (mot de passe, code 2FA, jeton…). */
  details?: Record<string, unknown>;
}

export function audit(db: Db, e: AuditEntry) {
  db.prepare(
    'INSERT INTO audit_log (at, user_id, username, ip, category, action, server_id, details) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    Date.now(),
    e.userId ?? null,
    e.username ?? null,
    e.ip ?? null,
    e.category,
    e.action,
    e.serverId ?? null,
    e.details ? JSON.stringify(e.details) : null,
  );
}
