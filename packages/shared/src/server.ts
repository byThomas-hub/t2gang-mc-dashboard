import type { ContainerState } from './api.js';

export const POWER_ACTIONS = ['start', 'stop', 'restart', 'kill'] as const;
export type PowerAction = (typeof POWER_ACTIONS)[number];

export type CountdownMode = 'tellraw' | 'say';

export interface PendingPowerAction {
  action: 'stop' | 'restart';
  executeAt: string; // ISO
  requestedBy: string;
}

export interface ServerStatus {
  id: string;
  name: string;
  containerId: string; // identifiant court (support)
  state: ContainerState;
  /** Prêt à accepter des joueurs (healthcheck de l'image) */
  health: 'healthy' | 'starting' | 'unhealthy' | 'none';
  startedAt: string | null;
  type: string; // VANILLA, PAPER…
  version: string | null; // version réelle détectée dans les logs
  requestedVersion: string; // valeur VERSION (ex. LATEST)
  address: {
    host: string;
    port: number | null;
    custom: string | null; // ex. t2gang.mine.fun
  };
  resources: {
    cpuPercent: number | null; // 100 = un cœur entier
    cpuCores: number | null; // cœurs disponibles
    memoryUsedBytes: number | null;
    memoryAllocatedBytes: number | null; // mémoire JVM (MEMORY)
    memoryLimitBytes: number | null; // limite du conteneur ou RAM de la machine
  } | null;
  players: { online: number; max: number; names: string[] } | null;
  rconAvailable: boolean;
  pendingAction: PendingPowerAction | null;
  countdown: {
    restartMessage: string;
    stopMessage: string;
    mode: CountdownMode;
  };
}

export interface ServerMetaUpdate {
  publicHost?: string;
  customAddress?: string | null;
  restartMessage?: string;
  stopMessage?: string;
  countdownMode?: CountdownMode;
}

export interface PowerRequest {
  action: PowerAction;
  /** Secondes avant l'action (stop/restart uniquement), avec compte à rebours en jeu */
  delaySeconds?: number;
}

export interface CommandResponse {
  command: string;
  response: string;
}

export interface ConsoleLine {
  ts: string; // ISO
  text: string;
}

/** Messages envoyés par le serveur sur la WebSocket de la console. */
export type ConsoleServerMessage =
  | { type: 'backlog'; lines: ConsoleLine[] }
  | { type: 'lines'; lines: ConsoleLine[] }
  | { type: 'info'; text: string };

export const DEFAULT_RESTART_MESSAGE = 'Redémarrage du serveur dans $x s';
export const DEFAULT_STOP_MESSAGE = 'Arrêt du serveur dans $x s';
