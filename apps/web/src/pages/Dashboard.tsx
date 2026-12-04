import { RefreshCw, TriangleAlert } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { useServer } from '../lib/server';
import { Console } from '../components/Console';
import { CountdownSettings } from '../components/CountdownSettings';
import { PowerControls } from '../components/PowerControls';
import { ServerHeader } from '../components/ServerHeader';
import { CrewSays } from '../components/Crew';
import { PasskeyNudge } from '../components/PasskeyNudge';
import { CREW } from '../lib/crew';
import { CrashBanner } from '../components/CrashCard';

/** États communs : Docker injoignable, aucun serveur, chargement. Renvoie null si tout va bien. */
export function ServerGate() {
  const { dockerAvailable, listLoading, listError, servers, reloadList, status, statusError } = useServer();

  if (listError) {
    return (
      <div className="callout callout-bad">
        <TriangleAlert size={18} />
        <div className="grow">
          <strong>Impossible de charger les serveurs.</strong>
          <p>{listError}</p>
        </div>
        <button className="btn btn-ghost btn-sm" onClick={reloadList}>
          <RefreshCw size={14} /> Réessayer
        </button>
      </div>
    );
  }
  if (!listLoading && !dockerAvailable) {
    return (
      <div className="callout callout-warn">
        <TriangleAlert size={18} />
        <div className="grow">
          <strong>Docker est injoignable.</strong>
          <p>
            Le dashboard ne parvient pas à contacter <code>socket-proxy</code>. Sur la machine : <code>docker compose ps</code>.
          </p>
        </div>
        <button className="btn btn-ghost btn-sm" onClick={reloadList}>
          <RefreshCw size={14} /> Réessayer
        </button>
      </div>
    );
  }
  if (!listLoading && servers.length === 0) {
    return (
      <div className="card">
        <CrewSays member={CREW[0]}>
          Aucun serveur trouvé. Les conteneurs Minecraft doivent porter le label <code>mcd.managed=true</code>.
        </CrewSays>
      </div>
    );
  }
  if (statusError && !status) {
    return (
      <div className="callout callout-bad">
        <TriangleAlert size={18} />
        <div>
          <strong>Statut indisponible.</strong>
          <p>{statusError}</p>
        </div>
      </div>
    );
  }
  if (!status) {
    return (
      <>
        <div className="card skeleton" style={{ height: 210 }} />
        <div className="card skeleton" style={{ height: 380, marginTop: '1rem' }} />
      </>
    );
  }
  return null;
}

export function Dashboard() {
  const { status } = useServer();
  const { can } = useAuth();
  const gate = <ServerGate />;

  return (
    <div className="page">
      {!status ? (
        gate
      ) : (
        <div className="stack">
          <PasskeyNudge />
          {can('logs.read') && <CrashBanner key={status.id} serverId={status.id} />}
          <ServerHeader status={status} />
          <PowerControls status={status} />
          {can('console.read') && (
            <Console serverId={status.id} players={status.players?.names ?? []} running={status.state === 'running'} />
          )}
          {can('settings.manage') && <CountdownSettings key={status.id} status={status} />}
        </div>
      )}
    </div>
  );
}
