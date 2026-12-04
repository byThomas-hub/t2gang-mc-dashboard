import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowUpCircle,
  Download,
  ExternalLink,
  History,
  KeyRound,
  Package,
  Power,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  TriangleAlert,
  Undo2,
} from 'lucide-react';
import {
  CONTENT_KIND_LABELS,
  type ContentKind,
  type ContentPlatform,
  type InstallPlan,
  type InstalledContent,
  type MarketActionResult,
  type MarketHistoryEntry,
  type MarketHit,
  type MarketProfile,
  type MarketVersion,
} from '@mcd/shared';
import { api, ApiRequestError } from '../lib/api';
import { formatBytes } from '../lib/format';
import { useAuth } from '../lib/auth';
import { useServer } from '../lib/server';
import { useToast } from '../lib/toast';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { CrewSays } from '../components/Crew';
import { CREW } from '../lib/crew';
import { ServerGate } from './Dashboard';

type Tab = 'installed' | 'discover' | 'history';
const nf = new Intl.NumberFormat('fr-FR', { notation: 'compact' });
const dateFmt = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium' });
const dateTimeFmt = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
const errMsg = (err: unknown) => (err instanceof ApiRequestError ? err.message : 'Erreur inattendue.');

export function MarketplacePage() {
  const { status, serverId } = useServer();
  if (!status || !serverId) {
    return (
      <div className="page">
        <ServerGate />
      </div>
    );
  }
  return <Marketplace key={serverId} serverId={serverId} />;
}

interface InstalledResponse {
  profile: MarketProfile;
  items: InstalledContent[];
  checked: boolean;
}

function Marketplace({ serverId }: { serverId: string }) {
  const toast = useToast();
  const { can } = useAuth();
  const base = `/api/servers/${serverId}/market`;
  const [tab, setTab] = useState<Tab>('installed');
  const [data, setData] = useState<InstalledResponse | null>(null);
  const [kind, setKind] = useState<ContentKind | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restart, setRestart] = useState(false);
  const [busyFile, setBusyFile] = useState<string | null>(null);
  const [removeAsk, setRemoveAsk] = useState<InstalledContent | null>(null);
  const [historyKey, setHistoryKey] = useState(0);

  const load = useCallback(
    async (check = false) => {
      if (check) setChecking(true);
      try {
        const r = await api<InstalledResponse>(`${base}/installed${check ? '?check=1' : ''}`);
        setData(r);
        setError(null);
        setKind((k) => k ?? r.profile.targets[0]?.kind ?? null);
      } catch (err) {
        setError(errMsg(err));
      } finally {
        setChecking(false);
      }
    },
    [base],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const profile = data?.profile;
  const target = profile?.targets.find((t) => t.kind === kind) ?? null;
  const items = useMemo(() => (data?.items ?? []).filter((i) => i.kind === kind), [data, kind]);
  const updates = items.filter((i) => i.update);

  const afterAction = async (res: { summary?: string; restartNeeded: boolean; backup?: string | null }, message?: string) => {
    toast('success', `${message ?? res.summary}${res.backup ? ` · sauvegarde ${res.backup} faite avant` : ''}`);
    if (res.restartNeeded) setRestart(true);
    setHistoryKey((k) => k + 1);
    await load(Boolean(data?.checked));
  };

  const act = async (file: string, fn: () => Promise<{ restartNeeded: boolean; summary?: string; backup?: string | null }>, message?: string) => {
    setBusyFile(file);
    try {
      await afterAction(await fn(), message);
    } catch (err) {
      toast('error', errMsg(err));
    } finally {
      setBusyFile(null);
    }
  };

  const update = (i: InstalledContent) =>
    act(i.fileName, () => api<MarketActionResult>(`${base}/update`, { method: 'POST', body: { kind: i.kind, fileName: i.fileName, versionId: i.update?.versionId } }));

  const updateAll = async () => {
    for (const i of updates) await update(i);
  };

  const doRestart = async () => {
    try {
      await api(`/api/servers/${serverId}/power`, { method: 'POST', body: { action: 'restart', delaySeconds: 10 } });
      setRestart(false);
      toast('success', 'Redémarrage dans 10 s (les joueurs sont prévenus en jeu).');
    } catch (err) {
      toast('error', errMsg(err));
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Marketplace</h1>
          <p className="muted">
            {profile
              ? `Serveur ${profile.serverType}${profile.mcVersion ? ` ${profile.mcVersion}` : ''} : ${profile.targets.map((t) => CONTENT_KIND_LABELS[t.kind].many.toLowerCase()).join(' et ')}.`
              : 'Plugins, mods et datapacks depuis Modrinth et CurseForge.'}
          </p>
        </div>
      </div>

      {restart && (
        <div className="callout callout-warn market-restart">
          <Power size={18} />
          <p className="grow">Les changements s’appliquent au prochain redémarrage du serveur.</p>
          {can('server.power') && (
            <button className="btn btn-sm btn-primary" onClick={() => void doRestart()}>
              Redémarrer dans 10 s
            </button>
          )}
          <button className="btn btn-sm btn-ghost" onClick={() => setRestart(false)}>
            Plus tard
          </button>
        </div>
      )}

      {error && (
        <div className="callout callout-bad">
          <TriangleAlert size={18} />
          <p>{error}</p>
        </div>
      )}

      {profile && profile.targets.length > 1 && (
        <div className="chips market-kinds">
          {profile.targets.map((t) => (
            <button key={t.kind} className={`chip ${kind === t.kind ? 'active' : ''}`} onClick={() => setKind(t.kind)}>
              {CONTENT_KIND_LABELS[t.kind].many}
              <span className="chip-count">{data?.items.filter((i) => i.kind === t.kind).length ?? 0}</span>
            </button>
          ))}
        </div>
      )}

      <div className="tabs" role="tablist">
        {(
          [
            ['installed', `Installés${items.length ? ` (${items.length})` : ''}`],
            ['discover', 'Découvrir'],
            ['history', 'Historique'],
          ] as const
        ).map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={`tab ${tab === id ? 'active' : ''}`} onClick={() => setTab(id)}>
            {label}
            {id === 'installed' && updates.length > 0 && <span className="badge badge-accent">{updates.length} màj</span>}
          </button>
        ))}
      </div>

      {!data && !error && <div className="card skeleton" style={{ height: 240 }} />}

      {data && kind && tab === 'installed' && (
        <section className="card">
          <div className="market-toolbar">
            <span className="muted small">
              Dossier <code>{target?.dir}</code>
              {data.checked ? ` · vérifié, ${updates.length ? `${updates.length} mise(s) à jour` : 'tout est à jour'}` : ''}
            </span>
            <div className="row-actions">
              {updates.length > 1 && (
                <button className="btn btn-sm btn-primary" disabled={busyFile !== null} onClick={() => void updateAll()}>
                  <ArrowUpCircle size={14} /> Tout mettre à jour
                </button>
              )}
              <button className="btn btn-sm btn-ghost" disabled={checking} onClick={() => void load(true)}>
                <RefreshCw size={14} className={checking ? 'spin' : ''} /> Chercher les mises à jour
              </button>
            </div>
          </div>
          {items.length === 0 ? (
            <CrewSays member={CREW[1]}>
              Rien d’installé pour l’instant. Va dans <button className="link-btn" onClick={() => setTab('discover')}>Découvrir</button> pour ajouter des{' '}
              {CONTENT_KIND_LABELS[kind].many.toLowerCase()}.
            </CrewSays>
          ) : (
            <ul className="market-list">
              {items.map((i) => (
                <li key={i.fileName} className={`market-item ${i.enabled ? '' : 'disabled'}`}>
                  {i.source?.icon ? <img src={i.source.icon} alt="" className="pack-icon small" loading="lazy" referrerPolicy="no-referrer" /> : <div className="pack-icon small placeholder"><Package size={16} /></div>}
                  <div className="grow market-item-body">
                    <strong>
                      {i.source ? (
                        <a href={i.source.url} target="_blank" rel="noreferrer noopener">
                          {i.source.title}
                        </a>
                      ) : (
                        i.fileName
                      )}
                    </strong>
                    <span className="muted small">
                      {i.source ? `${i.source.versionName} · ${i.source.platform === 'modrinth' ? 'Modrinth' : 'CurseForge'}` : 'Ajouté à la main (origine inconnue)'} · {i.size ? formatBytes(i.size) : 'dossier'}
                      {!i.enabled && ' · désactivé'}
                    </span>
                  </div>
                  <div className="row-actions">
                    {i.update && (
                      <button className="btn btn-sm btn-primary" disabled={busyFile !== null} onClick={() => void update(i)} title={`Passer en ${i.update.versionName}`}>
                        <ArrowUpCircle size={14} /> {i.update.versionName}
                      </button>
                    )}
                    {i.kind !== 'datapack' && (
                      <button
                        type="button"
                        role="switch"
                        aria-checked={i.enabled}
                        title={i.enabled ? 'Désactiver (sans supprimer)' : 'Réactiver'}
                        className={`switch ${i.enabled ? 'on' : ''}`}
                        disabled={busyFile !== null}
                        onClick={() =>
                          void act(
                            i.fileName,
                            () => api<{ enabled: boolean; restartNeeded: boolean }>(`${base}/toggle`, { method: 'POST', body: { kind: i.kind, fileName: i.fileName } }),
                            `${i.source?.title ?? i.fileName} ${i.enabled ? 'désactivé' : 'réactivé'}`,
                          )
                        }
                      >
                        <span />
                      </button>
                    )}
                    <button className="btn btn-sm btn-ghost" disabled={busyFile !== null} onClick={() => setRemoveAsk(i)} aria-label="Retirer">
                      <Trash2 size={14} />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {data && kind && tab === 'discover' && profile && (
        <Discover
          base={base}
          kind={kind}
          profile={profile}
          onInstalled={(res) => {
            void afterAction(res);
          }}
        />
      )}

      {tab === 'history' && <HistoryTab key={historyKey} base={base} onRolledBack={(res) => void afterAction(res)} />}

      <ConfirmDialog
        open={removeAsk !== null}
        title={`Retirer ${removeAsk?.source?.title ?? removeAsk?.fileName ?? ''} ?`}
        confirmLabel="Retirer"
        danger
        busy={busyFile !== null}
        onCancel={() => setRemoveAsk(null)}
        onConfirm={() => {
          const i = removeAsk!;
          setRemoveAsk(null);
          void act(i.fileName, () => api<MarketActionResult>(`${base}/remove`, { method: 'POST', body: { kind: i.kind, fileName: i.fileName } }));
        }}
      >
        <ul className="restore-steps muted small">
          <li>Le fichier est archivé 30 jours : tu peux annuler depuis l’Historique.</li>
          {removeAsk?.kind !== 'plugin' && <li>Une sauvegarde complète est faite avant (retirer un mod peut effacer ses blocs du monde).</li>}
          {removeAsk?.kind === 'plugin' && <li>Les réglages du plugin (son dossier dans plugins/) ne sont pas supprimés.</li>}
        </ul>
      </ConfirmDialog>
    </div>
  );
}

// ── Découvrir ───────────────────────────────────────────────────────────
function Discover({ base, kind, profile, onInstalled }: { base: string; kind: ContentKind; profile: MarketProfile; onInstalled: (r: MarketActionResult) => void }) {
  const [platform, setPlatform] = useState<ContentPlatform>('modrinth');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('downloads');
  const [anyVersion, setAnyVersion] = useState(false);
  const [hits, setHits] = useState<MarketHit[] | null>(null);
  const [available, setAvailable] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<MarketHit | null>(null);

  const search = useCallback(async () => {
    setHits(null);
    setError(null);
    try {
      const p = new URLSearchParams({ kind, platform, q: query, sort, any: anyVersion ? '1' : '0' });
      const r = await api<{ available: boolean; hits: MarketHit[] }>(`${base}/search?${p}`);
      setAvailable(r.available);
      setHits(r.hits);
    } catch (err) {
      setError(errMsg(err));
      setHits([]);
    }
  }, [base, kind, platform, query, sort, anyVersion]);

  useEffect(() => {
    void search();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, platform, sort, anyVersion]);

  return (
    <>
      <div className="tabs tabs-sub" role="tablist">
        {(
          [
            ['modrinth', 'Modrinth'],
            ['curseforge', 'CurseForge'],
          ] as const
        ).map(([id, label]) => (
          <button key={id} role="tab" aria-selected={platform === id} className={`tab ${platform === id ? 'active' : ''}`} onClick={() => setPlatform(id)}>
            {label}
          </button>
        ))}
      </div>
      <form
        className="modpack-filters"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void search();
        }}
      >
        <div className="files-search grow">
          <Search size={15} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Rechercher un ${CONTENT_KIND_LABELS[kind].one}…`} />
        </div>
        <select value={sort} onChange={(e) => setSort(e.target.value)}>
          <option value="downloads">Populaires</option>
          <option value="relevance">Pertinence</option>
          <option value="updated">Mis à jour</option>
          <option value="newest">Nouveaux</option>
        </select>
        <label className="check small">
          <input type="checkbox" checked={anyVersion} onChange={(e) => setAnyVersion(e.target.checked)} /> Toutes versions de MC
        </label>
      </form>

      {platform === 'curseforge' && !available && (
        <div className="callout callout-info">
          <KeyRound size={18} />
          <p>
            <strong>Il faut une clé API CurseForge</strong> pour chercher sur CurseForge : colle-la dans <code>secrets/curseforge_api_key.txt</code> sur la machine (pas besoin de
            redémarrer). En attendant, Modrinth a la plupart des {CONTENT_KIND_LABELS[kind].many.toLowerCase()}.
          </p>
        </div>
      )}
      {error && (
        <div className="callout callout-bad">
          <TriangleAlert size={18} />
          <p>{error}</p>
        </div>
      )}
      {hits === null && <div className="card skeleton" style={{ height: 300 }} />}
      {hits && (
        <div className="pack-grid">
          {hits.map((h) => (
            <button key={h.id} className="card pack-card" onClick={() => setSelected(h)}>
              {h.icon ? <img src={h.icon} alt="" className="pack-icon" loading="lazy" referrerPolicy="no-referrer" /> : <div className="pack-icon placeholder"><Package size={22} /></div>}
              <div className="grow pack-body">
                <strong>
                  {h.title} {h.installed && <span className="badge badge-good">installé</span>}
                </strong>
                <span className="muted small">par {h.author}</span>
                <p className="pack-desc">{h.description}</p>
                <div className="pack-meta muted small">
                  <span>
                    <Download size={12} /> {nf.format(h.downloads)}
                  </span>
                  <span>màj {dateFmt.format(new Date(h.updated))}</span>
                </div>
              </div>
            </button>
          ))}
          {hits.length === 0 && available && !error && <p className="muted">Rien trouvé{anyVersion ? '' : ` pour ${profile.mcVersion ?? 'cette version'} (coche « Toutes versions de MC » pour élargir)`}.</p>}
        </div>
      )}
      {selected && <ProjectDialog base={base} kind={kind} hit={selected} profile={profile} onClose={() => setSelected(null)} onInstalled={(r) => (setSelected(null), onInstalled(r), void search())} />}
    </>
  );
}

function ProjectDialog({
  base,
  kind,
  hit,
  profile,
  onClose,
  onInstalled,
}: {
  base: string;
  kind: ContentKind;
  hit: MarketHit;
  profile: MarketProfile;
  onClose: () => void;
  onInstalled: (r: MarketActionResult) => void;
}) {
  const toast = useToast();
  const [versions, setVersions] = useState<MarketVersion[] | null>(null);
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<{ plan: InstallPlan; versionId: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setVersions(null);
    const p = new URLSearchParams({ kind, platform: hit.platform, project: hit.id, any: all ? '1' : '0' });
    api<{ versions: MarketVersion[] }>(`${base}/versions?${p}`)
      .then((r) => setVersions(r.versions))
      .catch((err) => setError(errMsg(err)));
  }, [base, kind, hit, all]);

  const prepare = async (v: MarketVersion) => {
    setBusy(true);
    try {
      const p = await api<InstallPlan>(`${base}/plan`, { method: 'POST', body: { kind, platform: hit.platform, projectId: hit.id, versionId: v.id } });
      setPlan({ plan: p, versionId: v.id });
    } catch (err) {
      toast('error', errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  const install = async () => {
    if (!plan) return;
    setBusy(true);
    try {
      const r = await api<MarketActionResult>(`${base}/install`, { method: 'POST', body: { kind, platform: hit.platform, projectId: hit.id, versionId: plan.versionId } });
      setPlan(null);
      onInstalled(r);
    } catch (err) {
      toast('error', errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  if (plan) {
    const p = plan.plan;
    return (
      <ConfirmDialog open title={`Installer ${hit.title} ?`} confirmLabel={busy ? 'Installation…' : 'Installer'} busy={busy} onCancel={() => setPlan(null)} onConfirm={() => void install()}>
        <ul className="market-plan">
          {p.items.map((it) => (
            <li key={it.projectId}>
              <strong>{it.title}</strong> <span className="muted small">{it.versionName} · {formatBytes(it.size)}</span>
              {it.reason === 'dependency' && <span className="badge">dépendance</span>}
              {it.replaces && <span className="badge">remplace {it.replaces}</span>}
            </li>
          ))}
        </ul>
        {p.satisfied.length > 0 && <p className="muted small">Déjà présent : {p.satisfied.join(', ')}.</p>}
        {p.warnings.map((w) => (
          <p key={w} className="form-error small">
            <TriangleAlert size={13} /> {w}
          </p>
        ))}
        <ul className="restore-steps muted small">
          <li>Fichiers téléchargés depuis {hit.platform === 'modrinth' ? 'Modrinth' : 'CurseForge'}, empreinte vérifiée.</li>
          {p.backupFirst ? (
            <li>
              <ShieldCheck size={12} /> Une sauvegarde complète est faite juste avant.
            </li>
          ) : (
            <li>Un fichier remplacé est archivé : retour possible depuis l’Historique.</li>
          )}
          {profile.running && <li>Pris en compte au prochain redémarrage.</li>}
          {kind === 'mod' && <li>Les joueurs doivent avoir le même mod sur leur jeu s’il ajoute du contenu.</li>}
        </ul>
      </ConfirmDialog>
    );
  }

  return (
    <ConfirmDialog open title={hit.title} confirmLabel="Fermer" onCancel={onClose} onConfirm={onClose}>
      <p className="muted small">
        {hit.description}{' '}
        <a href={hit.url} target="_blank" rel="noreferrer noopener">
          Voir la page <ExternalLink size={11} />
        </a>
      </p>
      <label className="check small" style={{ marginTop: '0.5rem' }}>
        <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Montrer aussi les versions qui n’annoncent pas {profile.mcVersion ?? 'la version du serveur'}
      </label>
      {error && <p className="form-error">{error}</p>}
      {!versions && !error && <div className="skeleton" style={{ height: 120, marginTop: '0.75rem' }} />}
      {versions?.length === 0 && (
        <p className="muted small" style={{ marginTop: '0.75rem' }}>
          Aucune version pour {profile.serverType}
          {all ? '' : ` ${profile.mcVersion ?? ''}`}. {all ? '' : 'Coche la case ci-dessus pour voir les autres.'}
        </p>
      )}
      <div className="pack-versions">
        {versions?.slice(0, 25).map((v) => (
          <div key={v.id} className="pack-version">
            <div className="grow">
              <strong>{v.versionNumber}</strong>
              <div className="muted small">
                {v.mcVersions.slice(-3).join(', ')} · {v.loaders.join(', ')} · {dateFmt.format(new Date(v.date))}
                {v.channel !== 'release' && <span className="badge" style={{ marginLeft: 6 }}>{v.channel}</span>}
                {!v.compatible && <span className="badge badge-warn" style={{ marginLeft: 6 }}>autre version MC</span>}
                {!v.downloadable && <span className="badge badge-warn" style={{ marginLeft: 6 }}>téléchargement manuel</span>}
              </div>
            </div>
            <button className="btn btn-primary btn-sm" disabled={busy || !v.downloadable} onClick={() => void prepare(v)}>
              Installer
            </button>
          </div>
        ))}
      </div>
    </ConfirmDialog>
  );
}

// ── Historique ──────────────────────────────────────────────────────────
const ACTION_LABEL: Record<MarketHistoryEntry['action'], string> = { install: 'Installation', update: 'Mise à jour', remove: 'Retrait', rollback: 'Annulation' };

function HistoryTab({ base, onRolledBack }: { base: string; onRolledBack: (r: MarketActionResult) => void }) {
  const toast = useToast();
  const [entries, setEntries] = useState<MarketHistoryEntry[] | null>(null);
  const [ask, setAsk] = useState<MarketHistoryEntry | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api<{ entries: MarketHistoryEntry[] }>(`${base}/history`).then((r) => setEntries(r.entries)), [base]);
  useEffect(() => {
    load().catch((err) => toast('error', errMsg(err)));
  }, [load, toast]);

  const rollback = async () => {
    if (!ask) return;
    setBusy(true);
    try {
      const r = await api<MarketActionResult>(`${base}/history/${ask.id}/rollback`, { method: 'POST' });
      setAsk(null);
      onRolledBack(r);
      await load();
    } catch (err) {
      toast('error', errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  if (!entries) return <div className="card skeleton" style={{ height: 200 }} />;
  return (
    <section className="card">
      {entries.length === 0 ? (
        <p className="muted">
          <History size={14} /> Aucun changement pour l’instant.
        </p>
      ) : (
        <ul className="market-list">
          {entries.map((e) => (
            <li key={e.id} className="market-item">
              <div className="grow market-item-body">
                <strong>{e.summary}</strong>
                <span className="muted small">
                  {ACTION_LABEL[e.action]} · {CONTENT_KIND_LABELS[e.kind].one} · par {e.by} · {dateTimeFmt.format(new Date(e.at))}
                  {e.backup && ` · sauvegarde ${e.backup}`}
                </span>
              </div>
              {e.canRollback && (
                <button className="btn btn-sm btn-ghost" onClick={() => setAsk(e)}>
                  <Undo2 size={14} /> Annuler
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog open={ask !== null} title="Annuler ce changement ?" confirmLabel="Annuler le changement" danger busy={busy} onCancel={() => setAsk(null)} onConfirm={() => void rollback()}>
        <p>
          <strong>{ask?.summary}</strong>
        </p>
        <ul className="restore-steps muted small">
          {ask && ask.added.length > 0 && <li>Retiré (archivé) : {ask.added.join(', ')}</li>}
          {ask && ask.removed.length > 0 && <li>Remis en place : {ask.removed.join(', ')}</li>}
          {ask?.kind !== 'plugin' && <li>Une sauvegarde est faite avant.</li>}
          {ask?.backup && (
            <li>
              <RotateCcw size={12} /> Pour revenir aussi au monde d’avant, restaure la sauvegarde {ask.backup} depuis Sauvegardes.
            </li>
          )}
        </ul>
      </ConfirmDialog>
    </section>
  );
}
