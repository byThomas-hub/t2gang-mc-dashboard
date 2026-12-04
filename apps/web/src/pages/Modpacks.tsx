import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Download, ExternalLink, KeyRound, Package, Search, TriangleAlert, X } from 'lucide-react';
import { javaFor, parseMemoryMb, type ServerSpec } from '@mcd/shared';
import { api, ApiRequestError } from '../lib/api';
import { getConfig, patchConfig, type ConfigResponse } from '../lib/config';
import { useServer } from '../lib/server';
import { useToast } from '../lib/toast';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ServerGate } from './Dashboard';
import { specLabel } from './Versions';

type Platform = 'modrinth' | 'curseforge' | 'ftb';
interface Hit {
  platform: 'modrinth' | 'curseforge';
  id: string;
  slug: string;
  title: string;
  description: string;
  icon: string | null;
  author: string;
  downloads: number;
  updated: string;
  mcVersions: string[];
  loaders: string[];
  url: string;
}
interface PackVersion {
  id: string;
  name: string;
  mcVersions: string[];
  loaders: string[];
  date: string;
  channel: string;
}

const nf = new Intl.NumberFormat('fr-FR', { notation: 'compact' });
const dateFmt = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium' });
const errMsg = (err: unknown) => (err instanceof ApiRequestError ? err.message : 'Erreur inattendue.');

export function ModpacksPage() {
  const { status, serverId } = useServer();
  if (!status || !serverId) {
    return (
      <div className="page">
        <ServerGate />
      </div>
    );
  }
  return <Modpacks key={serverId} serverId={serverId} />;
}

function Modpacks({ serverId }: { serverId: string }) {
  const toast = useToast();
  const { refreshStatus } = useServer();
  const [cfg, setCfg] = useState<ConfigResponse | null>(null);
  const [platform, setPlatform] = useState<Platform>('modrinth');
  const [query, setQuery] = useState('');
  const [mc, setMc] = useState('');
  const [loader, setLoader] = useState('');
  const [sort, setSort] = useState('downloads');
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [available, setAvailable] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Hit | null>(null);
  const [install, setInstall] = useState<{ changes: Partial<ServerSpec>; label: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [downgradeAsk, setDowngradeAsk] = useState<{ message: string; resolve: (ok: boolean) => void } | null>(null);

  const loadCfg = useCallback(() => getConfig(serverId).then(setCfg).catch((err) => setError(errMsg(err))), [serverId]);
  useEffect(() => {
    void loadCfg();
  }, [loadCfg]);

  const search = useCallback(async () => {
    if (platform === 'ftb') return;
    setHits(null);
    setError(null);
    try {
      const p = new URLSearchParams({ platform, q: query, sort });
      if (mc) p.set('mc', mc);
      if (loader) p.set('loader', loader);
      const r = await api<{ available: boolean; hits: Hit[] }>(`/api/modpacks/search?${p}`);
      setAvailable(r.available);
      setHits(r.hits);
    } catch (err) {
      setError(errMsg(err));
      setHits([]);
    }
  }, [platform, query, mc, loader, sort]);

  useEffect(() => {
    void search();
    // recherche auto au changement de plateforme / filtres ; le texte se valide avec Entrée
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [platform, mc, loader, sort]);

  const memoryFor = (current: string) => ((parseMemoryMb(current) ?? 0) < 4096 ? '4G' : current);

  const doInstall = async () => {
    if (!install) return;
    const changes = install.changes;
    setInstall(null);
    setBusy(true);
    try {
      const res = await patchConfig(serverId, changes, (message) => new Promise((resolve) => setDowngradeAsk({ message, resolve })));
      if (res) {
        toast('success', `Installation lancée : ${specLabel(res.spec)}. Le premier démarrage peut prendre plusieurs minutes (téléchargement des mods).`);
        await loadCfg();
        void refreshStatus();
      }
    } catch (err) {
      toast('error', errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  const current = cfg?.spec;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Modpacks</h1>
          <p className="muted">Installe un modpack complet en un clic : le chargeur, les mods et les configs sont gérés automatiquement.</p>
        </div>
      </div>

      {current?.modpack && (
        <div className="card current-config">
          <Package size={20} className="text-accent" />
          <div className="grow">
            <span className="stat-label">Modpack installé</span>
            <strong>{specLabel(current)}</strong>
          </div>
          <button
            className="btn btn-ghost btn-sm"
            disabled={busy}
            onClick={() => setInstall({ label: `Retirer le modpack et revenir en Vanilla ${current.version}`, changes: { modpack: null, type: 'VANILLA' } })}
          >
            <X size={14} /> Retirer
          </button>
        </div>
      )}

      <div className="tabs" role="tablist">
        {(
          [
            ['modrinth', 'Modrinth'],
            ['curseforge', 'CurseForge'],
            ['ftb', 'Feed The Beast'],
          ] as const
        ).map(([id, label]) => (
          <button key={id} role="tab" aria-selected={platform === id} className={`tab ${platform === id ? 'active' : ''}`} onClick={() => setPlatform(id)}>
            {label}
          </button>
        ))}
      </div>

      {platform !== 'ftb' && (
        <form
          className="modpack-filters"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void search();
          }}
        >
          <div className="files-search grow">
            <Search size={15} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Rechercher un modpack…" />
          </div>
          <input className="mc-filter" value={mc} onChange={(e) => setMc(e.target.value.trim())} placeholder="Version MC" />
          <select value={loader} onChange={(e) => setLoader(e.target.value)}>
            <option value="">Tous chargeurs</option>
            <option value="fabric">Fabric</option>
            <option value="neoforge">NeoForge</option>
            <option value="forge">Forge</option>
            <option value="quilt">Quilt</option>
          </select>
          <select value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="downloads">Populaires</option>
            <option value="relevance">Pertinence</option>
            <option value="updated">Mis à jour</option>
            <option value="newest">Nouveaux</option>
          </select>
        </form>
      )}

      {platform === 'curseforge' && !available && (
        <div className="callout callout-info">
          <KeyRound size={18} />
          <div>
            <p>
              <strong>Il faut une clé API CurseForge.</strong> Demande-la sur la console CurseForge for Studios (examinée en quelques jours), puis colle-la dans{' '}
              <code>secrets/curseforge_api_key.txt</code> sur la machine. Pas besoin de redémarrer.
            </p>
            <p className="small" style={{ marginTop: '0.4rem' }}>
              Certains auteurs interdisent le téléchargement automatique de leurs mods : dans ce cas le serveur affiche « téléchargement manuel requis » et il faut déposer le fichier
              dans <code>downloads/</code> via les Fichiers.
            </p>
          </div>
        </div>
      )}

      {platform === 'ftb' && <FtbForm current={current} busy={busy} onInstall={(changes, label) => setInstall({ changes, label })} />}

      {error && (
        <div className="callout callout-bad">
          <TriangleAlert size={18} />
          <p>{error}</p>
        </div>
      )}

      {platform !== 'ftb' && hits === null && <div className="card skeleton" style={{ height: 300 }} />}
      {platform !== 'ftb' && hits && (
        <div className="pack-grid">
          {hits.map((h) => (
            <button key={h.id} className="card pack-card" onClick={() => setSelected(h)}>
              {h.icon ? <img src={h.icon} alt="" className="pack-icon" loading="lazy" referrerPolicy="no-referrer" /> : <div className="pack-icon placeholder"><Package size={22} /></div>}
              <div className="grow pack-body">
                <strong>{h.title}</strong>
                <span className="muted small">par {h.author}</span>
                <p className="pack-desc">{h.description}</p>
                <div className="pack-meta muted small">
                  <span>
                    <Download size={12} /> {nf.format(h.downloads)}
                  </span>
                  <span>màj {dateFmt.format(new Date(h.updated))}</span>
                  {h.loaders.slice(0, 2).map((l) => (
                    <span key={l} className="badge">
                      {l}
                    </span>
                  ))}
                  {h.mcVersions[0] && <span className="badge">{h.mcVersions[0]}</span>}
                </div>
              </div>
            </button>
          ))}
          {hits.length === 0 && available && <p className="muted">Aucun modpack trouvé.</p>}
        </div>
      )}

      {selected && current && (
        <PackVersions
          hit={selected}
          onClose={() => setSelected(null)}
          onPick={(v) => {
            const mcVersion = v.mcVersions.find((x) => /^\d/.test(x)) ?? current.version;
            const modpack: ServerSpec['modpack'] =
              selected.platform === 'modrinth' ? { platform: 'modrinth', project: selected.slug, version: v.id } : { platform: 'curseforge', slug: selected.slug, fileId: Number(v.id) };
            setSelected(null);
            setInstall({
              label: `${selected.title} — ${v.name}`,
              changes: { modpack, version: mcVersion, javaTag: javaFor(mcVersion), memory: memoryFor(current.memory) },
            });
          }}
        />
      )}

      <ConfirmDialog open={install !== null} title="Installer ce modpack ?" confirmLabel="Installer" danger onCancel={() => setInstall(null)} onConfirm={() => void doInstall()}>
        <p>
          <strong>{install?.label}</strong>
        </p>
        <ul className="restore-steps muted small">
          <li>Une sauvegarde complète est faite juste avant (retour possible depuis Sauvegardes).</li>
          <li>Le serveur redémarre et télécharge les mods : plusieurs minutes la première fois.</li>
          <li>Les mods actuels peuvent être remplacés ; les mondes ne sont jamais supprimés.</li>
          <li>Chaque joueur doit installer le même modpack sur son jeu pour se connecter.</li>
          {install?.changes.memory === '4G' && current && current.memory !== '4G' && <li>La mémoire passe à 4G (minimum conseillé pour un modpack).</li>}
        </ul>
      </ConfirmDialog>
      <ConfirmDialog
        open={downgradeAsk !== null}
        title="Version de Minecraft plus ancienne"
        confirmLabel="Oui, je confirme"
        danger
        onCancel={() => (downgradeAsk?.resolve(false), setDowngradeAsk(null))}
        onConfirm={() => (downgradeAsk?.resolve(true), setDowngradeAsk(null))}
      >
        <p>{downgradeAsk?.message}</p>
      </ConfirmDialog>
    </div>
  );
}

function PackVersions({ hit, onClose, onPick }: { hit: Hit; onClose: () => void; onPick: (v: PackVersion) => void }) {
  const [versions, setVersions] = useState<PackVersion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const url = hit.platform === 'modrinth' ? `/api/modpacks/modrinth/${hit.slug}/versions` : `/api/modpacks/curseforge/${hit.id}/files`;
    api<{ versions: PackVersion[] }>(url)
      .then((r) => setVersions(r.versions))
      .catch((err) => setError(errMsg(err)));
  }, [hit]);
  return (
    <ConfirmDialog open title={hit.title} confirmLabel="Fermer" onCancel={onClose} onConfirm={onClose}>
      <p className="muted small">
        {hit.description}{' '}
        <a href={hit.url} target="_blank" rel="noreferrer noopener">
          Voir la page <ExternalLink size={11} />
        </a>
      </p>
      {error && <p className="form-error">{error}</p>}
      {!versions && !error && <div className="skeleton" style={{ height: 120, marginTop: '0.75rem' }} />}
      <div className="pack-versions">
        {versions?.map((v) => (
          <div key={v.id} className="pack-version">
            <div className="grow">
              <strong>{v.name}</strong>
              <div className="muted small">
                {v.mcVersions.slice(0, 3).join(', ')} · {v.loaders.join(', ')} · {dateFmt.format(new Date(v.date))}
                {v.channel !== 'release' && <span className="badge" style={{ marginLeft: 6 }}>{v.channel}</span>}
              </div>
            </div>
            <button className="btn btn-primary btn-sm" onClick={() => onPick(v)}>
              Installer
            </button>
          </div>
        ))}
      </div>
    </ConfirmDialog>
  );
}

function FtbForm({ current, busy, onInstall }: { current: ServerSpec | undefined; busy: boolean; onInstall: (changes: Partial<ServerSpec>, label: string) => void }) {
  const [packId, setPackId] = useState('');
  const [versionId, setVersionId] = useState('');
  return (
    <form
      className="card subsection"
      onSubmit={(e) => {
        e.preventDefault();
        if (!current) return;
        onInstall(
          { modpack: { platform: 'ftb', packId: Number(packId), versionId: versionId ? Number(versionId) : null }, memory: (parseMemoryMb(current.memory) ?? 0) < 4096 ? '4G' : current.memory, javaTag: 'java21' },
          `FTB modpack #${packId}${versionId ? ` (version ${versionId})` : ' (dernière version)'}`,
        );
      }}
    >
      <p className="muted">
        Trouve le modpack sur{' '}
        <a href="https://www.feed-the-beast.com/modpacks" target="_blank" rel="noreferrer noopener">
          feed-the-beast.com <ExternalLink size={11} />
        </a>{' '}
        : son numéro est dans l’adresse de la page. La version est facultative (la plus récente sinon).
      </p>
      <div className="row-actions wrap">
        <input value={packId} onChange={(e) => setPackId(e.target.value.replace(/\D/g, ''))} placeholder="N° du modpack (ex. 126)" required />
        <input value={versionId} onChange={(e) => setVersionId(e.target.value.replace(/\D/g, ''))} placeholder="N° de version (facultatif)" />
        <button className="btn btn-primary btn-sm" disabled={!packId || busy}>
          Installer
        </button>
      </div>
      <p className="muted small">Les modpacks FTB récents utilisent Java 21 ; pour un pack ancien (Minecraft 1.12…), passe Java sur 8 dans Paramètres › Hébergement.</p>
    </form>
  );
}
