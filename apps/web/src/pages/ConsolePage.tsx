import { useEffect } from 'react';
import { useSearchParams } from 'react-router';
import { useServer } from '../lib/server';
import { Console } from '../components/Console';
import { ServerGate } from './Dashboard';
import { stateLabel, stateTone } from '../components/ServerHeader';

export function ConsolePage({ popout = false }: { popout?: boolean }) {
  const { status, select, serverId } = useServer();
  const [params] = useSearchParams();
  const wanted = params.get('serveur');

  useEffect(() => {
    if (wanted && wanted !== serverId) select(wanted);
  }, [wanted, serverId, select]);

  useEffect(() => {
    if (popout && status) document.title = `Console · ${status.name}`;
  }, [popout, status]);

  return (
    <div className={popout ? 'popout-page' : 'page page-console'}>
      {!status ? (
        <ServerGate />
      ) : (
        <>
          <div className="page-head compact">
            <h1>Console</h1>
            <span className={`pill pill-${stateTone(status)}`}>
              <span className="dot" /> {status.name} · {stateLabel(status)}
            </span>
          </div>
          <Console serverId={status.id} players={status.players?.names ?? []} running={status.state === 'running'} popout={popout} />
        </>
      )}
    </div>
  );
}
