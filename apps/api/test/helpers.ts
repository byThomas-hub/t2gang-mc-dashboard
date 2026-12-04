import type { ContainerState, PowerAction } from '@mcd/shared';
import type { DockerClient } from '../src/lib/docker.js';
import type { Rcon, RconFactory } from '../src/lib/servers.js';

/** Faux Docker : un serveur « main », dont l'état change avec les actions. */
export function createFakeDocker() {
  const state = { value: 'running' as ContainerState, calls: [] as PowerAction[], logLines: [] as string[] };
  const docker: DockerClient = {
    ping: async () => true,
    listServers: async () => [
      {
        id: 'main',
        name: 'Serveur principal',
        containerName: 'mc-main',
        image: 'itzg/minecraft-server:latest',
        state: state.value,
        status: 'Up 2 hours',
        createdAt: new Date(0).toISOString(),
      },
    ],
    findServer: async (id) =>
      id === 'main'
        ? {
            containerId: 'abcdef1234567890',
            summary: {
              id: 'main',
              name: 'Serveur principal',
              containerName: 'mc-main',
              image: 'itzg/minecraft-server:latest',
              state: state.value,
              status: 'Up',
              createdAt: new Date(0).toISOString(),
            },
          }
        : null,
    inspect: async () => ({
      id: 'abcdef1234567890',
      name: 'mc-main',
      state: state.value,
      health: 'healthy',
      startedAt: state.value === 'running' ? '2026-11-20T10:00:00Z' : null,
      tty: true,
      env: { TYPE: 'VANILLA', VERSION: 'LATEST', MEMORY: '2G' },
      labels: {},
      hostPort: 25565,
      nanoCpus: 0,
      memoryLimit: 0,
      exitCode: state.value === 'running' ? null : 0,
    }),
    stats: async () => ({ cpuPercent: 42.42, cpuCores: 8, memoryUsed: 1024 ** 3, memoryLimit: 8 * 1024 ** 3 }),
    power: async (_id, action) => {
      state.calls.push(action);
      state.value = action === 'start' || action === 'restart' ? 'running' : 'exited';
    },
    logs: async () =>
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(state.logLines.join('\n') + (state.logLines.length ? '\n' : '')));
          c.close();
        },
      }),
  };
  return { docker, state };
}

/** Faux RCON : enregistre les commandes et répond comme Minecraft. */
export function createFakeRcon() {
  const sent: string[] = [];
  const factory: RconFactory = (): Rcon => ({
    send: async (cmd) => {
      sent.push(cmd);
      if (cmd === 'list') return 'There are 1 of a max of 20 players online: Teo';
      return `ok: ${cmd}`;
    },
    close: () => undefined,
  });
  return { factory, sent };
}
