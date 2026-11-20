import { useEffect, useState } from 'react';
import { OctagonX, Play, RotateCw, Square, Timer } from 'lucide-react';
import type { PowerAction, ServerStatus } from '@mcd/shared';
import { api, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useServer } from '../lib/server';
import { useToast } from '../lib/toast';
import { ConfirmDialog } from './ConfirmDialog';

const DELAY = 10;

const LABELS: Record<PowerAction, string> = {
  start: 'Démarrage demandé.',
  stop: 'Arrêt demandé : Minecraft sauvegarde le monde puis s’arrête.',
  restart: 'Redémarrage demandé.',
  kill: 'Serveur arrêté de force.',
};

export function PowerControls({ status }: { status: ServerStatus }) {
  const { can } = useAuth();
  const { refreshStatus } = useServer();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<null | { action: PowerAction; delay: number }>(null);
  const [now, setNow] = useState(Date.now());

  const pending = status.pendingAction;
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [pending]);

  if (!can('server.power')) return null;

  const running = status.state === 'running';
  const transitioning = status.state === 'restarting' || status.state === 'removing';

  async function run(action: PowerAction, delay = 0) {
    const key = `${action}-${delay}`;
    setBusy(key);
    setConfirm(null);
    try {
      const res = await api<{ scheduled: boolean }>(`/api/servers/${encodeURIComponent(status.id)}/power`, {
        method: 'POST',
        body: { action, delaySeconds: delay },
      });
      toast('success', res.scheduled ? `Compte à rebours de ${delay} s lancé, annoncé en jeu.` : LABELS[action]);
    } catch (err) {
      toast('error', err instanceof ApiRequestError ? err.message : 'Action impossible.');
    } finally {
      setBusy(null);
      void refreshStatus();
    }
  }

  async function cancel() {
    setBusy('cancel');
    try {
      await api(`/api/servers/${encodeURIComponent(status.id)}/power/cancel`, { method: 'POST' });
      toast('info', 'Action annulée, les joueurs sont prévenus.');
    } catch (err) {
      toast('error', err instanceof ApiRequestError ? err.message : 'Annulation impossible.');
    } finally {
      setBusy(null);
      void refreshStatus();
    }
  }

  const remaining = pending ? Math.max(0, Math.ceil((new Date(pending.executeAt).getTime() - now) / 1000)) : 0;

  return (
    <div className="power">
      {pending && (
        <div className="callout callout-warn pending">
          <Timer size={18} />
          <div className="grow">
            <strong>
              {pending.action === 'restart' ? 'Redémarrage' : 'Arrêt'} dans {remaining} s
            </strong>
            <p>Demandé par {pending.requestedBy}. Les joueurs voient le compte à rebours en jeu.</p>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={cancel} disabled={busy === 'cancel'}>
            Annuler
          </button>
        </div>
      )}

      <div className="power-buttons">
        <button className="btn btn-ok" disabled={running || transitioning || !!busy} onClick={() => run('start')}>
          <Play size={16} /> Démarrer
        </button>
        <button className="btn btn-ghost" disabled={!running || !!busy} onClick={() => run('restart')}>
          <RotateCw size={16} className={busy === 'restart-0' ? 'spin' : ''} /> Redémarrer
        </button>
        <button className="btn btn-ghost" disabled={!running || !!busy} onClick={() => setConfirm({ action: 'stop', delay: 0 })}>
          <Square size={16} /> Arrêter
        </button>
        {can('server.kill') && (
          <button className="btn btn-danger-ghost" disabled={!(running || transitioning) || !!busy} onClick={() => setConfirm({ action: 'kill', delay: 0 })}>
            <OctagonX size={16} /> Forcer l’arrêt
          </button>
        )}
        <span className="power-sep" aria-hidden />
        <button className="btn btn-ghost btn-sm" disabled={!running || !!busy || !!pending} onClick={() => run('restart', DELAY)}>
          <Timer size={14} /> Redémarrer dans {DELAY} s
        </button>
        <button className="btn btn-ghost btn-sm" disabled={!running || !!busy || !!pending} onClick={() => setConfirm({ action: 'stop', delay: DELAY })}>
          <Timer size={14} /> Arrêter dans {DELAY} s
        </button>
      </div>

      <ConfirmDialog
        open={confirm?.action === 'stop'}
        title={confirm?.delay ? `Arrêter le serveur dans ${confirm.delay} s ?` : 'Arrêter le serveur ?'}
        confirmLabel="Arrêter"
        onConfirm={() => confirm && run('stop', confirm.delay)}
        onCancel={() => setConfirm(null)}
      >
        <p>
          Les joueurs connectés seront déconnectés. Minecraft sauvegarde le monde avant de s’arrêter. Le serveur restera
          éteint jusqu’à ce que quelqu’un le redémarre.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirm?.action === 'kill'}
        title="Forcer l’arrêt ?"
        confirmLabel="Forcer l’arrêt"
        danger
        onConfirm={() => run('kill')}
        onCancel={() => setConfirm(null)}
      >
        <p>
          Le serveur est coupé <strong>immédiatement, sans sauvegarde</strong> : les dernières minutes de jeu peuvent être
          perdues, et le monde abîmé dans de rares cas.
        </p>
        <p className="muted">À utiliser seulement si « Arrêter » ne répond plus.</p>
      </ConfirmDialog>
    </div>
  );
}
