import type { FastifyBaseLogger } from 'fastify';
import {
  DEFAULT_THRESHOLDS,
  defaultNotifyEvents,
  DISCORD_WEBHOOK_RE,
  NOTIFY_EVENTS,
  type NotifyEvent,
  type NotifySettings,
  type NotifyThresholds,
} from '@mcd/shared';
import type { Db } from '../db.js';
import { audit, onAudit, type AuditEntry } from './audit.js';
import type { Actor } from './servers.js';

export class NotifyError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

/** Envoi HTTP vers Discord, remplaçable dans les tests. */
export type WebhookPoster = (url: string, body: unknown) => Promise<{ status: number; retryAfter?: number }>;

export const defaultPoster: WebhookPoster = async (url, body) => {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'T2GANG-MC-Dashboard/1.0' },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  let retryAfter: number | undefined;
  if (res.status === 429) retryAfter = Number((await res.json().catch(() => ({}))).retry_after ?? 2);
  return { status: res.status, retryAfter };
};

export interface Notice {
  event: NotifyEvent;
  title: string;
  description?: string;
  serverId?: string | null;
  fields?: { name: string; value: string; inline?: boolean }[];
}

const COLORS: Partial<Record<NotifyEvent, number>> & { default: number } = {
  server_crash: 0xf2555a,
  backup_failed: 0xf2555a,
  schedule_failed: 0xf2555a,
  tps_low: 0xf5b544,
  memory_high: 0xf5b544,
  disk_low: 0xf5b544,
  server_start: 0x3ecf8e,
  player_join: 0x3ecf8e,
  backup_ok: 0x3ecf8e,
  default: 0xff7849,
};

/** Neutralise le markdown et les mentions dans un texte venant de l'extérieur (pseudo de joueur…). */
export function discordSafe(text: string, max = 300): string {
  return text
    .replace(/[\\*_~`|>#[\]()]/g, (c) => `\\${c}`)
    .replace(/@/g, '@​')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, max);
}

const KEY_WEBHOOK = 'notify.discord.webhook';
const KEY_SETTINGS = 'notify.settings';
const KEY_STATUS = 'notify.status';

/**
 * Notifications Discord via un webhook (l'adresse est un secret : jamais renvoyée
 * ni journalisée). File d'attente avec limite de débit et regroupement.
 */
export class Notifier {
  private queue: Notice[] = [];
  private sending = false;
  private unsubscribe: () => void;

  constructor(
    private db: Db,
    private log: FastifyBaseLogger,
    private post: WebhookPoster = defaultPoster,
    private delayMs = 1500,
  ) {
    this.unsubscribe = onAudit((e) => this.fromAudit(e));
  }

  close() {
    this.unsubscribe();
  }

  private kvGet(key: string): string | null {
    return (this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null;
  }
  private kvSet(key: string, value: string | null) {
    if (value === null) this.db.prepare('DELETE FROM kv WHERE key = ?').run(key);
    else this.db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(key, value);
  }

  private stored(): { events: Record<NotifyEvent, boolean>; thresholds: NotifyThresholds } {
    const raw = this.kvGet(KEY_SETTINGS);
    const parsed = raw ? (JSON.parse(raw) as Partial<{ events: Partial<Record<NotifyEvent, boolean>>; thresholds: Partial<NotifyThresholds> }>) : {};
    return { events: { ...defaultNotifyEvents(), ...parsed.events }, thresholds: { ...DEFAULT_THRESHOLDS, ...parsed.thresholds } };
  }

  get thresholds(): NotifyThresholds {
    return this.stored().thresholds;
  }

  settings(): NotifySettings {
    const url = this.kvGet(KEY_WEBHOOK);
    const status = JSON.parse(this.kvGet(KEY_STATUS) ?? '{}') as { lastError?: string | null; lastSentAt?: number | null };
    const s = this.stored();
    return {
      webhookSet: Boolean(url),
      // On ne montre que le début et 4 caractères du jeton
      webhookHint: url ? `${url.replace(/\/[^/]+$/, '/')}…${url.slice(-4)}` : null,
      events: s.events,
      thresholds: s.thresholds,
      lastError: status.lastError ?? null,
      lastSentAt: status.lastSentAt ?? null,
    };
  }

  update(input: { webhook?: string | null; events?: Partial<Record<NotifyEvent, boolean>>; thresholds?: Partial<NotifyThresholds> }, actor: Actor): NotifySettings {
    if (input.webhook !== undefined) {
      if (input.webhook === null || input.webhook === '') this.kvSet(KEY_WEBHOOK, null);
      else {
        const url = input.webhook.trim();
        if (!DISCORD_WEBHOOK_RE.test(url)) throw new NotifyError('Ce n’est pas une adresse de webhook Discord (https://discord.com/api/webhooks/…).');
        this.kvSet(KEY_WEBHOOK, url);
        this.kvSet(KEY_STATUS, null);
      }
    }
    const cur = this.stored();
    const events = { ...cur.events };
    for (const [k, v] of Object.entries(input.events ?? {})) if ((NOTIFY_EVENTS as readonly string[]).includes(k)) events[k as NotifyEvent] = Boolean(v);
    const t = { ...cur.thresholds, ...input.thresholds };
    const thresholds: NotifyThresholds = {
      tps: Math.min(19.5, Math.max(1, Number(t.tps) || DEFAULT_THRESHOLDS.tps)),
      memoryPercent: Math.min(99, Math.max(50, Math.round(Number(t.memoryPercent) || DEFAULT_THRESHOLDS.memoryPercent))),
      diskPercent: Math.min(99, Math.max(50, Math.round(Number(t.diskPercent) || DEFAULT_THRESHOLDS.diskPercent))),
    };
    this.kvSet(KEY_SETTINGS, JSON.stringify({ events, thresholds }));
    // Jamais l'adresse du webhook dans le journal
    audit(this.db, {
      category: 'settings',
      action: 'notifications_updated',
      userId: actor.userId,
      username: actor.username,
      ip: actor.ip,
      details: { webhook: input.webhook === undefined ? undefined : input.webhook ? 'changé' : 'retiré', events: Object.keys(input.events ?? {}).length || undefined },
    });
    return this.settings();
  }

  /** Message de test, envoyé tout de suite (erreur renvoyée à l'utilisateur). */
  async test(actor: Actor) {
    const url = this.kvGet(KEY_WEBHOOK);
    if (!url) throw new NotifyError('Aucun webhook enregistré.', 409);
    const res = await this.deliver(url, [{ event: 'server_start', title: 'Ça marche !', description: `Message de test envoyé par ${discordSafe(actor.username)} depuis le T2GANG MC Dashboard.` }]);
    if (!res.ok) throw new NotifyError(res.error, 502);
    return { ok: true };
  }

  /** Ajoute une notification à la file (ignorée si l'événement est désactivé ou sans webhook). */
  notify(n: Notice) {
    if (!this.kvGet(KEY_WEBHOOK)) return;
    if (!this.stored().events[n.event]) return;
    if (this.queue.length > 50) return; // Discord en panne : on ne s'accumule pas
    this.queue.push(n);
    void this.flush();
  }

  private async flush() {
    if (this.sending) return;
    this.sending = true;
    try {
      while (this.queue.length) {
        // Jusqu'à 10 messages regroupés par envoi (limite Discord)
        const batch = this.queue.splice(0, 10);
        const url = this.kvGet(KEY_WEBHOOK);
        if (!url) break;
        await this.deliver(url, batch);
        if (this.queue.length) await new Promise((r) => setTimeout(r, this.delayMs));
      }
    } finally {
      this.sending = false;
    }
  }

  private async deliver(url: string, notices: Notice[]): Promise<{ ok: true } | { ok: false; error: string }> {
    const body = {
      username: 'T2GANG MC',
      allowed_mentions: { parse: [] as string[] }, // jamais de @everyone, même si un pseudo le contient
      embeds: notices.map((n) => ({
        title: n.title.slice(0, 250),
        description: n.description?.slice(0, 2000),
        color: COLORS[n.event] ?? COLORS.default,
        fields: n.fields?.slice(0, 10).map((f) => ({ name: f.name.slice(0, 250), value: f.value.slice(0, 1000) || '—', inline: f.inline ?? true })),
        footer: { text: n.serverId ? `Serveur ${n.serverId}` : 'T2GANG MC Dashboard' },
        timestamp: new Date().toISOString(),
      })),
    };
    let error: string | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await this.post(url, body);
        if (res.status === 429 && attempt === 0) {
          await new Promise((r) => setTimeout(r, Math.min(10, res.retryAfter ?? 2) * 1000));
          continue;
        }
        if (res.status >= 200 && res.status < 300) error = null;
        else if (res.status === 401 || res.status === 404) error = 'Webhook refusé par Discord (supprimé ? recopie l’adresse).';
        else error = `Discord a répondu ${res.status}.`;
      } catch (err) {
        error = `Discord injoignable : ${(err as Error).name === 'TimeoutError' ? 'délai dépassé' : 'erreur réseau'}.`;
      }
      break;
    }
    this.kvSet(KEY_STATUS, JSON.stringify({ lastError: error, lastSentAt: error ? (this.settings().lastSentAt ?? null) : Date.now() }));
    if (error) this.log.warn({ error }, 'notification Discord non envoyée');
    return error ? { ok: false, error } : { ok: true };
  }

  // ── Événements du journal → Discord ────────────────────────────────────
  private fromAudit(e: AuditEntry & { at: number }) {
    const who = discordSafe(e.username ?? 'quelqu’un', 60);
    const d = (e.details ?? {}) as Record<string, unknown>;
    const s = e.serverId ?? null;
    switch (e.action) {
      case 'start':
      case 'stop':
      case 'restart':
      case 'kill': {
        const verb = { start: 'a démarré le', stop: 'a arrêté le', restart: 'a redémarré le', kill: 'a forcé l’arrêt du' }[e.action];
        return this.notify({ event: 'power_action', title: `${who} ${verb} serveur`, serverId: s });
      }
      case 'stop_scheduled':
      case 'restart_scheduled':
        return this.notify({ event: 'power_action', title: `${who} a programmé ${e.action === 'stop_scheduled' ? 'un arrêt' : 'un redémarrage'} dans ${Number(d.delaySeconds)} s`, serverId: s });
      case 'backup_failed':
        return this.notify({ event: 'backup_failed', title: 'Sauvegarde ratée', description: discordSafe(String(d.error ?? ''), 500), serverId: s });
      case 'backup_created':
        return this.notify({ event: 'backup_ok', title: 'Sauvegarde faite', description: d.name ? discordSafe(String(d.name)) : `Sauvegarde ${String(d.kind ?? '')}`, serverId: s });
      case 'backup_copy_failed':
        return this.notify({ event: 'backup_failed', title: 'Copie externe des sauvegardes ratée', description: discordSafe(String(d.error ?? ''), 500) });
      case 'server_config_updated': {
        const changes = (d.changes as { key: string; before: string; after: string }[] | undefined) ?? [];
        return this.notify({
          event: 'config_change',
          title: `${who} a changé la configuration du serveur`,
          description: changes.map((c) => `**${c.key}** : ${discordSafe(c.before, 80)} → ${discordSafe(c.after, 80)}`).join('\n'),
          serverId: s,
        });
      }
      case 'content_installed':
      case 'content_updated':
      case 'content_removed':
      case 'content_rolled_back': {
        const verb = { content_installed: 'a installé', content_updated: 'a mis à jour', content_removed: 'a retiré', content_rolled_back: 'a annulé un changement :' }[e.action];
        const what = Array.isArray(d.items) ? (d.items as string[]).join(', ') : String(d.file ?? d.of ?? '');
        return this.notify({ event: 'marketplace', title: `${who} ${verb} ${discordSafe(what, 200)}`, serverId: s });
      }
      case 'schedule_failed':
        return this.notify({ event: 'schedule_failed', title: `Tâche « ${discordSafe(String(d.name ?? ''), 80)} » en échec`, description: discordSafe(String(d.message ?? ''), 500), serverId: s });
      case 'login':
        return this.notify({ event: 'login', title: `${who} s’est connecté au dashboard`, description: e.ip ? `Adresse : ${discordSafe(e.ip, 60)}` : undefined });
    }
  }
}
