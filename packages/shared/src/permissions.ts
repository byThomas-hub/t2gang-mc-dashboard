/**
 * Rôles et permissions : la source de vérité, partagée entre l'API (qui les
 * VÉRIFIE sur chaque route) et l'interface (qui s'en sert seulement pour
 * masquer ce qui n'est pas accessible).
 */

export const ROLES = ['viewer', 'moderator', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Administrateur',
  moderator: 'Modérateur',
  viewer: 'Lecteur',
};

export const PERMISSIONS = [
  'server.view', // statut, ressources, liste des serveurs
  'server.power', // démarrer, arrêter, redémarrer
  'server.kill', // arrêt forcé
  'console.read',
  'console.write', // envoyer des commandes
  'players.view',
  'players.manage', // op, whitelist, kick, ban
  'logs.read',
  'logs.share', // publier un log sur mclo.gs
  'settings.manage',
  'files.manage',
  'backups.manage',
  'schedules.manage',
  'versions.manage',
  'marketplace.manage',
  'audit.read',
  'users.manage',
  'servers.manage', // créer/supprimer des serveurs
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const VIEWER: Permission[] = ['server.view', 'console.read', 'players.view', 'logs.read'];

const MODERATOR: Permission[] = [
  ...VIEWER,
  'server.power',
  'console.write',
  'players.manage',
  'logs.share',
  'audit.read',
];

export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  viewer: new Set(VIEWER),
  moderator: new Set(MODERATOR),
  admin: new Set(PERMISSIONS),
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}
