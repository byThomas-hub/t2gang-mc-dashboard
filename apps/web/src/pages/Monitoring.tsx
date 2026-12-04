import { useCallback, useEffect, useMemo, useState } from 'react';
import { BellRing, Cpu, Gauge, MemoryStick, Send, Stethoscope, Users, Zap } from 'lucide-react';
import {
  METRIC_RANGE_LABELS,
  METRIC_RANGE_MS,
  METRIC_RANGES,
  NOTIFY_EVENT_INFO,
  NOTIFY_EVENTS,
  type MetricRange,
  type CrashAnalysis,
  type MetricsResponse,
  type NotifyEvent,
  type NotifySettings,
} from '@mcd/shared';
import { api, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatBytes } from '../lib/format';
import { useServer } from '../lib/server';
import { useToast } from '../lib/toast';
import { LineChart } from '../components/LineChart';
import { ServerGate } from './Dashboard';
import { CrashDetails } from '../components/CrashCard';

const errMsg = (err: unknown) => (err instanceof ApiRequestError ? err.message : 'Erreur inattendue.');
const dateTimeFmt = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
const EVENT_LABEL = { start: 'Démarrage', stop: 'Arrêt', crash: 'Plantage' } as const;

export function RangePicker({ value, onChange }: { value: MetricRange; onChange: (r: MetricRange) => void }) {
  return (
    <div className="chips">
      {METRIC_RANGES.map((r) => (
        <button key={r} className={`chip ${value === r ? 'active' : ''}`} onClick={() => onChange(r)}>
          {METRIC_RANGE_LABELS[r]}
        </button>
      ))}
    </div>
  );
}

export function MonitoringPage() {
  const { status, serverId } = useServer();
  const { can } = useAuth();
  if (!status || !serverId) {
    return (
      <div className="page">
        <ServerGate />
      </div>
    );
  }
  return (
    <div className="page">
      <Monitoring key={serverId} serverId={serverId} />
      {can('settings.manage') && <DiscordAlerts />}
    </div>
  );
}

function Monitoring({ serverId }: { serverId: string }) {
  const [range, setRange] = useState<MetricRange>('1h');
  const [data, setData] = useState<MetricsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    try {
      setData(await api<MetricsResponse>(`/api/servers/${serverId}/metrics?range=${range}`));
      setNow(Date.now());
      setError(null);
    } catch (err) {
      setError(errMsg(err));
    }
  }, [serverId, range]);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, [load]);

  const from = now - METRIC_RANGE_MS[range];
  const pts = data?.points ?? [];
  const gap = (data?.interval ?? 30) * 1000 * 2.5;
  const last = [...pts].reverse().find((p) => p.cpu !== null) ?? null;
  const memLimit = pts.reduce((m, p) => Math.max(m, p.memLimit ?? 0), 0) || null;
  const mspt = useMemo(() => new Map(pts.map((p) => [p.t, p.mspt])), [pts]);
  const markers = (data?.events ?? []).map((e) => ({ t: e.t, kind: e.kind }));
  const tpsValues = pts.map((p) => p.tps).filter((v): v is number => v !== null);
  const avgTps = tpsValues.length ? tpsValues.reduce((a, b) => a + b, 0) / tpsValues.length : null;
  const minTps = tpsValues.length ? Math.min(...tpsValues) : null;
  const peakPlayers = pts.reduce((m, p) => Math.max(m, p.players ?? 0), 0);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Monitoring</h1>
          <p className="muted">Un relevé toutes les 30 secondes, gardé 14 jours. Les barres verticales marquent les démarrages, arrêts et plantages.</p>
        </div>
        <RangePicker value={range} onChange={setRange} />
      </div>
      {error && <p className="form-error">{error}</p>}

      <div className="stat-row">
        <Stat icon={<Zap size={16} />} label="TPS" value={last?.tps != null ? `${last.tps}` : '—'} sub={minTps !== null ? `min ${minTps} · moy. ${avgTps!.toFixed(1)}` : 'en attente'} tone={last?.tps != null && last.tps < 15 ? 'bad' : 'ok'} />
        <Stat icon={<Cpu size={16} />} label="Processeur" value={last?.cpu != null ? `${last.cpu.toFixed(0)} %` : '—'} sub="100 % = un cœur" />
        <Stat icon={<MemoryStick size={16} />} label="Mémoire" value={last?.mem != null ? formatBytes(last.mem) : '—'} sub={memLimit ? `sur ${formatBytes(memLimit)}` : ''} />
        <Stat icon={<Users size={16} />} label="Joueurs" value={last?.players != null ? String(last.players) : '—'} sub={`pic : ${peakPlayers}`} />
      </div>

      {!data && !error && <div className="card skeleton" style={{ height: 360 }} />}
      {data && (
        <div className="chart-grid-2">
          <section className="card chart-card">
            <h2>
              <Zap size={15} /> TPS
            </h2>
            <LineChart
              data={pts.map((p) => ({ t: p.t, v: p.tps }))}
              gapMs={gap}
              from={from}
              to={now}
              min={0}
              max={20}
              format={(v) => v.toFixed(v < 10 ? 1 : 0)}
              extra={(t) => (mspt.get(t) != null ? `· ${mspt.get(t)} ms/tick` : null)}
              color="var(--ok)"
              markers={markers}
            />
          </section>
          <section className="card chart-card">
            <h2>
              <Cpu size={15} /> Processeur
            </h2>
            <LineChart data={pts.map((p) => ({ t: p.t, v: p.cpu }))} gapMs={gap} from={from} to={now} format={(v) => `${v.toFixed(0)} %`} markers={markers} />
          </section>
          <section className="card chart-card">
            <h2>
              <MemoryStick size={15} /> Mémoire
            </h2>
            <LineChart
              data={pts.map((p) => ({ t: p.t, v: p.mem }))}
              gapMs={gap}
              from={from}
              to={now}
              format={(v) => formatBytes(v)}
              reference={memLimit ? { value: memLimit, label: 'limite' } : null}
              color="#7aa2ff"
              markers={markers}
            />
          </section>
          <section className="card chart-card">
            <h2>
              <Users size={15} /> Joueurs connectés
            </h2>
            <LineChart data={pts.map((p) => ({ t: p.t, v: p.players }))} gapMs={gap} from={from} to={now} format={(v) => v.toFixed(0)} min={0} max={Math.max(4, peakPlayers)} color="#c792ea" markers={markers} />
          </section>
        </div>
      )}

      {data && (
        <section className="card">
          <div className="market-toolbar">
            <h2 className="card-title" style={{ margin: 0 }}>
              <Gauge size={15} /> Démarrages, arrêts, plantages
            </h2>
            <DiagnoseButton serverId={serverId} />
          </div>
          {data.events.length === 0 && <p className="muted small">Rien sur cette période.</p>}
          <ul className="event-list">
            {[...data.events].reverse().map((e) => (
              <li key={`${e.t}-${e.kind}`} className={`event ${e.kind}`}>
                <div className="event-line">
                  <span className="event-dot" />
                  <strong>{EVENT_LABEL[e.kind]}</strong>
                  {e.crash ? <span className="small">{e.crash.title}</span> : e.detail && <span className="muted small">{e.detail}</span>}
                  <span className="muted small grow-left">{dateTimeFmt.format(e.t)}</span>
                </div>
                {e.crash && <CrashDetails crash={e.crash} />}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** Analyse les logs maintenant (serveur qui refuse de démarrer, comportement bizarre…). */
function DiagnoseButton({ serverId }: { serverId: string }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CrashAnalysis | null>(null);
  return (
    <>
      <button
        className="btn btn-sm btn-ghost"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            setResult(await api<CrashAnalysis>(`/api/servers/${serverId}/crashes/analyze`, { method: 'POST' }));
          } catch (err) {
            toast('error', errMsg(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <Stethoscope size={14} /> {busy ? 'Analyse…' : 'Diagnostiquer maintenant'}
      </button>
      {result && (
        <div className="callout callout-info diagnose-result">
          <Stethoscope size={18} />
          <div className="grow">
            {result.cause === 'unknown' && result.title === 'Cause non reconnue' ? <p>Rien d’anormal reconnu dans les derniers logs.</p> : <CrashDetails crash={result} open />}
          </div>
        </div>
      )}
    </>
  );
}

function Stat({ icon, label, value, sub, tone }: { icon: React.ReactNode; label: string; value: string; sub?: string; tone?: 'ok' | 'bad' }) {
  return (
    <div className={`card stat-card ${tone ?? ''}`}>
      <span className="stat-label">
        {icon} {label}
      </span>
      <strong className="stat-value">{value}</strong>
      {sub && <span className="muted small">{sub}</span>}
    </div>
  );
}

// ── Alertes Discord ─────────────────────────────────────────────────────
function DiscordAlerts() {
  const toast = useToast();
  const [s, setS] = useState<NotifySettings | null>(null);
  const [webhook, setWebhook] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<NotifySettings>('/api/notifications')
      .then(setS)
      .catch((err) => toast('error', errMsg(err)));
  }, [toast]);

  const save = async (body: Partial<{ webhook: string | null; events: Partial<Record<NotifyEvent, boolean>>; thresholds: Partial<NotifySettings['thresholds']> }>, okMsg?: string) => {
    setBusy(true);
    try {
      setS(await api<NotifySettings>('/api/notifications', { method: 'PUT', body }));
      if (okMsg) toast('success', okMsg);
      return true;
    } catch (err) {
      toast('error', errMsg(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setBusy(true);
    try {
      await api('/api/notifications/test', { method: 'POST' });
      toast('success', 'Message envoyé : regarde ton salon Discord.');
      setS(await api<NotifySettings>('/api/notifications'));
    } catch (err) {
      toast('error', errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  if (!s) return <div className="card skeleton" style={{ height: 200 }} />;
  const groups = [...new Set(NOTIFY_EVENTS.map((e) => NOTIFY_EVENT_INFO[e].group))];

  return (
    <section className="card discord-card">
      <h2>
        <BellRing size={16} /> Alertes Discord
      </h2>
      <p className="muted small">
        Dans Discord : Paramètres du salon › Intégrations › Webhooks › Nouveau webhook › Copier l’URL. Colle-la ici. L’adresse reste sur le serveur (jamais réaffichée en entier).
      </p>
      <form
        className="row-actions wrap"
        onSubmit={(e) => {
          e.preventDefault();
          void save({ webhook }, 'Webhook enregistré.').then((ok) => ok && setWebhook(''));
        }}
      >
        <input
          className="grow"
          type="password"
          autoComplete="off"
          value={webhook}
          onChange={(e) => setWebhook(e.target.value.trim())}
          placeholder={s.webhookHint ?? 'https://discord.com/api/webhooks/…'}
        />
        <button className="btn btn-sm btn-primary" disabled={busy || !webhook}>
          Enregistrer
        </button>
        {s.webhookSet && (
          <>
            <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => void test()}>
              <Send size={14} /> Envoyer un test
            </button>
            <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => void save({ webhook: null }, 'Webhook retiré : plus aucune alerte.')}>
              Retirer
            </button>
          </>
        )}
      </form>
      {s.webhookSet && (
        <p className={`small ${s.lastError ? 'form-error' : 'muted'}`}>
          {s.lastError ? `Dernier envoi raté : ${s.lastError}` : s.lastSentAt ? `Dernier message envoyé le ${dateTimeFmt.format(s.lastSentAt)}.` : 'Webhook prêt, aucun message envoyé pour l’instant.'}
        </p>
      )}

      <div className="notify-groups">
        {groups.map((g) => (
          <div key={g} className="notify-group">
            <span className="stat-label">{g}</span>
            {NOTIFY_EVENTS.filter((e) => NOTIFY_EVENT_INFO[e].group === g).map((e) => (
              <label key={e} className="check">
                <input type="checkbox" checked={s.events[e]} disabled={busy} onChange={(ev) => void save({ events: { [e]: ev.target.checked } })} />
                {NOTIFY_EVENT_INFO[e].label}
              </label>
            ))}
          </div>
        ))}
      </div>

      <div className="notify-thresholds">
        <Threshold label="TPS sous" suffix="pendant 2 min" value={s.thresholds.tps} step={0.5} min={1} max={19.5} onSave={(v) => void save({ thresholds: { tps: v } }, 'Seuil enregistré.')} />
        <Threshold label="Mémoire au-dessus de" suffix="% pendant 5 min" value={s.thresholds.memoryPercent} min={50} max={99} onSave={(v) => void save({ thresholds: { memoryPercent: v } }, 'Seuil enregistré.')} />
        <Threshold label="Disque au-dessus de" suffix="%" value={s.thresholds.diskPercent} min={50} max={99} onSave={(v) => void save({ thresholds: { diskPercent: v } }, 'Seuil enregistré.')} />
      </div>
    </section>
  );
}

function Threshold({ label, suffix, value, min, max, step = 1, onSave }: { label: string; suffix: string; value: number; min: number; max: number; step?: number; onSave: (v: number) => void }) {
  const [v, setV] = useState(String(value));
  useEffect(() => setV(String(value)), [value]);
  return (
    <label className="threshold">
      <span className="muted small">{label}</span>
      <input type="number" value={v} min={min} max={max} step={step} onChange={(e) => setV(e.target.value)} onBlur={() => Number(v) !== value && onSave(Number(v))} />
      <span className="muted small">{suffix}</span>
    </label>
  );
}
