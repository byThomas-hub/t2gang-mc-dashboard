/** Monitoring (CPU, RAM, joueurs, TPS), ressources de la machine et alertes Discord. */

export const METRIC_RANGES = ['1h', '6h', '24h', '7d'] as const;
export type MetricRange = (typeof METRIC_RANGES)[number];
export const METRIC_RANGE_LABELS: Record<MetricRange, string> = { '1h': '1 h', '6h': '6 h', '24h': '24 h', '7d': '7 jours' };
export const METRIC_RANGE_MS: Record<MetricRange, number> = { '1h': 3600_000, '6h': 6 * 3600_000, '24h': 86400_000, '7d': 7 * 86400_000 };

export interface MetricPoint {
  t: number; // ms
  cpu: number | null; // % (100 = un cœur)
  mem: number | null; // octets
  memLimit: number | null;
  players: number | null;
  tps: number | null;
  mspt: number | null; // millisecondes par tick
}

export interface ServerEvent {
  t: number;
  kind: 'start' | 'stop' | 'crash';
  detail: string | null;
  /** Pour un plantage : le diagnostic (s'il a pu être fait) */
  crash?: CrashAnalysis | null;
}

export interface MetricsResponse {
  range: MetricRange;
  points: MetricPoint[];
  events: ServerEvent[];
  /** Secondes entre deux relevés */
  interval: number;
}

export interface DiskUsage {
  label: string;
  used: number;
  total: number;
}

export interface HostStats {
  cpuPercent: number | null; // 0-100 (toute la machine)
  cores: number;
  memUsed: number;
  memTotal: number;
  load: [number, number, number];
  uptimeSeconds: number;
  disks: DiskUsage[];
  points: { t: number; cpu: number | null; mem: number | null; memTotal: number | null }[];
}

// ── Notifications Discord ───────────────────────────────────────────────
export const NOTIFY_EVENTS = [
  'server_crash',
  'server_start',
  'server_stop',
  'player_join',
  'player_leave',
  'tps_low',
  'memory_high',
  'disk_low',
  'power_action',
  'backup_failed',
  'backup_ok',
  'config_change',
  'marketplace',
  'schedule_failed',
  'login',
] as const;
export type NotifyEvent = (typeof NOTIFY_EVENTS)[number];

export const NOTIFY_EVENT_INFO: Record<NotifyEvent, { label: string; group: string; default: boolean }> = {
  server_crash: { label: 'Le serveur plante', group: 'Serveur', default: true },
  server_start: { label: 'Le serveur démarre', group: 'Serveur', default: true },
  server_stop: { label: 'Le serveur s’arrête', group: 'Serveur', default: true },
  power_action: { label: 'Quelqu’un démarre / arrête / redémarre depuis le dashboard', group: 'Serveur', default: false },
  player_join: { label: 'Un joueur se connecte', group: 'Joueurs', default: true },
  player_leave: { label: 'Un joueur se déconnecte', group: 'Joueurs', default: false },
  tps_low: { label: 'Le serveur rame (TPS bas)', group: 'Santé', default: true },
  memory_high: { label: 'Mémoire presque pleine', group: 'Santé', default: true },
  disk_low: { label: 'Disque presque plein', group: 'Santé', default: true },
  backup_failed: { label: 'Une sauvegarde rate', group: 'Sauvegardes', default: true },
  backup_ok: { label: 'Chaque sauvegarde réussie', group: 'Sauvegardes', default: false },
  config_change: { label: 'Version / type du serveur changé', group: 'Changements', default: true },
  marketplace: { label: 'Plugin / mod / datapack installé ou retiré', group: 'Changements', default: true },
  schedule_failed: { label: 'Une tâche planifiée échoue', group: 'Changements', default: true },
  login: { label: 'Connexion au dashboard', group: 'Sécurité', default: false },
};

export interface NotifyThresholds {
  /** Alerte si les TPS restent sous ce seuil 2 minutes */
  tps: number;
  /** Alerte si la mémoire utilisée dépasse ce % de la limite 5 minutes */
  memoryPercent: number;
  /** Alerte si un disque dépasse ce % */
  diskPercent: number;
}

export interface NotifySettings {
  /** Un webhook est enregistré (il n'est jamais renvoyé en entier) */
  webhookSet: boolean;
  webhookHint: string | null;
  events: Record<NotifyEvent, boolean>;
  thresholds: NotifyThresholds;
  lastError: string | null;
  lastSentAt: number | null;
}

export const DEFAULT_THRESHOLDS: NotifyThresholds = { tps: 15, memoryPercent: 90, diskPercent: 90 };

export function defaultNotifyEvents(): Record<NotifyEvent, boolean> {
  return Object.fromEntries(NOTIFY_EVENTS.map((e) => [e, NOTIFY_EVENT_INFO[e].default])) as Record<NotifyEvent, boolean>;
}

/** Adresse d'un webhook Discord (et rien d'autre : pas de requête vers une adresse arbitraire). */
export const DISCORD_WEBHOOK_RE = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/webhooks\/\d{5,25}\/[A-Za-z0-9_-]{20,100}$/;

/** TPS à partir du temps moyen par tick (20 au maximum). */
export function tpsFromMspt(mspt: number): number {
  if (!(mspt > 0)) return 20;
  return Math.min(20, Math.round((1000 / mspt) * 10) / 10);
}

/** Diagnostic d'un plantage (causes connues reconnues dans les logs / crash-reports). */
export interface CrashAnalysis {
  id: number;
  t: number;
  cause: string; // identifiant (out-of-memory, java-version…) ou « unknown »
  title: string;
  explanation: string;
  fix: string;
  /** Lignes qui ont permis de reconnaître la cause */
  evidence: string | null;
  causedBy: string | null;
  source: string;
}

/** Carte en direct (BlueMap). */
export interface LivemapStatus {
  /** BlueMap n'existe pas pour un serveur Vanilla */
  supported: boolean;
  serverType: string;
  installed: boolean;
  configPath: string | null;
  /** Téléchargement des textures accepté (null = inconnu / pas encore de config) */
  acceptDownload: boolean | null;
  running: boolean;
  reachable: boolean;
}
