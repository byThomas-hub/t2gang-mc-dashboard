import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowRight, Check, Package, Search, ShieldCheck, TriangleAlert } from 'lucide-react';
import { compareMcVersions, javaFor, SERVER_TYPE_INFO, SERVER_TYPES, type ServerSpec, type ServerType } from '@mcd/shared';
import { api, ApiRequestError } from '../lib/api';
import { getConfig, patchConfig, type ConfigResponse } from '../lib/config';
import { useServer } from '../lib/server';
import { useToast } from '../lib/toast';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ServerGate } from './Dashboard';

interface VersionList {
  versions: { id: string; stable: boolean }[];
  loaders?: Record<string, string[]>;
  globalLoaders?: string[];
}

const KIND_LABEL = { vanilla: 'Officiel', plugins: 'Plugins', mods: 'Mods', hybrid: 'Mods + plugins' } as const;
const errMsg = (err: unknown) => (err instanceof ApiRequestError ? err.message : 'Erreur inattendue.');

export function VersionsPage() {
  const { status, serverId } = useServer();
  if (!status || !serverId) {
    return (
      <div className="page">
        <ServerGate />
      </div>
    );
  }
  return <Versions key={serverId} serverId={serverId} />;
}

/** Libellé court d'une configuration (« Fabric 26.3 », « Modpack Cobblemon »). */
export function specLabel(s: ServerSpec): string {
  if (s.modpack) return `Modpack ${s.modpack.platform === 'modrinth' ? s.modpack.project : s.modpack.platform === 'curseforge' ? s.modpack.slug : `FTB #${s.modpack.packId}`}`;
  return `${SERVER_TYPE_INFO[s.type].label} ${s.version}${s.loaderVersion ? ` (${s.loaderVersion})` : ''}`;
}

function Versions({ serverId }: { serverId: string }) {
  const toast = useToast();
  const { refreshStatus } = useServer();
  const [cfg, setCfg] = useState<ConfigResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [type, setType] = useState<ServerType>('VANILLA');
  const [list, setList] = useState<VersionList | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [showUnstable, setShowUnstable] = useState(false);
  const [version, setVersion] = useState<string | null>(null);
  const [loader, setLoader] = useState<string>('');
  const [arclight, setArclight] = useState<'NEOFORGE' | 'FORGE' | 'FABRIC'>('NEOFORGE');
  const [confirming, setConfirming] = useState(false);
  const [downgradeAsk, setDowngradeAsk] = useState<{ message: string; resolve: (ok: boolean) => void } | null>(null);
  const [applying, setApplying] = useState(false);

  const load = useCallback(async () => {
    try {
      const c = await getConfig(serverId);
      setCfg(c);
      setType(c.spec.modpack ? 'VANILLA' : c.spec.type);
      if (c.spec.arclightType) setArclight(c.spec.arclightType);
      setError(null);
    } catch (err) {
      setError(errMsg(err));
    }
  }, [serverId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setList(null);
    setListError(null);
    setVersion(null);
    setLoader('');
    api<VersionList>(`/api/versions/${type}`)
      .then(setList)
      .catch((err) => setListError(errMsg(err)));
  }, [type]);

  const current = cfg?.spec;
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (list?.versions ?? []).filter((v) => (showUnstable || v.stable) && (!q || v.id.toLowerCase().includes(q))).slice(0, 120);
  }, [list, query, showUnstable]);
  const loaders = version ? (list?.loaders?.[version] ?? list?.globalLoaders ?? []) : [];
  const needsLoader = Boolean(SERVER_TYPE_INFO[type].loaderVar);

  const next: Partial<ServerSpec> | null = version
    ? {
        type,
        version,
        loaderVersion: needsLoader ? loader || null : null,
        arclightType: type === 'ARCLIGHT' ? arclight : null,
        javaTag: javaFor(version),
        modpack: null,
      }
    : null;
  const isDowngrade = Boolean(current && version && compareMcVersions(version, current.version) < 0);
  const ecosystemChange = Boolean(current && SERVER_TYPE_INFO[current.type].kind !== SERVER_TYPE_INFO[type].kind && !current.modpack);

  const apply = async () => {
    if (!next) return;
    setConfirming(false);
    setApplying(true);
    try {
      const res = await patchConfig(serverId, next, (message) => new Promise((resolve) => setDowngradeAsk({ message, resolve })));
      if (res) {
        toast('success', res.changed.length ? `C’est parti : ${specLabel(res.spec)}. Le serveur redémarre${res.backup ? ` (sauvegarde ${res.backup} faite avant)` : ''}.` : 'Rien à changer.');
        await load();
        void refreshStatus();
      }
    } catch (err) {
      toast('error', errMsg(err));
    } finally {
      setApplying(false);
    }
  };

  if (error) {
    return (
      <div className="page">
        <div className="callout callout-bad">
          <TriangleAlert size={18} />
          <p>{error}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Versions</h1>
          <p className="muted">Change le type de serveur ou la version de Minecraft. Une sauvegarde est toujours faite avant.</p>
        </div>
      </div>

      {current && (
        <div className="card current-config">
          <div className="grow">
            <span className="stat-label">Actuellement</span>
            <strong>{specLabel(current)}</strong>
            <span className="muted small">
              Java {current.javaTag === 'latest' ? '25 (latest)' : current.javaTag.replace('java', '')} · {current.memory} de mémoire
            </span>
          </div>
          {current.modpack && (
            <span className="badge kind-manual">
              <Package size={12} /> Modpack
            </span>
          )}
        </div>
      )}

      <h2 className="section-title">1. Type de serveur</h2>
      <div className="type-grid">
        {SERVER_TYPES.map((t) => {
          const info = SERVER_TYPE_INFO[t];
          const isCurrent = current?.type === t && !current.modpack;
          return (
            <button key={t} className={`type-card ${type === t ? 'active' : ''}`} onClick={() => setType(t)}>
              <span className={`type-kind kind-${info.kind}`}>{KIND_LABEL[info.kind]}</span>
              <strong>
                {info.label} {isCurrent && <Check size={14} className="text-ok" />}
              </strong>
              <span className="muted small">{info.description}</span>
            </button>
          );
        })}
      </div>

      <h2 className="section-title">2. Version de Minecraft</h2>
      <div className="card version-picker">
        <div className="logs-toolbar" style={{ border: 0, background: 'none', padding: 0 }}>
          <div className="files-search grow">
            <Search size={15} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Chercher une version (ex. 1.21)" />
          </div>
          <label className="check">
            <input type="checkbox" checked={showUnstable} onChange={(e) => setShowUnstable(e.target.checked)} /> Snapshots et pré-versions
          </label>
        </div>
        {listError && <p className="form-error">Liste indisponible : {listError}</p>}
        {!list && !listError && <div className="skeleton" style={{ height: 120 }} />}
        <div className="version-grid">
          {shown.map((v) => (
            <button
              key={v.id}
              className={`chip version-chip ${version === v.id ? 'active' : ''} ${current?.version === v.id && current.type === type ? 'is-current' : ''}`}
              onClick={() => {
                setVersion(v.id);
                setLoader('');
              }}
            >
              {v.id}
              {!v.stable && <span className="muted"> ·β</span>}
            </button>
          ))}
          {list && shown.length === 0 && <p className="muted">Aucune version ne correspond.</p>}
        </div>

        {version && needsLoader && (
          <label className="form compact" style={{ marginTop: '1rem' }}>
            Version de {SERVER_TYPE_INFO[type].label}
            <select value={loader} onChange={(e) => setLoader(e.target.value)}>
              <option value="">La plus récente (recommandé)</option>
              {loaders.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </label>
        )}
        {type === 'ARCLIGHT' && (
          <label className="form compact" style={{ marginTop: '1rem' }}>
            Variante Arclight
            <select value={arclight} onChange={(e) => setArclight(e.target.value as typeof arclight)}>
              <option value="NEOFORGE">NeoForge</option>
              <option value="FORGE">Forge</option>
              <option value="FABRIC">Fabric</option>
            </select>
          </label>
        )}
      </div>

      {current && next && (
        <div className="card apply-card">
          <div className="change-line">
            <span>{specLabel(current)}</span>
            <ArrowRight size={16} />
            <strong>
              {SERVER_TYPE_INFO[type].label} {version}
            </strong>
          </div>
          {isDowngrade && (
            <p className="field-warning">
              <TriangleAlert size={14} /> Version plus ancienne : un monde ouvert en {current.version} peut ne pas fonctionner en {version}.
            </p>
          )}
          {ecosystemChange && (
            <p className="field-warning">
              <TriangleAlert size={14} /> Tu changes de famille ({KIND_LABEL[SERVER_TYPE_INFO[current.type].kind]} → {KIND_LABEL[SERVER_TYPE_INFO[type].kind]}) : les plugins ou mods actuels ne seront plus chargés.
            </p>
          )}
          <p className="muted small">
            <ShieldCheck size={13} /> Sauvegarde automatique avant le changement · Java {javaFor(version!).replace('java', '').replace('latest', '25')} · le serveur redémarre (1 à 3 minutes la première fois).
          </p>
          <div>
            <button className="btn btn-primary" onClick={() => setConfirming(true)} disabled={applying}>
              {applying ? 'Changement en cours…' : 'Appliquer'}
            </button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirming}
        title="Changer la version du serveur ?"
        confirmLabel="Changer"
        danger={isDowngrade || ecosystemChange}
        onCancel={() => setConfirming(false)}
        onConfirm={() => void apply()}
      >
        <p>
          {current && specLabel(current)} → <strong>{SERVER_TYPE_INFO[type].label} {version}</strong>
        </p>
        <p className="muted">Les joueurs connectés seront déconnectés. Une sauvegarde est faite juste avant : tu pourras revenir en arrière depuis Sauvegardes.</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={downgradeAsk !== null}
        title="Revenir à une version plus ancienne ?"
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
