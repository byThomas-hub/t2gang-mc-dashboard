import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { CalendarClock, CheckCircle2, CircleSlash, Moon, Pencil, Play, Plus, Trash2, XCircle } from 'lucide-react';
import { CRON_PRESETS, SCHEDULE_ACTION_LABELS, SCHEDULE_ACTIONS, type PowerWindow, type Schedule, type ScheduleAction, type ScheduleInput } from '@mcd/shared';
import { api, ApiRequestError } from '../lib/api';
import { describeCron } from '../lib/cron';
import { useServer } from '../lib/server';
import { useToast } from '../lib/toast';
import { CREW } from '../lib/crew';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { CrewSays } from '../components/Crew';
import { ServerGate } from './Dashboard';

const errMsg = (err: unknown) => (err instanceof ApiRequestError ? err.message : 'Erreur inattendue.');
const dateFmt = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const DAY_LABELS = ['Dim', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'];

export function SchedulesPage() {
  const { status, serverId } = useServer();
  if (!status || !serverId) {
    return (
      <div className="page">
        <ServerGate />
      </div>
    );
  }
  return <Schedules key={serverId} serverId={serverId} />;
}

function Schedules({ serverId }: { serverId: string }) {
  const toast = useToast();
  const base = `/api/servers/${encodeURIComponent(serverId)}`;
  const [list, setList] = useState<Schedule[] | null>(null);
  const [window, setWindow] = useState<PowerWindow | null>(null);
  const [editing, setEditing] = useState<Schedule | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Schedule | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ schedules: Schedule[]; window: PowerWindow }>(`${base}/schedules`);
      setList(r.schedules);
      setWindow(r.window);
    } catch (err) {
      toast('error', errMsg(err));
    }
  }, [base, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (input: ScheduleInput, id?: number) => {
    try {
      await api(id ? `${base}/schedules/${id}` : `${base}/schedules`, { method: id ? 'PUT' : 'POST', body: input });
      toast('success', id ? 'Tâche modifiée.' : 'Tâche créée.');
      setEditing(null);
      await load();
    } catch (err) {
      toast('error', errMsg(err));
    }
  };

  const toggle = (s: Schedule) =>
    save({ name: s.name, cron: s.cron, action: s.action, payload: s.payload, onlyIfOnline: s.onlyIfOnline, enabled: !s.enabled }, s.id);

  const runNow = async (s: Schedule) => {
    try {
      const r = await api<{ status: string; message: string }>(`${base}/schedules/${s.id}/run`, { method: 'POST' });
      toast(r.status === 'error' ? 'error' : r.status === 'skipped' ? 'info' : 'success', `${s.name} : ${r.message}`);
      await load();
    } catch (err) {
      toast('error', errMsg(err));
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Tâches planifiées</h1>
          <p className="muted">Redémarrages, sauvegardes, messages… à heure fixe. Fuseau : Europe/Paris.</p>
        </div>
        <button className="btn btn-primary btn-sm" onClick={() => setEditing('new')}>
          <Plus size={15} /> Nouvelle tâche
        </button>
      </div>

      {!list && <div className="card skeleton" style={{ height: 200 }} />}
      {list?.length === 0 && (
        <div className="card">
          <CrewSays member={CREW[0]}>Aucune tâche. Un redémarrage tous les jours à 6 h, par exemple, garde le serveur frais.</CrewSays>
        </div>
      )}
      {list && list.length > 0 && (
        <div className="card task-list">
          {list.map((s) => (
            <div key={s.id} className={`task-row ${s.enabled ? '' : 'is-off'}`}>
              <button type="button" role="switch" aria-checked={s.enabled} className={`switch ${s.enabled ? 'on' : ''}`} onClick={() => void toggle(s)} title={s.enabled ? 'Désactiver' : 'Activer'}>
                <span />
              </button>
              <div className="grow">
                <div className="task-name">{s.name}</div>
                <div className="muted small">
                  <CalendarClock size={12} /> {describeCron(s.cron)} · {SCHEDULE_ACTION_LABELS[s.action]}
                  {s.payload && s.action !== 'start' ? ` : ${s.action === 'restart' || s.action === 'stop' ? `${s.payload} s` : s.payload}` : ''}
                  {s.onlyIfOnline ? ' · si en ligne' : ''}
                </div>
                <div className="muted small task-runs">
                  {s.enabled && s.nextRun && <span>Prochaine : {dateFmt.format(new Date(s.nextRun))}</span>}
                  {s.lastRunAt && (
                    <span className={`last-${s.lastStatus}`} title={s.lastMessage ?? ''}>
                      {s.lastStatus === 'ok' ? <CheckCircle2 size={12} /> : s.lastStatus === 'skipped' ? <CircleSlash size={12} /> : <XCircle size={12} />} Dernière :{' '}
                      {dateFmt.format(new Date(s.lastRunAt))}
                      {s.lastStatus !== 'ok' && s.lastMessage ? ` (${s.lastMessage})` : ''}
                    </span>
                  )}
                </div>
              </div>
              <button className="icon-btn" title="Exécuter maintenant" onClick={() => void runNow(s)}>
                <Play size={15} />
              </button>
              <button className="icon-btn" title="Modifier" onClick={() => setEditing(s)}>
                <Pencil size={15} />
              </button>
              <button className="icon-btn danger" title="Supprimer" onClick={() => setDeleting(s)}>
                <Trash2 size={15} />
              </button>
            </div>
          ))}
        </div>
      )}

      {window && <WindowCard base={base} value={window} onSaved={load} />}

      <TaskDialog task={editing} onCancel={() => setEditing(null)} onSave={(input) => void save(input, editing && editing !== 'new' ? editing.id : undefined)} />
      <ConfirmDialog
        open={deleting !== null}
        title="Supprimer cette tâche ?"
        confirmLabel="Supprimer"
        danger
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          const s = deleting!;
          setDeleting(null);
          void api(`${base}/schedules/${s.id}`, { method: 'DELETE' })
            .then(() => (toast('success', 'Tâche supprimée.'), load()))
            .catch((err) => toast('error', errMsg(err)));
        }}
      >
        <p>« {deleting?.name} » ne s’exécutera plus.</p>
      </ConfirmDialog>
    </div>
  );
}

function TaskDialog({ task, onCancel, onSave }: { task: Schedule | 'new' | null; onCancel: () => void; onSave: (input: ScheduleInput) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState('');
  const [fields, setFields] = useState(['0', '6', '*', '*', '*']);
  const [action, setAction] = useState<ScheduleAction>('restart');
  const [payload, setPayload] = useState('60');
  const [onlyIfOnline, setOnlyIfOnline] = useState(true);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (task && !d.open) {
      const t = task === 'new' ? null : task;
      setName(t?.name ?? 'Redémarrage quotidien');
      setFields((t?.cron ?? '0 6 * * *').split(' '));
      setAction(t?.action ?? 'restart');
      setPayload(t?.payload ?? '60');
      setOnlyIfOnline(t?.onlyIfOnline ?? true);
      d.showModal();
    } else if (!task && d.open) d.close();
  }, [task]);

  const cron = fields.join(' ');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSave({ name, cron, action, payload, onlyIfOnline, enabled: task === 'new' || !task ? true : task.enabled });
  };
  const changeAction = (a: ScheduleAction) => {
    setAction(a);
    setPayload(a === 'restart' || a === 'stop' ? '60' : '');
  };

  return (
    <dialog ref={ref} className="dialog dialog-wide" onCancel={(e) => (e.preventDefault(), onCancel())}>
      <form onSubmit={submit}>
        <div className="dialog-head">
          <h2>{task === 'new' ? 'Nouvelle tâche' : 'Modifier la tâche'}</h2>
        </div>
        <div className="form compact" style={{ marginTop: '1rem' }}>
          <label>
            Nom
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required />
          </label>
          <label>
            Quand
            <select value={CRON_PRESETS.some((p) => p.cron === cron) ? cron : ''} onChange={(e) => e.target.value && setFields(e.target.value.split(' '))}>
              <option value="">Personnalisé…</option>
              {CRON_PRESETS.map((p) => (
                <option key={p.cron} value={p.cron}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <div className="cron-fields">
            {['Minute', 'Heure', 'Jour', 'Mois', 'Jour sem.'].map((l, i) => (
              <label key={l}>
                <span className="small">{l}</span>
                <input className="mono" value={fields[i]} onChange={(e) => setFields((f) => f.map((v, j) => (j === i ? e.target.value.trim() || '*' : v)))} />
              </label>
            ))}
          </div>
          <p className="cron-preview">
            → <strong>{describeCron(cron)}</strong>
          </p>
          <details className="cron-help">
            <summary>Aide</summary>
            <p className="muted small">
              <code>*</code> = tous, <code>*/2</code> = tous les 2, <code>1-5</code> = de 1 à 5, <code>1,15</code> = le 1 et le 15. Jours de la semaine : 0 = dimanche,
              1 = lundi… 6 = samedi. Exemple : <code>30 5 * * 1-5</code> = du lundi au vendredi à 5 h 30.
            </p>
          </details>
          <label>
            Action
            <select value={action} onChange={(e) => changeAction(e.target.value as ScheduleAction)}>
              {SCHEDULE_ACTIONS.map((a) => (
                <option key={a} value={a}>
                  {SCHEDULE_ACTION_LABELS[a]}
                </option>
              ))}
            </select>
          </label>
          {action === 'command' && (
            <label>
              Commande (sans /)
              <input className="mono" value={payload} onChange={(e) => setPayload(e.target.value)} placeholder="save-all" required />
            </label>
          )}
          {action === 'message' && (
            <label>
              Message
              <input value={payload} onChange={(e) => setPayload(e.target.value)} maxLength={200} placeholder="Pensez à voter pour le serveur !" required />
            </label>
          )}
          {(action === 'restart' || action === 'stop') && (
            <label>
              Compte à rebours annoncé en jeu (secondes)
              <input type="number" min={0} max={600} value={payload} onChange={(e) => setPayload(e.target.value)} />
            </label>
          )}
          {action === 'backup' && (
            <label>
              Nom de la sauvegarde (facultatif)
              <input value={payload} onChange={(e) => setPayload(e.target.value)} maxLength={80} />
            </label>
          )}
          {action !== 'start' && (
            <label className="check">
              <input type="checkbox" checked={onlyIfOnline} onChange={(e) => setOnlyIfOnline(e.target.checked)} /> Seulement si le serveur est en ligne
            </label>
          )}
        </div>
        <div className="dialog-actions" style={{ marginTop: '1.25rem' }}>
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            Annuler
          </button>
          <button className="btn btn-primary">Enregistrer</button>
        </div>
      </form>
    </dialog>
  );
}

function WindowCard({ base, value, onSaved }: { base: string; value: PowerWindow; onSaved: () => void }) {
  const toast = useToast();
  const [w, setW] = useState(value);
  useEffect(() => setW(value), [value]);
  const dirty = JSON.stringify(w) !== JSON.stringify(value);
  const toggleDay = (d: number) => setW({ ...w, days: w.days.includes(d) ? w.days.filter((x) => x !== d) : [...w.days, d].sort() });

  return (
    <section className="card subsection" style={{ marginTop: '1rem' }}>
      <h2>
        <Moon size={18} /> Calendrier de fonctionnement
      </h2>
      <p className="muted">
        Éteins le serveur la nuit pour économiser les ressources du VPS. Besoin de jouer pendant la plage ? Le bouton « Démarrer » du tableau de bord le réveille.
      </p>
      <div className="fields">
        <div className="field">
          <div className="field-label">
            <label>Activé</label>
          </div>
          <div className="field-input">
            <button type="button" role="switch" aria-checked={w.enabled} className={`switch ${w.enabled ? 'on' : ''}`} onClick={() => setW({ ...w, enabled: !w.enabled })}>
              <span />
            </button>
          </div>
        </div>
        <div className="field">
          <div className="field-label">
            <label>Éteint de … à …</label>
            <p className="muted small">Arrêt avec un compte à rebours d’une minute en jeu.</p>
          </div>
          <div className="field-input time-range">
            <input type="time" value={w.stopAt} onChange={(e) => setW({ ...w, stopAt: e.target.value })} />
            <span>→</span>
            <input type="time" value={w.startAt} onChange={(e) => setW({ ...w, startAt: e.target.value })} />
          </div>
        </div>
        <div className="field">
          <div className="field-label">
            <label>Jours</label>
          </div>
          <div className="field-input chips">
            {[1, 2, 3, 4, 5, 6, 0].map((d) => (
              <button key={d} type="button" className={`chip ${w.days.includes(d) ? 'active' : ''}`} onClick={() => toggleDay(d)}>
                {DAY_LABELS[d]}
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <div className="field-label">
            <label>Ne pas couper si quelqu’un joue</label>
          </div>
          <div className="field-input">
            <button type="button" role="switch" aria-checked={w.onlyIfEmpty} className={`switch ${w.onlyIfEmpty ? 'on' : ''}`} onClick={() => setW({ ...w, onlyIfEmpty: !w.onlyIfEmpty })}>
              <span />
            </button>
          </div>
        </div>
      </div>
      {dirty && (
        <div>
          <button
            className="btn btn-primary btn-sm"
            onClick={() =>
              void api(`${base}/power-window`, { method: 'PUT', body: w })
                .then(() => (toast('success', 'Calendrier enregistré.'), onSaved()))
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
