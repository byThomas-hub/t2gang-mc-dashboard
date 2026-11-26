import { extname } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { parse as parseToml } from 'smol-toml';

/** Extensions exécutables : refusées partout (un serveur Minecraft n'en a jamais besoin). */
const FORBIDDEN = new Set([
  '.sh', '.bash', '.zsh', '.fish', '.bat', '.cmd', '.ps1', '.psm1', '.exe', '.com', '.msi', '.scr',
  '.vbs', '.vbe', '.wsf', '.dll', '.so', '.dylib', '.py', '.pl', '.php', '.cgi', '.apk', '.app',
]);

/** Les .jar (plugins, mods) ne sont acceptés que dans ces dossiers. */
const JAR_DIRS = ['plugins', 'mods'];

/** null si autorisé, sinon le message d'erreur. `rel` = chemin relatif à la racine du serveur. */
export function checkFileName(rel: string): string | null {
  const name = rel.split('/').pop() ?? '';
  if (!name || name === '.' || name === '..') return 'Nom de fichier invalide.';
  if (name.length > 255) return 'Nom de fichier trop long.';
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f<>:"|?*]/.test(name)) return 'Le nom contient des caractères interdits.';
  const ext = extname(name).toLowerCase();
  if (FORBIDDEN.has(ext)) return `Les fichiers ${ext} sont refusés (exécutables).`;
  if (ext === '.jar') {
    const top = rel.split('/')[0];
    if (!top || !JAR_DIRS.includes(top) || rel.split('/').length < 2) {
      return 'Les fichiers .jar ne sont acceptés que dans plugins/ ou mods/.';
    }
  }
  return null;
}

export type SyntaxKind = 'json' | 'yaml' | 'toml' | 'properties' | null;

export function syntaxOf(rel: string): SyntaxKind {
  const ext = extname(rel).toLowerCase();
  if (ext === '.json' || ext === '.mcmeta') return 'json';
  if (ext === '.yml' || ext === '.yaml') return 'yaml';
  if (ext === '.toml') return 'toml';
  if (ext === '.properties') return 'properties';
  return null;
}

/** Vérifie la syntaxe avant d'enregistrer. Renvoie null si OK, sinon un message lisible. */
export function checkSyntax(rel: string, content: string): string | null {
  const kind = syntaxOf(rel);
  try {
    if (kind === 'json') JSON.parse(content);
    else if (kind === 'yaml') parseYaml(content);
    else if (kind === 'toml') parseToml(content);
    else if (kind === 'properties') {
      const bad = content.split('\n').findIndex((l) => {
        const t = l.trim();
        return t !== '' && !t.startsWith('#') && !t.startsWith('!') && !/^[^=:\s]+\s*[=:\s]/.test(t) && !/^[^=:\s]+$/.test(t);
      });
      if (bad >= 0) return `Ligne ${bad + 1} : format attendu « clé=valeur ».`;
    }
    return null;
  } catch (err) {
    const msg = (err as Error).message.split('\n')[0] ?? 'erreur';
    return `Syntaxe ${kind?.toUpperCase()} invalide : ${msg}`;
  }
}
