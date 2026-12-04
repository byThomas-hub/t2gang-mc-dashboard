/**
 * Configuration d'un serveur Minecraft, telle que l'agent la transforme en
 * service Docker Compose. C'est un modèle TYPÉ : jamais de texte libre (env,
 * YAML) n'est accepté, chaque champ est vérifié par `validateServerSpec`,
 * côté dashboard ET côté agent.
 */

export const SERVER_TYPES = ['VANILLA', 'PAPER', 'PURPUR', 'FOLIA', 'SPIGOT', 'FABRIC', 'QUILT', 'FORGE', 'NEOFORGE', 'ARCLIGHT'] as const;
export type ServerType = (typeof SERVER_TYPES)[number];

export const SERVER_TYPE_INFO: Record<ServerType, { label: string; kind: 'vanilla' | 'plugins' | 'mods' | 'hybrid'; description: string; loaderVar?: string }> = {
  VANILLA: { label: 'Vanilla', kind: 'vanilla', description: 'Le serveur officiel de Mojang, sans plugins ni mods.' },
  PAPER: { label: 'Paper', kind: 'plugins', description: 'Rapide et stable, pour les plugins Bukkit/Spigot/Paper.' },
  PURPUR: { label: 'Purpur', kind: 'plugins', description: 'Paper avec encore plus d’options de configuration.' },
  FOLIA: { label: 'Folia', kind: 'plugins', description: 'Paper multi-thread, pour les gros serveurs (plugins compatibles requis).' },
  SPIGOT: { label: 'Spigot', kind: 'plugins', description: 'Le classique des plugins (compilé au premier démarrage, plus lent).' },
  FABRIC: { label: 'Fabric', kind: 'mods', description: 'Mods légers, souvent les premiers à jour.', loaderVar: 'FABRIC_LOADER_VERSION' },
  QUILT: { label: 'Quilt', kind: 'mods', description: 'Dérivé de Fabric, compatible avec la plupart de ses mods.', loaderVar: 'QUILT_LOADER_VERSION' },
  FORGE: { label: 'Forge', kind: 'mods', description: 'Le chargeur de mods historique, pour les gros mods.', loaderVar: 'FORGE_VERSION' },
  NEOFORGE: { label: 'NeoForge', kind: 'mods', description: 'La suite moderne de Forge.', loaderVar: 'NEOFORGE_VERSION' },
  ARCLIGHT: { label: 'Arclight', kind: 'hybrid', description: 'Mods ET plugins sur le même serveur (hybride).' },
};

export const JAVA_TAGS = ['latest', 'java25', 'java21', 'java17', 'java11', 'java8'] as const;
export type JavaTag = (typeof JAVA_TAGS)[number];

export type ModpackSpec =
  | { platform: 'modrinth'; project: string; version: string | null }
  | { platform: 'curseforge'; slug: string; fileId: number | null }
  | { platform: 'ftb'; packId: number; versionId: number | null };

export interface ExtraPort {
  port: number; // port public = port interne
  protocol: 'tcp' | 'udp';
  label: string;
}

export interface ServerSpec {
  id: string;
  name: string;
  type: ServerType;
  version: string; // version de Minecraft, toujours explicite (pas LATEST : pas de mise à jour surprise)
  loaderVersion: string | null; // FORGE_VERSION, NEOFORGE_VERSION, FABRIC_LOADER_VERSION…
  arclightType: 'NEOFORGE' | 'FORGE' | 'FABRIC' | null;
  javaTag: JavaTag;
  memory: string; // « 4G », « 2048M »
  aikarFlags: boolean;
  jvmXXOpts: string[]; // options -XX supplémentaires, une par entrée
  modpack: ModpackSpec | null;
  port: number; // port public du jeu
  extraPorts: ExtraPort[];
}

export const SERVER_SPEC_ID_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;
const VERSION_RE = /^\d+\.\d+(\.\d+)?(-(pre|rc)-?\d+)?$|^\d{2}w\d{2}[a-z]$/i;
const LOADER_RE = /^[0-9][0-9A-Za-z.+-]{0,40}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const MR_VERSION_RE = /^[A-Za-z0-9]{8}$|^[0-9][0-9A-Za-z.+-]{0,40}$/;
const XX_RE = /^-XX:[+-]?[A-Za-z][A-Za-z0-9]{1,60}(=[A-Za-z0-9.%:_-]{1,40})?$/;

/** Mémoire max raisonnable pour un VPS : 32 Go. */
export function parseMemoryMb(m: string): number | null {
  const r = /^(\d{1,5})([MG])$/.exec(m);
  if (!r) return null;
  return Number(r[1]) * (r[2] === 'G' ? 1024 : 1);
}

/** Java conseillé pour une version de Minecraft. */
export function javaFor(mcVersion: string): JavaTag {
  const [major = 0, minor = 0, patch = 0] = mcVersion.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  if (major >= 26) return 'latest';
  if (major === 1 && (minor > 20 || (minor === 20 && patch >= 5))) return 'java21';
  if (major === 1 && minor >= 17) return 'java17';
  return 'java8';
}

/** Compare deux versions de Minecraft (« 26.3 » > « 1.21.11 »). */
export function compareMcVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Valide et normalise une configuration. Renvoie une erreur lisible au premier problème. */
export function validateServerSpec(input: unknown): { ok: true; spec: ServerSpec } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });
  if (!input || typeof input !== 'object') return fail('Configuration manquante.');
  const s = input as Record<string, unknown>;
  const str = (k: string) => (typeof s[k] === 'string' ? (s[k] as string).trim() : '');

  const id = str('id');
  if (!SERVER_SPEC_ID_RE.test(id)) return fail('Identifiant de serveur invalide (minuscules, chiffres, tirets).');
  const name = str('name');
  // eslint-disable-next-line no-control-regex
  if (!name || name.length > 40 || /[\x00-\x1f\x7f"\\]/.test(name)) return fail('Nom du serveur : 1 à 40 caractères.');
  const type = str('type') as ServerType;
  if (!SERVER_TYPES.includes(type)) return fail('Type de serveur inconnu.');
  const version = str('version');
  if (!VERSION_RE.test(version)) return fail('Version de Minecraft invalide.');
  const loaderRaw = s.loaderVersion === null || s.loaderVersion === undefined ? '' : str('loaderVersion');
  if (loaderRaw && !LOADER_RE.test(loaderRaw)) return fail('Version du chargeur invalide.');
  const arclight = s.arclightType ?? null;
  if (arclight !== null && !['NEOFORGE', 'FORGE', 'FABRIC'].includes(arclight as string)) return fail('Variante Arclight invalide.');
  if (type === 'ARCLIGHT' && arclight === null) return fail('Choisis la variante Arclight (NeoForge, Forge ou Fabric).');
  const javaTag = str('javaTag') as JavaTag;
  if (!JAVA_TAGS.includes(javaTag)) return fail('Version de Java invalide.');
  const memory = str('memory').toUpperCase();
  const mb = parseMemoryMb(memory);
  if (mb === null || mb < 512 || mb > 32 * 1024) return fail('Mémoire : entre 512M et 32G (ex. 4G).');
  if (typeof s.aikarFlags !== 'boolean') return fail('Flags Aikar : oui ou non.');
  const xx = Array.isArray(s.jvmXXOpts) ? s.jvmXXOpts : [];
  if (xx.length > 20 || !xx.every((o) => typeof o === 'string' && XX_RE.test(o))) return fail('Options JVM : seulement des options -XX valides, une par ligne.');
  const port = Number(s.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return fail('Port du jeu : entre 1024 et 65535.');

  const extra = Array.isArray(s.extraPorts) ? s.extraPorts : [];
  if (extra.length > 10) return fail('10 ports supplémentaires au maximum.');
  const extraPorts: ExtraPort[] = [];
  for (const e of extra as Record<string, unknown>[]) {
    const p = Number(e?.port);
    const proto = e?.protocol;
    const label = typeof e?.label === 'string' ? e.label.trim() : '';
    if (!Number.isInteger(p) || p < 1024 || p > 65535 || p === port) return fail('Port supplémentaire invalide (1024-65535, différent du port du jeu).');
    if (p === 25575) return fail('Le port 25575 est celui de la console à distance (RCON) : il ne doit jamais être ouvert.');
    if (proto !== 'tcp' && proto !== 'udp') return fail('Protocole : tcp ou udp.');
    // eslint-disable-next-line no-control-regex
    if (!label || label.length > 30 || /[\x00-\x1f\x7f"\\]/.test(label)) return fail('Nom du port : 1 à 30 caractères.');
    if (extraPorts.some((x) => x.port === p && x.protocol === proto)) return fail('Port supplémentaire en double.');
    extraPorts.push({ port: p, protocol: proto, label });
  }

  let modpack: ModpackSpec | null = null;
  if (s.modpack !== null && s.modpack !== undefined) {
    const m = s.modpack as Record<string, unknown>;
    if (m.platform === 'modrinth') {
      const project = typeof m.project === 'string' ? m.project : '';
      const v = m.version === null || m.version === undefined ? null : String(m.version);
      if (!SLUG_RE.test(project) || (v !== null && !MR_VERSION_RE.test(v))) return fail('Modpack Modrinth invalide.');
      modpack = { platform: 'modrinth', project, version: v };
    } else if (m.platform === 'curseforge') {
      const slug = typeof m.slug === 'string' ? m.slug : '';
      const fileId = m.fileId === null || m.fileId === undefined ? null : Number(m.fileId);
      if (!SLUG_RE.test(slug) || (fileId !== null && (!Number.isInteger(fileId) || fileId <= 0))) return fail('Modpack CurseForge invalide.');
      modpack = { platform: 'curseforge', slug, fileId };
    } else if (m.platform === 'ftb') {
      const packId = Number(m.packId);
      const versionId = m.versionId === null || m.versionId === undefined ? null : Number(m.versionId);
      if (!Number.isInteger(packId) || packId <= 0 || (versionId !== null && (!Number.isInteger(versionId) || versionId <= 0))) return fail('Modpack FTB invalide.');
      modpack = { platform: 'ftb', packId, versionId };
    } else return fail('Plateforme de modpack inconnue.');
  }

  return {
    ok: true,
    spec: {
      id,
      name,
      type,
      version,
      loaderVersion: loaderRaw || null,
      arclightType: type === 'ARCLIGHT' ? (arclight as ServerSpec['arclightType']) : null,
      javaTag,
      memory,
      aikarFlags: s.aikarFlags as boolean,
      jvmXXOpts: xx as string[],
      modpack,
      port,
      extraPorts,
    },
  };
}

/** Variables d'environnement pour l'image itzg, à partir d'une configuration VALIDÉE. */
export function specEnvironment(spec: ServerSpec, opts: { curseforgeKey: boolean }): Record<string, string> {
  const env: Record<string, string> = {
    EULA: 'TRUE',
    TZ: 'Europe/Paris',
    VERSION: spec.version,
    MEMORY: spec.memory,
    ENABLE_RCON: 'true',
    RCON_PASSWORD_FILE: '/run/secrets/rcon_password',
    USE_AIKAR_FLAGS: spec.aikarFlags ? 'true' : 'false',
  };
  if (spec.jvmXXOpts.length) env.JVM_XX_OPTS = spec.jvmXXOpts.join(' ');
  if (spec.modpack?.platform === 'modrinth') {
    env.TYPE = 'MODRINTH';
    env.MODRINTH_MODPACK = spec.modpack.project;
    if (spec.modpack.version) env.MODRINTH_VERSION = spec.modpack.version;
  } else if (spec.modpack?.platform === 'curseforge') {
    env.TYPE = 'AUTO_CURSEFORGE';
    env.CF_SLUG = spec.modpack.slug;
    if (spec.modpack.fileId) env.CF_FILE_ID = String(spec.modpack.fileId);
    if (opts.curseforgeKey) env.CF_API_KEY_FILE = '/run/secrets/curseforge_api_key';
  } else if (spec.modpack?.platform === 'ftb') {
    env.TYPE = 'FTBA';
    env.FTB_MODPACK_ID = String(spec.modpack.packId);
    if (spec.modpack.versionId) env.FTB_MODPACK_VERSION_ID = String(spec.modpack.versionId);
    delete env.VERSION; // FTB choisit la version de Minecraft lui-même
  } else {
    env.TYPE = spec.type;
    const loaderVar = SERVER_TYPE_INFO[spec.type].loaderVar;
    if (loaderVar && spec.loaderVersion) env[loaderVar] = spec.loaderVersion;
    if (spec.type === 'ARCLIGHT' && spec.arclightType) env.ARCLIGHT_TYPE = spec.arclightType;
  }
  return env;
}
