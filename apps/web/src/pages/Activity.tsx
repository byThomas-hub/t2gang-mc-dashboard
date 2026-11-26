import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';
import { AUDIT_ACTION_LABELS, AUDIT_CATEGORIES, AUDIT_CATEGORY_LABELS, type AuditCategoryId, type AuditEntryView, type AuditResponse } from '@mcd/shared';
import { api, ApiRequestError } from '../lib/api';
import { Avatar } from '../components/Crew';

const dateFmt = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'medium' });
const dayFmt = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });

type Change = { key: string; before: string | null; after: string };

/** Résumé d'une ligne d'historique, selon l'action. */
function summary(e: AuditEntryView): string | null {
  const d = e.details ?? {};
  if (typeof d.command === 'string') return `/${d.command}`;
  if (Array.isArray(d.changes)) return (d.changes as Change[]).map((c) => c.key).join(', ');
  if (typeof d.player === 'string') return [d.player, d.reason ? `« ${String(d.reason)} »` : null, d.message ? `« ${String(d.message)} »` : null].filter(Boolean).join(' · ');
  if (typeof d.path === 'string') return d.path;
  if (Array.isArray(d.paths)) return (d.paths as string[]).slice(0, 3).join(', ') + ((d.paths as string[]).length > 3 ? '…' : '');
  if (typeof d.from === 'string' && typeof d.to === 'string') return `${d.from} → ${d.to}`;
  if (typeof d.archive === 'string') return d.archive;
  if (typeof d.file === 'string') return d.file;
  if (typeof d.delaySeconds === 'number') return `dans ${d.delaySeconds} s`;
  if (d.method === 'passkey') return `clé d’accès${d.key ? ` « ${String(d.key)} »` : ''}`;
  if (typeof d.name === 'string') return d.name;
  if (typeof d.reason === 'string') return d.reason === 'unknown_user' ? 'compte inconnu' : String(d.reason);
  return null;
}

export function ActivityPage() {
  const [category, setCategory] = useState<AuditCategoryId | ''>('');
  const [query, setQuery] = useState('');
  const [applied, setApplied] = useState('');
  const [entries, setEntries] = useState<AuditEntryView[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);

  const load = useCallback(
    async (before?: number) => {
      try {
        const p = new URLSearchParams({ limit: '50' });
        if (category) p.set('category', category);
        if (applied) p.set('q', applied);
        if (before) p.set('before', String(before));
        const r = await api<AuditResponse>(`/api/audit?${p}`);
        setEntries((prev) => (before && prev ? [...prev, ...r.entries] : r.entries));
        setNext(r.nextBefore);
        setError(null);
      } catch (err) {
        setError(err instanceof ApiRequestError ? err.message : 'Erreur inattendue.');
      }
    },
    [category, applied],
  );

  useEffect(() => {
    setEntries(null);
    void load();
  }, [load]);

  let lastDay = '';

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Activité</h1>
          <p className="muted">Tout ce qui se passe sur le dashboard : qui, quand, depuis quelle IP.</p>
        </div>
        <form
          className="files-search"
          onSubmit={(e) => {
            e.preventDefault();
            setApplied(query.trim());
          }}
        >
          <Search size={15} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Rechercher (pseudo, fichier, commande…)" />
        </form>
      </div>

      <div className="chips activity-filters">
        <button className={`chip ${category === '' ? 'active' : ''}`} onClick={() => setCategory('')}>
          Tout
        </button>
        {AUDIT_CATEGORIES.map((c) => (
          <button key={c} className={`chip ${category === c ? 'active' : ''}`} onClick={() => setCategory(c)}>
            {AUDIT_CATEGORY_LABELS[c]}
          </button>
        ))}
      </div>

      {error && (
        <div className="callout callout-bad">
          <p>{error}</p>
        </div>
      )}
      {!entries && !error && <div className="card skeleton" style={{ height: 300 }} />}
      {entries?.length === 0 && <div className="card files-empty">Rien pour ces filtres.</div>}

      {entries && entries.length > 0 && (
        <div className="card activity-list">
          {entries.map((e) => {
            const day = dayFmt.format(new Date(e.at));
            const showDay = day !== lastDay;
            lastDay = day;
            const changes = Array.isArray(e.details?.changes) ? (e.details!.changes as Change[]) : null;
            const failed = /failed|locked/.test(e.action);
            return (
              <div key={e.id}>
                {showDay && <div className="activity-day">{day}</div>}
                <div className={`activity-row ${failed ? 'is-failed' : ''}`}>
                  {e.username ? <Avatar username={e.username} size={30} /> : <div className="avatar" style={{ width: 30, height: 30 }}>?</div>}
                  <div className="grow activity-main">
                    <div>
                      <strong>{e.username ?? 'Inconnu'}</strong> <span className={`cat cat-${e.category}`}>{AUDIT_CATEGORY_LABELS[e.category as AuditCategoryId] ?? e.category}</span>{' '}
                      {AUDIT_ACTION_LABELS[e.action] ?? e.action}
                    </div>
                    {summary(e) && <div className="activity-summary mono">{summary(e)}</div>}
                    {open === e.id && changes && (
                      <div className="diff">
                        {changes.map((c) => (
                          <div key={c.key} className="diff-row">
                            <span className="mono diff-key">{c.key}</span>
                            <span className="diff-before mono">{c.before ?? '(vide)'}</span>
                            <span className="muted">→</span>
                            <span className="diff-after mono">{c.after || '(vide)'}</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {open === e.id && !changes && e.details && <pre className="details-json">{JSON.stringify(e.details, null, 2)}</pre>}
                  </div>
                  <div className="activity-side muted small">
                    <span title={dateFmt.format(new Date(e.at))}>{new Date(e.at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</span>
                    {e.ip && <span className="mono">{e.ip}</span>}
                  </div>
                  {e.details && (
                    <button className="icon-btn" onClick={() => setOpen(open === e.id ? null : e.id)} aria-label="Détails" title="Détails">
                      <ChevronDown size={16} style={{ transform: open === e.id ? 'rotate(180deg)' : undefined }} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          {next && (
            <div className="activity-more">
              <button className="btn btn-ghost btn-sm" onClick={() => void load(next)}>
                Charger plus
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
