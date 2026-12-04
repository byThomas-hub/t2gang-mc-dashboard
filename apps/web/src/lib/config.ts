import type { ServerSpec } from '@mcd/shared';
import { api, ApiRequestError } from './api';

export interface ConfigResponse {
  spec: ServerSpec;
  curseforgeKey: boolean;
}

export const getConfig = (serverId: string) => api<ConfigResponse>(`/api/servers/${encodeURIComponent(serverId)}/config`);

/**
 * Applique des changements. Si le serveur répond « retour en arrière, confirme »
 * (409), on demande à l'utilisateur via `confirmDowngrade`.
 */
export async function patchConfig(
  serverId: string,
  changes: Partial<ServerSpec>,
  confirmDowngrade: (message: string) => Promise<boolean>,
): Promise<{ spec: ServerSpec; changed: string[]; backup: string | null } | null> {
  const url = `/api/servers/${encodeURIComponent(serverId)}/config`;
  try {
    return await api(url, { method: 'PATCH', body: { changes } });
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 409 && /Retour en arrière/.test(err.message)) {
      if (!(await confirmDowngrade(err.message))) return null;
      return api(url, { method: 'PATCH', body: { changes, confirmDowngrade: true } });
    }
    throw err;
  }
}
