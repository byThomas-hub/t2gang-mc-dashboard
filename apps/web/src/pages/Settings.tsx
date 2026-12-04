import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Copy, Eye, FileCode2, ImageUp, Link2, Lock, RotateCw, Save, Timer, Trash2, TriangleAlert, Undo2, Upload } from 'lucide-react';
import {
  SETTING_FIELDS,
  SETTINGS_TABS,
  type RconInfo,
  type SettingField,
  type SettingsResponse,
  type SettingsTab,
  type SettingsUpdateResponse,
} from '@mcd/shared';
import { api, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useServer } from '../lib/server';
import { useToast } from '../lib/toast';
import { uploadFiles } from '../lib/upload';
import { CountdownSettings } from '../components/CountdownSettings';
import { JAVA_TAGS, javaFor, type JavaTag } from '@mcd/shared';
import { getConfig, patchConfig, type ConfigResponse } from '../lib/config';
import { specLabel } from './Versions';
import { MotdEditor } from '../components/Motd';
import { ServerGate } from './Dashboard';

type TabId = SettingsTab | 'hosting';
const errMsg = (err: unknown) => (err instanceof ApiRequestError ? err.message : 'Erreur inattendue.');

export function SettingsPage() {
  const { status, serverId } = useServer();
  if (!status || !serverId) {
    return (
      <div className="page">
        <ServerGate />
      </div>
    );
  }
  return <SettingsEditor key={serverId} serverId={serverId} />;
}

function SettingsEditor({ serverId }: { serverId: string }) {
  const toast = useToast();
  const { status, refreshStatus } = useServer();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('onglet') as TabId) || 'server';
  const base = `/api/servers/${encodeURIComponent(serverId)}`;

  const [data, setData] = useState<SettingsResponse | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [needsRestart, setNeedsRestart] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await api<SettingsResponse>(`${base}/settings`);
      setData(d);
      setDraft({});
      setError(null);
    } catch (err) {
      setError(errMsg(err));
    }
  }, [base]);

  useEffect(() => {
    void load();
  }, [load]);

  const value = (key: string) => draft[key] ?? data?.properties[key] ?? '';
  const set = (key: string, v: string) =>
    setDraft((d) => {
      const n = { ...d };
      if (v === (data?.properties[key] ?? '')) delete n[key];
      else n[key] = v;
      return n;
    });
  const dirty = Object.keys(draft);

  const save = async () => {
    setSaving(true);
    try {
      const res = await api<SettingsUpdateResponse>(`${base}/settings`, { method: 'PATCH', body: { changes: draft } });
      toast('success', `${res.changed.length} réglage(s) enregistré(s).`);
      if (res.restartRequired) setNeedsRestart(true);
      await load();
    } catch (err) {
      toast('error', errMsg(err));
    } finally {
      setSaving(false);
    }
  };

  const restart = async (delay: number) => {
    try {
      await api(`${base}/power`, { method: 'POST', body: { action: 'restart', delaySeconds: delay } });
      setNeedsRestart(false);
      toast('success', delay ? `Redémarrage dans ${delay} s, annoncé en jeu.` : 'Redémarrage en cours.');
      void refreshStatus();
    } catch (err) {
      toast('error', errMsg(err));
    }
  };

  const fields = SETTING_FIELDS.filter((f) => f.tab === tab);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Paramètres</h1>
          <p className="muted">Réglages de server.properties. Ils s’appliquent au prochain redémarrage du serveur.</p>
        </div>
        <Link className="btn btn-ghost btn-sm" to="/fichiers?fichier=server.properties">
          <FileCode2 size={15} /> Éditer le fichier brut
        </Link>
      </div>

      {needsRestart && (
        <div className="callout callout-warn restart-banner">
          <RotateCw size={18} />
          <div className="grow">
            <strong>Redémarrage nécessaire</strong>
            <p>Les modifications seront prises en compte au prochain démarrage du serveur.</p>
          </div>
          {status?.state === 'running' && (
            <>
              <button className="btn btn-ghost btn-sm" onClick={() => void restart(10)}>
                <Timer size={14} /> Dans 10 s
              </button>
              <button className="btn btn-primary btn-sm" onClick={() => void restart(0)}>
                <RotateCw size={14} /> Redémarrer maintenant
              </button>
            </>
          )}
        </div>
      )}

      <div className="tabs" role="tablist">
        {SETTINGS_TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            className={`tab ${tab === t.id ? 'active' : ''}`}
            onClick={() => setParams(t.id === 'server' ? {} : { onglet: t.id })}
          >
            {t.label}
            {SETTING_FIELDS.some((f) => f.tab === t.id && f.key in draft) && <span className="tab-dot" />}
          </button>
        ))}
      </div>

      {error && (
        <div className="callout callout-bad">
          <div>
            <strong>Impossible de lire les paramètres.</strong>
            <p>{error}</p>
          </div>
        </div>
      )}
      {!data && !error && <div className="card skeleton" style={{ height: 420 }} />}

      {data && (
        <div className="card settings-card">
          {fields.length > 0 && (
            <div className="fields">
              {fields.map((f) => (
                <Field key={f.key} field={f} value={value(f.key)} original={data.properties[f.key]} onChange={(v) => set(f.key, v)} iconUrl={data.iconUrl} />
              ))}
            </div>
          )}
          {tab === 'protocols' && <RconBlock base={base} />}
          {tab === 'resource-pack' && <ResourcePack base={base} data={data} onChanged={() => (setNeedsRestart(true), void load())} />}
          {tab === 'hosting' && <Hosting base={base} data={data} onChanged={load} />}
        </div>
      )}

      {dirty.length > 0 && (
        <div className="save-bar">
          <span>
            {dirty.length} modification(s) non enregistrée(s)
          </span>
          <button className="btn btn-ghost btn-sm" onClick={() => setDraft({})}>
            <Undo2 size={14} /> Annuler
          </button>
          <button className="btn btn-primary btn-sm" onClick={() => void save()} disabled={saving}>
            <Save size={14} /> {saving ? 'Enregistrement…' : 'Enregistrer'}
          </button>
        </div>
      )}
    </div>
  );
}

function Field({ field, value, original, onChange, iconUrl }: { field: SettingField; value: string; original?: string; onChange: (v: string) => void; iconUrl: string | null }) {
  const t = field.type;
  const changed = original !== undefined ? value !== original : value !== '';
  const id = `f-${field.key}`;
  return (
    <div className={`field ${changed ? 'changed' : ''} ${t.kind === 'motd' ? 'field-wide' : ''}`}>
      <div className="field-label">
        <label htmlFor={id}>{field.label}</label>
        {field.help && <p className="muted small">{field.help}</p>}
        {field.warning && changed && (
          <p className="field-warning">
            <TriangleAlert size={13} /> {field.warning}
          </p>
        )}
      </div>
      <div className="field-input">
        {t.kind === 'bool' && (
          <button id={id} type="button" role="switch" aria-checked={value === 'true'} className={`switch ${value === 'true' ? 'on' : ''}`} onClick={() => onChange(value === 'true' ? 'false' : 'true')}>
            <span />
          </button>
        )}
        {t.kind === 'int' && (
          <div className="input-unit">
            <input id={id} type="number" min={t.min} max={t.max} value={value} onChange={(e) => onChange(e.target.value)} />
            {t.unit && <span>{t.unit}</span>}
          </div>
        )}
        {t.kind === 'enum' && (
          <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
            {!t.options.some((o) => o.value === value) && <option value={value}>{value || '—'}</option>}
            {t.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        )}
        {t.kind === 'text' && <input id={id} value={value} maxLength={t.max} placeholder={t.placeholder} onChange={(e) => onChange(e.target.value)} />}
        {t.kind === 'motd' && <MotdEditor value={value} onChange={onChange} icon={iconUrl} />}
      </div>
    </div>
  );
}

function RconBlock({ base }: { base: string }) {
  const toast = useToast();
  const [info, setInfo] = useState<RconInfo | null>(null);
  const reveal = async () => {
    try {
      setInfo(await api<RconInfo>(`${base}/settings/rcon`, { method: 'POST' }));
    } catch (err) {
      toast('error', errMsg(err));
    }
  };
  return (
    <div className="subsection">
      <h2>
        <Lock size={16} /> RCON
      </h2>
      <p className="muted small">
        Géré par le dashboard : c’est par là qu’il envoie les commandes. Il n’est jamais exposé sur Internet, et le mot de passe vient
        des secrets Docker.
      </p>
      <dl className="kv">
        <dt>État</dt>
        <dd>Activé</dd>
        <dt>Port (interne)</dt>
        <dd className="mono">{info?.port ?? 25575}</dd>
        <dt>Mot de passe</dt>
        <dd className="secret-row">
          <code>{info ? info.password : '••••••••••••••••'}</code>
          {info ? (
            <button className="btn btn-ghost btn-sm" onClick={() => navigator.clipboard.writeText(info.password).then(() => toast('info', 'Mot de passe copié.'))}>
              <Copy size={13} /> Copier
            </button>
          ) : (
            <button className="btn btn-ghost btn-sm" onClick={() => void reveal()}>
              <Eye size={13} /> Afficher
            </button>
          )}
        </dd>
      </dl>
    </div>
  );
}

function ResourcePack({ base, data, onChanged }: { base: string; data: SettingsResponse; onChanged: () => void }) {
  const toast = useToast();
  const [url, setUrl] = useState('');
  const [prompt, setPrompt] = useState(data.resourcePack.prompt);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const pack = data.resourcePack;

  const act = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key);
    try {
      await fn();
      toast('success', ok);
      onChanged();
    } catch (err) {
      toast('error', errMsg(err));
    } finally {
      setBusy(null);
    }
  };

  const upload = async (file: File) => {
    setProgress(0);
    const res = await uploadFiles(`${base}/resource-pack/upload`, [{ field: 'pack', file }], setProgress);
    setProgress(null);
    if (!res.ok) return toast('error', res.message ?? 'Envoi impossible.');
    toast('success', 'Pack envoyé, SHA1 calculé.');
    onChanged();
  };

  return (
    <div className="subsection">
      <h2>Pack actuel</h2>
      {pack.url ? (
        <dl className="kv">
          <dt>Adresse</dt>
          <dd className="mono">{pack.url}</dd>
          <dt>SHA1</dt>
          <dd className="mono">{pack.sha1 || '—'}</dd>
          <dt>Hébergé</dt>
          <dd>{pack.hosted ? 'par le dashboard' : 'ailleurs'}</dd>
        </dl>
      ) : (
        <p className="muted">Aucun pack de ressources.</p>
      )}

      <div className="pack-actions">
        <button className="btn btn-primary btn-sm" onClick={() => input.current?.click()} disabled={progress !== null}>
          <Upload size={14} /> {progress !== null ? `Envoi… ${Math.round(progress * 100)} %` : 'Envoyer un .zip'}
        </button>
        <input ref={input} type="file" accept=".zip,application/zip" hidden onChange={(e) => (e.target.files?.[0] && void upload(e.target.files[0]), (e.target.value = ''))} />
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            void act('url', () => api(`${base}/resource-pack/url`, { method: 'POST', body: { url } }), 'Pack enregistré, SHA1 calculé.');
          }}
        >
          <Link2 size={15} className="muted" />
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://… (lien direct vers le .zip)" />
          <button className="btn btn-ghost btn-sm" disabled={!url || busy === 'url'}>
            {busy === 'url' ? 'Téléchargement…' : 'Utiliser'}
          </button>
        </form>
        {pack.url && (
          <button className="btn btn-danger-ghost btn-sm" onClick={() => void act('rm', () => api(`${base}/resource-pack`, { method: 'DELETE' }), 'Pack retiré.')}>
            <Trash2 size={14} /> Retirer
          </button>
        )}
      </div>

      <form
        className="form compact"
        onSubmit={(e) => {
          e.preventDefault();
          void act('prompt', () => api(`${base}/resource-pack/prompt`, { method: 'POST', body: { text: prompt } }), 'Message enregistré.');
        }}
      >
        <label>
          Message affiché au joueur
          <input value={prompt} maxLength={200} onChange={(e) => setPrompt(e.target.value)} placeholder="Ex. Le pack du T2GANG, accepte-le !" />
        </label>
        <div>
          <button className="btn btn-ghost btn-sm" disabled={prompt === pack.prompt || busy === 'prompt'}>
            Enregistrer le message
          </button>
        </div>
      </form>
      <p className="muted small">Le SHA1 est calculé automatiquement : le jeu s’en sert pour vérifier que le pack n’a pas changé.</p>
    </div>
  );
}

function Hosting({ base, data, onChanged }: { base: string; data: SettingsResponse; onChanged: () => void }) {
  const { status } = useServer();
  const { can } = useAuth();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const uploadIcon = async (file: File) => {
    setBusy(true);
    const res = await uploadFiles(`${base}/icon`, [{ field: 'icon', file }]);
    setBusy(false);
    if (!res.ok) return toast('error', res.message ?? 'Envoi impossible.');
    toast('success', 'Icône mise à jour (recadrée en 64×64).');
    onChanged();
  };

  return (
    <>
      <div className="subsection">
        <h2>Icône du serveur</h2>
        <div className="icon-row">
          <img className="server-icon-big" src={data.iconUrl ?? '/icon.svg'} alt="Icône actuelle" width={64} height={64} />
          <div className="row-actions wrap">
            <button className="btn btn-primary btn-sm" onClick={() => input.current?.click()} disabled={busy}>
              <ImageUp size={14} /> {busy ? 'Envoi…' : 'Changer l’icône'}
            </button>
            {data.iconUrl && (
              <button
                className="btn btn-ghost btn-sm"
                onClick={() =>
                  void api(`${base}/icon`, { method: 'DELETE' })
                    .then(() => (toast('success', 'Icône retirée.'), onChanged()))
                    .catch((err) => toast('error', errMsg(err)))
                }
              >
                <Trash2 size={14} /> Retirer
              </button>
            )}
            <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(e) => (e.target.files?.[0] && void uploadIcon(e.target.files[0]), (e.target.value = ''))} />
          </div>
        </div>
        <p className="muted small">N’importe quelle image : elle est recadrée sur la partie intéressante puis réduite en 64×64.</p>
      </div>

      {status && can('settings.manage') && (
        <div className="subsection">
          <h2>Messages de redémarrage et d’arrêt</h2>
          <CountdownSettings status={status} />
        </div>
      )}

      <EngineSettings />
    </>
  );
}

/** Mémoire, Java, flags JVM : appliqués par l'agent (le serveur redémarre). */
function EngineSettings() {
  const { serverId, refreshStatus } = useServer();
  const { can } = useAuth();
  const toast = useToast();
  const [cfg, setCfg] = useState<ConfigResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [memory, setMemory] = useState('2G');
  const [javaTag, setJavaTag] = useState<JavaTag>('latest');
  const [aikar, setAikar] = useState(false);
  const [xx, setXx] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    if (!serverId) return;
    getConfig(serverId)
      .then((c) => {
        setCfg(c);
        setMemory(c.spec.memory);
        setJavaTag(c.spec.javaTag);
        setAikar(c.spec.aikarFlags);
        setXx(c.spec.jvmXXOpts.join('\n'));
      })
      .catch((err) => setError(errMsg(err)));
  }, [serverId]);
  useEffect(load, [load]);

  if (!can('versions.manage')) return null;
  if (error) return <div className="callout callout-warn"><Lock size={16} /><p>{error}</p></div>;
  if (!cfg || !serverId) return <div className="skeleton" style={{ height: 160 }} />;

  const spec = cfg.spec;
  const xxList = xx.split('\n').map((l) => l.trim()).filter(Boolean);
  const dirty = memory !== spec.memory || javaTag !== spec.javaTag || aikar !== spec.aikarFlags || xxList.join(' ') !== spec.jvmXXOpts.join(' ');
  const recommended = javaFor(spec.version);

  const save = async () => {
    setBusy(true);
    try {
      await patchConfig(serverId, { memory, javaTag, aikarFlags: aikar, jvmXXOpts: xxList }, async () => false);
      toast('success', 'Appliqué : le serveur redémarre avec les nouveaux réglages.');
      load();
      void refreshStatus();
    } catch (err) {
      toast('error', errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="subsection">
      <h2>Moteur du serveur</h2>
      <p className="muted small">
        {specLabel(spec)} · image <code>itzg/minecraft-server:{spec.javaTag}</code>. Pour changer de type ou de version : page Versions.
      </p>
      <div className="fields">
        <div className="field">
          <div className="field-label">
            <label>Mémoire allouée</label>
            <p className="muted small">Laisse 1 à 2 Go au système et au dashboard. Modpack : 6 à 8 Go conseillés.</p>
          </div>
          <div className="field-input">
            <select value={memory} onChange={(e) => setMemory(e.target.value)}>
              {[...new Set(['1G', '2G', '3G', '4G', '5G', '6G', '8G', '10G', '12G', '16G', spec.memory])].map((m) => (
                <option key={m} value={m}>{m.replace('G', ' Go').replace('M', ' Mo')}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="field">
          <div className="field-label">
            <label>Version de Java</label>
            <p className="muted small">Recommandée pour {spec.version} : {recommended === 'latest' ? 'Java 25' : `Java ${recommended.replace('java', '')}`}.</p>
          </div>
          <div className="field-input">
            <select value={javaTag} onChange={(e) => setJavaTag(e.target.value as JavaTag)}>
              {JAVA_TAGS.map((t) => (
                <option key={t} value={t}>{t === 'latest' ? 'Java 25 (latest)' : `Java ${t.replace('java', '')}`}{t === recommended ? ' — recommandé' : ''}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="field">
          <div className="field-label">
            <label>Flags d’Aikar</label>
            <p className="muted small">Réglages du ramasse-miettes Java éprouvés pour Minecraft : moins de saccades.</p>
          </div>
          <div className="field-input">
            <button type="button" role="switch" aria-checked={aikar} className={`switch ${aikar ? 'on' : ''}`} onClick={() => setAikar(!aikar)}>
              <span />
            </button>
          </div>
        </div>
        <div className="field field-wide">
          <div className="field-label">
            <label>Options JVM supplémentaires</label>
            <p className="muted small">Une option <code>-XX:</code> par ligne (pour les experts). Les autres options sont refusées par sécurité.</p>
          </div>
          <textarea className="motd-input mono" rows={3} value={xx} onChange={(e) => setXx(e.target.value)} placeholder="-XX:+UseZGC" />
        </div>
      </div>
      {dirty && (
        <div className="row-actions">
          <button className="btn btn-primary btn-sm" onClick={() => void save()} disabled={busy}>
            {busy ? 'Application…' : 'Appliquer (redémarre le serveur)'}
          </button>
        </div>
      )}
      <p className="muted small">
        Le mode BungeeCord et le fichier de démarrage personnalisé arrivent avec le multi-serveurs (étape 9), qui ajoute les proxys.
      </p>
    </div>
  );
}
