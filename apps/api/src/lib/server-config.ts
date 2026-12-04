import { compareMcVersions, validateServerSpec, type ServerSpec } from '@mcd/shared';
import type { Db } from '../db.js';
import { AgentError, type AgentClient } from './agent.js';
import { audit } from './audit.js';
import type { BackupService } from './backups.js';
import type { Actor } from './servers.js';

export class ConfigError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

/** Serveurs de la famille Bukkit : ils convertissent le monde à leur format. */
const BUKKIT_FAMILY: string[] = ['PAPER', 'PURPUR', 'FOLIA', 'SPIGOT', 'ARCLIGHT'];

/** Champs dont le changement touche au monde : sauvegarde obligatoire avant. */
const WORLD_FIELDS: (keyof ServerSpec)[] = ['type', 'version', 'loaderVersion', 'arclightType', 'modpack'];

/**
 * Change la configuration d'un serveur (type, version, modpack, mémoire, Java…).
 * Toujours : validation, sauvegarde « avant changement » si le monde est concerné
 * (et abandon si elle échoue), puis application par l'agent.
 */
export class ServerConfigService {
  private busy = false;
  /** Prévenu juste avant que l'agent recrée le serveur (ce n'est pas un plantage). */
  onApplying: ((serverId: string) => void) | null = null;

  constructor(
    private db: Db,
    private agent: AgentClient | null,
    private backups: BackupService,
  ) {}

  private a(): AgentClient {
    if (!this.agent) throw new ConfigError('L’agent n’est pas configuré sur cette installation (AGENT_URL).', 503);
    return this.agent;
  }

  async get(serverId: string): Promise<{ spec: ServerSpec; curseforgeKey: boolean }> {
    const { servers, curseforgeKey } = await this.a().list();
    const spec = servers.find((s) => s.id === serverId);
    if (!spec) throw new ConfigError('Ce serveur n’est pas géré par l’agent.', 404);
    return { spec, curseforgeKey };
  }

  /** Nom de la dernière sauvegarde « Avant : … → TYPE » (pour guider le retour en arrière). */
  private lastPreChange(serverId: string, type: string): string | null {
    const row = this.db
      .prepare("SELECT name FROM backups WHERE server_id = ? AND kind = 'pre-change' AND name LIKE ? ORDER BY created_at DESC LIMIT 1")
      .get(serverId, `%→ ${type} %`) as { name: string } | undefined;
    return row?.name ?? null;
  }

  async update(serverId: string, changes: Partial<ServerSpec>, actor: Actor, opts: { confirmDowngrade?: boolean } = {}) {
    if (this.busy) throw new ConfigError('Un changement est déjà en cours.', 409);
    this.busy = true;
    try {
      const { spec: current, curseforgeKey } = await this.get(serverId);
      const v = validateServerSpec({ ...current, ...changes, id: serverId });
      if (!v.ok) throw new ConfigError(v.error);
      const next = v.spec;
      if (next.modpack?.platform === 'curseforge' && !curseforgeKey) {
        throw new ConfigError('Il faut une clé API CurseForge (secrets/curseforge_api_key.txt) pour installer un modpack CurseForge.');
      }

      const changed = (Object.keys(next) as (keyof ServerSpec)[]).filter((k) => JSON.stringify(next[k]) !== JSON.stringify(current[k]));
      if (changed.length === 0) return { spec: current, changed: [], backup: null };

      // Revenir à une version plus ancienne peut abîmer le monde : confirmation explicite
      const downgrade = changed.includes('version') && compareMcVersions(next.version, current.version) < 0;
      if (downgrade && !opts.confirmDowngrade) {
        throw new ConfigError(`Retour en arrière (${current.version} → ${next.version}) : Minecraft ne garantit pas qu’un monde ouvert en ${current.version} fonctionne en ${next.version}. Confirme pour continuer.`, 409);
      }

      // Paper (et dérivés) réorganise le monde : Vanilla / Fabric / Forge ne savent plus le relire
      const leavesBukkit = changed.includes('type') && BUKKIT_FAMILY.includes(current.type) && !BUKKIT_FAMILY.includes(next.type);
      if (leavesBukkit && !opts.confirmDowngrade) {
        const before = this.lastPreChange(serverId, current.type);
        throw new ConfigError(
          `Retour en arrière (${current.type} → ${next.type}) : ${current.type} a réorganisé les fichiers du monde et ${next.type} ne sait plus les relire (le serveur plante au démarrage). ` +
            `Pour revenir en ${next.type}, restaure plutôt depuis Sauvegardes la sauvegarde${before ? ` « ${before} »` : ' faite avant le passage'} à ${current.type}. Ne confirme que si ce monde ne compte pas.`,
          409,
        );
      }

      let backup: string | null = null;
      if (changed.some((k) => WORLD_FIELDS.includes(k))) {
        if (!this.backups.available) throw new ConfigError('Les sauvegardes ne sont pas configurées : changement refusé (une sauvegarde est obligatoire avant).', 409);
        const label = describeChange(current, next);
        const snap = await this.backups.backup(serverId, { kind: 'pre-change', name: `Avant : ${label}`, actor }).catch((err: Error) => {
          throw new ConfigError(`Sauvegarde avant changement impossible, rien n’a été modifié : ${err.message}`, 500);
        });
        if (!snap) throw new ConfigError('La sauvegarde avant changement n’a pas pu être retrouvée : rien n’a été modifié.', 500);
        backup = snap.shortId;
      }

      this.onApplying?.(serverId);
      const res = await this.a().apply(next);
      if (!res.ok) {
        throw new ConfigError(`${res.error}${res.log ? ` (${res.log.trim().split('\n').slice(-2).join(' ')})` : ''}`, 502);
      }
      audit(this.db, {
        category: 'server',
        action: 'server_config_updated',
        serverId,
        userId: actor.userId,
        username: actor.username,
        ip: actor.ip,
        details: { changes: changed.map((k) => ({ key: k, before: summarize(current[k]), after: summarize(next[k]) })), backup, downgrade: downgrade || undefined },
      });
      return { spec: next, changed, backup };
    } catch (err) {
      if (err instanceof AgentError) throw new ConfigError(err.message, err.status);
      throw err;
    } finally {
      this.busy = false;
    }
  }
}

function summarize(v: unknown): string {
  if (v === null || v === undefined) return '(aucun)';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

export function describeChange(a: ServerSpec, b: ServerSpec): string {
  if (JSON.stringify(a.modpack) !== JSON.stringify(b.modpack)) {
    return b.modpack ? `installation du modpack ${b.modpack.platform === 'modrinth' ? b.modpack.project : b.modpack.platform === 'curseforge' ? b.modpack.slug : `FTB #${b.modpack.packId}`}` : 'retrait du modpack';
  }
  return `${a.type} ${a.version} → ${b.type} ${b.version}`;
}
