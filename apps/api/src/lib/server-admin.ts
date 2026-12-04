import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { javaFor, validateServerSpec, type ServerSpec, type ServerType } from '@mcd/shared';
import type { Db } from '../db.js';
import type { AgentClient } from './agent.js';
import { audit } from './audit.js';
import type { BackupService } from './backups.js';
import { ConfigError } from './server-config.js';
import type { Actor } from './servers.js';

const DELETED_DIR = '.supprimes';
const KEEP_DELETED_DAYS = 30;

/** Nouveau serveur : ce que l'utilisateur choisit, le reste a des valeurs par défaut raisonnables. */
export interface NewServerInput {
  id: string;
  name: string;
  type: ServerType;
  version: string;
  memory: string;
  port?: number | null;
  arclightType?: ServerSpec['arclightType'];
}

/**
 * Créer et supprimer des serveurs (via l'agent, le seul à piloter Docker Compose).
 * Suppression : sauvegarde complète obligatoire, puis les fichiers sont gardés 30 jours.
 */
export class ServerAdminService {
  constructor(
    private db: Db,
    private agent: AgentClient | null,
    private backups: BackupService,
    private serversDir: string,
  ) {}

  private a(): AgentClient {
    if (!this.agent) throw new ConfigError('L’agent n’est pas configuré sur cette installation (AGENT_URL).', 503);
    return this.agent;
  }

  async list() {
    return (await this.a().list()).servers;
  }

  async create(input: NewServerInput, actor: Actor): Promise<ServerSpec> {
    const existing = await this.list();
    if (existing.some((s) => s.id === input.id)) throw new ConfigError('Un serveur porte déjà cet identifiant.', 409);
    // Port : celui demandé, sinon le premier libre après 25565
    const taken = new Set(existing.flatMap((s) => [s.port, ...s.extraPorts.map((p) => p.port)]));
    let port = input.port ?? 25565;
    if (!input.port) while (taken.has(port)) port++;
    // Un ancien serveur supprimé du même nom : ses fichiers ne doivent pas être réutilisés par surprise
    if (await stat(join(this.serversDir, input.id)).catch(() => null)) {
      throw new ConfigError('Un dossier de ce nom existe déjà dans les fichiers des serveurs : choisis un autre identifiant.', 409);
    }
    const v = validateServerSpec({
      id: input.id,
      name: input.name,
      type: input.type,
      version: input.version,
      loaderVersion: null,
      arclightType: input.type === 'ARCLIGHT' ? (input.arclightType ?? 'NEOFORGE') : null,
      javaTag: javaFor(input.version),
      memory: input.memory,
      aikarFlags: true,
      jvmXXOpts: [],
      modpack: null,
      port,
      extraPorts: [],
    });
    if (!v.ok) throw new ConfigError(v.error);
    const res = await this.a().apply(v.spec, true);
    if (!res.ok) throw new ConfigError(`${res.error}${res.log ? ` (${res.log.trim().split('\n').slice(-2).join(' ')})` : ''}`, 502);
    audit(this.db, { category: 'server', action: 'server_created', serverId: v.spec.id, userId: actor.userId, username: actor.username, ip: actor.ip, details: { name: v.spec.name, type: v.spec.type, version: v.spec.version, port } });
    return v.spec;
  }

  async remove(id: string, confirmName: string, actor: Actor) {
    const all = await this.list();
    const spec = all.find((s) => s.id === id);
    if (!spec) throw new ConfigError('Serveur inconnu.', 404);
    if (all.length <= 1) throw new ConfigError('Impossible de supprimer le dernier serveur.', 409);
    if (confirmName.trim() !== spec.name) throw new ConfigError('Recopie exactement le nom du serveur pour confirmer.', 400);
    if (!this.backups.available) throw new ConfigError('Les sauvegardes ne sont pas configurées : suppression refusée (une sauvegarde est obligatoire avant).', 409);
    const snap = await this.backups.backup(id, { kind: 'pre-change', name: `Avant suppression du serveur « ${spec.name} »`, actor }).catch((err: Error) => {
      throw new ConfigError(`Sauvegarde avant suppression impossible, rien n’a été supprimé : ${err.message}`, 500);
    });
    if (!snap) throw new ConfigError('La sauvegarde avant suppression n’a pas pu être retrouvée : rien n’a été supprimé.', 500);

    const res = await this.a().remove(id);
    if (!res.ok) throw new ConfigError(res.error, res.status === 404 ? 404 : res.status === 409 ? 409 : 502);

    // Les fichiers sont mis de côté 30 jours (le volume Docker n'est pas touché)
    const dest = join(this.serversDir, DELETED_DIR, `${id}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`);
    await mkdir(join(this.serversDir, DELETED_DIR), { recursive: true });
    await rename(join(this.serversDir, id), dest).catch(() => undefined);
    await this.pruneDeleted();
    audit(this.db, { category: 'server', action: 'server_deleted', serverId: id, userId: actor.userId, username: actor.username, ip: actor.ip, details: { name: spec.name, backup: snap.shortId } });
    return { ok: true, backup: snap.shortId };
  }

  private async pruneDeleted() {
    const root = join(this.serversDir, DELETED_DIR);
    const limit = Date.now() - KEEP_DELETED_DAYS * 86400_000;
    for (const e of await readdir(root).catch(() => [] as string[])) {
      const s = await stat(join(root, e)).catch(() => null);
      if (s && s.mtimeMs < limit) await rm(join(root, e), { recursive: true, force: true });
    }
  }
}
