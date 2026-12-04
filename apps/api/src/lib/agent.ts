import type { ServerSpec } from '@mcd/shared';

/** Client de l'agent (réseau interne + jeton). */
export interface AgentClient {
  list(): Promise<{ servers: ServerSpec[]; curseforgeKey: boolean }>;
  apply(spec: ServerSpec, create?: boolean): Promise<{ ok: true } | { ok: false; error: string; log?: string }>;
  remove(id: string): Promise<{ ok: true } | { ok: false; error: string; status: number }>;
}

export class AgentError extends Error {
  constructor(
    message: string,
    public status = 502,
  ) {
    super(message);
  }
}

export function createAgentClient(url: string | undefined, token: string | undefined): AgentClient | null {
  if (!url || !token) return null;
  const call = async (method: string, path: string, body?: unknown, timeoutMs = 20_000) => {
    let res: Response;
    try {
      res = await fetch(new URL(path, url), {
        method,
        headers: { 'x-agent-token': token, 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new AgentError('L’agent est injoignable (service « agent » arrêté ?).', 503);
    }
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: res.status, data };
  };
  return {
    async list() {
      const r = await call('GET', '/servers');
      if (r.status !== 200) throw new AgentError(String(r.data.error ?? 'Réponse inattendue de l’agent.'));
      return r.data as unknown as { servers: ServerSpec[]; curseforgeKey: boolean };
    },
    async apply(spec, create = false) {
      // Le premier démarrage d'un nouveau type peut télécharger beaucoup : délai large
      const r = await call(create ? 'POST' : 'PUT', `/servers/${encodeURIComponent(spec.id)}`, spec, 15 * 60_000);
      if (r.status === 200) return { ok: true };
      return { ok: false, error: String(r.data.error ?? `Erreur ${r.status}`), log: typeof r.data.log === 'string' ? r.data.log : undefined };
    },
    async remove(id) {
      const r = await call('DELETE', `/servers/${encodeURIComponent(id)}`, undefined, 3 * 60_000);
      if (r.status === 200) return { ok: true };
      return { ok: false, error: String(r.data.error ?? `Erreur ${r.status}`), status: r.status };
    },
  };
}
