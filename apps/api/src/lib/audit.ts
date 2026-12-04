import type { Db } from '../db.js';

export type AuditCategory = 'auth' | 'server' | 'console' | 'files' | 'settings' | 'players' | 'logs' | 'backups' | 'schedules' | 'users' | 'marketplace';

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

/** Abonnés aux événements du journal (notifications Discord, monitoring). */
export type AuditListener = (e: AuditEntry & { at: number }) => void;
const listeners = new Set<AuditListener>();
export function onAudit(fn: AuditListener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function audit(db: Db, e: AuditEntry) {
  const at = Date.now();
  for (const fn of listeners) {
    try {
      fn({ ...e, at });
    } catch {
      // un abonné en erreur ne doit jamais empêcher la journalisation
    }
  }
  db.prepare(
    'INSERT INTO audit_log (at, user_id, username, ip, category, action, server_id, details) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    at,
    e.userId ?? null,
    e.username ?? null,
    e.ip ?? null,
    e.category,
    e.action,
    e.serverId ?? null,
    e.details ? JSON.stringify(e.details) : null,
  );
}

export interface AuditQuery {
  category?: string;
  serverId?: string;
  q?: string;
  before?: number;
  limit?: number;
}

/** Lecture paginée de l'historique (du plus récent au plus ancien). */
export function queryAudit(db: Db, q: AuditQuery) {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (q.category) {
    where.push('category = ?');
    params.push(q.category);
  }
  if (q.serverId) {
    where.push('(server_id = ? OR server_id IS NULL)');
    params.push(q.serverId);
  }
  if (q.before) {
    where.push('id < ?');
    params.push(q.before);
  }
  if (q.q) {
    where.push("(username LIKE ? ESCAPE '\\' OR action LIKE ? ESCAPE '\\' OR details LIKE ? ESCAPE '\\' OR ip LIKE ? ESCAPE '\\')");
    const like = `%${q.q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    params.push(like, like, like, like);
  }
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 200);
  const rows = db
    .prepare(`SELECT * FROM audit_log ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`)
    .all(...params, limit + 1) as {
    id: number;
    at: number;
    username: string | null;
    ip: string | null;
    category: string;
    action: string;
    server_id: string | null;
    details: string | null;
  }[];
  const page = rows.slice(0, limit);
  return {
    entries: page.map((r) => ({
      id: r.id,
      at: new Date(r.at).toISOString(),
      username: r.username,
      ip: r.ip,
      category: r.category,
      action: r.action,
      serverId: r.server_id,
      details: r.details ? (JSON.parse(r.details) as Record<string, unknown>) : null,
    })),
    nextBefore: rows.length > limit ? (page[page.length - 1]?.id ?? null) : null,
  };
}
