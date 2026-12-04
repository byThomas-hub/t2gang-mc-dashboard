import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type Db = DatabaseSync;

/**
 * Migrations versionnées : on n'en modifie jamais une déjà publiée,
 * on en ajoute une nouvelle à la fin.
 */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE users (
    id              INTEGER PRIMARY KEY,
    username        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash   TEXT NOT NULL,
    role            TEXT NOT NULL CHECK (role IN ('viewer','moderator','admin')),
    totp_secret     TEXT,
    totp_enabled    INTEGER NOT NULL DEFAULT 0,
    totp_last_step  INTEGER NOT NULL DEFAULT 0,
    failed_logins   INTEGER NOT NULL DEFAULT 0,
    locked_until    INTEGER NOT NULL DEFAULT 0,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL
  );

  CREATE TABLE sessions (
    token_hash      TEXT PRIMARY KEY,
    user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    stage           TEXT NOT NULL CHECK (stage IN ('totp-setup','totp-verify','done')),
    csrf_token      TEXT NOT NULL,
    pending_totp    TEXT,
    ip              TEXT,
    user_agent      TEXT,
    created_at      INTEGER NOT NULL,
    last_seen_at    INTEGER NOT NULL,
    expires_at      INTEGER NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);

  CREATE TABLE audit_log (
    id          INTEGER PRIMARY KEY,
    at          INTEGER NOT NULL,
    user_id     INTEGER,
    username    TEXT,
    ip          TEXT,
    category    TEXT NOT NULL,
    action      TEXT NOT NULL,
    server_id   TEXT,
    details     TEXT
  );
  CREATE INDEX audit_at ON audit_log(at);
  `,
  `
  -- Réglages propres au dashboard pour chaque serveur (adresse affichée, messages…)
  CREATE TABLE server_meta (
    server_id        TEXT PRIMARY KEY,
    public_host      TEXT,
    custom_address   TEXT,
    restart_message  TEXT,
    stop_message     TEXT,
    countdown_mode   TEXT CHECK (countdown_mode IN ('tellraw','say')),
    updated_at       INTEGER NOT NULL
  );
  `,
  `
  -- « Se souvenir de moi » : session longue (30 jours) et cookie persistant
  ALTER TABLE sessions ADD COLUMN remember INTEGER NOT NULL DEFAULT 0;
  `,
  `
  -- Clés d'accès (passkeys / WebAuthn) : Windows Hello, Touch ID, Face ID, clé USB…
  CREATE TABLE webauthn_credentials (
    id            TEXT PRIMARY KEY,           -- identifiant de la clé (base64url)
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    public_key    BLOB NOT NULL,
    counter       INTEGER NOT NULL DEFAULT 0,
    transports    TEXT,
    name          TEXT NOT NULL,
    device_type   TEXT,
    backed_up     INTEGER NOT NULL DEFAULT 0,
    created_at    INTEGER NOT NULL,
    last_used_at  INTEGER
  );
  CREATE INDEX webauthn_user ON webauthn_credentials(user_id);

  -- Défis à usage unique (5 minutes) pour l'enregistrement et la connexion
  CREATE TABLE webauthn_challenges (
    id          TEXT PRIMARY KEY,
    challenge   TEXT NOT NULL,
    user_id     INTEGER,
    purpose     TEXT NOT NULL CHECK (purpose IN ('register','login')),
    expires_at  INTEGER NOT NULL
  );
  `,
  `
  -- Sauvegardes : métadonnées (nom, auteur…) des snapshots restic
  CREATE TABLE backups (
    snapshot_id  TEXT PRIMARY KEY,
    server_id    TEXT NOT NULL,
    kind         TEXT NOT NULL,
    name         TEXT,
    created_by   TEXT,
    created_at   INTEGER NOT NULL
  );
  CREATE INDEX backups_server ON backups(server_id);

  CREATE TABLE backup_settings (
    server_id       TEXT PRIMARY KEY,
    auto_enabled    INTEGER NOT NULL DEFAULT 1,
    interval_hours  INTEGER NOT NULL DEFAULT 1,
    retention_days  INTEGER NOT NULL DEFAULT 30,
    manual_quota    INTEGER NOT NULL DEFAULT 20
  );

  -- Tâches planifiées (cron)
  CREATE TABLE schedules (
    id              INTEGER PRIMARY KEY,
    server_id       TEXT NOT NULL,
    name            TEXT NOT NULL,
    cron            TEXT NOT NULL,
    action          TEXT NOT NULL,
    payload         TEXT NOT NULL DEFAULT '',
    only_if_online  INTEGER NOT NULL DEFAULT 1,
    enabled         INTEGER NOT NULL DEFAULT 1,
    last_run_at     INTEGER,
    last_status     TEXT,
    last_message    TEXT,
    created_at      INTEGER NOT NULL
  );

  -- Calendrier de fonctionnement (plage d'arrêt quotidienne)
  CREATE TABLE power_windows (
    server_id      TEXT PRIMARY KEY,
    enabled        INTEGER NOT NULL DEFAULT 0,
    stop_at        TEXT NOT NULL DEFAULT '03:00',
    start_at       TEXT NOT NULL DEFAULT '10:00',
    days           TEXT NOT NULL DEFAULT '0,1,2,3,4,5,6',
    only_if_empty  INTEGER NOT NULL DEFAULT 1
  );

  -- Petites valeurs d'état (dernière copie externe, dernière vérification…)
  CREATE TABLE kv (
    key    TEXT PRIMARY KEY,
    value  TEXT NOT NULL
  );
  `,
  // 8 : marketplace (contenu suivi + historique pour pouvoir annuler)
  `
  CREATE TABLE content_items (
    server_id     TEXT NOT NULL,
    kind          TEXT NOT NULL,
    file_name     TEXT NOT NULL,
    platform      TEXT NOT NULL,
    project_id    TEXT NOT NULL,
    version_id    TEXT NOT NULL,
    title         TEXT NOT NULL,
    slug          TEXT NOT NULL,
    icon          TEXT,
    version_name  TEXT NOT NULL,
    url           TEXT NOT NULL,
    sha1          TEXT,
    installed_at  TEXT NOT NULL,
    PRIMARY KEY (server_id, kind, file_name)
  );
  CREATE TABLE content_history (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    server_id   TEXT NOT NULL,
    at          TEXT NOT NULL,
    by          TEXT NOT NULL,
    action      TEXT NOT NULL,
    kind        TEXT NOT NULL,
    summary     TEXT NOT NULL,
    added       TEXT NOT NULL,
    removed     TEXT NOT NULL,
    tracking    TEXT NOT NULL,
    backup      TEXT,
    rolled_back INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX content_history_server ON content_history (server_id, id);
  `,
  // 9 : monitoring (un relevé toutes les 30 s ; « _host » = la machine)
  `
  CREATE TABLE metrics (
    server_id  TEXT NOT NULL,
    t          INTEGER NOT NULL,
    cpu        REAL,
    mem        INTEGER,
    mem_limit  INTEGER,
    players    INTEGER,
    tps        REAL,
    mspt       REAL
  );
  CREATE INDEX metrics_server_t ON metrics (server_id, t);
  CREATE TABLE server_events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    server_id  TEXT NOT NULL,
    t          INTEGER NOT NULL,
    kind       TEXT NOT NULL,
    detail     TEXT
  );
  CREATE INDEX server_events_server_t ON server_events (server_id, t);
  `,
  // 10 : diagnostics de plantage
  `
  CREATE TABLE crash_reports (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    server_id   TEXT NOT NULL,
    t           INTEGER NOT NULL,
    event_id    INTEGER,
    cause       TEXT NOT NULL,
    title       TEXT NOT NULL,
    explanation TEXT NOT NULL,
    fix         TEXT NOT NULL,
    evidence    TEXT,
    caused_by   TEXT,
    source      TEXT NOT NULL
  );
  CREATE INDEX crash_reports_server_t ON crash_reports (server_id, t);
  `,
];

export function openDb(dataDir: string, filename = 'dashboard.db'): Db {
  let path = ':memory:';
  if (dataDir !== ':memory:') {
    mkdirSync(dataDir, { recursive: true });
    path = join(dataDir, filename);
  }
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

function migrate(db: Db) {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  for (let v = row.user_version; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}
