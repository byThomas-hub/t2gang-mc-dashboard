import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Server, TriangleAlert } from 'lucide-react';
import type { ContainerState, ServersResponse } from '@mcd/shared';
import { api, ApiRequestError } from '../lib/api';

const STATE_LABEL: Record<ContainerState, string> = {
  running: 'En ligne',
  created: 'Créé',
  restarting: 'Redémarrage',
  paused: 'En pause',
  removing: 'Suppression',
  exited: 'Arrêté',
  dead: 'Planté',
  unknown: 'Inconnu',
};

const STATE_TONE: Record<ContainerState, string> = {
  running: 'ok',
  restarting: 'warn',
  created: 'muted',
  paused: 'warn',
  removing: 'warn',
  exited: 'muted',
  dead: 'bad',
  unknown: 'muted',
};

export function Overview() {
  const [data, setData] = useState<ServersResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await api<ServersResponse>('/api/servers'));
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : 'Erreur inattendue.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Vue d'ensemble</h1>
          <p className="muted">Tes serveurs Minecraft et leur état.</p>
        </div>
        <button className="btn btn-ghost" onClick={load} disabled={loading}>
          <RefreshCw size={16} className={loading ? 'spin' : ''} /> Actualiser
        </button>
      </div>

      {error && (
        <div className="callout callout-bad">
          <TriangleAlert size={18} />
          <div>
            <strong>Impossible de charger les serveurs.</strong>
            <p>{error}</p>
          </div>
        </div>
      )}

      {data && !data.dockerAvailable && (
        <div className="callout callout-warn">
          <TriangleAlert size={18} />
          <div>
            <strong>Docker est injoignable.</strong>
            <p>
              Le dashboard ne parvient pas à contacter <code>socket-proxy</code>. Vérifie que la pile tourne :{' '}
              <code>docker compose ps</code>.
            </p>
          </div>
        </div>
      )}

      <div className="server-grid">
        {loading && !data && [0, 1].map((i) => <div key={i} className="card skeleton server-skeleton" />)}
        {data?.servers.map((s) => (
          <article key={s.id} className="card server-card">
            <div className="server-card-head">
              <div className="server-icon">
                <Server size={20} />
              </div>
              <div className="grow">
                <h2>{s.name}</h2>
                <div className="muted small mono">{s.containerName}</div>
              </div>
              <span className={`pill pill-${STATE_TONE[s.state]}`}>
                <span className="dot" /> {STATE_LABEL[s.state]}
              </span>
            </div>
            <dl className="kv">
              <dt>Image</dt>
              <dd className="mono">{s.image}</dd>
              <dt>Docker</dt>
              <dd>{s.status}</dd>
              <dt>Identifiant</dt>
              <dd className="mono">{s.id}</dd>
            </dl>
          </article>
        ))}
        {data?.dockerAvailable && data.servers.length === 0 && (
          <div className="card empty">
            <Server size={28} />
            <p>
              Aucun serveur trouvé. Les conteneurs Minecraft doivent porter le label <code>mcd.managed=true</code>.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
