import { useEffect, useState, type FormEvent } from 'react';
import { Check, Copy, Cpu, MemoryStick, Pencil, Users, X } from 'lucide-react';
import type { ContainerState, ServerStatus } from '@mcd/shared';
import { api, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatBytes, formatDuration, formatNumber } from '../lib/format';
import { useServer } from '../lib/server';
import { useToast } from '../lib/toast';
import { CrewStage, type SpriteMood } from './Crew';

/** Humeur des personnages selon l'état du serveur. */
function moodOf(s: ServerStatus): SpriteMood {
  if (s.pendingAction) return 'alert';
  if (s.state === 'running') return s.health === 'starting' ? 'busy' : s.health === 'unhealthy' ? 'alert' : 'idle';
  if (s.state === 'restarting') return 'busy';
  return 'sleep';
}

export const STATE_LABEL: Record<ContainerState, string> = {
  running: 'En ligne',
  created: 'Créé',
  restarting: 'Redémarrage',
  paused: 'En pause',
  removing: 'Suppression',
  exited: 'Arrêté',
  dead: 'Planté',
  unknown: 'Inconnu',
};

export function stateTone(s: ServerStatus): string {
  if (s.state === 'running') return s.health === 'starting' ? 'warn' : s.health === 'unhealthy' ? 'bad' : 'ok';
  if (s.state === 'restarting' || s.state === 'paused') return 'warn';
  if (s.state === 'dead') return 'bad';
  return 'muted';
}

export function stateLabel(s: ServerStatus) {
  if (s.state === 'running' && s.health === 'starting') return 'Démarrage…';
  if (s.state === 'running' && s.health === 'unhealthy') return 'Ne répond pas';
  return STATE_LABEL[s.state];
}

function CopyValue({ value, label }: { value: string; label: string }) {
  const toast = useToast();
  return (
    <button
      className="copy-value"
      onClick={() => navigator.clipboard.writeText(value).then(() => toast('info', `${label} copiée.`))}
      title={`Copier ${label.toLowerCase()}`}
    >
      <span className="mono">{value}</span>
      <Copy size={14} />
    </button>
  );
}

function Gauge({ icon, label, value, max, display }: { icon: React.ReactNode; label: string; value: number | null; max: number | null; display: string }) {
  const pct = value != null && max ? Math.min(100, (value / max) * 100) : 0;
  const tone = pct >= 90 ? 'bad' : pct >= 75 ? 'warn' : 'ok';
  return (
    <div className="gauge">
      <div className="gauge-head">
        <span className="gauge-label">
          {icon} {label}
        </span>
        <span className="gauge-value">{display}</span>
      </div>
      <div className="gauge-track" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label={label}>
        <div className={`gauge-fill gauge-${tone}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function AddressEditor({ status, onDone }: { status: ServerStatus; onDone: () => void }) {
  const { refreshStatus } = useServer();
  const toast = useToast();
  const [host, setHost] = useState(status.address.host);
  const [custom, setCustom] = useState(status.address.custom ?? '');
  const [busy, setBusy] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/api/servers/${encodeURIComponent(status.id)}/meta`, { method: 'PATCH', body: { publicHost: host, customAddress: custom } });
      toast('success', 'Adresse mise à jour.');
      await refreshStatus();
      onDone();
    } catch (err) {
      toast('error', err instanceof ApiRequestError ? err.message : 'Enregistrement impossible.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="address-editor" onSubmit={save}>
      <label>
        IP ou domaine du serveur
        <input value={host} onChange={(e) => setHost(e.target.value)} required placeholder="ex. 51.38.12.34" />
      </label>
      <label>
        Adresse personnalisée
        <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="ex. t2gang.mine.fun" />
      </label>
      <div className="row-actions">
        <button className="btn btn-primary btn-sm" disabled={busy}>
          <Check size={14} /> Enregistrer
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onDone}>
          <X size={14} /> Annuler
        </button>
      </div>
      <p className="muted small">C’est seulement l’adresse affichée ici. Le DNS se règle chez ton registrar.</p>
    </form>
  );
}

export function ServerHeader({ status }: { status: ServerStatus }) {
  const { can } = useAuth();
  const [editing, setEditing] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const r = status.resources;
  const running = status.state === 'running';
  const address = status.address.port && status.address.port !== 25565 ? `${status.address.host}:${status.address.port}` : status.address.host;
  const cpuMax = r?.cpuCores ? r.cpuCores * 100 : null;
  const memMax = r?.memoryAllocatedBytes ?? r?.memoryLimitBytes ?? null;

  return (
    <section className="card server-header">
      <div className="sh-top">
        <div className="sh-crew">
          <CrewStage mood={moodOf(status)} height={92} />
        </div>
        <div className="grow">
          <div className="sh-title">
            <h1>{status.name}</h1>
            <span className={`pill pill-${stateTone(status)}`}>
              <span className="dot" /> {stateLabel(status)}
            </span>
          </div>
          <div className="sh-meta">
            <span>
              {status.type.charAt(0) + status.type.slice(1).toLowerCase()} {status.version ?? (status.requestedVersion === 'LATEST' ? '' : status.requestedVersion)}
            </span>
            {running && status.startedAt && <span>En ligne depuis {formatDuration(now - new Date(status.startedAt).getTime())}</span>}
            <span className="muted" title="À donner en cas de demande d’aide">
              ID {status.id} · {status.containerId}
            </span>
          </div>
        </div>
      </div>

      {editing ? (
        <AddressEditor status={status} onDone={() => setEditing(false)} />
      ) : (
        <div className="sh-address">
          <CopyValue value={address} label="Adresse" />
          {status.address.custom && <CopyValue value={status.address.custom} label="Adresse personnalisée" />}
          {can('settings.manage') && (
            <button className="icon-btn" onClick={() => setEditing(true)} aria-label="Modifier l’adresse" title="Modifier l’adresse affichée">
              <Pencil size={15} />
            </button>
          )}
        </div>
      )}

      <div className="sh-stats">
        <Gauge
          icon={<Cpu size={15} />}
          label="Processeur"
          value={r?.cpuPercent ?? null}
          max={cpuMax}
          display={r ? `${formatNumber((r.cpuPercent ?? 0) / 100)} / ${formatNumber(r.cpuCores ?? 0)} cœurs` : '—'}
        />
        <Gauge
          icon={<MemoryStick size={15} />}
          label="Mémoire"
          value={r?.memoryUsedBytes ?? null}
          max={memMax}
          display={r ? `${formatBytes(r.memoryUsedBytes)} / ${formatBytes(memMax)}` : '—'}
        />
        <div className="gauge">
          <div className="gauge-head">
            <span className="gauge-label">
              <Users size={15} /> Joueurs
            </span>
            <span className="gauge-value">{status.players ? `${status.players.online} / ${status.players.max}` : '—'}</span>
          </div>
          <div className="player-names">
            {status.players?.names.length ? status.players.names.join(', ') : running ? (status.players ? 'Personne en ligne' : 'RCON pas encore prêt') : 'Serveur arrêté'}
          </div>
        </div>
      </div>
    </section>
  );
}
