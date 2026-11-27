import { spawn } from 'node:child_process';
import type { Readable } from 'node:stream';

/**
 * Lancement de restic SANS shell (spawn avec une liste d'arguments) : aucune
 * entrée utilisateur ne peut devenir une commande. Les appels sont mis en file
 * (un seul à la fois) car restic verrouille son dépôt.
 */
export interface ResticRunner {
  /** Exécute restic et renvoie la sortie standard (texte). */
  run(args: string[], opts?: { repo?: string; timeoutMs?: number; env?: Record<string, string> }): Promise<string>;
  /** Lance restic et renvoie son flux de sortie (ex. `dump` d'une archive zip). */
  stream(args: string[]): Readable;
}

export class ResticError extends Error {}

/** Sauvegarde créée mais certains fichiers n'ont pas pu être lus. */
export class IncompleteBackupError extends ResticError {
  readonly unreadable: string[];
  constructor(
    public stdout: string,
    stderr: string,
  ) {
    const files = [...stderr.matchAll(/failed to save (\S+)|error: .*?(\/\S+): /g)].map((m) => m[1] ?? m[2] ?? '').filter(Boolean);
    super(`${files.length || 'Des'} fichier(s) illisible(s)${files[0] ? `, par exemple ${files[0]}` : ''}.`);
    this.unreadable = files;
  }
}

export function createResticRunner(cfg: { repository: string; passwordFile: string }): ResticRunner {
  let queue: Promise<unknown> = Promise.resolve();

  const env = (repo?: string, extra?: Record<string, string>) => ({
    ...process.env,
    RESTIC_REPOSITORY: repo ?? cfg.repository,
    RESTIC_PASSWORD_FILE: cfg.passwordFile,
    ...extra,
  });

  function exec(args: string[], opts: { repo?: string; timeoutMs?: number; env?: Record<string, string> } = {}): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn('restic', args, {
        env: env(opts.repo, opts.env),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      let err = '';
      child.stdout.on('data', (d: Buffer) => {
        out += d.toString();
        if (out.length > 50 * 1024 * 1024) child.kill('SIGTERM');
      });
      child.stderr.on('data', (d: Buffer) => {
        err = (err + d.toString()).slice(-8000);
      });
      const timer = setTimeout(() => child.kill('SIGTERM'), opts.timeoutMs ?? 6 * 3600_000);
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(new ResticError(e.message.includes('ENOENT') ? 'restic n’est pas installé.' : e.message));
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve(out);
        // restic 3 = « certains fichiers n'ont pas pu être lus » : sauvegarde INCOMPLÈTE.
        // On ne la fait jamais passer pour réussie : l'appelant la supprime et prévient.
        else if (code === 3 && args[0] === 'backup') reject(new IncompleteBackupError(out, err));
        else reject(new ResticError(err.trim().split('\n').slice(-3).join(' ') || `restic a échoué (code ${code})`));
      });
    });
  }

  return {
    run(args, opts) {
      const p = queue.then(() => exec(args, opts));
      queue = p.catch(() => undefined);
      return p;
    },
    stream(args) {
      const child = spawn('restic', args, { env: env(), stdio: ['ignore', 'pipe', 'ignore'] });
      return child.stdout;
    },
  };
}
