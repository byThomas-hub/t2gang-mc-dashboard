import { useState, type FormEvent } from 'react';
import type { CountdownMode, ServerStatus } from '@mcd/shared';
import { api, ApiRequestError } from '../lib/api';
import { useServer } from '../lib/server';
import { useToast } from '../lib/toast';

/** Messages envoyés en jeu pendant les actions différées. */
export function CountdownSettings({ status }: { status: ServerStatus }) {
  const { refreshStatus } = useServer();
  const toast = useToast();
  const [restart, setRestart] = useState(status.countdown.restartMessage);
  const [stop, setStop] = useState(status.countdown.stopMessage);
  const [mode, setMode] = useState<CountdownMode>(status.countdown.mode);
  const [busy, setBusy] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/api/servers/${encodeURIComponent(status.id)}/meta`, {
        method: 'PATCH',
        body: { restartMessage: restart, stopMessage: stop, countdownMode: mode },
      });
      toast('success', 'Messages enregistrés.');
      await refreshStatus();
    } catch (err) {
      toast('error', err instanceof ApiRequestError ? err.message : 'Enregistrement impossible.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="card settings-fold">
      <summary>Messages du compte à rebours</summary>
      <form className="form compact" onSubmit={save}>
        <p className="muted small">
          <code>$x</code> est remplacé par les secondes restantes. Annonces à 10, 5, 4, 3, 2 et 1 s.
        </p>
        <label>
          Redémarrage
          <input value={restart} onChange={(e) => setRestart(e.target.value)} maxLength={150} required />
        </label>
        <label>
          Arrêt
          <input value={stop} onChange={(e) => setStop(e.target.value)} maxLength={150} required />
        </label>
        <fieldset className="radio-row">
          <legend>Affichage en jeu</legend>
          <label>
            <input type="radio" name="mode" checked={mode === 'tellraw'} onChange={() => setMode('tellraw')} /> Message doré
            <span className="muted small"> (tellraw)</span>
          </label>
          <label>
            <input type="radio" name="mode" checked={mode === 'say'} onChange={() => setMode('say')} /> [Server] message
            <span className="muted small"> (say)</span>
          </label>
        </fieldset>
        <div>
          <button className="btn btn-primary btn-sm" disabled={busy}>
            Enregistrer
          </button>
        </div>
      </form>
    </details>
  );
}
