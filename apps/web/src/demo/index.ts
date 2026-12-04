/**
 * Mode VITRINE : l'interface réelle, branchée sur des données fictives.
 * Les appels /api sont interceptés et la console en direct est simulée.
 * Aucune donnée réelle, aucune modification possible. Compilé seulement avec VITE_DEMO=1.
 */
import * as data from './data';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const blocked = () => json({ error: 'demo', message: 'Mode démo : rien n’est enregistré. Le vrai dashboard fait cette action pour de bon.' }, 403);

function route(method: string, url: URL, body?: Record<string, unknown>): Response {
  const p = url.pathname;
  if (method !== 'GET') {
    // La « connexion » et la déconnexion ne font rien en démo
    if (p === '/api/auth/logout') return json({ ok: true });
    // Le plan d'installation ne modifie rien : on le montre
    if (p === '/api/servers/main/crashes/analyze') return json({ ...data.demoCrash(Date.now()), cause: 'unknown', title: 'Cause non reconnue' });
    if (p === '/api/servers/main/market/plan') return json(data.marketPlan(String(body?.projectId ?? 'plugin'), (body?.versionId as string) ?? null));
    return blocked();
  }
  if (p === '/api/auth/me') return json(data.me);
  if (p === '/api/auth/passkeys') return json({ passkeys: [{ id: 'demo', name: 'Mac', synced: true, createdAt: new Date(Date.now() - 864e5 * 6).toISOString(), lastUsedAt: new Date().toISOString() }] });
  if (p === '/api/servers') return json(data.servers);
  if (p === '/api/audit') return json(data.audit);
  if (p === '/api/notifications') return json(data.notifications);
  if (p === '/api/users') return json(data.users);
  if (p === '/api/servers-admin') return json(data.serversAdmin);
  if (p === '/api/host') return json(data.host(url.searchParams.get('range') ?? '24h'));
  if (p.startsWith('/api/versions/')) return json(data.versions(p.split('/').pop()!.toUpperCase()));
  if (p === '/api/modpacks/search') return json(data.modpacks);
  if (/^\/api\/modpacks\/modrinth\/[^/]+\/versions$/.test(p)) {
    return json({ versions: [{ id: 'dEmOvErS', name: 'Version 2.4.1 (exemple)', mcVersions: ['26.3'], loaders: ['fabric'], date: new Date().toISOString(), channel: 'release' }] });
  }

  const m = /^\/api\/servers\/main(\/.*)?$/.exec(p);
  if (m) {
    const rest = m[1] ?? '';
    if (rest === '/status') return json(data.status());
    if (rest === '/players') return json(data.players);
    if (rest === '/logs') return json(data.logFiles);
    if (rest === '/logs/file') return json(data.logContent(url.searchParams.get('name') ?? 'latest.log'));
    if (rest === '/backups') return json(data.backups);
    if (/^\/backups\/[^/]+\/files$/.test(rest)) {
      return json({ entries: [{ name: 'world', path: 'world', type: 'dir', size: null }, { name: 'plugins', path: 'plugins', type: 'dir', size: null }, { name: 'server.properties', path: 'server.properties', type: 'file', size: 1640 }] });
    }
    if (rest === '/schedules') return json(data.schedules);
    if (rest === '/config') return json(data.config);
    if (rest === '/settings') return json(data.settings);
    if (rest === '/trash') return json({ items: [] });
    if (rest === '/files') {
      const path = url.searchParams.get('path') ?? '';
      const entries = (data.files[path] ?? []).map((e) => ({ ...e, path: path ? `${path}/${e.name}` : e.name, mtime: new Date(Date.now() - 36e5).toISOString() }));
      return json({ path, entries });
    }
    if (rest === '/files/content') {
      const path = url.searchParams.get('path') ?? '';
      const content = data.fileContent[path];
      if (content === undefined) return json({ error: 'demo', message: 'Fichier non disponible dans la démo.' }, 404);
      return json({ path, content, mtime: new Date().toISOString(), size: content.length });
    }
    if (rest === '/files/size') return json({ bytes: 412 * 1024 ** 2, files: 1840, truncated: false });
    if (rest === '/files/search') return json({ results: [] });
    if (rest === '/crashes') return json(data.crashes());
    if (rest === '/livemap-status') return json({ supported: true, serverType: 'PAPER', installed: false, configPath: null, acceptDownload: null, running: true, reachable: false });
    if (rest === '/metrics') return json(data.metrics(url.searchParams.get('range') ?? '1h'));
    if (rest === '/market/installed') return json(data.marketInstalled);
    if (rest === '/market/search') return json(data.marketHits(url.searchParams.get('kind') ?? 'plugin'));
    if (rest === '/market/versions') return json(data.marketVersions(url.searchParams.get('project') ?? 'plugin'));
    if (rest === '/market/history') return json(data.marketHistory);
  }
  if (p.startsWith('/api/')) return json({ error: 'demo', message: 'Non disponible dans la démo.' }, 404);
  return new Response('', { status: 404 });
}

const realFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.origin);
  if (url.origin === location.origin && url.pathname.startsWith('/api/')) {
    await new Promise((r) => setTimeout(r, 120 + Math.random() * 180)); // un peu de latence réaliste
    let body: Record<string, unknown> | undefined;
    try {
      body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    } catch {
      body = undefined;
    }
    return route((init?.method ?? 'GET').toUpperCase(), url, body);
  }
  return realFetch(input, init);
};

// Les envois de fichiers (XMLHttpRequest) sont aussi bloqués
const RealXHR = window.XMLHttpRequest;
window.XMLHttpRequest = class extends RealXHR {
  private demoUrl = '';
  override open(method: string, url: string | URL, ...rest: unknown[]) {
    this.demoUrl = String(url);
    // @ts-expect-error signature variable de XMLHttpRequest.open
    super.open(method, url, ...rest);
  }
  override send() {
    if (this.demoUrl.startsWith('/api/')) {
      Object.defineProperty(this, 'status', { value: 403 });
      Object.defineProperty(this, 'responseText', { value: JSON.stringify({ message: 'Mode démo : rien n’est enregistré.' }) });
      setTimeout(() => this.onload?.(new ProgressEvent('load')), 300);
      return;
    }
    super.send();
  }
} as typeof XMLHttpRequest;

// ── Console en direct simulée ──────────────────────────────────────────
const CHAT = [
  '<Teo> quelqu’un a de la redstone ?',
  '<ThomAzz> dans le coffre de la base',
  '<Creeper_Hunter> j’ai trouvé un village !',
  '<Teo> gg',
  '<ThomAzz> on fait un raid ce soir ?',
];
const EVENTS = [
  'Creeper_Hunter has made the advancement [Monster Hunter]',
  'Teo was slain by Zombie',
  'Diamond_Digger joined the game',
  'Diamond_Digger left the game',
  'Saving the game (this may take a moment!)',
  'Saved the game',
];
const stamp = () => {
  const d = new Date();
  return `[${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}]`;
};

class DemoSocket extends EventTarget {
  static readonly OPEN = 1;
  readonly OPEN = 1;
  readyState = 0;
  onopen: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onclose: ((e: CloseEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  private timer?: ReturnType<typeof setInterval>;

  constructor(public url: string) {
    super();
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.(new Event('open'));
      const now = new Date().toISOString();
      this.emit({ type: 'backlog', lines: data.logLines.map((text) => ({ ts: now, text })) });
      this.timer = setInterval(() => {
        const chat = Math.random() < 0.6;
        const text = chat
          ? `${stamp()} [Async Chat Thread - #0/INFO]: ${CHAT[Math.floor(Math.random() * CHAT.length)]}`
          : `${stamp()} [Server thread/INFO]: ${EVENTS[Math.floor(Math.random() * EVENTS.length)]}`;
        this.emit({ type: 'lines', lines: [{ ts: new Date().toISOString(), text }] });
      }, 4500);
    }, 200);
  }

  private emit(msg: unknown) {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(msg) }));
  }

  send() {}
  ping() {}
  close() {
    clearInterval(this.timer);
    this.readyState = 3;
    this.onclose?.(new CloseEvent('close', { code: 1000 }));
  }
}
const RealWebSocket = window.WebSocket;
window.WebSocket = function (url: string | URL, protocols?: string | string[]) {
  if (String(url).includes('/api/')) return new DemoSocket(String(url)) as unknown as WebSocket;
  return new RealWebSocket(url, protocols);
} as unknown as typeof WebSocket;

// ── Bandeau « démo » ──────────────────────────────────────────────────
const banner = document.createElement('div');
banner.className = 'demo-banner';
banner.innerHTML =
  '<strong>Démo</strong> · données fictives, rien n’est enregistré · <a href="https://github.com/byThomas-hub/t2gang-mc-dashboard" target="_blank" rel="noopener">Code sur GitHub</a>';
document.body.prepend(banner);
document.documentElement.classList.add('is-demo');
