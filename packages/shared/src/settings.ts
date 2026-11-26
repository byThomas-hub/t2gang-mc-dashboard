/**
 * Les réglages de server.properties présentés en formulaire.
 * Toute modification de server.properties ne s'applique qu'au redémarrage du serveur.
 */

export type SettingsTab = 'server' | 'map' | 'protocols' | 'resource-pack';

export type FieldType =
  | { kind: 'bool' }
  | { kind: 'int'; min: number; max: number; unit?: string }
  | { kind: 'enum'; options: { value: string; label: string }[] }
  | { kind: 'text'; max: number; placeholder?: string }
  | { kind: 'motd' };

export interface SettingField {
  key: string;
  label: string;
  tab: SettingsTab;
  type: FieldType;
  help?: string;
  /** Avertissement affiché quand on modifie ce réglage */
  warning?: string;
}

export const SETTINGS_TABS: { id: SettingsTab | 'hosting'; label: string }[] = [
  { id: 'server', label: 'Serveur' },
  { id: 'map', label: 'Map' },
  { id: 'protocols', label: 'Protocoles' },
  { id: 'resource-pack', label: 'Pack de ressources' },
  { id: 'hosting', label: 'Hébergement' },
];

const bool = { kind: 'bool' } as const;

export const SETTING_FIELDS: SettingField[] = [
  // ── Serveur ─────────────────────────────────────────────────
  { key: 'motd', label: 'Message du jour (MOTD)', tab: 'server', type: { kind: 'motd' }, help: 'Affiché sous le nom du serveur dans la liste multijoueur.' },
  {
    key: 'difficulty',
    label: 'Difficulté',
    tab: 'server',
    type: { kind: 'enum', options: [
      { value: 'peaceful', label: 'Paisible' },
      { value: 'easy', label: 'Facile' },
      { value: 'normal', label: 'Normale' },
      { value: 'hard', label: 'Difficile' },
    ] },
  },
  {
    key: 'gamemode',
    label: 'Mode de jeu par défaut',
    tab: 'server',
    type: { kind: 'enum', options: [
      { value: 'survival', label: 'Survie' },
      { value: 'creative', label: 'Créatif' },
      { value: 'adventure', label: 'Aventure' },
      { value: 'spectator', label: 'Spectateur' },
    ] },
  },
  { key: 'force-gamemode', label: 'Forcer le mode de jeu', tab: 'server', type: bool, help: 'Remet chaque joueur dans le mode par défaut à la connexion.' },
  { key: 'hardcore', label: 'Hardcore', tab: 'server', type: bool, help: 'Difficulté maximale, et un joueur mort passe en spectateur.' },
  { key: 'max-players', label: 'Joueurs maximum', tab: 'server', type: { kind: 'int', min: 1, max: 1000 } },
  { key: 'view-distance', label: 'Distance de vue', tab: 'server', type: { kind: 'int', min: 3, max: 32, unit: 'chunks' }, help: 'Plus c’est haut, plus le serveur consomme. 8 à 12 est un bon compromis.' },
  { key: 'simulation-distance', label: 'Distance de simulation', tab: 'server', type: { kind: 'int', min: 3, max: 32, unit: 'chunks' }, help: 'Zone où les mobs, cultures et redstone fonctionnent.' },
  { key: 'player-idle-timeout', label: 'Expulsion des inactifs', tab: 'server', type: { kind: 'int', min: 0, max: 1440, unit: 'min' }, help: '0 = jamais.' },
  { key: 'pause-when-empty-seconds', label: 'Pause quand le serveur est vide', tab: 'server', type: { kind: 'int', min: 0, max: 86400, unit: 's' }, help: '0 = jamais. Économise le processeur quand personne ne joue.' },
  { key: 'online-mode', label: 'Bloquer les versions crackées', tab: 'server', type: bool, help: 'Vérifie les comptes auprès de Mojang (online-mode). À laisser activé.', warning: 'Désactivé, n’importe qui peut prendre le pseudo d’un autre joueur.' },
  { key: 'white-list', label: 'Liste blanche', tab: 'server', type: bool, help: 'Seuls les joueurs de la liste blanche peuvent se connecter.' },
  { key: 'enforce-whitelist', label: 'Liste blanche renforcée', tab: 'server', type: bool, help: 'Expulse immédiatement les joueurs retirés de la liste blanche.' },
  { key: 'broadcast-console-to-ops', label: 'Retour des commandes console aux ops', tab: 'server', type: bool },
  { key: 'broadcast-rcon-to-ops', label: 'Retour des commandes RCON aux ops', tab: 'server', type: bool, help: 'Les ops voient en jeu les commandes envoyées depuis le dashboard.' },
  { key: 'log-ips', label: 'Afficher l’IP des joueurs dans les logs', tab: 'server', type: bool },
  { key: 'allow-flight', label: 'Autoriser le vol', tab: 'server', type: bool, help: 'Évite d’expulser les joueurs qui « volent » avec certains mods.' },
  { key: 'spawn-protection', label: 'Rayon de protection du spawn', tab: 'map', type: { kind: 'int', min: 0, max: 1000, unit: 'blocs' }, help: '0 = désactivée. Les ops ne sont pas concernés.' },

  // ── Map ─────────────────────────────────────────────────────
  { key: 'level-name', label: 'Nom du monde', tab: 'map', type: { kind: 'text', max: 64 }, warning: 'Changer le nom crée (ou charge) un AUTRE monde au prochain démarrage. L’ancien reste dans son dossier.' },
  { key: 'level-seed', label: 'Seed', tab: 'map', type: { kind: 'text', max: 64, placeholder: 'aléatoire' }, help: 'Utilisée seulement à la création d’un nouveau monde.' },
  {
    key: 'level-type',
    label: 'Type de monde',
    tab: 'map',
    type: { kind: 'enum', options: [
      { value: 'minecraft:normal', label: 'Normal' },
      { value: 'minecraft:flat', label: 'Plat' },
      { value: 'minecraft:large_biomes', label: 'Grands biomes' },
      { value: 'minecraft:amplified', label: 'Amplifié' },
      { value: 'minecraft:single_biome_surface', label: 'Biome unique' },
    ] },
    help: 'Utilisé seulement à la création d’un nouveau monde.',
  },
  { key: 'generate-structures', label: 'Génération des structures', tab: 'map', type: bool, help: 'Villages, temples… (nouveaux chunks seulement).' },
  { key: 'allow-nether', label: 'Autoriser le Nether', tab: 'map', type: bool },

  // ── Protocoles ──────────────────────────────────────────────
  { key: 'enable-query', label: 'Query activé', tab: 'protocols', type: bool, help: 'Permet aux sites de statut de lire la liste des joueurs. Nécessite d’ouvrir le port en UDP.' },
  { key: 'query.port', label: 'Port Query', tab: 'protocols', type: { kind: 'int', min: 1024, max: 65535 } },
  { key: 'enable-status', label: 'Visible dans la liste multijoueur', tab: 'protocols', type: bool },

  // ── Pack de ressources ──────────────────────────────────────
  { key: 'require-resource-pack', label: 'Pack obligatoire', tab: 'resource-pack', type: bool, help: 'Les joueurs qui refusent le pack sont déconnectés.' },
];

/** Réglages gérés par le dashboard ou l'image Docker : jamais modifiables à la main. */
export const LOCKED_KEYS = ['enable-rcon', 'rcon.port', 'rcon.password', 'server-port', 'server-ip'];

/** Secrets : jamais renvoyés par l'API des paramètres. */
export const SECRET_KEYS = ['rcon.password', 'management-server-secret', 'management-server-tls-keystore-password'];

export interface SettingsResponse {
  properties: Record<string, string>;
  mtime: string | null;
  locked: string[];
  resourcePack: { url: string; sha1: string; prompt: string; hosted: boolean };
  iconUrl: string | null;
  hosting: {
    type: string;
    version: string;
    image: string;
    javaVersion: string | null;
    memory: string | null;
    jvmFlags: string | null;
    aikarFlags: boolean;
  };
}

export interface SettingsUpdateResponse {
  changed: string[];
  restartRequired: boolean;
}

export interface RconInfo {
  enabled: boolean;
  port: number;
  password: string;
}
