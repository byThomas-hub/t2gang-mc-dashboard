import type { ConsoleLine } from '@mcd/shared';
import type { FastifyBaseLogger } from 'fastify';
import type { DockerClient } from './docker.js';
import { LogDecoder } from './logs.js';

type Listener = (lines: ConsoleLine[]) => void;

const BACKLOG = 1000;
const INITIAL_TAIL = 500;
const IDLE_STOP_MS = 60_000;

/**
 * Un seul suivi des logs Docker par serveur, partagé entre toutes les consoles
 * ouvertes. Se reconnecte tout seul (redémarrage du serveur, coupure du proxy)
 * et s'arrête une minute après la fermeture de la dernière console.
 */
export class LogHub {
  private backlog: ConsoleLine[] = [];
  private listeners = new Set<Listener>();
  private abort?: AbortController;
  private running = false;
  private idleTimer?: NodeJS.Timeout;
  private lastTs?: string;

  constructor(
    private serverId: string,
    private docker: DockerClient,
    private log: FastifyBaseLogger,
  ) {}

  subscribe(listener: Listener): { backlog: ConsoleLine[]; unsubscribe: () => void } {
    this.listeners.add(listener);
    clearTimeout(this.idleTimer);
    if (!this.running) void this.loop();
    return {
      backlog: [...this.backlog],
      unsubscribe: () => {
        this.listeners.delete(listener);
        if (this.listeners.size === 0) {
          this.idleTimer = setTimeout(() => this.stop(), IDLE_STOP_MS);
          this.idleTimer.unref();
        }
      },
    };
  }

  stop() {
    this.running = false;
    this.abort?.abort();
  }

  private emit(lines: ConsoleLine[]) {
    if (lines.length === 0) return;
    this.backlog.push(...lines);
    if (this.backlog.length > BACKLOG) this.backlog.splice(0, this.backlog.length - BACKLOG);
    this.lastTs = lines[lines.length - 1]!.ts;
    for (const l of this.listeners) l(lines);
  }

  private async loop() {
    this.running = true;
    while (this.running) {
      try {
        const found = await this.docker.findServer(this.serverId);
        if (!found) throw new Error('conteneur introuvable');
        const details = await this.docker.inspect(found.containerId);
        this.abort = new AbortController();
        const stream = await this.docker.logs(found.containerId, {
          follow: true,
          ...(this.lastTs ? { since: this.lastTs } : { tail: INITIAL_TAIL }),
          signal: this.abort.signal,
        });
        const decoder = new LogDecoder(!details.tty);
        // Après une reconnexion, `since` renvoie aussi les lignes de la dernière seconde : on les saute.
        const recent = new Set(this.backlog.slice(-200).map((l) => `${l.ts} ${l.text}`));
        for await (const chunk of stream) {
          this.emit(decoder.push(chunk).filter((l) => !recent.has(`${l.ts} ${l.text}`)));
        }
        this.emit(decoder.flush());
      } catch (err) {
        if (!this.running) break;
        this.log.debug({ serverId: this.serverId, err: (err as Error).message }, 'suivi des logs interrompu');
      }
      if (this.running) await new Promise((r) => setTimeout(r, 2000));
    }
  }
}
