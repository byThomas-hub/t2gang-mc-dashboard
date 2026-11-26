export interface FileEntry {
  name: string;
  path: string; // relatif à la racine du serveur, séparateur « / »
  type: 'file' | 'dir' | 'symlink';
  size: number;
  mtime: string; // ISO
}

export interface DirListing {
  path: string;
  entries: FileEntry[];
}

export interface FileContent {
  path: string;
  content: string;
  mtime: string;
  size: number;
}

export interface TrashItem {
  id: string;
  originalPath: string;
  type: 'file' | 'dir';
  size: number;
  deletedAt: string;
  deletedBy: string;
}

export type ArchiveFormat = 'zip' | 'tar.gz';

export const UPLOAD_MAX_MB_DEFAULT = 512;

/** Fichiers ouvrables dans l'éditeur (le reste est téléchargeable). */
export const EDITABLE_EXTENSIONS = [
  '.properties', '.json', '.json5', '.mcmeta', '.yml', '.yaml', '.toml', '.cfg', '.conf', '.ini', '.txt', '.md',
  '.log', '.csv', '.mcfunction', '.js', '.ts', '.env', '.xml', '.html', '.css', '.lang', '.snbt',
];

export const QUICK_FILES = [
  { path: 'server.properties', label: 'server.properties' },
  { path: 'ops.json', label: 'Opérateurs (ops.json)' },
  { path: 'whitelist.json', label: 'Liste blanche (whitelist.json)' },
  { path: 'banned-players.json', label: 'Bannis (banned-players.json)' },
  { path: 'config', label: 'Configs de mods (config/)' },
  { path: 'plugins', label: 'Plugins (plugins/)' },
];
