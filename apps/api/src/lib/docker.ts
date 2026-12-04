import type { ContainerState, PowerAction, ServerSummary } from '@mcd/shared';

/**
 * Client minimal de l'API Docker, qui passe UNIQUEMENT par docker-socket-proxy
 * (HTTP sur un réseau interne). Jamais le socket brut. Le proxy n'autorise que
 * la lecture des conteneurs et start/stop/restart/kill (deploy/docker-proxy.cfg).
 */

export interface ManagedContainer {
  containerId: string;
  summary: ServerSummary;
}

export interface ContainerDetails {
  id: string;
  name: string;
  state: ContainerState;
  health: 'healthy' | 'starting' | 'unhealthy' | 'none';
  startedAt: string | null;
  tty: boolean;
  env: Record<string, string>;
  labels: Record<string, string>;
  hostPort: number | null; // port publié pour 25565/tcp
  nanoCpus: number;
  memoryLimit: number;
  /** Code de sortie du dernier arrêt (0 = arrêt propre) */
  exitCode: number | null;
}

export interface ContainerStats {
  cpuPercent: number;
  cpuCores: number;
  memoryUsed: number;
  memoryLimit: number;
}

export interface DockerClient {
  ping(): Promise<boolean>;
  listServers(): Promise<ServerSummary[]>;
  findServer(serverId: string): Promise<ManagedContainer | null>;
  inspect(containerId: string): Promise<ContainerDetails>;
  stats(containerId: string): Promise<ContainerStats | null>;
  power(containerId: string, action: PowerAction): Promise<void>;
  /** Flux des logs (suivi en direct). Renvoie le flux brut et s'il est multiplexé. */
  logs(
    containerId: string,
    opts: { follow: boolean; tail?: number; since?: string; until?: string; signal?: AbortSignal },
  ): Promise<ReadableStream<Uint8Array>>;
}

interface RawContainer {
  Id: string;
  Names: string[];
  Image: string;
  State: string;
  Status: string;
  Created: number;
  Labels: Record<string, string>;
}

const STATES: ContainerState[] = ['created', 'running', 'paused', 'restarting', 'removing', 'exited', 'dead'];
const toState = (s: string): ContainerState => ((STATES as string[]).includes(s) ? (s as ContainerState) : 'unknown');

export class DockerError extends Error {
  constructor(
    message: string,
    public status?: number,
  ) {
    super(message);
  }
}

export function createDockerClient(baseUrl: string | undefined): DockerClient {
  async function call(path: string, init: { method?: string; signal?: AbortSignal; timeout?: number } = {}) {
    if (!baseUrl) throw new DockerError('DOCKER_HOST non configuré');
    const signal = init.signal ?? AbortSignal.timeout(init.timeout ?? 10_000);
    const res = await fetch(new URL(path, baseUrl), { method: init.method ?? 'GET', signal });
    if (!res.ok && res.status !== 304) {
      const text = await res.text().catch(() => '');
      throw new DockerError(`Docker a répondu ${res.status} ${text.slice(0, 200)}`, res.status);
    }
    return res;
  }

  async function listServers(): Promise<ServerSummary[]> {
    const filters = encodeURIComponent(JSON.stringify({ label: ['mcd.managed=true'] }));
    const raw = (await (await call(`/containers/json?all=true&filters=${filters}`)).json()) as RawContainer[];
    return raw
      .map((c): ServerSummary => ({
        id: c.Labels['mcd.server-id'] ?? c.Id.slice(0, 12),
        name: c.Labels['mcd.server-name'] ?? c.Names[0]?.replace(/^\//, '') ?? c.Id.slice(0, 12),
        containerName: c.Names[0]?.replace(/^\//, '') ?? '',
        image: c.Image,
        state: toState(c.State),
        status: c.Status,
        createdAt: new Date(c.Created * 1000).toISOString(),
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  return {
    async ping() {
      try {
        return (await call('/_ping', { timeout: 3000 })).ok;
      } catch {
        return false;
      }
    },

    listServers,

    async findServer(serverId) {
      // On ne pilote QUE des conteneurs portant nos labels : jamais un conteneur arbitraire.
      const filters = encodeURIComponent(
        JSON.stringify({ label: ['mcd.managed=true', `mcd.server-id=${serverId}`] }),
      );
      const raw = (await (await call(`/containers/json?all=true&filters=${filters}`)).json()) as RawContainer[];
      const c = raw[0];
      if (!c) return null;
      return {
        containerId: c.Id,
        summary: {
          id: serverId,
          name: c.Labels['mcd.server-name'] ?? serverId,
          containerName: c.Names[0]?.replace(/^\//, '') ?? '',
          image: c.Image,
          state: toState(c.State),
          status: c.Status,
          createdAt: new Date(c.Created * 1000).toISOString(),
        },
      };
    },

    async inspect(containerId) {
      const j = (await (await call(`/containers/${encodeURIComponent(containerId)}/json`)).json()) as {
        Id: string;
        Name: string;
        State: { Status: string; StartedAt: string; ExitCode?: number; Health?: { Status: string } };
        Config: { Tty: boolean; Env: string[] | null; Labels: Record<string, string> | null };
        HostConfig: { NanoCpus: number; Memory: number };
        NetworkSettings: { Ports: Record<string, { HostPort: string }[] | null> | null };
      };
      const env: Record<string, string> = {};
      for (const kv of j.Config.Env ?? []) {
        const i = kv.indexOf('=');
        if (i > 0) env[kv.slice(0, i)] = kv.slice(i + 1);
      }
      const health = j.State.Health?.Status;
      const port = j.NetworkSettings.Ports?.['25565/tcp']?.[0]?.HostPort;
      return {
        id: j.Id,
        name: j.Name.replace(/^\//, ''),
        state: toState(j.State.Status),
        health: health === 'healthy' || health === 'starting' || health === 'unhealthy' ? health : 'none',
        startedAt: j.State.Status === 'running' ? j.State.StartedAt : null,
        tty: j.Config.Tty,
        env,
        labels: j.Config.Labels ?? {},
        hostPort: port ? Number(port) : null,
        nanoCpus: j.HostConfig.NanoCpus ?? 0,
        memoryLimit: j.HostConfig.Memory ?? 0,
        exitCode: j.State.Status === 'running' ? null : (j.State.ExitCode ?? null),
      };
    },

    async stats(containerId) {
      const s = (await (
        await call(`/containers/${encodeURIComponent(containerId)}/stats?stream=false`, { timeout: 8000 })
      ).json()) as {
        cpu_stats?: { cpu_usage: { total_usage: number }; system_cpu_usage?: number; online_cpus?: number };
        precpu_stats?: { cpu_usage: { total_usage: number }; system_cpu_usage?: number };
        memory_stats?: { usage?: number; limit?: number; stats?: Record<string, number> };
      };
      if (!s.cpu_stats || !s.memory_stats?.usage) return null;
      const cpuDelta = s.cpu_stats.cpu_usage.total_usage - (s.precpu_stats?.cpu_usage.total_usage ?? 0);
      const sysDelta = (s.cpu_stats.system_cpu_usage ?? 0) - (s.precpu_stats?.system_cpu_usage ?? 0);
      const cores = s.cpu_stats.online_cpus ?? 1;
      const cpuPercent = sysDelta > 0 && cpuDelta >= 0 ? (cpuDelta / sysDelta) * cores * 100 : 0;
      // Comme `docker stats` : on retire le cache de fichiers inactif
      const cache = s.memory_stats.stats?.inactive_file ?? s.memory_stats.stats?.total_inactive_file ?? 0;
      return {
        cpuPercent,
        cpuCores: cores,
        memoryUsed: Math.max(0, s.memory_stats.usage - cache),
        memoryLimit: s.memory_stats.limit ?? 0,
      };
    },

    async power(containerId, action) {
      const id = encodeURIComponent(containerId);
      // stop/restart : 60 s laissées à Minecraft pour sauvegarder proprement avant SIGKILL
      const path =
        action === 'kill' ? `/containers/${id}/kill` : action === 'start' ? `/containers/${id}/start` : `/containers/${id}/${action}?t=60`;
      await call(path, { method: 'POST', timeout: 90_000 });
    },

    async logs(containerId, opts) {
      const q = new URLSearchParams({ stdout: '1', stderr: '1', timestamps: '1', follow: opts.follow ? '1' : '0' });
      if (opts.tail !== undefined) q.set('tail', String(opts.tail));
      if (opts.since) q.set('since', opts.since);
      if (opts.until) q.set('until', opts.until);
      const res = await call(`/containers/${encodeURIComponent(containerId)}/logs?${q}`, {
        signal: opts.signal ?? AbortSignal.timeout(15_000),
      });
      if (!res.body) throw new DockerError('Flux de logs vide');
      return res.body;
    },
  };
}
