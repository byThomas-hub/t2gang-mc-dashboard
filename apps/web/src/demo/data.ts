/* Données FICTIVES de la vitrine (mode démo). Aucune vraie donnée ici. */
import { PERMISSIONS } from '@mcd/shared';

const now = Date.now();
const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
const H = 3600_000;
const D = 24 * H;

export const me = {
  stage: 'done',
  csrfToken: 'demo',
  user: { id: 1, username: 'thomas', role: 'admin', totpEnabled: true, permissions: [...PERMISSIONS] },
};

export const servers = {
  dockerAvailable: true,
  servers: [{ id: 'main', name: 'Serveur principal', containerName: 'mc-main', image: 'itzg/minecraft-server:latest', state: 'running', status: 'Up 3 hours', createdAt: iso(10 * D) }],
};

export function status() {
  return {
    id: 'main',
    name: 'Serveur principal',
    containerId: 'd3m0c0nta1n3',
    state: 'running',
    health: 'healthy',
    startedAt: iso(3 * H + 12 * 60_000),
    type: 'PAPER',
    version: '26.3',
    requestedVersion: '26.3',
    address: { host: 'play.exemple.fr', port: 25565, custom: 't2gang.exemple.fr' },
    resources: {
      cpuPercent: 38 + Math.round(Math.random() * 20),
      cpuCores: 4,
      memoryUsedBytes: (3.1 + Math.random() * 0.4) * 1024 ** 3,
      memoryAllocatedBytes: 6 * 1024 ** 3,
      memoryLimitBytes: 16 * 1024 ** 3,
    },
    players: { online: 3, max: 20, names: ['ThomAzz', 'Teo', 'Creeper_Hunter'] },
    rconAvailable: true,
    pendingAction: null,
    countdown: { restartMessage: 'Redémarrage du serveur dans $x s', stopMessage: 'Arrêt du serveur dans $x s', mode: 'tellraw' },
  };
}

export const players = {
  running: true,
  whitelistEnabled: true,
  max: 20,
  bannedIps: [],
  players: [
    { uuid: null, name: 'ThomAzz', online: true, onlineSince: iso(52 * 60_000), op: 4, whitelisted: true, ban: null, playTimeSeconds: 312 * 3600, deaths: 4, lastSeen: iso(0) },
    { uuid: null, name: 'Teo', online: true, onlineSince: iso(18 * 60_000), op: 2, whitelisted: true, ban: null, playTimeSeconds: 287 * 3600, deaths: 7, lastSeen: iso(0) },
    { uuid: null, name: 'Creeper_Hunter', online: true, onlineSince: iso(5 * 60_000), op: null, whitelisted: true, ban: null, playTimeSeconds: 96 * 3600, deaths: 12, lastSeen: iso(0) },
    { uuid: null, name: 'Diamond_Digger', online: false, onlineSince: null, op: null, whitelisted: true, ban: null, playTimeSeconds: 140 * 3600, deaths: 2, lastSeen: iso(2 * D) },
    { uuid: null, name: 'Redstone_Rita', online: false, onlineSince: null, op: null, whitelisted: true, ban: null, playTimeSeconds: 61 * 3600, deaths: 1, lastSeen: iso(5 * D) },
    { uuid: null, name: 'Griefer404', online: false, onlineSince: null, op: null, whitelisted: false, ban: { reason: 'TNT au spawn', source: 'ThomAzz', created: iso(12 * D), expires: null }, playTimeSeconds: 2 * 3600, deaths: 0, lastSeen: iso(12 * D) },
  ],
};

const LOG = [
  '[18:02:11] [Server thread/INFO]: Starting minecraft server version 26.3',
  '[18:02:11] [Server thread/INFO]: Loading properties',
  '[18:02:12] [Server thread/INFO]: This server is running Paper version 26.3-273-main',
  '[18:02:14] [Server thread/INFO]: Preparing level "world"',
  '[18:02:21] [Server thread/INFO]: Done (9.812s)! For help, type "help"',
  '[18:02:21] [Server thread/INFO]: RCON running on 0.0.0.0:25575',
  '[18:40:03] [Server thread/INFO]: ThomAzz joined the game',
  '[18:41:17] [Async Chat Thread - #0/INFO]: <ThomAzz> salut le serveur !',
  '[19:02:44] [Server thread/WARN]: Can\'t keep up! Is the server overloaded? Running 2051ms or 41 ticks behind',
  '[19:14:55] [Server thread/INFO]: Teo joined the game',
  '[19:15:02] [Async Chat Thread - #1/INFO]: <Teo> yo, on va au Nether ?',
  '[19:15:09] [Async Chat Thread - #1/INFO]: <ThomAzz> go, j\'ai les potions de feu',
  '[19:27:30] [Server thread/INFO]: Creeper_Hunter joined the game',
  '[19:31:12] [Server thread/INFO]: Teo has made the advancement [We Need to Go Deeper]',
];
export const logLines = LOG;

export const logFiles = {
  files: [
    { name: 'latest.log', kind: 'log', size: 18_432, mtime: iso(60_000) },
    { name: '2026-12-03-1.log.gz', kind: 'log', size: 9_120, mtime: iso(D) },
    { name: '2026-12-02-2.log.gz', kind: 'log', size: 7_840, mtime: iso(2 * D) },
    { name: 'crash-2026-11-28_21.14.03-server.txt', kind: 'crash', size: 6_210, mtime: iso(6 * D) },
  ],
};

export const logContent = (name: string) => ({
  name,
  kind: name.startsWith('crash') ? 'crash' : 'log',
  truncated: false,
  size: 18_432,
  content: name.startsWith('crash')
    ? '---- Minecraft Crash Report ----\n// Exemple de rapport de crash (démo)\n\nDescription: Ticking entity\n\njava.lang.NullPointerException: Cannot invoke "Object.toString()"\n\tat net.minecraft.world.entity.Entity.tick(Entity.java:412)\n\tat net.minecraft.server.level.ServerLevel.tickEntity(ServerLevel.java:802)\n'
    : LOG.join('\n') + '\n',
});

const entry = (id: number, msAgo: number, username: string, category: string, action: string, details: Record<string, unknown> | null = null, ip = '203.0.113.' + (10 + (id % 50))) => ({
  id,
  at: iso(msAgo),
  username,
  ip,
  category,
  action,
  serverId: 'main',
  details,
});

export const audit = {
  nextBefore: null,
  entries: [
    entry(20, 2 * 60_000, 'teo', 'players', 'whitelist-add', { player: 'Redstone_Rita' }),
    entry(19, 11 * 60_000, 'thomas', 'console', 'command', { command: 'time set day' }),
    entry(18, 40 * 60_000, 'automatique', 'backups', 'backup_created', { kind: 'auto' }, ''),
    entry(17, 2 * H, 'thomas', 'settings', 'properties_updated', { changes: [{ key: 'view-distance', before: '10', after: '12' }, { key: 'difficulty', before: 'normal', after: 'hard' }] }),
    entry(16, 3 * H, 'thomas', 'server', 'server_config_updated', { changes: [{ key: 'type', before: 'VANILLA', after: 'PAPER' }], backup: 'a1b2c3d4' }),
    entry(15, 3 * H + 60_000, 'thomas', 'auth', 'login', { method: 'passkey', key: 'Mac' }),
    entry(14, 5 * H, 'teo', 'server', 'restart_scheduled', { delaySeconds: 10 }),
    entry(13, D, 'teo', 'players', 'ban', { player: 'Griefer404', reason: 'TNT au spawn' }),
    entry(12, D + H, 'thomas', 'files', 'uploaded', { paths: ['plugins/EssentialsX.jar'] }),
  ],
};

const snap = (n: number, msAgo: number, kind: string, name: string | null, size = 412) => ({
  id: `${String(n).padStart(8, 'd')}${'e'.repeat(56)}`,
  shortId: `${String(n).padStart(8, 'd')}`,
  time: iso(msAgo),
  kind,
  name,
  createdBy: kind === 'auto' ? 'automatique' : 'thomas',
  sizeBytes: size * 1024 ** 2,
  addedBytes: kind === 'auto' ? 2.4 * 1024 ** 2 : 38 * 1024 ** 2,
  files: 1840,
});

export const backups = {
  available: true,
  job: null,
  lastError: null,
  settings: { autoEnabled: true, intervalHours: 1, retentionDays: 30, manualQuota: 20 },
  repo: {
    sizeBytes: 1.8 * 1024 ** 3,
    external: { configured: true, target: 'b2:t2gang-backups', lastCopyAt: iso(40 * 60_000), lastCopyError: null },
    lastCheckAt: iso(3 * D),
    lastCheckOk: true,
  },
  snapshots: [
    snap(1, 40 * 60_000, 'auto', null),
    snap(2, 100 * 60_000, 'auto', null),
    snap(3, 3 * H, 'pre-change', 'Avant : VANILLA 26.3 → PAPER 26.3'),
    snap(4, 4 * H, 'manual', 'Avant le boss de l’End'),
    snap(5, D, 'auto', null),
    snap(6, 2 * D, 'auto', null),
    snap(7, 4 * D, 'manual', 'Base terminée'),
    snap(8, 9 * D, 'auto', null),
  ],
};

export const schedules = {
  schedules: [
    { id: 1, name: 'Redémarrage quotidien', cron: '0 6 * * *', action: 'restart', payload: '60', onlyIfOnline: true, enabled: true, nextRun: iso(-10 * H), lastRunAt: iso(14 * H), lastStatus: 'ok', lastMessage: 'Compte à rebours lancé (60 s).' },
    { id: 2, name: 'Rappel du vote', cron: '0 */6 * * *', action: 'message', payload: 'Pensez à voter pour le serveur !', onlyIfOnline: true, enabled: true, nextRun: iso(-2 * H), lastRunAt: iso(4 * H), lastStatus: 'ok', lastMessage: 'Message envoyé.' },
    { id: 3, name: 'Sauvegarde du dimanche', cron: '0 5 * * 0', action: 'backup', payload: 'Hebdo', onlyIfOnline: false, enabled: true, nextRun: iso(-2 * D), lastRunAt: iso(5 * D), lastStatus: 'ok', lastMessage: 'Sauvegarde créée.' },
  ],
  window: { enabled: true, stopAt: '03:00', startAt: '10:00', days: [1, 2, 3, 4, 5], onlyIfEmpty: true },
};

export const config = {
  curseforgeKey: false,
  spec: {
    id: 'main',
    name: 'Serveur principal',
    type: 'PAPER',
    version: '26.3',
    loaderVersion: null,
    arclightType: null,
    javaTag: 'latest',
    memory: '6G',
    aikarFlags: true,
    jvmXXOpts: [],
    modpack: null,
    port: 25565,
    extraPorts: [{ port: 24454, protocol: 'udp', label: 'Simple Voice Chat' }],
  },
};

const versionsList = ['26.3', '26.2', '26.1.2', '26.1.1', '26.1', '1.21.11', '1.21.10', '1.21.8', '1.21.4', '1.21.1', '1.20.6', '1.20.4', '1.20.1', '1.19.4', '1.18.2', '1.16.5', '1.12.2'];
export const versions = (type: string) => ({
  versions: versionsList.map((id) => ({ id, stable: true })),
  ...(type === 'FABRIC' || type === 'QUILT' ? { globalLoaders: ['0.20.1', '0.19.2'] } : {}),
  ...(type === 'FORGE' || type === 'NEOFORGE' ? { loaders: { '26.3': type === 'FORGE' ? ['66.1.9', '66.1.4'] : ['26.3.0.119', '26.3.0.118'] } } : {}),
});

export const modpacks = {
  available: true,
  total: 3,
  hits: [
    { platform: 'modrinth', id: 'demo1', slug: 'pack-aventure', title: 'Aventure Fabric (exemple)', description: 'Un modpack d’exemple : exploration, donjons et nouveaux biomes.', icon: null, author: 'démo', downloads: 1_250_000, updated: iso(3 * D), mcVersions: ['26.3'], loaders: ['fabric'], url: 'https://modrinth.com/modpacks' },
    { platform: 'modrinth', id: 'demo2', slug: 'pack-tech', title: 'Tech & Magie (exemple)', description: 'Machines, automatisation et sorts : de quoi tenir des semaines.', icon: null, author: 'démo', downloads: 640_000, updated: iso(9 * D), mcVersions: ['1.21.1'], loaders: ['neoforge'], url: 'https://modrinth.com/modpacks' },
    { platform: 'modrinth', id: 'demo3', slug: 'pack-survie', title: 'Survie+ (exemple)', description: 'La survie vanilla, en un peu plus riche. Léger et compatible.', icon: null, author: 'démo', downloads: 98_000, updated: iso(20 * D), mcVersions: ['26.2'], loaders: ['fabric'], url: 'https://modrinth.com/modpacks' },
  ],
};

export const settings = {
  properties: {
    motd: '§6§lT2GANG §r§7- §cHardcore\n§eEntre potes depuis 2026',
    difficulty: 'hard',
    gamemode: 'survival',
    'force-gamemode': 'false',
    hardcore: 'true',
    'max-players': '20',
    'view-distance': '12',
    'simulation-distance': '10',
    'player-idle-timeout': '0',
    'pause-when-empty-seconds': '60',
    'online-mode': 'true',
    'white-list': 'true',
    'enforce-whitelist': 'true',
    'broadcast-console-to-ops': 'true',
    'broadcast-rcon-to-ops': 'true',
    'log-ips': 'false',
    'allow-flight': 'false',
    'spawn-protection': '16',
    'level-name': 'world',
    'level-seed': '',
    'level-type': 'minecraft:normal',
    'generate-structures': 'true',
    'allow-nether': 'true',
    'enable-query': 'false',
    'query.port': '25565',
    'enable-status': 'true',
    'require-resource-pack': 'false',
  },
  mtime: iso(2 * H),
  locked: ['enable-rcon', 'rcon.port', 'rcon.password', 'server-port', 'server-ip'],
  resourcePack: { url: '', sha1: '', prompt: '', hosted: false },
  iconUrl: null,
  hosting: { type: 'PAPER', version: '26.3', image: 'itzg/minecraft-server:latest', javaVersion: 'jdk-25', memory: '6G', jvmFlags: null, aikarFlags: true },
};

export const files: Record<string, { name: string; type: 'dir' | 'file'; size: number }[]> = {
  '': [
    { name: 'config', type: 'dir', size: 0 },
    { name: 'logs', type: 'dir', size: 0 },
    { name: 'plugins', type: 'dir', size: 0 },
    { name: 'world', type: 'dir', size: 0 },
    { name: 'banned-players.json', type: 'file', size: 214 },
    { name: 'ops.json', type: 'file', size: 236 },
    { name: 'server.properties', type: 'file', size: 1_640 },
    { name: 'whitelist.json', type: 'file', size: 412 },
  ],
  plugins: [
    { name: 'EssentialsX', type: 'dir', size: 0 },
    { name: 'EssentialsX.jar', type: 'file', size: 2_400_000 },
    { name: 'LuckPerms.jar', type: 'file', size: 1_900_000 },
    { name: 'spark.jar', type: 'file', size: 4_100_000 },
  ],
};

export const fileContent: Record<string, string> = {
  'ops.json': JSON.stringify([{ uuid: '00000000-0000-0000-0000-000000000001', name: 'ThomAzz', level: 4, bypassesPlayerLimit: false }, { uuid: '00000000-0000-0000-0000-000000000002', name: 'Teo', level: 2, bypassesPlayerLimit: false }], null, 2),
  'whitelist.json': JSON.stringify([{ uuid: '00000000-0000-0000-0000-000000000001', name: 'ThomAzz' }, { uuid: '00000000-0000-0000-0000-000000000002', name: 'Teo' }], null, 2),
  'banned-players.json': JSON.stringify([{ name: 'Griefer404', reason: 'TNT au spawn', source: 'ThomAzz' }], null, 2),
  'server.properties': '#Minecraft server properties (démo)\ndifficulty=hard\nhardcore=true\nmax-players=20\nmotd=\\u00a76\\u00a7lT2GANG\nview-distance=12\nwhite-list=true\n',
};

// ── Marketplace (étape 7) ─────────────────────────────────────────────
const ago = (days: number) => new Date(Date.now() - days * 864e5).toISOString();
const mrIcon = (id: string) => `https://cdn.modrinth.com/data/${id}/icon.png`;
export const marketProfile = {
  serverType: 'PAPER',
  mcVersion: '26.3',
  targets: [
    { kind: 'plugin', loaders: ['paper', 'spigot', 'bukkit'], dir: 'plugins' },
    { kind: 'datapack', loaders: ['datapack'], dir: 'world/datapacks' },
  ],
  curseforge: false,
  backups: true,
  running: true,
  modpack: false,
};
const src = (projectId: string, title: string, slug: string, versionName: string) => ({
  platform: 'modrinth',
  projectId,
  versionId: `v-${slug}`,
  title,
  slug,
  icon: null,
  versionName,
  url: `https://modrinth.com/plugin/${slug}`,
});
export const marketInstalled = {
  profile: marketProfile,
  checked: true,
  items: [
    { kind: 'plugin', fileName: 'EssentialsX-2.21.2.jar', enabled: true, size: 1_480_000, mtime: ago(12), source: src('hXiIvTyT', 'EssentialsX', 'essentialsx', '2.21.2'), update: null },
    { kind: 'plugin', fileName: 'LuckPerms-Bukkit-5.5.17.jar', enabled: true, size: 2_300_000, mtime: ago(20), source: src('Vebnzrzj', 'LuckPerms', 'luckperms', '5.5.17'), update: { versionId: 'lp-new', versionName: '5.5.20' } },
    { kind: 'plugin', fileName: 'multiverse-core-5.8.2.jar', enabled: true, size: 4_631_727, mtime: ago(3), source: src('3wmN97b8', 'Multiverse-Core', 'multiverse-core', '5.8.2'), update: null },
    { kind: 'plugin', fileName: 'Chunky-Bukkit-1.4.40.jar', enabled: false, size: 420_000, mtime: ago(30), source: src('fALzjamp', 'Chunky', 'chunky', '1.4.40'), update: null },
    { kind: 'plugin', fileName: 'vieux-plugin-maison.jar', enabled: true, size: 52_000, mtime: ago(60), source: null, update: null },
    { kind: 'datapack', fileName: 'veinminer-1.3.6.zip', enabled: true, size: 38_000, mtime: ago(2), source: { ...src('veinmine', 'VeinMiner', 'veinminer', '1.3.6'), url: 'https://modrinth.com/datapack/veinminer' }, update: null },
  ],
};
export const marketHits = (kind: string) => ({
  available: true,
  total: 4,
  hits: (kind === 'datapack'
    ? [
        ['terralith', 'Terralith', 'Explore près de 100 nouveaux biomes, uniquement avec la génération vanilla.', 'Stardust Labs', 9_800_000],
        ['veinminer', 'VeinMiner', 'Mine un filon entier en cassant un seul bloc.', 'MiraculixxT', 1_200_000],
        ['dungeons-and-taverns', 'Dungeons and Taverns', 'De nouvelles structures à explorer.', 'nova_wostra', 5_400_000],
      ]
    : [
        ['luckperms', 'LuckPerms', 'Gestion des permissions et des grades.', 'Luck', 3_100_000],
        ['essentialsx', 'EssentialsX', 'Les commandes de base : /home, /spawn, /tpa…', 'EssentialsX Team', 2_700_000],
        ['multiverse-portals', 'Multiverse-Portals', 'Des portails entre plusieurs mondes.', 'Multiverse', 640_000],
        ['chunky', 'Chunky', 'Prégénère le monde pour éviter le lag.', 'pop4959', 1_900_000],
      ]
  ).map(([slug, title, description, author, downloads]) => ({
    platform: 'modrinth',
    id: slug,
    slug,
    title,
    description,
    icon: null,
    author,
    downloads,
    updated: ago(5),
    url: `https://modrinth.com/${kind}/${slug}`,
    installed: ['luckperms', 'essentialsx', 'chunky', 'veinminer'].includes(slug as string),
  })),
});
export const marketVersions = (project: string) => ({
  versions: ['2.4.1', '2.4.0', '2.3.2'].map((n, i) => ({
    id: `${project}-${n}`,
    name: n,
    versionNumber: n,
    mcVersions: i === 2 ? ['26.1', '26.2'] : ['26.2', '26.3'],
    loaders: ['paper', 'spigot'],
    date: ago(4 + i * 20),
    channel: 'release',
    fileName: `${project}-${n}.jar`,
    size: 380_000,
    downloadable: true,
    dependencies: [],
    compatible: i !== 2,
  })),
});
export const marketPlan = (projectId: string, versionId: string | null) => ({
  kind: 'plugin',
  items: [
    { projectId, title: projectId, icon: null, versionId: versionId ?? 'x', versionName: versionId?.split('-').pop() ?? '2.4.1', fileName: `${projectId}.jar`, size: 380_000, reason: 'requested', replaces: null },
    ...(projectId === 'multiverse-portals'
      ? [{ projectId: 'multiverse-core', title: 'Multiverse-Core', icon: null, versionId: 'mvc', versionName: '5.8.2', fileName: 'multiverse-core-5.8.2.jar', size: 4_631_727, reason: 'dependency', replaces: null }]
      : []),
  ],
  satisfied: [],
  warnings: [],
  backupFirst: false,
});
export const marketHistory = {
  entries: [
    { id: 4, at: ago(0.1), by: 'thomas', action: 'update', kind: 'plugin', summary: 'Mise à jour de Multiverse-Core 5.8.2', added: ['multiverse-core-5.8.2.jar'], removed: ['multiverse-core-5.8.1.jar'], backup: null, canRollback: true },
    { id: 3, at: ago(2), by: 'thomas', action: 'install', kind: 'datapack', summary: 'Installation de VeinMiner 1.3.6', added: ['veinminer-1.3.6.zip'], removed: [], backup: '771fd3d1', canRollback: true },
    { id: 2, at: ago(12), by: 'teo', action: 'install', kind: 'plugin', summary: 'Installation de EssentialsX 2.21.2', added: ['EssentialsX-2.21.2.jar'], removed: [], backup: null, canRollback: false },
    { id: 1, at: ago(20), by: 'thomas', action: 'install', kind: 'plugin', summary: 'Installation de LuckPerms 5.5.17', added: ['LuckPerms-Bukkit-5.5.17.jar'], removed: [], backup: null, canRollback: false },
  ],
};

// ── Monitoring (étape 8) ──────────────────────────────────────────────
const RANGE_MS: Record<string, number> = { '1h': 3600e3, '6h': 6 * 3600e3, '24h': 86400e3, '7d': 7 * 86400e3 };
function wave(t: number, period: number, amp: number, base: number) {
  return base + amp * Math.sin((t / period) * Math.PI * 2) + amp * 0.3 * Math.sin((t / (period / 7)) * Math.PI * 2);
}
export function metrics(range: string) {
  const span = RANGE_MS[range] ?? 3600e3;
  const step = Math.max(30e3, span / 300);
  const now = Date.now();
  const crashAt = now - span * 0.35;
  const points = [];
  for (let t = now - span; t <= now; t += step) {
    const off = t > crashAt && t < crashAt + span * 0.02; // quelques minutes éteint après le plantage
    if (off) continue;
    const evening = wave(t, 86400e3, 1, 1.2);
    const players = Math.max(0, Math.round(evening * 2 + (Math.sin(t / 7e5) > 0.6 ? 1 : 0)));
    const lag = t > now - span * 0.6 && t < now - span * 0.55;
    const mspt = Math.max(0.4, wave(t, 9e5, 4, 9 + players * 3) + (lag ? 45 : 0));
    points.push({
      t: Math.round(t / step) * step,
      cpu: Math.round(Math.max(3, wave(t, 6e5, 12, 28 + players * 9)) * 10) / 10,
      mem: Math.round((2.6 + players * 0.18 + 0.25 * Math.sin(t / 4e5)) * 1024 ** 3),
      memLimit: 6 * 1024 ** 3,
      players,
      tps: Math.min(20, Math.round((1000 / mspt) * 10) / 10),
      mspt: Math.round(mspt * 100) / 100,
    });
  }
  return {
    range,
    points,
    interval: step / 1000,
    events: [
      { t: crashAt, kind: 'crash', detail: 'code de sortie 1', crash: demoCrash(crashAt) },
      { t: crashAt + span * 0.02, kind: 'start', detail: null },
    ],
  };
}
export const notifications = {
  webhookSet: true,
  webhookHint: 'https://discord.com/api/webhooks/1234567890/…k3Yz',
  events: {
    server_crash: true,
    server_start: true,
    server_stop: true,
    player_join: true,
    player_leave: false,
    tps_low: true,
    memory_high: true,
    disk_low: true,
    power_action: false,
    backup_failed: true,
    backup_ok: false,
    config_change: true,
    marketplace: true,
    schedule_failed: true,
    login: false,
  },
  thresholds: { tps: 15, memoryPercent: 90, diskPercent: 90 },
  lastError: null,
  lastSentAt: Date.now() - 42 * 60e3,
};
export function host(range: string) {
  const m = metrics(range);
  return {
    cpuPercent: 23.5,
    cores: 4,
    memUsed: 5.1 * 1024 ** 3,
    memTotal: 8 * 1024 ** 3,
    load: [0.82, 0.74, 0.69],
    uptimeSeconds: 19 * 86400 + 4 * 3600,
    disks: [
      { label: 'Serveurs', used: 31 * 1024 ** 3, total: 80 * 1024 ** 3 },
      { label: 'Sauvegardes', used: 12 * 1024 ** 3, total: 40 * 1024 ** 3 },
    ],
    points: m.points.map((p) => ({ t: p.t, cpu: Math.round((p.cpu! / 4 + 6) * 10) / 10, mem: p.mem! + 1.9 * 1024 ** 3, memTotal: 8 * 1024 ** 3 })),
  };
}

// ── Utilisateurs (étape 9) ────────────────────────────────────────────
export const users = {
  users: [
    { id: 1, username: 'thomas', role: 'admin', totpEnabled: true, passkeys: 1, createdAt: Date.now() - 20 * 864e5, lastSeenAt: Date.now() - 60e3, sessions: 2, locked: false, isMe: true },
    { id: 2, username: 'teo', role: 'moderator', totpEnabled: false, passkeys: 1, createdAt: Date.now() - 20 * 864e5, lastSeenAt: Date.now() - 5 * 3600e3, sessions: 1, locked: false, isMe: false },
    { id: 3, username: 'copain', role: 'viewer', totpEnabled: false, passkeys: 0, createdAt: Date.now() - 3 * 864e5, lastSeenAt: null, sessions: 0, locked: false, isMe: false },
  ],
};

export function demoCrash(t: number) {
  return {
    id: 1,
    t,
    cause: 'out-of-memory',
    title: 'Mémoire insuffisante',
    explanation: 'Java a manqué de mémoire. Fréquent avec des mods, une grande carte ou beaucoup de joueurs.',
    fix: 'Augmente la mémoire dans Paramètres › Hébergement (4 Go minimum pour un modpack), ou retire des mods lourds.',
    evidence: '[21:14:02] [Server thread/ERROR]: Encountered an unexpected exception\njava.lang.OutOfMemoryError: Java heap space\n\tat net.minecraft.world.level.chunk...',
    causedBy: null,
    source: 'crash-reports/crash-2026-12-03_21.14.02-server.txt + logs',
  };
}
export const crashes = () => ({ crashes: [demoCrash(Date.now() - 3 * 3600e3)] });

// ── Serveurs (étape 9) ────────────────────────────────────────────────
const demoSpec = (id: string, name: string, type: string, port: number, memory: string) => ({
  id, name, type, version: '26.3', loaderVersion: null, arclightType: null, javaTag: 'latest', memory, aikarFlags: true, jvmXXOpts: [], modpack: null, port, extraPorts: [],
});
export const serversAdmin = { servers: [demoSpec('main', 'Serveur principal', 'PAPER', 25565, '6G'), demoSpec('creatif', 'Créatif', 'VANILLA', 25566, '2G')] };
