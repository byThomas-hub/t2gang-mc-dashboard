import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Download, FileWarning, ScrollText, Search, Share2, TriangleAlert } from 'lucide-react';
import type { LogContent, LogFileInfo } from '@mcd/shared';
import { api, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatBytes } from '../lib/format';
import { useServer } from '../lib/server';
import { useToast } from '../lib/toast';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ServerGate } from './Dashboard';

const LINE_H = 20;
const dateFmt = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });

function lineClass(text: string) {
  if (/\/(ERROR|FATAL)\]|^\s+at |Exception|Caused by:|---- Minecraft Crash Report/.test(text)) return 'll-error';
  if (/\/WARN\]/.test(text)) return 'll-warn';
  return '';
}

/** Nom lisible : « 2026-11-20-3.log.gz » → « 20 nov. 2026 · n°3 » */
function label(f: LogFileInfo) {
  if (f.name === 'latest.log') return 'latest.log (en cours)';
  const m = /^(\d{4})-(\d{2})-(\d{2})-(\d+)\.log(\.gz)?$/.exec(f.name);
  if (m) {
    const d = new Date(`${m[1]}-${m[2]}-${m[3]}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
    return `${d} · n°${m[4]}`;
  }
  return f.name;
}

export function LogsPage() {
  const { status, serverId } = useServer();
  if (!status || !serverId) {
    return (
      <div className="page">
        <ServerGate />
      </div>
    );
  }
  return <Logs key={serverId} serverId={serverId} />;
}

type Current = { name: string; kind: 'log' | 'crash' };

function Logs({ serverId }: { serverId: string }) {
  const { can } = useAuth();
  const toast = useToast();
  const base = `/api/servers/${encodeURIComponent(serverId)}`;
  const [files, setFiles] = useState<LogFileInfo[] | null>(null);
  const [current, setCurrent] = useState<Current | null>(null);
  const [log, setLog] = useState<LogContent | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [onlyMatches, setOnlyMatches] = useState(false);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [confirmShare, setConfirmShare] = useState(false);
  const [sharing, setSharing] = useState(false);

  useEffect(() => {
    api<{ files: LogFileInfo[] }>(`${base}/logs`)
      .then((r) => {
        setFiles(r.files);
        if (r.files[0]) setCurrent({ name: r.files[0].name, kind: r.files[0].kind });
      })
      .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Erreur inattendue.'));
  }, [base]);

  const open = useCallback(
    async (f: Current) => {
      setLoading(true);
      setError(null);
      try {
        setLog(await api<LogContent>(`${base}/logs/file?kind=${f.kind}&name=${encodeURIComponent(f.name)}`));
      } catch (err) {
        setError(err instanceof ApiRequestError ? err.message : 'Erreur inattendue.');
        setLog(null);
      } finally {
        setLoading(false);
      }
    },
    [base],
  );

  useEffect(() => {
    if (current) void open(current);
  }, [current, open]);

  const share = async () => {
    if (!current) return;
    setConfirmShare(false);
    setSharing(true);
    try {
      const { url } = await api<{ url: string }>(`${base}/logs/share`, { method: 'POST', body: current });
      await navigator.clipboard.writeText(url).catch(() => undefined);
      toast('success', `Partagé sur mclo.gs, lien copié : ${url}`);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      toast('error', err instanceof ApiRequestError ? err.message : 'Partage impossible.');
    } finally {
      setSharing(false);
    }
  };

  const logs = files?.filter((f) => f.kind === 'log') ?? [];
  const crashes = files?.filter((f) => f.kind === 'crash') ?? [];

  return (
    <div className="page page-wide">
      <div className="page-head">
        <div>
          <h1>Logs</h1>
          <p className="muted">Journal du serveur et rapports de crash. Pour le direct, va dans la Console.</p>
        </div>
      </div>
      <div className="logs-layout">
        <aside className="card logs-files">
          {!files && !error && <div className="skeleton" style={{ height: 200 }} />}
          <select
            className="logs-select"
            value={current ? `${current.kind}:${current.name}` : ''}
            onChange={(e) => {
              const [kind, ...rest] = e.target.value.split(':');
              setCurrent({ kind: kind as 'log' | 'crash', name: rest.join(':') });
            }}
            aria-label="Fichier de log"
          >
            {files?.map((f) => (
              <option key={`${f.kind}:${f.name}`} value={`${f.kind}:${f.name}`}>
                {f.kind === 'crash' ? 'Crash · ' : ''}
                {label(f)}
              </option>
            ))}
          </select>
          <div className="logs-file-list">
            {crashes.length > 0 && <div className="nav-group-label">Rapports de crash</div>}
            {crashes.map((f) => (
              <FileButton key={f.name} f={f} active={current?.name === f.name && current.kind === 'crash'} onClick={() => setCurrent({ name: f.name, kind: f.kind })} />
            ))}
            {logs.length > 0 && <div className="nav-group-label">Logs</div>}
            {logs.map((f) => (
              <FileButton key={f.name} f={f} active={current?.name === f.name && current.kind === 'log'} onClick={() => setCurrent({ name: f.name, kind: f.kind })} />
            ))}
          </div>
        </aside>

        <section className="logs-viewer card">
          <div className="logs-toolbar">
            <div className="files-search grow">
              <Search size={15} />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Rechercher dans le log…" />
            </div>
            <label className="check">
              <input type="checkbox" checked={onlyMatches} onChange={(e) => setOnlyMatches(e.target.checked)} /> Que les résultats
            </label>
            <label className="check">
              <input type="checkbox" checked={onlyErrors} onChange={(e) => setOnlyErrors(e.target.checked)} /> Erreurs
            </label>
            {current && (
              <a className="icon-btn" title="Télécharger" href={`${base}/logs/download?kind=${current.kind}&name=${encodeURIComponent(current.name)}`}>
                <Download size={16} />
              </a>
            )}
            {can('logs.share') && (
              <button className="btn btn-ghost btn-sm" onClick={() => setConfirmShare(true)} disabled={!log || sharing}>
                <Share2 size={14} /> {sharing ? 'Envoi…' : 'mclo.gs'}
              </button>
            )}
          </div>
          {log?.truncated && (
            <div className="logs-note">
              <TriangleAlert size={14} /> Fichier très long : seuls les 20 derniers Mo sont affichés. Télécharge-le pour tout voir.
            </div>
          )}
          {error && (
            <div className="callout callout-bad" style={{ margin: '1rem' }}>
              <p>{error}</p>
            </div>
          )}
          {loading && <div className="skeleton" style={{ height: 300, margin: '1rem' }} />}
          {!loading && log && <LogLines content={log.content} query={query} onlyMatches={onlyMatches} onlyErrors={onlyErrors} />}
          {!loading && !log && !error && files?.length === 0 && <div className="files-empty">Aucun log pour l’instant.</div>}
        </section>
      </div>

      <ConfirmDialog open={confirmShare} title="Partager ce log sur mclo.gs ?" confirmLabel="Partager publiquement" onCancel={() => setConfirmShare(false)} onConfirm={() => void share()}>
        <p>
          Le log sera envoyé sur <strong>mclo.gs</strong>, un site public spécialisé Minecraft, pour le montrer à quelqu’un qui t’aide. Toute personne qui a le lien pourra le
          lire.
        </p>
        <p className="muted">mclo.gs masque automatiquement les adresses IP. Les pseudos et le chat restent visibles.</p>
      </ConfirmDialog>
    </div>
  );
}

function FileButton({ f, active, onClick }: { f: LogFileInfo; active: boolean; onClick: () => void }) {
  return (
    <button className={`log-file ${active ? 'active' : ''}`} onClick={onClick}>
      {f.kind === 'crash' ? <FileWarning size={15} className="text-bad" /> : <ScrollText size={15} />}
      <span className="grow">
        <span className="log-file-name">{label(f)}</span>
        <span className="muted small">
          {formatBytes(f.size)} · {dateFmt.format(new Date(f.mtime))}
        </span>
      </span>
    </button>
  );
}

/** Lecteur avec numéros de ligne. Seules les lignes visibles sont rendues (fichiers énormes). */
function LogLines({ content, query, onlyMatches, onlyErrors }: { content: string; query: string; onlyMatches: boolean; onlyErrors: boolean }) {
  const all = useMemo(() => content.replace(/\n$/, '').split('\n'), [content]);
  const q = query.trim().toLowerCase();
  const rows = useMemo(() => {
    const out: { n: number; text: string; cls: string; hit: boolean }[] = [];
    all.forEach((text, i) => {
      const cls = lineClass(text);
      const hit = q !== '' && text.toLowerCase().includes(q);
      if (onlyErrors && cls !== 'll-error') return;
      if (onlyMatches && q && !hit) return;
      out.push({ n: i + 1, text, cls, hit });
    });
    return out;
  }, [all, q, onlyMatches, onlyErrors]);
  const hits = useMemo(() => (q ? rows.filter((r) => r.hit).length : 0), [rows, q]);

  const box = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(600);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Nouveau fichier ou filtre : en bas (lignes récentes), ou en haut pendant une recherche
  useEffect(() => {
    const el = box.current;
    if (el) el.scrollTop = q ? 0 : el.scrollHeight;
  }, [content, onlyErrors, onlyMatches, q]);

  const first = Math.max(0, Math.floor(scroll / LINE_H) - 20);
  const last = Math.min(rows.length, Math.ceil((scroll + height) / LINE_H) + 20);
  const gutter = `${String(all.length).length + 1}ch`;

  const highlight = (text: string): ReactNode => {
    if (!q) return text;
    const parts: ReactNode[] = [];
    const lower = text.toLowerCase();
    let i = 0;
    let k = 0;
    for (;;) {
      const j = lower.indexOf(q, i);
      if (j === -1) break;
      parts.push(text.slice(i, j), <mark key={k++}>{text.slice(j, j + q.length)}</mark>);
      i = j + q.length;
    }
    parts.push(text.slice(i));
    return parts;
  };

  return (
    <>
      <div className="logs-count muted small">
        {rows.length.toLocaleString('fr-FR')} ligne(s){q ? ` · ${hits.toLocaleString('fr-FR')} résultat(s)` : ''}
      </div>
      <div className="log-lines" ref={box} onScroll={(e) => setScroll(e.currentTarget.scrollTop)}>
        <div style={{ height: rows.length * LINE_H, position: 'relative' }}>
          {rows.slice(first, last).map((r, i) => (
            <div key={r.n} className={`ll ${r.cls} ${r.hit ? 'll-hit' : ''}`} style={{ top: (first + i) * LINE_H, height: LINE_H }}>
              <span className="ll-n" style={{ width: gutter }}>
                {r.n}
              </span>
              <span className="ll-t">{highlight(r.text)}</span>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
