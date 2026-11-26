import type { ApiError } from '@mcd/shared';

let csrfToken: string | undefined;
export const setCsrfToken = (token: string | undefined) => {
  csrfToken = token;
};
export const getCsrfToken = () => csrfToken;

export class ApiRequestError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Appel à l'API : envoie le cookie de session et, pour les modifications, le jeton CSRF. */
export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const method = init.method ?? 'GET';
  const headers: Record<string, string> = {};
  let body: string | undefined;
  if (method !== 'GET') {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(init.body ?? {});
    if (csrfToken) headers['x-csrf-token'] = csrfToken;
  }

  let res: Response;
  try {
    res = await fetch(path, { method, headers, body, credentials: 'same-origin' });
  } catch {
    throw new ApiRequestError(0, 'network', 'Impossible de joindre le dashboard. Vérifie ta connexion.');
  }
  const data = (await res.json().catch(() => undefined)) as (T & Partial<ApiError>) | undefined;
  if (!res.ok) {
    throw new ApiRequestError(res.status, data?.error ?? 'unknown', data?.message ?? `Erreur ${res.status}`);
  }
  const token = (data as { csrfToken?: unknown } | undefined)?.csrfToken;
  if (typeof token === 'string') setCsrfToken(token);
  return data as T;
}
