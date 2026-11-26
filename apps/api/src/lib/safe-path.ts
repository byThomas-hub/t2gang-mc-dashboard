import { lstat, realpath } from 'node:fs/promises';
import { dirname, join, posix, relative, sep } from 'node:path';

export class PathError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export const SERVER_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/;

/**
 * Normalise un chemin relatif venant du navigateur : « /plugins/../x » → « x ».
 * On le rattache à une racine virtuelle « / » AVANT de normaliser, donc aucun « .. »
 * ne peut remonter au-dessus de la racine du serveur.
 */
export function normalizeRel(input: string): string {
  if (typeof input !== 'string') throw new PathError('Chemin invalide.');
  if (input.includes('\0')) throw new PathError('Chemin invalide.');
  if (input.length > 1024) throw new PathError('Chemin trop long.');
  const unified = input.replace(/\\/g, '/');
  const norm = posix.normalize('/' + unified);
  return norm === '/' ? '' : norm.replace(/^\/+/, '').replace(/\/+$/, '');
}

function isInside(root: string, target: string) {
  const rel = relative(root, target);
  // « ..truc » est un nom valide ; seul « .. » ou « ../… » sort du dossier.
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !rel.startsWith(sep) && !/^[a-zA-Z]:/.test(rel));
}

/** Remonte jusqu'au premier parent existant et renvoie son chemin réel (liens résolus). */
async function realExistingAncestor(abs: string): Promise<string> {
  let cur = abs;
  for (;;) {
    try {
      return await realpath(cur);
    } catch {
      const parent = dirname(cur);
      if (parent === cur) throw new PathError('Chemin introuvable.', 404);
      cur = parent;
    }
  }
}

/**
 * Racine confinée d'un serveur. Toutes les opérations sur les fichiers passent par
 * `resolve`, qui garantit que le chemin final (liens symboliques compris) reste dedans.
 */
export class Jail {
  private realRoot?: Promise<string>;

  constructor(public readonly root: string) {}

  private getRealRoot() {
    this.realRoot ??= realpath(this.root).catch(() => {
      this.realRoot = undefined;
      throw new PathError('Dossier du serveur introuvable.', 404);
    });
    return this.realRoot;
  }

  /** Renvoie { abs, rel } ou lève une erreur si le chemin sort du serveur. */
  async resolve(input: string): Promise<{ abs: string; rel: string }> {
    const rel = normalizeRel(input);
    const realRoot = await this.getRealRoot();
    const abs = join(realRoot, rel);
    if (!isInside(realRoot, abs)) throw new PathError('Chemin hors du serveur.', 403);
    // Un lien symbolique (ou un parent qui en est un) ne doit pas mener ailleurs.
    const real = await realExistingAncestor(abs);
    if (!isInside(realRoot, real)) throw new PathError('Chemin hors du serveur.', 403);
    try {
      const st = await lstat(abs);
      if (st.isSymbolicLink()) {
        const target = await realpath(abs).catch(() => null);
        if (!target || !isInside(realRoot, target)) throw new PathError('Lien symbolique vers l’extérieur refusé.', 403);
      }
    } catch (err) {
      if (err instanceof PathError) throw err;
      // n'existe pas encore : c'est permis (création)
    }
    return { abs, rel };
  }

  /** Chemin relatif (à afficher) d'un chemin absolu déjà résolu. */
  async relOf(abs: string) {
    return relative(await this.getRealRoot(), abs).split(sep).join('/');
  }
}
