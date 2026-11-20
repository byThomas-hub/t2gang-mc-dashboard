import { Socket } from 'node:net';

/**
 * Client RCON (protocole Source, utilisé par Minecraft).
 * Une connexion persistante par serveur, commandes envoyées une par une.
 * RCON n'est joignable que sur le réseau Docker interne, jamais depuis Internet.
 */

const TYPE_AUTH = 3;
const TYPE_COMMAND = 2;
const MAX_COMMAND_LENGTH = 1000;

export class RconError extends Error {}

/** Refuse tout ce qui pourrait casser le protocole ou glisser une 2e commande. */
export function sanitizeCommand(input: string): string {
  const cmd = input.trim().replace(/^\/+/, '');
  if (!cmd) throw new RconError('Commande vide.');
  if (cmd.length > MAX_COMMAND_LENGTH) throw new RconError(`Commande trop longue (${MAX_COMMAND_LENGTH} caractères max).`);
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(cmd)) throw new RconError('Caractères interdits dans la commande (retour à la ligne…).');
  return cmd;
}

function encode(id: number, type: number, body: string): Buffer {
  const payload = Buffer.from(body, 'utf8');
  const buf = Buffer.alloc(14 + payload.length);
  buf.writeInt32LE(10 + payload.length, 0);
  buf.writeInt32LE(id, 4);
  buf.writeInt32LE(type, 8);
  payload.copy(buf, 12);
  // deux octets nuls terminaux déjà à 0
  return buf;
}

interface Pending {
  id: number;
  resolve: (body: string) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class RconClient {
  private socket?: Socket;
  private connecting?: Promise<void>;
  private buffer = Buffer.alloc(0);
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private host: string,
    private port: number,
    private getPassword: () => string | undefined,
    private timeoutMs = 5000,
  ) {}

  /** Exécute une commande et renvoie la réponse du serveur. */
  send(command: string): Promise<string> {
    const cmd = sanitizeCommand(command);
    const run = this.queue.then(async () => {
      await this.connect();
      return this.request(TYPE_COMMAND, cmd);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  close() {
    this.socket?.destroy();
    this.socket = undefined;
  }

  private connect(): Promise<void> {
    if (this.socket && !this.socket.destroyed) return Promise.resolve();
    this.connecting ??= new Promise<void>((resolve, reject) => {
      const password = this.getPassword();
      if (!password) {
        reject(new RconError('Mot de passe RCON non configuré.'));
        return;
      }
      const socket = new Socket();
      const fail = (err: Error) => {
        socket.destroy();
        reject(new RconError(`RCON injoignable (${err.message}). Le serveur est-il démarré ?`));
      };
      socket.setTimeout(this.timeoutMs, () => fail(new Error('délai dépassé')));
      socket.once('error', fail);
      socket.connect(this.port, this.host, () => {
        socket.off('error', fail);
        socket.setTimeout(0);
        this.socket = socket;
        this.buffer = Buffer.alloc(0);
        socket.on('data', (d) => this.onData(d));
        socket.on('error', () => undefined);
        socket.on('close', () => {
          this.socket = undefined;
          for (const p of this.pending.values()) {
            clearTimeout(p.timer);
            p.reject(new RconError('Connexion RCON fermée.'));
          }
          this.pending.clear();
        });
        this.request(TYPE_AUTH, password)
          .then(() => resolve())
          .catch((err: Error) => {
            this.close();
            reject(err);
          });
      });
    }).finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }

  private request(type: number, body: string): Promise<string> {
    const socket = this.socket;
    if (!socket) return Promise.reject(new RconError('RCON non connecté.'));
    const id = this.nextId++;
    if (this.nextId > 2_000_000_000) this.nextId = 1;
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RconError('Le serveur ne répond pas (RCON).'));
      }, this.timeoutMs);
      this.pending.set(id, { id, resolve, reject, timer });
      socket.write(encode(id, type, body));
    });
  }

  private onData(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 4) {
      const len = this.buffer.readInt32LE(0);
      if (len < 10 || len > 1_048_576) {
        this.close();
        return;
      }
      if (this.buffer.length < 4 + len) return;
      const id = this.buffer.readInt32LE(4);
      const body = this.buffer.subarray(12, 4 + len - 2).toString('utf8');
      this.buffer = this.buffer.subarray(4 + len);

      if (id === -1) {
        // échec d'authentification : le serveur répond avec l'id -1
        for (const p of this.pending.values()) {
          clearTimeout(p.timer);
          p.reject(new RconError('Mot de passe RCON refusé.'));
        }
        this.pending.clear();
        this.close();
        return;
      }
      const p = this.pending.get(id);
      if (p) {
        clearTimeout(p.timer);
        this.pending.delete(id);
        p.resolve(body);
      }
    }
  }
}

/** « There are 1 of a max of 20 players online: Teo » → { online, max, names } */
export function parseListResponse(text: string) {
  const m = /There are (\d+) of a max(?: of)? (\d+) players online:?\s*(.*)$/s.exec(text.trim());
  if (!m) return null;
  const names = (m[3] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return { online: Number(m[1]), max: Number(m[2]), names };
}
