import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import sharp from 'sharp';
import {
  LOCKED_KEYS,
  SECRET_KEYS,
  SETTING_FIELDS,
  type RconInfo,
  type SettingField,
  type SettingsResponse,
  type SettingsUpdateResponse,
} from '@mcd/shared';
import type { Db } from '../db.js';
import { audit } from './audit.js';
import type { DockerClient } from './docker.js';
import { FileError, type FileService } from './files.js';
import { fetchPublic } from './net-guard.js';
import { PropertiesFile } from './properties.js';
import { SERVER_ID_RE } from './safe-path.js';
import type { Actor } from './servers.js';

const PROPS = 'server.properties';
const ICON = 'server-icon.png';
const PACK_MAX = 250 * 1024 * 1024; // limite Minecraft actuelle

// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x09\x0b-\x1f\x7f]/;

function validate(field: SettingField | undefined, key: string, raw: unknown): string {
  const value = typeof raw === 'boolean' || typeof raw === 'number' ? String(raw) : raw;
  if (typeof value !== 'string') throw new FileError(`${key} : valeur invalide.`);
  if (!field) {
    if (value.length > 1000 || CONTROL.test(value) || value.includes('\n')) throw new FileError(`${key} : valeur invalide.`);
    return value;
  }
  const t = field.type;
  switch (t.kind) {
    case 'bool':
      if (value !== 'true' && value !== 'false') throw new FileError(`${field.label} : oui ou non attendu.`);
      return value;
    case 'int': {
      if (!/^-?\d+$/.test(value)) throw new FileError(`${field.label} : nombre entier attendu.`);
      const n = Number(value);
      if (n < t.min || n > t.max) throw new FileError(`${field.label} : entre ${t.min} et ${t.max}.`);
      return String(n);
    }
    case 'enum':
      if (!t.options.some((o) => o.value === value)) throw new FileError(`${field.label} : valeur non autorisée.`);
      return value;
    case 'text':
      if (value.length > t.max || CONTROL.test(value) || value.includes('\n')) throw new FileError(`${field.label} : ${t.max} caractères max, sur une ligne.`);
      if (key === 'level-name' && (!/^[\w .-]+$/.test(value) || value.includes('..') || value.trim() === '')) {
        throw new FileError('Nom du monde : lettres, chiffres, espaces, « - », « _ » et « . » seulement.');
      }
      return value;
    case 'motd': {
      const lines = value.split('\n');
      if (lines.length > 2 || CONTROL.test(value) || value.length > 300) throw new FileError('MOTD : 2 lignes maximum.');
      return value;
    }
  }
}

/** Extrait le texte d'un composant JSON Minecraft (« {"text":"…"} ») pour l'afficher. */
function promptText(raw: string): string {
  if (!raw) return '';
  try {
    const j = JSON.parse(raw) as unknown;
    if (typeof j === 'string') return j;
    if (j && typeof j === 'object' && 'text' in j) return String((j as { text: unknown }).text);
  } catch {
    /* texte brut */
  }
  return raw;
}

export class SettingsService {
  constructor(
    private db: Db,
    private files: FileService,
    private docker: DockerClient,
    private serversDir: string,
    private publicOrigin: string,
  ) {}

  private packDir(serverId: string) {
    if (!SERVER_ID_RE.test(serverId)) throw new FileError('Serveur invalide.');
    return join(this.serversDir, '.packs', serverId);
  }

  private async load(serverId: string) {
    const content = await this.files.read(serverId, PROPS).catch((err: FileError) => {
      if (err.status === 404) return { content: '', mtime: null as string | null };
      throw err;
    });
    return { props: new PropertiesFile(content.content), mtime: content.mtime };
  }

  async get(serverId: string): Promise<SettingsResponse> {
    const { props, mtime } = await this.load(serverId);
    const all = props.entries();
    for (const k of SECRET_KEYS) delete all[k];
    const iconStat = await this.files.jail(serverId).resolve(ICON).then((r) => stat(r.abs)).catch(() => null);

    let hosting: SettingsResponse['hosting'] = { type: '?', version: '?', image: '?', javaVersion: null, memory: null, jvmFlags: null, aikarFlags: false };
    const found = await this.docker.findServer(serverId).catch(() => null);
    if (found) {
      const d = await this.docker.inspect(found.containerId);
      hosting = {
        type: d.env.TYPE ?? 'VANILLA',
        version: d.env.VERSION ?? 'LATEST',
        image: found.summary.image,
        javaVersion: d.env.JAVA_VERSION ?? null,
        memory: d.env.MAX_MEMORY ?? d.env.MEMORY ?? null,
        jvmFlags: [d.env.JVM_OPTS, d.env.JVM_XX_OPTS].filter(Boolean).join(' ') || null,
        aikarFlags: d.env.USE_AIKAR_FLAGS === 'true',
      };
    }
    const url = props.get('resource-pack') ?? '';
    return {
      properties: all,
      mtime,
      locked: LOCKED_KEYS,
      resourcePack: {
        url,
        sha1: props.get('resource-pack-sha1') ?? '',
        prompt: promptText(props.get('resource-pack-prompt') ?? ''),
        hosted: url.startsWith(`${this.publicOrigin}/api/public/packs/`),
      },
      iconUrl: iconStat ? `/api/servers/${serverId}/icon?v=${iconStat.mtimeMs.toFixed(0)}` : null,
      hosting,
    };
  }

  /** Applique des modifications validées et les enregistre dans l'historique (avant/après). */
  async update(serverId: string, changes: Record<string, unknown>, actor: Actor, opts: { internal?: boolean } = {}): Promise<SettingsUpdateResponse> {
    const { props, mtime } = await this.load(serverId);
    const existing = props.entries();
    const changed: { key: string; before: string | null; after: string }[] = [];
    for (const [key, raw] of Object.entries(changes)) {
      if (!/^[a-zA-Z0-9._-]{1,64}$/.test(key)) throw new FileError(`Clé invalide : ${key}`);
      if (LOCKED_KEYS.includes(key) || SECRET_KEYS.includes(key) || key.startsWith('management-server')) {
        throw new FileError(`« ${key} » est géré par le dashboard et ne peut pas être modifié ici.`, 403);
      }
      const field = SETTING_FIELDS.find((f) => f.key === key);
      const internalKeys = ['resource-pack', 'resource-pack-sha1', 'resource-pack-prompt', 'resource-pack-id'];
      if (!field && !(key in existing) && !(opts.internal && internalKeys.includes(key))) {
        throw new FileError(`Réglage inconnu : ${key}`);
      }
      const value = opts.internal && internalKeys.includes(key) ? String(raw) : validate(field, key, raw);
      const before = props.get(key) ?? null;
      if (before === value) continue;
      props.set(key, value);
      changed.push({ key, before, after: value });
    }
    if (changed.length === 0) return { changed: [], restartRequired: false };
    await this.files.write(serverId, PROPS, props.toString(), { expectedMtime: mtime ?? undefined, create: mtime === null });
    audit(this.db, {
      category: 'settings',
      action: 'properties_updated',
      serverId,
      userId: actor.userId,
      username: actor.username,
      ip: actor.ip,
      details: { changes: changed },
    });
    const found = await this.docker.findServer(serverId).catch(() => null);
    return { changed: changed.map((c) => c.key), restartRequired: found?.summary.state === 'running' };
  }

  async rconInfo(serverId: string, actor: Actor): Promise<RconInfo> {
    const { props } = await this.load(serverId);
    audit(this.db, { category: 'settings', action: 'rcon_password_viewed', serverId, userId: actor.userId, username: actor.username, ip: actor.ip });
    return {
      enabled: props.get('enable-rcon') === 'true',
      port: Number(props.get('rcon.port') ?? 25575),
      password: props.get('rcon.password') ?? '',
    };
  }

  // ── Icône du serveur ──────────────────────────────────────────────────
  async setIcon(serverId: string, image: Buffer, actor: Actor) {
    let png: Buffer;
    try {
      png = await sharp(image, { limitInputPixels: 40_000_000 })
        .rotate()
        .resize(64, 64, { fit: 'cover', position: 'attention' })
        .png()
        .toBuffer();
    } catch {
      throw new FileError('Image illisible : envoie un PNG, JPEG, WebP ou GIF.', 415);
    }
    const { abs } = await this.files.jail(serverId).resolve(ICON);
    const tmp = `${abs}.mcd-${randomBytes(4).toString('hex')}`;
    await writeFile(tmp, png);
    await rename(tmp, abs);
    audit(this.db, { category: 'settings', action: 'icon_updated', serverId, userId: actor.userId, username: actor.username, ip: actor.ip });
  }

  async iconStream(serverId: string) {
    const { abs } = await this.files.jail(serverId).resolve(ICON);
    await stat(abs).catch(() => {
      throw new FileError('Pas d’icône.', 404);
    });
    return createReadStream(abs);
  }

  async removeIcon(serverId: string, actor: Actor) {
    await this.files.trash(serverId, [ICON], actor.username);
    audit(this.db, { category: 'settings', action: 'icon_removed', serverId, userId: actor.userId, username: actor.username, ip: actor.ip });
  }

  // ── Pack de ressources ───────────────────────────────────────────────
  /** Stocke un pack envoyé, calcule son SHA1 et le sert sur une URL publique du dashboard. */
  async uploadPack(serverId: string, data: Readable, actor: Actor) {
    const dir = this.packDir(serverId);
    await mkdir(dir, { recursive: true });
    const tmp = join(dir, `.upload-${randomBytes(6).toString('hex')}`);
    const hash = createHash('sha1');
    let size = 0;
    data.on('data', (c: Buffer) => {
      hash.update(c);
      size += c.length;
    });
    try {
      await pipeline(data, createWriteStream(tmp));
      if ((data as Readable & { truncated?: boolean }).truncated || size > PACK_MAX) throw new FileError('Pack trop volumineux (250 Mo max).', 413);
      const sha1 = hash.digest('hex');
      await rename(tmp, join(dir, `${sha1}.zip`));
      const url = `${this.publicOrigin}/api/public/packs/${serverId}/${sha1}.zip`;
      await this.update(serverId, { 'resource-pack': url, 'resource-pack-sha1': sha1 }, actor, { internal: true });
      return { url, sha1, size };
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
  }

  /** Pack hébergé ailleurs : on le télécharge une fois pour calculer son SHA1. */
  async packFromUrl(serverId: string, url: string, actor: Actor) {
    const hash = createHash('sha1');
    let finalUrl: string;
    try {
      ({ finalUrl } = await fetchPublic(url, PACK_MAX, (c) => hash.update(c)));
    } catch (err) {
      throw new FileError(`Impossible de récupérer le pack : ${(err as Error).message}`, 400);
    }
    const sha1 = hash.digest('hex');
    await this.update(serverId, { 'resource-pack': finalUrl, 'resource-pack-sha1': sha1 }, actor, { internal: true });
    return { url: finalUrl, sha1 };
  }

  async setPackPrompt(serverId: string, text: string, actor: Actor) {
    if (text.length > 200 || CONTROL.test(text) || text.includes('\n')) throw new FileError('Message : 200 caractères max, sur une ligne.');
    return this.update(serverId, { 'resource-pack-prompt': text ? JSON.stringify({ text }) : '' }, actor, { internal: true });
  }

  async removePack(serverId: string, actor: Actor) {
    return this.update(serverId, { 'resource-pack': '', 'resource-pack-sha1': '', 'resource-pack-prompt': '' }, actor, { internal: true });
  }

  async packStream(serverId: string, sha1: string) {
    if (!/^[0-9a-f]{40}$/.test(sha1)) throw new FileError('Pack introuvable.', 404);
    const file = join(this.packDir(serverId), `${sha1}.zip`);
    const st = await stat(file).catch(() => null);
    if (!st) throw new FileError('Pack introuvable.', 404);
    return { stream: createReadStream(file), size: st.size };
  }
}
