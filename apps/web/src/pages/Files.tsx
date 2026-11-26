import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  Archive,
  ArrowLeft,
  ChevronRight,
  Download,
  File,
  FilePlus,
  FileText,
  Folder,
  FolderInput,
  FolderPlus,
  Gauge,
  Home,
  PackageOpen,
  Pencil,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { EDITABLE_EXTENSIONS, QUICK_FILES, type ArchiveFormat, type DirListing, type FileContent, type FileEntry, type TrashItem } from '@mcd/shared';
import { api, ApiRequestError } from '../lib/api';
import { formatBytes } from '../lib/format';
import { useServer } from '../lib/server';
import { useToast } from '../lib/toast';
import { uploadFiles } from '../lib/upload';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { PromptDialog } from '../components/PromptDialog';
import { ServerGate } from './Dashboard';

const CodeEditor = lazy(() => import('../components/CodeEditor'));

const isEditable = (name: string) => EDITABLE_EXTENSIONS.some((e) => name.toLowerCase().endsWith(e)) || !name.includes('.');
const isArchive = (name: string) => /\.(zip|tar\.gz|tgz|tar)$/i.test(name);
const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const dateFmt = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

type Dialog =
  | { kind: 'new-file' }
  | { kind: 'new-folder' }
  | { kind: 'rename'; entry: FileEntry }
  | { kind: 'move'; paths: string[] }
  | { kind: 'compress'; paths: string[] }
  | { kind: 'delete'; paths: string[] }
  | { kind: 'empty-trash' }
  | null;

const errMsg = (err: unknown) => (err instanceof ApiRequestError ? err.message : 'Erreur inattendue.');

export function FilesPage() {
  const { status, serverId } = useServer();
  if (!status || !serverId) {
    return (
      <div className="page">
        <ServerGate />
      </div>
    );
  }
  return <FileManager key={serverId} serverId={serverId} />;
}

function FileManager({ serverId }: { serverId: string }) {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const path = params.get('dossier') ?? '';
  const openFile = params.get('fichier');
  const showTrash = params.get('vue') === 'corbeille';
  const base = `/api/servers/${encodeURIComponent(serverId)}`;

  const [listing, setListing] = useState<DirListing | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<FileEntry[] | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [format, setFormat] = useState<ArchiveFormat>('zip');
  const [sizes, setSizes] = useState<Record<string, string>>({});
  const [upload, setUpload] = useState<{ ratio: number; count: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const go = useCallback(
    (next: { dossier?: string; fichier?: string | null; vue?: string | null }) => {
      const p = new URLSearchParams();
      const d = next.dossier ?? path;
      if (d) p.set('dossier', d);
      if (next.fichier) p.set('fichier', next.fichier);
      if (next.vue) p.set('vue', next.vue);
      setParams(p);
    },
    [path, setParams],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setListing(await api<DirListing>(`${base}/files?path=${encodeURIComponent(path)}`));
      setSelected(new Set());
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setLoading(false);
    }
  }, [base, path]);

  useEffect(() => {
    if (!openFile && !showTrash) void load();
  }, [load, openFile, showTrash]);

  useEffect(() => {
    setResults(null);
    setQuery('');
  }, [path]);

  const entries = results ?? listing?.entries ?? [];
  const allSelected = entries.length > 0 && entries.every((e) => selected.has(e.path));

  // ── Actions ──────────────────────────────────────────────────────────
  const run = async (fn: () => Promise<unknown>, success: string) => {
    try {
      await fn();
      toast('success', success);
      await load();
    } catch (err) {
      toast('error', errMsg(err));
    }
  };

  const search = async () => {
    if (query.trim().length < 2) return setResults(null);
    try {
      const r = await api<{ results: FileEntry[] }>(`${base}/files/search?path=${encodeURIComponent(path)}&q=${encodeURIComponent(query.trim())}`);
      setResults(r.results);
    } catch (err) {
      toast('error', errMsg(err));
    }
  };

  const computeSize = async (entry: FileEntry) => {
    setSizes((s) => ({ ...s, [entry.path]: '…' }));
    try {
      const r = await api<{ bytes: number; files: number; truncated: boolean }>(`${base}/files/size?path=${encodeURIComponent(entry.path)}`);
      setSizes((s) => ({ ...s, [entry.path]: `${formatBytes(r.bytes)}${r.truncated ? '+' : ''} · ${r.files} fichiers` }));
    } catch (err) {
      setSizes((s) => ({ ...s, [entry.path]: '—' }));
      toast('error', errMsg(err));
    }
  };

  const doUpload = async (list: FileList | File[]) => {
    const files = Array.from(list);
    if (files.length === 0) return;
    setUpload({ ratio: 0, count: files.length });
    const res = await uploadFiles<{ uploaded: string[]; errors: string[] }>(
      `${base}/files/upload?path=${encodeURIComponent(path)}`,
      files.map((file) => ({ field: 'files', file })),
      (ratio) => setUpload({ ratio, count: files.length }),
    );
    setUpload(null);
    if (!res.ok) return toast('error', res.message ?? 'Envoi impossible.');
    if (res.data?.uploaded.length) toast('success', `${res.data.uploaded.length} fichier(s) envoyé(s).`);
    for (const e of res.data?.errors ?? []) toast('error', e);
    await load();
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files.length) void doUpload(e.dataTransfer.files);
  };

  const download = (p: string) => {
    window.location.href = `${base}/files/download?path=${encodeURIComponent(p)}`;
  };

  const open = (entry: FileEntry) => {
    if (entry.type === 'dir') go({ dossier: entry.path });
    else if (isEditable(entry.name)) go({ dossier: parentOf(entry.path), fichier: entry.path });
    else download(entry.path);
  };

  const toggle = (p: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      return n;
    });

  const selection = [...selected];
  const crumbs = path ? path.split('/') : [];

  if (openFile) {
    return (
      <div className="page page-wide">
        <FileEditor base={base} path={openFile} onClose={() => go({ dossier: parentOf(openFile), fichier: null })} />
      </div>
    );
  }
  if (showTrash) {
    return (
      <div className="page page-wide">
        <TrashView base={base} onBack={() => go({ vue: null })} />
      </div>
    );
  }

  return (
    <div className="page page-wide" onDragOver={(e) => (e.preventDefault(), setDragging(true))} onDragLeave={(e) => e.currentTarget === e.target && setDragging(false)} onDrop={onDrop}>
      <div className="page-head">
        <div>
          <h1>Fichiers</h1>
          <p className="muted">Tout le dossier du serveur. Les suppressions vont dans la corbeille (30 jours).</p>
        </div>
        <div className="row-actions wrap">
          <button className="btn btn-ghost btn-sm" onClick={() => setDialog({ kind: 'new-file' })}>
            <FilePlus size={15} /> Fichier
          </button>
          <button className="btn btn-ghost btn-sm" onClick={() => setDialog({ kind: 'new-folder' })}>
            <FolderPlus size={15} /> Dossier
          </button>
          <button className="btn btn-primary btn-sm" onClick={() => fileInput.current?.click()}>
            <Upload size={15} /> Envoyer
          </button>
          <button className="btn btn-ghost btn-sm" onClick={() => go({ vue: 'corbeille' })}>
            <Trash2 size={15} /> Corbeille
          </button>
          <input ref={fileInput} type="file" multiple hidden onChange={(e) => (e.target.files && void doUpload(e.target.files), (e.target.value = ''))} />
        </div>
      </div>

      <div className="quick-files">
        {QUICK_FILES.map((q) => (
          <button
            key={q.path}
            className="chip"
            onClick={() => (q.path.includes('.') ? go({ dossier: '', fichier: q.path }) : go({ dossier: q.path }))}
          >
            {q.path.includes('.') ? <FileText size={13} /> : <Folder size={13} />} {q.label}
          </button>
        ))}
      </div>

      <div className="card files-card">
        <div className="files-toolbar">
          <nav className="crumbs" aria-label="Chemin">
            <button onClick={() => go({ dossier: '' })} title="Racine du serveur">
              <Home size={15} />
            </button>
            {crumbs.map((c, i) => (
              <span key={i} className="crumb">
                <ChevronRight size={14} />
                <button onClick={() => go({ dossier: crumbs.slice(0, i + 1).join('/') })}>{c}</button>
              </span>
            ))}
          </nav>
          <form
            className="files-search"
            onSubmit={(e) => {
              e.preventDefault();
              void search();
            }}
          >
            <Search size={15} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Rechercher un nom…" />
            {results && (
              <button type="button" className="icon-btn" onClick={() => (setResults(null), setQuery(''))} aria-label="Effacer la recherche">
                <X size={14} />
              </button>
            )}
          </form>
          <button className="icon-btn" onClick={() => void load()} aria-label="Actualiser" title="Actualiser">
            <RefreshCw size={15} className={loading ? 'spin' : ''} />
          </button>
        </div>

        {selection.length > 0 && (
          <div className="bulk-bar">
            <strong>{selection.length} sélectionné(s)</strong>
            <button className="btn btn-ghost btn-sm" onClick={() => setDialog({ kind: 'move', paths: selection })}>
              <FolderInput size={14} /> Déplacer
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => setDialog({ kind: 'compress', paths: selection })}>
              <Archive size={14} /> Compresser
            </button>
            {selection.length === 1 && (
              <button className="btn btn-ghost btn-sm" onClick={() => download(selection[0]!)}>
                <Download size={14} /> Télécharger
              </button>
            )}
            <button className="btn btn-danger-ghost btn-sm" onClick={() => setDialog({ kind: 'delete', paths: selection })}>
              <Trash2 size={14} /> Supprimer
            </button>
            <button className="icon-btn" onClick={() => setSelected(new Set())} aria-label="Désélectionner">
              <X size={15} />
            </button>
          </div>
        )}

        {upload && (
          <div className="upload-progress">
            Envoi de {upload.count} fichier(s)… {Math.round(upload.ratio * 100)} %
            <div className="gauge-track">
              <div className="gauge-fill gauge-ok" style={{ width: `${upload.ratio * 100}%` }} />
            </div>
          </div>
        )}

        {error ? (
          <div className="callout callout-bad" style={{ margin: '1rem' }}>
            <div>
              <strong>Impossible d’ouvrir ce dossier.</strong>
              <p>{error}</p>
            </div>
          </div>
        ) : (
          <div className={`files-table ${dragging ? 'dragging' : ''}`}>
            <div className="ft-row ft-head">
              <input type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(entries.map((e) => e.path)))} aria-label="Tout sélectionner" />
              <span>Nom</span>
              <span className="ft-size">Taille</span>
              <span className="ft-date">Modifié</span>
              <span />
            </div>
            {path && !results && (
              <button className="ft-row ft-up" onClick={() => go({ dossier: parentOf(path) })}>
                <span />
                <span className="ft-name">
                  <ArrowLeft size={16} /> ..
                </span>
              </button>
            )}
            {loading && !listing && [0, 1, 2, 3].map((i) => <div key={i} className="ft-row skeleton" style={{ height: 40, margin: '4px 0' }} />)}
            {!loading && entries.length === 0 && (
              <div className="files-empty">{results ? 'Aucun résultat.' : 'Dossier vide. Glisse des fichiers ici pour les envoyer.'}</div>
            )}
            {entries.map((e) => (
              <div key={e.path} className={`ft-row ${selected.has(e.path) ? 'selected' : ''}`}>
                <input type="checkbox" checked={selected.has(e.path)} onChange={() => toggle(e.path)} aria-label={`Sélectionner ${e.name}`} />
                <button className="ft-name" onClick={() => open(e)} title={results ? e.path : e.name}>
                  {e.type === 'dir' ? <Folder size={16} className="ic-dir" /> : isEditable(e.name) ? <FileText size={16} /> : <File size={16} className="muted" />}
                  <span>{results ? e.path : e.name}</span>
                </button>
                <span className="ft-size muted">
                  {e.type === 'dir' ? (
                    sizes[e.path] ?? (
                      <button className="link-btn" onClick={() => void computeSize(e)} title="Calculer la taille du dossier">
                        <Gauge size={13} /> taille
                      </button>
                    )
                  ) : (
                    formatBytes(e.size)
                  )}
                </span>
                <span className="ft-date muted">{dateFmt.format(new Date(e.mtime))}</span>
                <span className="ft-actions">
                  {isArchive(e.name) && (
                    <button
                      className="icon-btn"
                      title="Décompresser ici"
                      onClick={() =>
                        void run(
                          () => api(`${base}/files/extract`, { method: 'POST', body: { path: e.path, dest: parentOf(e.path) ? `${parentOf(e.path)}/${e.name.replace(/\.(zip|tar\.gz|tgz|tar)$/i, '')}` : e.name.replace(/\.(zip|tar\.gz|tgz|tar)$/i, '') } }),
                          'Archive décompressée.',
                        )
                      }
                    >
                      <PackageOpen size={15} />
                    </button>
                  )}
                  <button className="icon-btn" title="Renommer" onClick={() => setDialog({ kind: 'rename', entry: e })}>
                    <Pencil size={15} />
                  </button>
                  <button className="icon-btn" title="Télécharger" onClick={() => download(e.path)}>
                    <Download size={15} />
                  </button>
                  <button className="icon-btn danger" title="Supprimer" onClick={() => setDialog({ kind: 'delete', paths: [e.path] })}>
                    <Trash2 size={15} />
                  </button>
                </span>
              </div>
            ))}
            {dragging && <div className="drop-hint">Lâche pour envoyer dans « {path || 'racine'} »</div>}
          </div>
        )}
      </div>

      {/* ── Boîtes de dialogue ─────────────────────────────────────── */}
      <PromptDialog
        open={dialog?.kind === 'new-file'}
        title="Nouveau fichier"
        label="Nom du fichier"
        initial="nouveau.txt"
        confirmLabel="Créer"
        onCancel={() => setDialog(null)}
        onConfirm={(name) => {
          setDialog(null);
          const p = path ? `${path}/${name}` : name;
          void run(() => api(`${base}/files/new`, { method: 'POST', body: { path: p } }), 'Fichier créé.').then(() => isEditable(name) && go({ fichier: p }));
        }}
      />
      <PromptDialog
        open={dialog?.kind === 'new-folder'}
        title="Nouveau dossier"
        label="Nom du dossier"
        initial="nouveau-dossier"
        confirmLabel="Créer"
        onCancel={() => setDialog(null)}
        onConfirm={(name) => {
          setDialog(null);
          void run(() => api(`${base}/files/mkdir`, { method: 'POST', body: { path: path ? `${path}/${name}` : name } }), 'Dossier créé.');
        }}
      />
      <PromptDialog
        open={dialog?.kind === 'rename'}
        title="Renommer"
        label="Nouveau nom"
        initial={dialog?.kind === 'rename' ? dialog.entry.name : ''}
        confirmLabel="Renommer"
        onCancel={() => setDialog(null)}
        onConfirm={(name) => {
          if (dialog?.kind !== 'rename') return;
          const from = dialog.entry.path;
          setDialog(null);
          const parent = parentOf(from);
          void run(() => api(`${base}/files/move`, { method: 'POST', body: { from, to: parent ? `${parent}/${name}` : name } }), 'Renommé.');
        }}
      />
      <PromptDialog
        open={dialog?.kind === 'move'}
        title="Déplacer"
        label="Dossier de destination (depuis la racine du serveur)"
        initial={path}
        confirmLabel="Déplacer"
        help="Exemple : plugins/anciens. Le dossier est créé s’il n’existe pas."
        onCancel={() => setDialog(null)}
        onConfirm={async (dest) => {
          if (dialog?.kind !== 'move') return;
          const paths = dialog.paths;
          setDialog(null);
          const target = dest.replace(/^\/+|\/+$/g, '');
          await run(async () => {
            for (const p of paths) {
              const name = p.split('/').pop()!;
              await api(`${base}/files/move`, { method: 'POST', body: { from: p, to: target ? `${target}/${name}` : name } });
            }
          }, `${paths.length} élément(s) déplacé(s).`);
        }}
      />
      <PromptDialog
        open={dialog?.kind === 'compress'}
        title="Compresser"
        label="Nom de l’archive"
        initial={dialog?.kind === 'compress' && dialog.paths.length === 1 ? dialog.paths[0]!.split('/').pop()! : 'archive'}
        confirmLabel="Compresser"
        onCancel={() => setDialog(null)}
        onConfirm={(name) => {
          if (dialog?.kind !== 'compress') return;
          const paths = dialog.paths;
          setDialog(null);
          void run(() => api(`${base}/files/compress`, { method: 'POST', body: { paths, name, format } }), 'Archive créée.');
        }}
      >
        <fieldset className="radio-row">
          <legend>Format</legend>
          <label>
            <input type="radio" checked={format === 'zip'} onChange={() => setFormat('zip')} /> .zip
          </label>
          <label>
            <input type="radio" checked={format === 'tar.gz'} onChange={() => setFormat('tar.gz')} /> .tar.gz
          </label>
        </fieldset>
      </PromptDialog>
      <ConfirmDialog
        open={dialog?.kind === 'delete'}
        title={dialog?.kind === 'delete' && dialog.paths.length > 1 ? `Supprimer ${dialog.paths.length} éléments ?` : 'Supprimer ?'}
        confirmLabel="Mettre à la corbeille"
        danger
        onCancel={() => setDialog(null)}
        onConfirm={() => {
          if (dialog?.kind !== 'delete') return;
          const paths = dialog.paths;
          setDialog(null);
          void run(() => api(`${base}/files/delete`, { method: 'POST', body: { paths } }), 'Mis à la corbeille (récupérable 30 jours).');
        }}
      >
        <p>
          {dialog?.kind === 'delete' && (dialog.paths.length === 1 ? <code>{dialog.paths[0]}</code> : `${dialog.paths.length} éléments`)} iront dans la
          corbeille. Tu pourras les restaurer pendant 30 jours.
        </p>
        <p className="muted">Si le serveur utilise ce fichier en ce moment, supprime-le plutôt serveur arrêté.</p>
      </ConfirmDialog>
    </div>
  );
}

// ── Éditeur ─────────────────────────────────────────────────────────────
function FileEditor({ base, path, onClose }: { base: string; path: string; onClose: () => void }) {
  const toast = useToast();
  const [file, setFile] = useState<FileContent | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const dirty = file !== null && text !== file.content;
  // Toujours le texte réellement présent dans l'éditeur (Ctrl+S peut arriver avant le rendu React)
  const latest = useRef('');
  const onChange = useCallback((v: string) => {
    latest.current = v;
    setText(v);
  }, []);

  const load = useCallback(async () => {
    setError(null);
    setConflict(false);
    setSaveError(null);
    try {
      const f = await api<FileContent>(`${base}/files/content?path=${encodeURIComponent(path)}`);
      setFile(f);
      setText(f.content);
      latest.current = f.content;
    } catch (err) {
      setError(errMsg(err));
    }
  }, [base, path]);

  useEffect(() => {
    void load();
  }, [load]);

  // Prévenir avant de quitter avec des modifications non enregistrées
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  const save = useCallback(
    async (force = false) => {
      if (!file || saving) return;
      const content = latest.current;
      setSaving(true);
      setSaveError(null);
      try {
        const res = await api<{ mtime: string; size: number }>(`${base}/files/content`, {
          method: 'PUT',
          body: { path, content, expectedMtime: file.mtime, force },
        });
        setFile({ ...file, content, mtime: res.mtime, size: res.size });
        setConflict(false);
        toast('success', 'Enregistré. Redémarre le serveur si c’est une config qu’il lit au démarrage.');
      } catch (err) {
        if (err instanceof ApiRequestError && err.status === 409) setConflict(true);
        setSaveError(errMsg(err));
      } finally {
        setSaving(false);
      }
    },
    [base, file, path, saving, toast],
  );

  const saveRef = useRef(save);
  saveRef.current = save;

  const close = () => {
    if (dirty && !window.confirm('Quitter sans enregistrer les modifications ?')) return;
    onClose();
  };

  return (
    <div className="editor-page">
      <div className="editor-head">
        <button className="btn btn-ghost btn-sm" onClick={close}>
          <ArrowLeft size={15} /> Fichiers
        </button>
        <div className="grow">
          <div className="mono editor-path">
            {path}
            {dirty && <span className="dirty-dot" title="Modifications non enregistrées" />}
          </div>
          {file && <div className="muted small">{formatBytes(file.size)} · modifié le {dateFmt.format(new Date(file.mtime))}</div>}
        </div>
        {path === 'server.properties' && (
          <Link className="btn btn-ghost btn-sm" to="/parametres">
            <SlidersHorizontal size={15} /> Formulaire
          </Link>
        )}
        <a className="btn btn-ghost btn-sm" href={`${base}/files/download?path=${encodeURIComponent(path)}`}>
          <Download size={15} />
        </a>
        <button className="btn btn-primary btn-sm" onClick={() => void save()} disabled={!dirty || saving}>
          <Save size={15} /> {saving ? 'Enregistrement…' : 'Enregistrer'}
        </button>
      </div>

      {saveError && (
        <div className={`callout ${conflict ? 'callout-warn' : 'callout-bad'}`}>
          <div className="grow">
            <strong>{conflict ? 'Conflit' : 'Pas enregistré'}</strong>
            <p>{saveError}</p>
          </div>
          {conflict ? (
            <>
              <button className="btn btn-ghost btn-sm" onClick={() => void load()}>
                <RotateCcw size={14} /> Recharger
              </button>
              <button className="btn btn-danger-ghost btn-sm" onClick={() => void save(true)}>
                Écraser
              </button>
            </>
          ) : (
            saveError.includes('invalide') && (
              <button className="btn btn-ghost btn-sm" onClick={() => void save(true)} title="Enregistrer malgré l’erreur de syntaxe">
                Enregistrer quand même
              </button>
            )
          )}
        </div>
      )}

      {error ? (
        <div className="callout callout-bad">
          <div>
            <strong>Impossible d’ouvrir ce fichier.</strong>
            <p>{error}</p>
          </div>
        </div>
      ) : !file ? (
        <div className="card skeleton" style={{ height: 500 }} />
      ) : (
        <Suspense fallback={<div className="card skeleton" style={{ height: 500 }} />}>
          <div className="editor-frame">
            <CodeEditor path={path} value={file.content} onChange={onChange} onSave={() => void saveRef.current()} />
          </div>
        </Suspense>
      )}
      <p className="muted small">Ctrl/Cmd + S pour enregistrer. La syntaxe JSON, YAML, TOML et .properties est vérifiée avant l’enregistrement.</p>
    </div>
  );
}

// ── Corbeille ───────────────────────────────────────────────────────────
function TrashView({ base, onBack }: { base: string; onBack: () => void }) {
  const toast = useToast();
  const [items, setItems] = useState<TrashItem[] | null>(null);
  const [confirmEmpty, setConfirmEmpty] = useState(false);

  const load = useCallback(async () => {
    try {
      setItems((await api<{ items: TrashItem[] }>(`${base}/trash`)).items);
    } catch (err) {
      toast('error', errMsg(err));
      setItems([]);
    }
  }, [base, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast('success', ok);
    } catch (err) {
      toast('error', errMsg(err));
    }
    await load();
  };

  const sorted = useMemo(() => items ?? [], [items]);

  return (
    <>
      <div className="page-head">
        <div>
          <button className="btn btn-ghost btn-sm" onClick={onBack}>
            <ArrowLeft size={15} /> Fichiers
          </button>
          <h1 style={{ marginTop: '0.75rem' }}>Corbeille</h1>
          <p className="muted">Les éléments sont supprimés définitivement après 30 jours.</p>
        </div>
        {sorted.length > 0 && (
          <button className="btn btn-danger-ghost btn-sm" onClick={() => setConfirmEmpty(true)}>
            <Trash2 size={14} /> Vider la corbeille
          </button>
        )}
      </div>
      <div className="card files-card">
        {items === null && <div className="skeleton" style={{ height: 120 }} />}
        {items?.length === 0 && <div className="files-empty">La corbeille est vide.</div>}
        {sorted.map((it) => (
          <div key={it.id} className="ft-row trash-row">
            <span className="ft-name static">
              {it.type === 'dir' ? <Folder size={16} className="ic-dir" /> : <FileText size={16} />} <span className="mono">{it.originalPath}</span>
            </span>
            <span className="muted small">
              {dateFmt.format(new Date(it.deletedAt))} · {it.deletedBy}
            </span>
            <span className="ft-actions">
              <button className="btn btn-ghost btn-sm" onClick={() => void act(() => api(`${base}/trash/${it.id}/restore`, { method: 'POST' }), 'Restauré.')}>
                <RotateCcw size={14} /> Restaurer
              </button>
              <button className="icon-btn danger" title="Supprimer définitivement" onClick={() => void act(() => api(`${base}/trash/${it.id}`, { method: 'DELETE' }), 'Supprimé définitivement.')}>
                <Trash2 size={15} />
              </button>
            </span>
          </div>
        ))}
      </div>
      <ConfirmDialog
        open={confirmEmpty}
        title="Vider la corbeille ?"
        confirmLabel="Supprimer définitivement"
        danger
        onCancel={() => setConfirmEmpty(false)}
        onConfirm={() => {
          setConfirmEmpty(false);
          void act(() => api(`${base}/trash`, { method: 'DELETE' }), 'Corbeille vidée.');
        }}
      >
        <p>
          {sorted.length} élément(s) seront supprimés <strong>définitivement</strong>. Impossible de revenir en arrière.
        </p>
      </ConfirmDialog>
    </>
  );
}
