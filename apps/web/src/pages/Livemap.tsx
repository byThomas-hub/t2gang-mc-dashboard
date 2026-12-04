import { useCallback, useEffect, useState } from 'react';
import { Download, ExternalLink, Map as MapIcon, RefreshCw, TriangleAlert } from 'lucide-react';
import type { LivemapStatus, MarketActionResult, MarketProfile } from '@mcd/shared';
import { api, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useServer } from '../lib/server';
import { useToast } from '../lib/toast';
import { CrewSays } from '../components/Crew';
import { CREW } from '../lib/crew';
import { ServerGate } from './Dashboard';

const errMsg = (err: unknown) => (err instanceof ApiRequestError ? err.message : 'Erreur inattendue.');

export function LivemapPage() {
  const { status, serverId } = useServer();
  if (!status || !serverId) {
    return (
      <div className="page">
        <ServerGate />
      </div>
    );
  }
  return <Livemap key={serverId} serverId={serverId} />;
}

/** Carte en direct du monde (BlueMap), affichée dans le dashboard. */
function Livemap({ serverId }: { serverId: string }) {
  const toast = useToast();
  const { can } = useAuth();
  const [s, setS] = useState<LivemapStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const mapUrl = `/api/servers/${serverId}/livemap/`;

  const load = useCallback(() => api<LivemapStatus>(`/api/servers/${serverId}/livemap-status`).then(setS), [serverId]);
  useEffect(() => {
    load().catch((err) => toast('error', errMsg(err)));
  }, [load, toast]);

  const step = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast('success', ok);
      await load();
    } catch (err) {
      toast('error', errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  const install = () =>
    step(async () => {
      const { profile } = await api<{ profile: MarketProfile }>(`/api/servers/${serverId}/market/installed`);
      const kind = profile.targets.find((t) => t.kind === 'plugin') ? 'plugin' : 'mod';
      await api<MarketActionResult>(`/api/servers/${serverId}/market/install`, { method: 'POST', body: { kind, platform: 'modrinth', projectId: 'bluemap' } });
    }, 'BlueMap installé : redémarre le serveur pour qu’il crée sa configuration.');

  const restart = () => step(() => api(`/api/servers/${serverId}/power`, { method: 'POST', body: { action: 'restart', delaySeconds: 10 } }), 'Redémarrage dans 10 s.');

  if (!s) return <div className="page"><div className="card skeleton" style={{ height: 400 }} /></div>;

  const ready = s.installed && s.acceptDownload === true && s.running && s.reachable;
  return (
    <div className={`page ${ready ? 'page-wide' : ''}`}>
      <div className="page-head">
        <div>
          <h1>Livemap</h1>
          <p className="muted">La carte 3D du monde en direct (BlueMap), visible seulement par les comptes du dashboard.</p>
        </div>
        <div className="row-actions">
          <button className="btn btn-sm btn-ghost" onClick={() => void load()}>
            <RefreshCw size={14} /> Actualiser
          </button>
          {ready && (
            <a className="btn btn-sm btn-ghost" href={mapUrl} target="_blank" rel="noreferrer">
              <ExternalLink size={14} /> Plein écran
            </a>
          )}
        </div>
      </div>

      {!s.supported && (
        <CrewSays member={CREW[1]}>
          BlueMap a besoin d’un serveur <strong>Paper, Purpur, Fabric, Forge ou NeoForge</strong> : un serveur {s.serverType} ne peut pas charger de plugin ni de mod. Change le type dans Versions
          (une sauvegarde est faite avant). Attention : passer à Paper convertit le monde, le retour en Vanilla demande alors de restaurer la sauvegarde.
        </CrewSays>
      )}

      {s.supported && !s.installed && (
        <section className="card livemap-step">
          <MapIcon size={22} className="text-accent" />
          <div className="grow">
            <strong>BlueMap n’est pas installé</strong>
            <p className="muted small">Il s’installe depuis Modrinth comme n’importe quel {s.serverType === 'PAPER' || s.serverType === 'PURPUR' ? 'plugin' : 'mod'} (Marketplace). Il calcule la carte en tâche de fond : le serveur travaille un peu plus les premières heures.</p>
          </div>
          {can('marketplace.manage') && (
            <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => void install()}>
              <Download size={14} /> Installer BlueMap
            </button>
          )}
        </section>
      )}

      {s.installed && !s.configPath && (
        <section className="card livemap-step">
          <RefreshCw size={22} className="text-accent" />
          <div className="grow">
            <strong>Redémarre le serveur une fois</strong>
            <p className="muted small">BlueMap crée sa configuration au premier démarrage.</p>
          </div>
          {can('server.power') && (
            <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => void restart()}>
              Redémarrer dans 10 s
            </button>
          )}
        </section>
      )}

      {s.configPath && s.acceptDownload === false && (
        <section className="card livemap-step">
          <TriangleAlert size={22} className="text-warn" />
          <div className="grow">
            <strong>Une autorisation est nécessaire</strong>
            <p className="muted small">
              Pour dessiner les blocs, BlueMap télécharge les textures du jeu directement chez Mojang. En activant, tu acceptes le{' '}
              <a href="https://www.minecraft.net/eula" target="_blank" rel="noreferrer noopener">
                contrat de licence de Minecraft (EULA)
              </a>{' '}
              pour ce téléchargement (réglage <code>accept-download</code> de <code>{s.configPath}</code>).
            </p>
          </div>
          {can('settings.manage') && (
            <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => void step(() => api(`/api/servers/${serverId}/livemap-accept`, { method: 'POST' }), 'Activé : redémarre le serveur pour lancer la carte.')}>
              J’accepte et j’active
            </button>
          )}
        </section>
      )}

      {s.configPath && s.acceptDownload === true && !ready && (
        <section className="card livemap-step">
          <RefreshCw size={22} className="text-accent" />
          <div className="grow">
            <strong>{s.running ? 'La carte se prépare…' : 'Le serveur est arrêté'}</strong>
            <p className="muted small">
              {s.running ? 'BlueMap démarre son serveur web après le chargement du monde. Si ça dure, redémarre le serveur (le réglage vient peut-être d’être activé).' : 'Démarre le serveur pour voir la carte.'}
            </p>
          </div>
          {s.running && can('server.power') && (
            <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void restart()}>
              Redémarrer dans 10 s
            </button>
          )}
        </section>
      )}

      {ready && <iframe className="livemap-frame" src={mapUrl} title="Carte du monde (BlueMap)" />}
    </div>
  );
}
