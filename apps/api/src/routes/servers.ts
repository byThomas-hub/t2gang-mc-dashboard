import type { FastifyInstance } from 'fastify';
import type { ServersResponse } from '@mcd/shared';
import type { DockerClient } from '../lib/docker.js';

export function registerServerRoutes(app: FastifyInstance, docker: DockerClient) {
  app.get('/api/servers', { config: { access: { kind: 'permission', permission: 'server.view' } } }, async (req) => {
    try {
      return { dockerAvailable: true, servers: await docker.listServers() } satisfies ServersResponse;
    } catch (err) {
      req.log.warn({ err: (err as Error).message }, 'Docker injoignable');
      return { dockerAvailable: false, servers: [] } satisfies ServersResponse;
    }
  });
}
