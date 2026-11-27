export type BackupKind = 'manual' | 'auto' | 'pre-restore' | 'pre-change';

export const BACKUP_KIND_LABELS: Record<BackupKind, string> = {
  manual: 'Manuelle',
  auto: 'Automatique',
  'pre-restore': 'Avant restauration',
  'pre-change': 'Avant changement',
};

export interface BackupSnapshot {
  id: string; // identifiant restic complet
  shortId: string;
  time: string; // ISO
  kind: BackupKind;
  name: string | null;
  createdBy: string | null;
  sizeBytes: number | null; // taille des fichiers sauvegardés
  addedBytes: number | null; // nouvelles données stockées (le reste est dédupliqué)
  files: number | null;
}

export interface BackupJob {
  kind: 'backup' | 'restore' | 'check' | 'copy' | 'prune';
  label: string;
  startedAt: string;
  by: string | null;
}

export interface BackupSettings {
  autoEnabled: boolean;
  intervalHours: number; // 1 = toutes les heures
  retentionDays: number; // 30 par défaut
  manualQuota: number; // nombre max de sauvegardes manuelles
}

export interface BackupsResponse {
  available: boolean; // restic configuré ?
  snapshots: BackupSnapshot[];
  job: BackupJob | null;
  lastError: string | null;
  settings: BackupSettings;
  repo: {
    sizeBytes: number | null;
    external: { configured: boolean; target: string | null; lastCopyAt: string | null; lastCopyError: string | null };
    lastCheckAt: string | null;
    lastCheckOk: boolean | null;
  };
}

export interface BackupEntry {
  name: string;
  path: string;
  type: 'dir' | 'file';
  size: number | null;
}

// ── Tâches planifiées ─────────────────────────────────────────────────
export const SCHEDULE_ACTIONS = ['command', 'restart', 'stop', 'start', 'backup', 'message'] as const;
export type ScheduleAction = (typeof SCHEDULE_ACTIONS)[number];

export const SCHEDULE_ACTION_LABELS: Record<ScheduleAction, string> = {
  command: 'Commande console',
  restart: 'Redémarrage (avec compte à rebours)',
  stop: 'Arrêt (avec compte à rebours)',
  start: 'Démarrage',
  backup: 'Sauvegarde',
  message: 'Message aux joueurs',
};

export interface Schedule {
  id: number;
  name: string;
  cron: string;
  action: ScheduleAction;
  payload: string; // commande, message, ou délai du compte à rebours (secondes)
  onlyIfOnline: boolean;
  enabled: boolean;
  nextRun: string | null;
  lastRunAt: string | null;
  lastStatus: 'ok' | 'skipped' | 'error' | null;
  lastMessage: string | null;
}

export interface ScheduleInput {
  name: string;
  cron: string;
  action: ScheduleAction;
  payload?: string;
  onlyIfOnline?: boolean;
  enabled?: boolean;
}

export const CRON_PRESETS: { label: string; cron: string }[] = [
  { label: 'Toutes les heures', cron: '0 * * * *' },
  { label: 'Toutes les 6 heures', cron: '0 */6 * * *' },
  { label: 'Tous les jours à 6 h', cron: '0 6 * * *' },
  { label: 'Tous les jours à 4 h', cron: '0 4 * * *' },
  { label: 'Tous les soirs à 22 h', cron: '0 22 * * *' },
  { label: 'Chaque lundi à 5 h', cron: '0 5 * * 1' },
  { label: 'Le 1er du mois à 3 h', cron: '0 3 1 * *' },
];

/** Plage d'arrêt quotidienne (ex. éteint de 3 h à 10 h pour économiser les ressources). */
export interface PowerWindow {
  enabled: boolean;
  stopAt: string; // « 03:00 »
  startAt: string; // « 10:00 »
  days: number[]; // 0 = dimanche … 6 = samedi
  onlyIfEmpty: boolean; // ne pas couper si des joueurs sont connectés
}
