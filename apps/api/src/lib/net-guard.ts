import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * Protection SSRF : le dashboard ne doit jamais aller chercher une URL qui pointe
 * vers le réseau interne (socket-proxy, RCON, la box, 169.254.169.254…).
 */
function isPrivate(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    return (
      a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
    );
  }
  const v6 = ip.toLowerCase();
  if (v6 === '::1' || v6 === '::') return true;
  if (v6.startsWith('::ffff:')) return isPrivate(v6.slice(7));
  return v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80') || v6.startsWith('ff');
}

export async function assertPublicHttpsUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Adresse invalide.');
  }
  if (url.protocol !== 'https:') throw new Error('Seules les adresses https:// sont acceptées.');
  if (url.username || url.password) throw new Error('Adresse avec identifiants refusée.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  if (addresses.length === 0) throw new Error('Nom de domaine introuvable.');
  if (addresses.some(isPrivate)) throw new Error('Adresse interne refusée.');
  return url;
}

/** Télécharge une URL publique (https, redirections revérifiées) avec une taille maximale. */
export async function fetchPublic(raw: string, maxBytes: number, onChunk: (chunk: Uint8Array) => void, opts: { allowHosts?: string[] } = {}) {
  let current = raw;
  for (let hop = 0; hop < 4; hop++) {
    const url = await assertPublicHttpsUrl(current);
    // Liste blanche (marketplace) : chaque redirection doit rester chez un hébergeur connu
    if (opts.allowHosts && !opts.allowHosts.includes(url.hostname)) throw new Error(`Téléchargement refusé : ${url.hostname} n’est pas un hébergeur autorisé.`);
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(90_000), headers: { 'user-agent': 'T2GANG-MC-Dashboard/1.0' } });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      current = new URL(res.headers.get('location')!, url).toString();
      continue;
    }
    if (!res.ok || !res.body) throw new Error(`Le serveur distant a répondu ${res.status}.`);
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > maxBytes) throw new Error('Fichier trop volumineux.');
    let total = 0;
    for await (const chunk of res.body) {
      total += chunk.length;
      if (total > maxBytes) throw new Error('Fichier trop volumineux.');
      onChunk(chunk);
    }
    return { bytes: total, finalUrl: url.toString() };
  }
  throw new Error('Trop de redirections.');
}
