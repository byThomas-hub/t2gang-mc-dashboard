import type { ContainerState, ServerSummary } from '@mcd/shared';

/**
 * Client minimal de l'API Docker, qui passe UNIQUEMENT par docker-socket-proxy
 * (HTTP sur un réseau interne). Jamais le socket brut.
 */
export interface DockerClient {
  ping(): Promise<boolean>;
  listServers(): Promise<ServerSummary[]>;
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

export function createDockerClient(baseUrl: string | undefined): DockerClient {
  async function call(path: string): Promise<Response> {
    if (!baseUrl) throw new Error('DOCKER_HOST non configuré');
    return fetch(new URL(path, baseUrl), { signal: AbortSignal.timeout(5000) });
  }

  return {
    async ping() {
      try {
        return (await call('/_ping')).ok;
      } catch {
        return false;
      }
    },
    async listServers() {
      const filters = encodeURIComponent(JSON.stringify({ label: ['mcd.managed=true'] }));
      const res = await call(`/containers/json?all=true&filters=${filters}`);
      if (!res.ok) throw new Error(`Docker a répondu ${res.status}`);
      const raw = (await res.json()) as RawContainer[];
      return raw
        .map((c): ServerSummary => ({
          id: c.Labels['mcd.server-id'] ?? c.Id.slice(0, 12),
          name: c.Labels['mcd.server-name'] ?? c.Names[0]?.replace(/^\//, '') ?? c.Id.slice(0, 12),
          containerName: c.Names[0]?.replace(/^\//, '') ?? '',
          image: c.Image,
          state: (STATES as string[]).includes(c.State) ? (c.State as ContainerState) : 'unknown',
          status: c.Status,
          createdAt: new Date(c.Created * 1000).toISOString(),
        }))
        .sort((a, b) => a.id.localeCompare(b.id));
    },
  };
}
