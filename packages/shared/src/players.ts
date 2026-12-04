export interface PlayerBan {
  reason: string;
  source: string;
  created: string | null;
  expires: string | null; // null ou « forever »
}

export interface PlayerInfo {
  uuid: string | null;
  name: string;
  online: boolean;
  onlineSince: string | null; // ISO, d'après les logs
  op: number | null; // niveau d'opérateur
  whitelisted: boolean;
  ban: PlayerBan | null;
  playTimeSeconds: number | null;
  deaths: number | null;
  lastSeen: string | null; // dernière connexion connue
}

export interface PlayersResponse {
  running: boolean;
  whitelistEnabled: boolean;
  max: number | null;
  players: PlayerInfo[];
  bannedIps: { ip: string; reason: string; created: string | null; source: string }[];
}

export const PLAYER_ACTIONS = [
  'op',
  'deop',
  'whitelist-add',
  'whitelist-remove',
  'whitelist-on',
  'whitelist-off',
  'kick',
  'ban',
  'pardon',
  'pardon-ip',
  'msg',
] as const;
export type PlayerAction = (typeof PLAYER_ACTIONS)[number];

export interface PlayerActionRequest {
  action: PlayerAction;
  name?: string;
  ip?: string;
  reason?: string;
  message?: string;
}

/** Pseudo Minecraft Java valide. */
export const PLAYER_NAME_RE = /^[A-Za-z0-9_]{1,16}$/;

// ── Logs ──────────────────────────────────────────────────────────────
export interface LogFileInfo {
  name: string;
  kind: 'log' | 'crash';
  size: number;
  mtime: string;
}

export interface LogContent {
  name: string;
  kind: 'log' | 'crash';
  content: string;
  truncated: boolean;
  size: number;
}

// ── Historique d'activité ─────────────────────────────────────────────
export const AUDIT_CATEGORIES = ['auth', 'server', 'console', 'players', 'settings', 'files', 'logs', 'users', 'backups', 'schedules', 'marketplace'] as const;
export type AuditCategoryId = (typeof AUDIT_CATEGORIES)[number];

export const AUDIT_CATEGORY_LABELS: Record<AuditCategoryId, string> = {
  auth: 'Connexions',
  server: 'Serveur',
  console: 'Console',
  players: 'Joueurs',
  settings: 'Paramètres',
  files: 'Fichiers',
  logs: 'Logs',
  users: 'Comptes',
  backups: 'Sauvegardes',
  schedules: 'Tâches',
  marketplace: 'Marketplace',
};

export interface AuditEntryView {
  id: number;
  at: string;
  username: string | null;
  ip: string | null;
  category: string;
  action: string;
  serverId: string | null;
  details: Record<string, unknown> | null;
}

export interface AuditResponse {
  entries: AuditEntryView[];
  nextBefore: number | null;
}

/** Libellés lisibles des actions enregistrées. */
export const AUDIT_ACTION_LABELS: Record<string, string> = {
  login: 'Connexion',
  login_failed: 'Échec de connexion',
  login_locked: 'Compte bloqué (trop d’essais)',
  totp_enabled: '2FA activée',
  totp_failed: 'Code 2FA incorrect',
  start: 'Démarrage',
  stop: 'Arrêt',
  restart: 'Redémarrage',
  kill: 'Arrêt forcé',
  restart_scheduled: 'Redémarrage programmé',
  stop_scheduled: 'Arrêt programmé',
  restart_cancelled: 'Redémarrage annulé',
  stop_cancelled: 'Arrêt annulé',
  command: 'Commande console',
  server_meta_updated: 'Adresse ou messages modifiés',
  properties_updated: 'Paramètres modifiés',
  rcon_password_viewed: 'Mot de passe RCON affiché',
  icon_updated: 'Icône changée',
  icon_removed: 'Icône retirée',
  file_edited: 'Fichier modifié',
  file_created: 'Fichier créé',
  folder_created: 'Dossier créé',
  moved: 'Déplacé / renommé',
  deleted: 'Supprimé (corbeille)',
  uploaded: 'Fichiers envoyés',
  compressed: 'Archive créée',
  extracted: 'Archive décompressée',
  restored: 'Restauré depuis la corbeille',
  trash_item_purged: 'Supprimé définitivement',
  trash_emptied: 'Corbeille vidée',
  op: 'Op donné',
  deop: 'Op retiré',
  'whitelist-add': 'Ajouté à la liste blanche',
  'whitelist-remove': 'Retiré de la liste blanche',
  'whitelist-on': 'Liste blanche activée',
  'whitelist-off': 'Liste blanche désactivée',
  kick: 'Expulsé',
  ban: 'Banni',
  pardon: 'Débanni',
  'pardon-ip': 'IP débannie',
  msg: 'Message privé',
  log_shared: 'Log partagé sur mclo.gs',
  user_created: 'Compte créé',
  user_role_changed: 'Rôle changé',
  user_deleted: 'Compte supprimé',
  user_logged_out: 'Déconnecté de force',
  notifications_updated: 'Alertes Discord modifiées',
  password_reset: 'Mot de passe changé',
  totp_reset: '2FA réinitialisée',
  passkey_added: 'Clé d’accès ajoutée',
  passkey_removed: 'Clé d’accès supprimée',
  server_config_updated: 'Configuration du serveur changée',
  server_created: 'Serveur créé',
  server_deleted: 'Serveur supprimé',
  backup_created: 'Sauvegarde créée',
  backup_failed: 'Sauvegarde ratée',
  backup_deleted: 'Sauvegarde supprimée',
  backup_restored: 'Sauvegarde restaurée',
  backup_restore_failed: 'Restauration ratée',
  backup_downloaded: 'Sauvegarde téléchargée',
  backup_settings_updated: 'Réglages des sauvegardes modifiés',
  backup_copied: 'Copie externe faite',
  backup_copy_failed: 'Copie externe ratée',
  backup_checked: 'Vérification d’intégrité',
  schedule_created: 'Tâche créée',
  schedule_updated: 'Tâche modifiée',
  schedule_deleted: 'Tâche supprimée',
  schedule_ran: 'Tâche exécutée',
  schedule_failed: 'Tâche en échec',
  power_window_updated: 'Calendrier de fonctionnement modifié',
  content_installed: 'Contenu installé',
  content_updated: 'Contenu mis à jour',
  content_removed: 'Contenu retiré',
  content_toggled: 'Contenu activé/désactivé',
  content_rolled_back: 'Changement annulé',
};
