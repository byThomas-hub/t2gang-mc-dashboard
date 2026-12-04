import { useEffect, useState } from 'react';
import { Copy, Network, Plus, Trash2 } from 'lucide-react';
import type { ExtraPort, ServerSpec } from '@mcd/shared';
import { ApiRequestError } from '../lib/api';
import { getConfig, patchConfig } from '../lib/config';
import { useServer } from '../lib/server';
import { useToast } from '../lib/toast';
import { ServerGate } from './Dashboard';

const errMsg = (err: unknown) => (err instanceof ApiRequestError ? err.message : 'Erreur inattendue.');

/** Ports courants : de quoi éviter de chercher sur internet. */
const PRESETS: ExtraPort[] = [
  { port: 24454, protocol: 'udp', label: 'Simple Voice Chat' },
  { port: 19132, protocol: 'udp', label: 'Geyser (Bedrock)' },
  { port: 8192, protocol: 'tcp', label: 'Votifier' },
  { port: 8804, protocol: 'tcp', label: 'Plan (statistiques)' },
];

export function AccessPage() {
  const { status, serverId } = useServer();
  if (!status || !serverId) {
    return (
      <div className="page">
        <ServerGate />
      </div>
    );
  }
  return <Access key={serverId} serverId={serverId} />;
}

function Access({ serverId }: { serverId: string }) {
  const toast = useToast();
  const { status, refreshStatus } = useServer();
  const [spec, setSpec] = useState<ServerSpec | null>(null);
  const [port, setPort] = useState('');
  const [extra, setExtra] = useState<ExtraPort[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getConfig(serverId)
      .then((c) => {
        setSpec(c.spec);
        setPort(String(c.spec.port));
        setExtra(c.spec.extraPorts);
      })
      .catch((err) => setError(errMsg(err)));
  }, [serverId]);

  const host = status?.address.host ?? '';
  const address = spec && spec.port !== 25565 ? `${host}:${spec.port}` : host;
  const dirty = spec && (String(spec.port) !== port || JSON.stringify(spec.extraPorts) !== JSON.stringify(extra));
  // RCON (25575 en interne) n'est jamais publié : on le refuse ici aussi pour éviter la confusion
  const bad = extra.find((p) => !p.label.trim() || !(p.port >= 1024 && p.port <= 65535) || p.port === Number(port));

  const save = async () => {
    setBusy(true);
    try {
      const res = await patchConfig(serverId, { port: Number(port), extraPorts: extra.map((p) => ({ ...p, label: p.label.trim() })) }, async () => false);
      if (res) {
        setSpec(res.spec);
        toast('success', 'Ports enregistrés : le serveur a été recréé avec la nouvelle configuration.');
        void refreshStatus();
      }
    } catch (err) {
      toast('error', errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  const copy = (v: string) => void navigator.clipboard.writeText(v).then(() => toast('success', 'Copié.'));

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Accès</h1>
          <p className="muted">Comment rejoindre le serveur, et les ports ouverts sur internet.</p>
        </div>
      </div>
      {error && <p className="form-error">{error}</p>}

      <section className="card">
        <h2 className="card-title">
          <Network size={16} /> Se connecter
        </h2>
        <div className="access-rows">
          <div className="access-row">
            <span className="muted small">Minecraft Java (Multijoueur › Ajouter un serveur)</span>
            <button className="copy-chip" onClick={() => copy(address)}>
              <code>{address || '—'}</code> <Copy size={13} />
            </button>
          </div>
          {status?.address.custom && (
            <div className="access-row">
              <span className="muted small">Adresse personnalisée</span>
              <button className="copy-chip" onClick={() => copy(status.address.custom!)}>
                <code>{status.address.custom}</code> <Copy size={13} />
              </button>
            </div>
          )}
          {extra
            .filter((p) => /bedrock|geyser/i.test(p.label))
            .map((p) => (
              <div key={p.port} className="access-row">
                <span className="muted small">Minecraft Bedrock (mobile, console) : adresse {host}, port</span>
                <button className="copy-chip" onClick={() => copy(String(p.port))}>
                  <code>{p.port}</code> <Copy size={13} />
                </button>
              </div>
            ))}
        </div>
        <p className="muted small">L’adresse se change depuis le tableau de bord (crayon à côté de l’adresse).</p>
      </section>

      {spec && (
        <section className="card">
          <h2 className="card-title">Ports</h2>
          <div className="access-port">
            <label>
              <span className="muted small">Port du jeu (TCP)</span>
              <input type="number" min={1024} max={65535} value={port} onChange={(e) => setPort(e.target.value)} />
            </label>
          </div>
          <h3 className="small muted" style={{ margin: '0.75rem 0 0.4rem' }}>
            Ports supplémentaires (plugins / mods)
          </h3>
          {extra.length === 0 && <p className="muted small">Aucun. Ajoute-en un si un plugin ou un mod le demande (chat vocal, Bedrock…).</p>}
          {extra.map((p, i) => (
            <div key={i} className="extra-port">
              <input value={p.label} maxLength={30} placeholder="Nom" onChange={(e) => setExtra(extra.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
              <input type="number" min={1024} max={65535} value={p.port} onChange={(e) => setExtra(extra.map((x, j) => (j === i ? { ...x, port: Number(e.target.value) } : x)))} />
              <select value={p.protocol} onChange={(e) => setExtra(extra.map((x, j) => (j === i ? { ...x, protocol: e.target.value as 'tcp' | 'udp' } : x)))}>
                <option value="tcp">TCP</option>
                <option value="udp">UDP</option>
              </select>
              <button className="btn btn-sm btn-ghost" aria-label="Retirer" onClick={() => setExtra(extra.filter((_, j) => j !== i))}>
                <Trash2 size={14} />
              </button>
            </div>
          ))}
          <div className="chips" style={{ margin: '0.6rem 0' }}>
            {PRESETS.filter((p) => !extra.some((x) => x.port === p.port && x.protocol === p.protocol)).map((p) => (
              <button key={p.label} className="chip" onClick={() => setExtra([...extra, p])}>
                <Plus size={12} /> {p.label}
              </button>
            ))}
            <button className="chip" onClick={() => setExtra([...extra, { port: 0, protocol: 'tcp', label: '' }])}>
              <Plus size={12} /> Autre
            </button>
          </div>
          {bad && <p className="form-error small">Chaque port : un nom, un numéro entre 1024 et 65535, différent du port du jeu.</p>}
          <div className="row-actions">
            <button className="btn btn-primary btn-sm" disabled={!dirty || busy || Boolean(bad)} onClick={() => void save()}>
              {busy ? 'Application…' : 'Enregistrer'}
            </button>
            {dirty && (
              <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => (setPort(String(spec.port)), setExtra(spec.extraPorts))}>
                Annuler
              </button>
            )}
          </div>
          <p className="muted small">
            Enregistrer recrée le serveur (redémarrage de quelques secondes). Sur un VPS, pense aussi à ouvrir ces ports dans son pare-feu. La console à distance (RCON), Docker et la carte BlueMap ne
            sont jamais ouverts sur internet.
          </p>
        </section>
      )}
    </div>
  );
}
