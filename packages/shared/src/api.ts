import type { Permission, Role } from './permissions.js';

/** Étape de la session : mot de passe validé, mais 2FA pas encore faite. */
export type AuthStage = 'totp-setup' | 'totp-verify' | 'done';

export interface LoginResponse {
  stage: AuthStage;
  csrfToken: string;
}

export interface MeResponse {
  stage: AuthStage;
  csrfToken: string;
  user: {
    id: number;
    username: string;
    role: Role;
    totpEnabled: boolean;
    permissions: Permission[];
  };
}

export interface TotpSetupResponse {
  otpauthUri: string;
  qrCodeDataUrl: string;
  /** Secret en clair, pour la saisie manuelle dans l'application d'authentification. */
  secret: string;
}

export type ContainerState =
  | 'created'
  | 'running'
  | 'paused'
  | 'restarting'
  | 'removing'
  | 'exited'
  | 'dead'
  | 'unknown';

export interface ServerSummary {
  id: string; // identifiant logique (label mcd.server-id)
  name: string;
  containerName: string;
  image: string;
  state: ContainerState;
  status: string; // texte Docker, ex. « Up 2 hours »
  createdAt: string;
}

export interface ServersResponse {
  dockerAvailable: boolean;
  servers: ServerSummary[];
}

export interface ApiError {
  error: string;
  message: string;
}

export interface PasskeyInfo {
  id: string;
  name: string;
  synced: boolean; // sauvegardée dans le cloud (trousseau iCloud, Google…)
  createdAt: string;
  lastUsedAt: string | null;
}

/** Compte vu par un administrateur (page Utilisateurs). */
export interface UserAdminView {
  id: number;
  username: string;
  role: import('./permissions.js').Role;
  totpEnabled: boolean;
  passkeys: number;
  createdAt: number;
  lastSeenAt: number | null;
  sessions: number;
  locked: boolean;
  isMe: boolean;
}
