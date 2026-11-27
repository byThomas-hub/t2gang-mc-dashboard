import { useCallback, useEffect, useMemo, useState } from 'react';
import { Archive, ChevronLeft, ChevronRight, CloudUpload, Download, Folder, FileText, HardDrive, Loader2, RotateCcw, ShieldCheck, Trash2, TriangleAlert } from 'lucide-react';
import { BACKUP_KIND_LABELS, type BackupEntry, type BackupSettings, type BackupSnapshot, type BackupsResponse } from '@mcd/shared';
import { api, ApiRequestError } from '../lib/api';
import { formatBytes } from '../lib/format';
import { useServer } from '../lib/server';
import { useToast } from '../lib/toast';
import { CREW } from '../lib/crew';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { PromptDialog } from '../components/PromptDialog';
import { CrewSays } from '../components/Crew';
import { ServerGate } from './Dashboard';

const errMsg = (err: unknown) => (err instanceof ApiRequestError ? err.message : 'Erreur inattendue.');
const timeFmt = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });
const fullFmt = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'full', timeStyle: 'short' });
const monthFmt = new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric' });
const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const rel = new Intl.RelativeTimeFormat('fr-FR', { numeric: 'auto' });
function ago(iso: string | null) {
  if (!iso) return 'jamais';
  const s = (new Date(iso).getTime() - Date.now()) / 1000;
  if (Math.abs(s) < 3600) return rel.format(Math.round(s / 60), 'minute');
  if (Math.abs(s) < 86400) return rel.format(Math.round(s / 3600), 'hour');
  return rel.format(Math.round(s / 86400), 'day');
}

export function BackupsPage() {
  const { status, serverId } = useServer();
  if (!status || !serverId) {
    return (
      <div className="page">
        <ServerGate />
      </div>
    );
  }
  return <Backups key={serverId} serverId={serverId} />;
}

function Backups({ serverId }: { serverId: string }) {
  const toast = useToast();
  const base = `/api/servers/${encodeURIComponent(serverId)}/backups`;
  const [data, setData] = useState<BackupsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [day, setDay] = useState<string | null>(null);
  const [askName, setAskName] = useState(false);
  const [restoreOf, setRestoreOf] = useState<BackupSnapshot | null>(null);
  const [deleteOf, setDeleteOf] = useState<BackupSnapshot | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<BackupsResponse>(base));
      setError(null);
    } catch (err) {
      setError(errMsg(err));
    }
  }, [base]);

  useEffect(() => {
    void load();
  }, [load]);

  // Pendant une opération, on suit son avancement
  useEffect(() => {
    if (!data?.job) return;
    const t = setInterval(() => void load(), 2000);
    return () => clearInterval(t);
  }, [data?.job, load]);

  const wasBusy = useMemo(() => ({ current: false }), []);
  useEffect(() => {
    if (data?.job) wasBusy.current = true;
    else if (wasBusy.current) {
      wasBusy.current = false;
      if (data?.lastError) toast('error', data.lastError);
      else toast('success', 'Opération terminée.');
    }
  }, [data?.job, data?.lastError, toast, wasBusy]);

  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast('info', msg);
      await load();
    } catch (err) {
      toast('error', errMsg(err));
    }
  };

  const byDay = useMemo(() => {
    const m = new Map<string, BackupSnapshot[]>();
    for (const s of data?.snapshots ?? []) {
      const k = dayKey(new Date(s.time));
      m.set(k, [...(m.get(k) ?? []), s]);
    }
    return m;
  }, [data]);

  if (!data && !error) return <div className="page"><div className="card skeleton" style={{ height: 400 }} /></div>;

  const snapshots = data?.snapshots ?? [];
  const shown = day ? (byDay.get(day) ?? []) : snapshots.slice(0, 30);
  const last = snapshots[0];
  const busy = Boolean(data?.job);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Sauvegardes</h1>
          <p className="muted">Chiffrées et dédupliquées : une sauvegarde horaire ne stocke que ce qui a changé.</p>
        </div>
        <button className="btn btn-primary btn-sm" onClick={() => setAskName(true)} disabled={busy || !data?.available}>
          <Archive size={15} /> Sauvegarder maintenant
        </button>
      </div>

      {error && (
        <div className="callout callout-bad">
          <TriangleAlert size={18} />
          <p>{error}</p>
        </div>
      )}
      {data && !data.available && (
        <div className="callout callout-warn">
          <TriangleAlert size={18} />
          <p>Les sauvegardes ne sont pas configurées sur cette installation (RESTIC_REPOSITORY).</p>
        </div>
      )}
      {data?.job && (
        <div className="callout callout-info job-banner">
          <Loader2 size={18} className="spin" />
          <p>
            <strong>En cours :</strong> {data.job.label}
            {data.job.by ? ` (par ${data.job.by})` : ''}, depuis {ago(data.job.startedAt)}.
          </p>
        </div>
      )}
      {data?.lastError && !data.job && (
        <div className="callout callout-bad">
          <TriangleAlert size={18} />
          <p>Dernière erreur : {data.lastError}</p>
        </div>
      )}

      {data && (
        <div className="backup-stats">
          <div className="card stat">
            <span className="stat-label">Dernière sauvegarde</span>
            <strong>{last ? ago(last.time) : 'aucune'}</strong>
            <span className="muted small">
              {data.settings.autoEnabled ? `Auto toutes les ${data.settings.intervalHours === 1 ? 'heures' : `${data.settings.intervalHours} h`}` : 'Auto désactivée'}
            </span>
          </div>
          <div className="card stat">
            <span className="stat-label">
              <HardDrive size={14} /> Dépôt
            </span>
            <strong>{data.repo.sizeBytes !== null ? formatBytes(data.repo.sizeBytes) : '…'}</strong>
            <span className="muted small">{snapshots.length} points de restauration</span>
          </div>
          <div className="card stat">
            <span className="stat-label">
              <CloudUpload size={14} /> Copie externe
            </span>
            {data.repo.external.configured ? (
              <>
                <strong className={data.repo.external.lastCopyError ? 'text-bad' : ''}>{data.repo.external.lastCopyError ? 'En erreur' : ago(data.repo.external.lastCopyAt)}</strong>
                <button className="link-btn" disabled={busy} onClick={() => void act(() => api(`${base}/copy`, { method: 'POST' }), 'Copie externe lancée.')}>
                  Copier maintenant
                </button>
              </>
            ) : (
              <>
                <strong className="text-warn">Non configurée</strong>
                <span className="muted small">Voir EXTERNAL_RESTIC_REPOSITORY</span>
              </>
            )}
          </div>
          <div className="card stat">
            <span className="stat-label">
              <ShieldCheck size={14} /> Intégrité
            </span>
            <strong className={data.repo.lastCheckOk === false ? 'text-bad' : ''}>
              {data.repo.lastCheckAt ? (data.repo.lastCheckOk ? `OK · ${ago(data.repo.lastCheckAt)}` : 'Problème détecté') : 'Jamais vérifiée'}
            </strong>
            <button className="link-btn" disabled={busy} onClick={() => void act(() => api(`${base}/check`, { method: 'POST' }), 'Vérification lancée.')}>
              Vérifier maintenant
            </button>
          </div>
        </div>
      )}

      {data?.available && !data.repo.external.configured && (
        <div className="callout callout-warn">
          <TriangleAlert size={18} />
          <p>
            Les sauvegardes sont sur le même serveur que le jeu : si le disque lâche, tout est perdu. Configure une copie externe (Backblaze B2, Cloudflare R2, Storage Box…)
            avant la mise en ligne.
          </p>
        </div>
      )}

      <div className="backup-layout">
        <section className="card calendar">
          <div className="cal-head">
            <button className="icon-btn" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} aria-label="Mois précédent">
              <ChevronLeft size={16} />
            </button>
            <strong>{monthFmt.format(month)}</strong>
            <button className="icon-btn" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} aria-label="Mois suivant">
              <ChevronRight size={16} />
            </button>
          </div>
          <div className="cal-grid">
            {['L', 'M', 'M', 'J', 'V', 'S', 'D'].map((d, i) => (
              <span key={i} className="cal-dow">
                {d}
              </span>
            ))}
            {Array.from({ length: (month.getDay() + 6) % 7 }, (_, i) => (
              <span key={`e${i}`} />
            ))}
            {Array.from({ length: new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate() }, (_, i) => {
              const d = new Date(month.getFullYear(), month.getMonth(), i + 1);
              const k = dayKey(d);
              const list = byDay.get(k) ?? [];
              return (
                <button key={k} className={`cal-day ${day === k ? 'active' : ''} ${list.length ? 'has' : ''} ${k === dayKey(new Date()) ? 'today' : ''}`} onClick={() => setDay(day === k ? null : k)} disabled={!list.length}>
                  {i + 1}
                  {list.length > 0 && (
                    <span className="cal-dots">
                      {list.some((s) => s.kind === 'manual') && <i className="dot-manual" />}
                      {list.some((s) => s.kind === 'auto') && <i className="dot-auto" />}
                      {list.some((s) => s.kind !== 'manual' && s.kind !== 'auto') && <i className="dot-safety" />}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <div className="cal-legend muted small">
            <span><i className="dot-manual" /> manuelle</span>
            <span><i className="dot-auto" /> automatique</span>
            <span><i className="dot-safety" /> sécurité</span>
          </div>
        </section>

        <section className="card snap-list">
          <div className="snap-list-head">
            <strong>{day ? fullFmt.format(new Date(`${day}T12:00:00`)).replace(/ à .*$/, '') : 'Les plus récentes'}</strong>
            {day && (
              <button className="link-btn" onClick={() => setDay(null)}>
                Tout afficher
              </button>
            )}
          </div>
          {shown.length === 0 && <CrewSays member={CREW[1]}>Aucune sauvegarde pour l’instant. Clique sur « Sauvegarder maintenant » !</CrewSays>}
          {shown.map((s) => (
            <div key={s.id} className="snap-row">
              <div className="snap-time">
                <strong>{timeFmt.format(new Date(s.time))}</strong>
                {!day && <span className="muted small">{new Date(s.time).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })}</span>}
              </div>
              <div className="grow">
                <div className="snap-title">
                  <span className={`badge kind-${s.kind}`}>{BACKUP_KIND_LABELS[s.kind]}</span>
                  {s.name && <span className="snap-name">{s.name}</span>}
                </div>
                <div className="muted small">
                  {s.sizeBytes !== null ? formatBytes(s.sizeBytes) : '—'}
                  {s.addedBytes !== null ? ` · +${formatBytes(s.addedBytes)} stockés` : ''}
                  {s.createdBy ? ` · ${s.createdBy}` : ''} · <span className="mono">{s.shortId}</span>
                </div>
              </div>
              <div className="snap-actions">
                <button className="btn btn-ghost btn-sm" onClick={() => setRestoreOf(s)} disabled={busy}>
                  <RotateCcw size={14} /> Restaurer
                </button>
                <a className="icon-btn" title="Télécharger (zip)" href={`${base}/${s.id}/download`}>
                  <Download size={15} />
                </a>
                <button className="icon-btn danger" title="Supprimer" onClick={() => setDeleteOf(s)} disabled={busy}>
                  <Trash2 size={15} />
                </button>
              </div>
            </div>
          ))}
        </section>
      </div>

      {data && <SettingsCard base={base} settings={data.settings} onSaved={load} />}

      <PromptDialog
        open={askName}
        title="Nouvelle sauvegarde"
        label="Nom"
        initial={`Sauvegarde du ${new Date().toLocaleDateString('fr-FR')}`}
        confirmLabel="Sauvegarder"
        help="Le monde est figé quelques secondes pendant la copie (save-off), les joueurs ne remarquent rien."
        onCancel={() => setAskName(false)}
        onConfirm={(name) => {
          setAskName(false);
          void act(() => api(base, { method: 'POST', body: { name } }), 'Sauvegarde lancée.');
        }}
      />
      <RestoreDialog
        base={base}
        snapshot={restoreOf}
        onCancel={() => setRestoreOf(null)}
        onConfirm={(paths) => {
          const s = restoreOf!;
          setRestoreOf(null);
          void act(() => api(`${base}/${s.id}/restore`, { method: 'POST', body: { paths } }), 'Restauration lancée.');
        }}
      />
      <ConfirmDialog
        open={deleteOf !== null}
        title="Supprimer cette sauvegarde ?"
        confirmLabel="Supprimer définitivement"
        danger
        onCancel={() => setDeleteOf(null)}
        onConfirm={() => {
          const s = deleteOf!;
          setDeleteOf(null);
          void act(() => api(`${base}/${s.id}`, { method: 'DELETE' }), 'Sauvegarde supprimée.');
        }}
      >
        <p>
          {deleteOf && `${BACKUP_KIND_LABELS[deleteOf.kind]} du ${fullFmt.format(new Date(deleteOf.time))}`}
          {deleteOf?.name ? ` « ${deleteOf.name} »` : ''} sera supprimée. Impossible de revenir en arrière.
        </p>
      </ConfirmDialog>
    </div>
  );
}

function RestoreDialog({ base, snapshot, onCancel, onConfirm }: { base: string; snapshot: BackupSnapshot | null; onCancel: () => void; onConfirm: (paths: string[]) => void }) {
  const [mode, setMode] = useState<'all' | 'partial'>('all');
  const [entries, setEntries] = useState<BackupEntry[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  useEffect(() => {
    setMode('all');
    setSelected(new Set());
    setEntries(null);
    if (!snapshot) return;
    api<{ entries: BackupEntry[] }>(`${base}/${snapshot.id}/files`)
      .then((r) => setEntries(r.entries))
      .catch(() => setEntries([]));
  }, [snapshot, base]);

  const toggle = (p: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      return n;
    });

  return (
    <ConfirmDialog
      open={snapshot !== null}
      title="Restaurer cette sauvegarde ?"
      confirmLabel={mode === 'all' ? 'Tout restaurer' : `Restaurer ${selected.size} élément(s)`}
      danger
      busy={mode === 'partial' && selected.size === 0}
      onCancel={onCancel}
      onConfirm={() => onConfirm(mode === 'all' ? [] : [...selected])}
    >
      <p>{snapshot && fullFmt.format(new Date(snapshot.time))}</p>
      <ul className="restore-steps muted small">
        <li>Une sauvegarde de l’état actuel est faite d’abord (tu pourras revenir en arrière).</li>
        <li>Le serveur est arrêté pendant la restauration, puis redémarré.</li>
        <li>Ce qui est remplacé part dans la corbeille des fichiers.</li>
      </ul>
      <fieldset className="radio-row">
        <label>
          <input type="radio" checked={mode === 'all'} onChange={() => setMode('all')} /> Tout le serveur
        </label>
        <label>
          <input type="radio" checked={mode === 'partial'} onChange={() => setMode('partial')} /> Seulement certains dossiers (un monde, un plugin…)
        </label>
      </fieldset>
      {mode === 'partial' && (
        <div className="restore-pick">
          {entries === null && <div className="skeleton" style={{ height: 80 }} />}
          {entries?.map((e) => (
            <label key={e.path} className="check">
              <input type="checkbox" checked={selected.has(e.path)} onChange={() => toggle(e.path)} />
              {e.type === 'dir' ? <Folder size={14} className="ic-dir" /> : <FileText size={14} />} {e.name}
            </label>
          ))}
        </div>
      )}
    </ConfirmDialog>
  );
}

function SettingsCard({ base, settings, onSaved }: { base: string; settings: BackupSettings; onSaved: () => void }) {
  const toast = useToast();
  const [s, setS] = useState(settings);
  useEffect(() => setS(settings), [settings]);
  const dirty = JSON.stringify(s) !== JSON.stringify(settings);
  return (
    <section className="card subsection" style={{ marginTop: '1rem' }}>
      <h2>Sauvegarde automatique</h2>
      <div className="fields">
        <div className="field">
          <div className="field-label">
            <label>Activée</label>
          </div>
          <div className="field-input">
            <button type="button" role="switch" aria-checked={s.autoEnabled} className={`switch ${s.autoEnabled ? 'on' : ''}`} onClick={() => setS({ ...s, autoEnabled: !s.autoEnabled })}>
              <span />
            </button>
          </div>
        </div>
        <div className="field">
          <div className="field-label">
            <label>Fréquence</label>
          </div>
          <div className="field-input">
            <select value={s.intervalHours} onChange={(e) => setS({ ...s, intervalHours: Number(e.target.value) })}>
              {[1, 2, 3, 4, 6, 12, 24].map((h) => (
                <option key={h} value={h}>
                  {h === 1 ? 'Toutes les heures' : h === 24 ? 'Une fois par jour (4 h)' : `Toutes les ${h} heures`}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="field">
          <div className="field-label">
            <label>Historique gardé</label>
            <p className="muted small">Toutes les sauvegardes des 2 derniers jours, puis une par jour.</p>
          </div>
          <div className="field-input input-unit">
            <input type="number" min={1} max={365} value={s.retentionDays} onChange={(e) => setS({ ...s, retentionDays: Number(e.target.value) })} />
            <span>jours</span>
          </div>
        </div>
        <div className="field">
          <div className="field-label">
            <label>Quota de sauvegardes manuelles</label>
          </div>
          <div className="field-input input-unit">
            <input type="number" min={1} max={200} value={s.manualQuota} onChange={(e) => setS({ ...s, manualQuota: Number(e.target.value) })} />
            <span>max</span>
          </div>
        </div>
      </div>
      {dirty && (
        <div>
          <button
            className="btn btn-primary btn-sm"
            onClick={() =>
              void api(`${base}/settings`, { method: 'PATCH', body: s })
                .then(() => (toast('success', 'Réglages enregistrés.'), onSaved()))
                .catch((err) => toast('error', errMsg(err)))
            }
          >
            Enregistrer
          </button>
        </div>
      )}
    </section>
  );
}
