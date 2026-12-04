import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Plus, Server, Trash2 } from 'lucide-react';
import { SERVER_TYPE_INFO, SERVER_TYPES, type ServerSpec, type ServerType } from '@mcd/shared';
import { api, ApiRequestError } from '../lib/api';
import { useServer } from '../lib/server';
import { useToast } from '../lib/toast';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { specLabel } from './Versions';

const errMsg = (err: unknown) => (err instanceof ApiRequestError ? err.message : 'Erreur inattendue.');
const slug = (name: string) =>
  name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);

/** Plusieurs serveurs sur la même machine : créer, voir, supprimer. */
export function ServersAdminPage() {
  const toast = useToast();
  const { servers: live, reloadList, select } = useServer();
  const [specs, setSpecs] = useState<ServerSpec[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [id, setId] = useState('');
  const [idTouched, setIdTouched] = useState(false);
  const [type, setType] = useState<ServerType>('PAPER');
  const [version, setVersion] = useState('');
  const [memory, setMemory] = useState('2G');
  const [busy, setBusy] = useState(false);
  const [remove, setRemove] = useState<ServerSpec | null>(null);
  const [confirmName, setConfirmName] = useState('');

  const load = useCallback(
    () =>
      api<{ servers: ServerSpec[] }>('/api/servers-admin')
        .then((r) => {
          setSpecs(r.servers);
          setVersion((v) => v || r.servers[0]?.version || '');
        })
        .catch((err) => setError(errMsg(err))),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const spec = await api<ServerSpec>('/api/servers-admin', { method: 'POST', body: { id, name, type, version, memory } });
      toast('success', `« ${spec.name} » créé sur le port ${spec.port}. Le premier démarrage télécharge le serveur : quelques minutes.`);
      setName('');
      setId('');
      setIdTouched(false);
      await load();
      await reloadList();
      select(spec.id);
    } catch (err) {
      toast('error', errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  const doRemove = async () => {
    if (!remove) return;
    setBusy(true);
    try {
      const r = await api<{ backup: string }>(`/api/servers-admin/${remove.id}`, { method: 'DELETE', body: { confirmName } });
      toast('success', `Serveur supprimé (sauvegarde ${r.backup} faite avant, fichiers gardés 30 jours).`);
      setRemove(null);
      setConfirmName('');
      await load();
      await reloadList();
    } catch (err) {
      toast('error', errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Serveurs</h1>
          <p className="muted">Plusieurs serveurs Minecraft sur la même machine, chacun avec son port, sa version et ses sauvegardes. On passe de l’un à l’autre avec le sélecteur en haut du menu.</p>
        </div>
      </div>
      {error && <p className="form-error">{error}</p>}
      {!specs && !error && <div className="card skeleton" style={{ height: 160 }} />}
      {specs && (
        <section className="card">
          <ul className="market-list">
            {specs.map((s) => {
              const state = live.find((l) => l.id === s.id)?.state;
              return (
                <li key={s.id} className="market-item">
                  <Server size={20} className={state === 'running' ? 'text-ok' : 'muted'} />
                  <div className="grow market-item-body">
                    <strong>{s.name}</strong>
                    <span className="muted small">
                      {specLabel(s)} · port {s.port} · {s.memory} · {state === 'running' ? 'en ligne' : state ? 'arrêté' : 'pas encore créé'} · id <code>{s.id}</code>
                    </span>
                  </div>
                  <button className="btn btn-sm btn-ghost" disabled={busy || specs.length <= 1} title={specs.length <= 1 ? 'Le dernier serveur ne peut pas être supprimé' : 'Supprimer'} onClick={() => setRemove(s)}>
                    <Trash2 size={14} />
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section className="card">
        <h2 className="card-title">
          <Plus size={16} /> Nouveau serveur
        </h2>
        <form className="new-server" onSubmit={(e) => void create(e)}>
          <label>
            <span className="muted small">Nom</span>
            <input
              value={name}
              maxLength={40}
              required
              placeholder="Serveur créatif"
              onChange={(e) => {
                setName(e.target.value);
                if (!idTouched) setId(slug(e.target.value));
              }}
            />
          </label>
          <label>
            <span className="muted small">Identifiant (dossier)</span>
            <input
              value={id}
              required
              pattern="[a-z0-9][a-z0-9\-]{0,23}"
              onChange={(e) => {
                setIdTouched(true);
                setId(e.target.value.toLowerCase());
              }}
            />
          </label>
          <label>
            <span className="muted small">Type</span>
            <select value={type} onChange={(e) => setType(e.target.value as ServerType)}>
              {SERVER_TYPES.filter((t) => t !== 'ARCLIGHT').map((t) => (
                <option key={t} value={t}>
                  {SERVER_TYPE_INFO[t].label}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="muted small">Version de Minecraft</span>
            <input value={version} required placeholder="26.3" onChange={(e) => setVersion(e.target.value.trim())} />
          </label>
          <label>
            <span className="muted small">Mémoire</span>
            <select value={memory} onChange={(e) => setMemory(e.target.value)}>
              {['1G', '2G', '3G', '4G', '6G', '8G'].map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </label>
          <button className="btn btn-primary" disabled={busy || !id || !name || !version}>
            {busy ? 'Création…' : 'Créer'}
          </button>
        </form>
        <p className="muted small">
          {SERVER_TYPE_INFO[type].description} Le port est choisi tout seul (25566, 25567…). Java, la version précise du chargeur ou un modpack se règlent ensuite dans Versions et Modpacks. Chaque
          serveur utilise sa mémoire en plus des autres : regarde Ressources du VPS avant.
        </p>
      </section>

      <ConfirmDialog
        open={remove !== null}
        title={`Supprimer « ${remove?.name ?? ''} » ?`}
        confirmLabel={busy ? 'Suppression…' : 'Supprimer'}
        danger
        busy={busy || confirmName !== remove?.name}
        onCancel={() => (setRemove(null), setConfirmName(''))}
        onConfirm={() => void doRemove()}
      >
        <ul className="restore-steps muted small">
          <li>Une sauvegarde complète est faite juste avant (elle reste dans Sauvegardes).</li>
          <li>Le serveur est arrêté et retiré ; ses fichiers sont gardés 30 jours à part, puis effacés.</li>
        </ul>
        <label className="small">
          Recopie le nom <strong>{remove?.name}</strong> pour confirmer :
          <input value={confirmName} onChange={(e) => setConfirmName(e.target.value)} autoFocus />
        </label>
      </ConfirmDialog>
    </div>
  );
}
