import { useCallback, useEffect, useMemo, useState } from 'react';
import { Ban, Crown, DoorOpen, MessageSquare, RefreshCw, ShieldCheck, ShieldOff, Skull, Timer, TriangleAlert, UserCheck, UserMinus, UserPlus } from 'lucide-react';
import { PLAYER_NAME_RE, type PlayerAction, type PlayerInfo, type PlayersResponse } from '@mcd/shared';
import { api, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDuration } from '../lib/format';
import { useServer } from '../lib/server';
import { useToast } from '../lib/toast';
import { CREW } from '../lib/crew';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { PromptDialog } from '../components/PromptDialog';
import { CrewSays } from '../components/Crew';
import { ServerGate } from './Dashboard';

type Tab = 'online' | 'all' | 'ops' | 'whitelist' | 'banned';
const TABS: { id: Tab; label: string; filter: (p: PlayerInfo) => boolean }[] = [
  { id: 'online', label: 'En ligne', filter: (p) => p.online },
  { id: 'all', label: 'Tous', filter: () => true },
  { id: 'ops', label: 'Opérateurs', filter: (p) => p.op !== null },
  { id: 'whitelist', label: 'Liste blanche', filter: (p) => p.whitelisted },
  { id: 'banned', label: 'Bannis', filter: (p) => p.ban !== null },
];

const rel = new Intl.RelativeTimeFormat('fr-FR', { numeric: 'auto' });
function ago(iso: string | null) {
  if (!iso) return 'jamais';
  const diff = (new Date(iso).getTime() - Date.now()) / 1000;
  const abs = Math.abs(diff);
  if (abs < 60) return 'à l’instant';
  if (abs < 3600) return rel.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rel.format(Math.round(diff / 3600), 'hour');
  return rel.format(Math.round(diff / 86400), 'day');
}

/** Tête du skin (service public mc-heads.net, à partir de l'UUID ou du pseudo). */
export function PlayerHead({ player, size = 36 }: { player: { uuid: string | null; name: string }; size?: number }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <div className="player-head fallback" style={{ width: size, height: size }}>
        {player.name.slice(0, 1).toUpperCase()}
      </div>
    );
  }
  return (
    <img
      className="player-head"
      src={`https://mc-heads.net/avatar/${encodeURIComponent(player.uuid ?? player.name)}/${size * 2}`}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

type Dialog = { kind: 'kick' | 'ban' | 'msg'; player: PlayerInfo } | { kind: 'add' } | null;

export function PlayersPage() {
  const { status, serverId } = useServer();
  if (!status || !serverId) {
    return (
      <div className="page">
        <ServerGate />
      </div>
    );
  }
  return <Players key={serverId} serverId={serverId} />;
}

function Players({ serverId }: { serverId: string }) {
  const { can } = useAuth();
  const toast = useToast();
  const manage = can('players.manage');
  const base = `/api/servers/${encodeURIComponent(serverId)}`;
  const [data, setData] = useState<PlayersResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState(false);
  const [, tick] = useState(0);

  const load = useCallback(async () => {
    try {
      setData(await api<PlayersResponse>(`${base}/players`));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : 'Erreur inattendue.');
    }
  }, [base]);

  useEffect(() => {
    void load();
    const t = setInterval(() => document.visibilityState === 'visible' && void load(), 10_000);
    const t2 = setInterval(() => tick((n) => n + 1), 30_000);
    return () => {
      clearInterval(t);
      clearInterval(t2);
    };
  }, [load]);

  // Onglet par défaut : « En ligne » s'il y a du monde, sinon « Tous »
  const current: Tab = tab ?? (data?.players.some((p) => p.online) ? 'online' : 'all');

  const act = async (action: PlayerAction, body: { name?: string; ip?: string; reason?: string; message?: string }, ok: string) => {
    setBusy(true);
    try {
      await api(`${base}/players/action`, { method: 'POST', body: { action, ...body } });
      toast('success', ok);
      await load();
    } catch (err) {
      toast('error', err instanceof ApiRequestError ? err.message : 'Action impossible.');
    } finally {
      setBusy(false);
    }
  };

  const counts = useMemo(() => Object.fromEntries(TABS.map((t) => [t.id, data?.players.filter(t.filter).length ?? 0])) as Record<Tab, number>, [data]);
  const list = data?.players.filter(TABS.find((t) => t.id === current)!.filter) ?? [];

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Joueurs</h1>
          <p className="muted">{data ? `${counts.online} en ligne${data.max ? ` sur ${data.max}` : ''} · ${data.players.length} joueur(s) connu(s)` : 'Chargement…'}</p>
        </div>
        <div className="row-actions wrap">
          {manage && data && (
            <button
              className={`btn btn-sm ${data.whitelistEnabled ? 'btn-ghost' : 'btn-danger-ghost'}`}
              disabled={!data.running || busy}
              onClick={() => void act(data.whitelistEnabled ? 'whitelist-off' : 'whitelist-on', {}, data.whitelistEnabled ? 'Liste blanche désactivée.' : 'Liste blanche activée.')}
              title={data.whitelistEnabled ? 'Seuls les joueurs de la liste blanche peuvent entrer' : 'Tout le monde peut entrer !'}
            >
              {data.whitelistEnabled ? <ShieldCheck size={15} /> : <ShieldOff size={15} />} Liste blanche {data.whitelistEnabled ? 'activée' : 'désactivée'}
            </button>
          )}
          {manage && (
            <button className="btn btn-primary btn-sm" onClick={() => setDialog({ kind: 'add' })} disabled={!data?.running}>
              <UserPlus size={15} /> Ajouter à la liste blanche
            </button>
          )}
          <button className="icon-btn" onClick={() => void load()} aria-label="Actualiser" title="Actualiser">
            <RefreshCw size={15} />
          </button>
        </div>
      </div>

      {data && !data.running && (
        <div className="callout callout-warn">
          <TriangleAlert size={18} />
          <p>Le serveur est arrêté : les infos viennent des fichiers, et les actions demandent qu’il soit démarré.</p>
        </div>
      )}
      {error && (
        <div className="callout callout-bad">
          <TriangleAlert size={18} />
          <p>{error}</p>
        </div>
      )}

      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={current === t.id} className={`tab ${current === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>
            {t.label} <span className="tab-count">{counts[t.id]}</span>
          </button>
        ))}
      </div>

      {!data && !error && <div className="card skeleton" style={{ height: 240 }} />}
      {data && list.length === 0 && (
        <div className="card">
          <CrewSays member={CREW[current === 'online' ? 1 : 0]}>
            {current === 'online' ? 'Personne en ligne pour l’instant. Lance une partie !' : current === 'banned' ? 'Aucun banni. Le serveur est sage.' : 'Personne dans cette liste.'}
          </CrewSays>
        </div>
      )}

      {data && list.length > 0 && (
        <div className="card player-list">
          {list.map((p) => (
            <div key={p.uuid ?? p.name} className={`player-row ${p.online ? 'is-online' : ''}`}>
              <div className="player-id">
                <span className="head-wrap">
                  <PlayerHead player={p} />
                  {p.online && <span className="online-dot" title="En ligne" />}
                </span>
                <div className="grow">
                  <div className="player-name">
                    {p.name}
                    {p.op !== null && (
                      <span className="badge badge-op" title={`Opérateur niveau ${p.op}`}>
                        <Crown size={11} /> OP
                      </span>
                    )}
                    {p.whitelisted && <span className="badge badge-wl">Liste blanche</span>}
                    {p.ban && <span className="badge badge-ban">Banni</span>}
                  </div>
                  <div className="player-meta muted small">
                    {p.online ? (
                      <span className="text-ok">En ligne{p.onlineSince ? ` depuis ${formatDuration(Date.now() - new Date(p.onlineSince).getTime())}` : ''}</span>
                    ) : (
                      <span>Vu {ago(p.lastSeen)}</span>
                    )}
                    {p.playTimeSeconds !== null && (
                      <span title="Temps de jeu total">
                        <Timer size={12} /> {formatDuration(p.playTimeSeconds * 1000)}
                      </span>
                    )}
                    {p.deaths !== null && p.deaths > 0 && (
                      <span title="Morts">
                        <Skull size={12} /> {p.deaths}
                      </span>
                    )}
                    {p.ban && <span title={`Par ${p.ban.source}`}>« {p.ban.reason || 'sans raison'} »</span>}
                  </div>
                </div>
              </div>
              {manage && data.running && (
                <div className="player-actions">
                  {p.online && (
                    <>
                      <button className="icon-btn" title="Message privé" onClick={() => setDialog({ kind: 'msg', player: p })}>
                        <MessageSquare size={16} />
                      </button>
                      <button className="icon-btn" title="Expulser" onClick={() => setDialog({ kind: 'kick', player: p })}>
                        <DoorOpen size={16} />
                      </button>
                    </>
                  )}
                  <button
                    className="icon-btn"
                    title={p.op !== null ? 'Retirer op' : 'Donner op'}
                    disabled={busy}
                    onClick={() => void act(p.op !== null ? 'deop' : 'op', { name: p.name }, p.op !== null ? `${p.name} n’est plus op.` : `${p.name} est op.`)}
                  >
                    <Crown size={16} className={p.op !== null ? 'text-warn' : ''} />
                  </button>
                  <button
                    className="icon-btn"
                    title={p.whitelisted ? 'Retirer de la liste blanche' : 'Ajouter à la liste blanche'}
                    disabled={busy}
                    onClick={() =>
                      void act(p.whitelisted ? 'whitelist-remove' : 'whitelist-add', { name: p.name }, p.whitelisted ? `${p.name} retiré de la liste blanche.` : `${p.name} ajouté à la liste blanche.`)
                    }
                  >
                    {p.whitelisted ? <UserMinus size={16} /> : <UserCheck size={16} />}
                  </button>
                  {p.ban ? (
                    <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void act('pardon', { name: p.name }, `${p.name} débanni.`)}>
                      Débannir
                    </button>
                  ) : (
                    <button className="icon-btn danger" title="Bannir" onClick={() => setDialog({ kind: 'ban', player: p })}>
                      <Ban size={16} />
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {current === 'banned' && data && data.bannedIps.length > 0 && (
        <div className="card player-list" style={{ marginTop: '1rem' }}>
          <h2 style={{ padding: '0.25rem 0 0.75rem' }}>Adresses IP bannies</h2>
          {data.bannedIps.map((b) => (
            <div key={b.ip} className="player-row">
              <div className="player-id">
                <span className="mono">{b.ip}</span>
                <span className="muted small">
                  « {b.reason || 'sans raison'} » · {b.source}
                </span>
              </div>
              {manage && data.running && (
                <button className="btn btn-ghost btn-sm" onClick={() => void act('pardon-ip', { ip: b.ip }, `${b.ip} débannie.`)}>
                  Débannir
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      <PromptDialog
        open={dialog?.kind === 'add'}
        title="Ajouter à la liste blanche"
        label="Pseudo Minecraft"
        confirmLabel="Ajouter"
        help="Le pseudo exact du compte Minecraft (le serveur retrouve l’UUID tout seul)."
        onCancel={() => setDialog(null)}
        onConfirm={(name) => {
          setDialog(null);
          if (!PLAYER_NAME_RE.test(name)) return toast('error', 'Pseudo invalide (lettres, chiffres et _, 16 caractères max).');
          void act('whitelist-add', { name }, `${name} ajouté à la liste blanche.`);
        }}
      />
      <PromptDialog
        open={dialog?.kind === 'kick'}
        title={dialog?.kind === 'kick' ? `Expulser ${dialog.player.name}` : ''}
        label="Raison (affichée au joueur)"
        initial="Expulsé par un modérateur"
        confirmLabel="Expulser"
        onCancel={() => setDialog(null)}
        onConfirm={(reason) => {
          if (dialog?.kind !== 'kick') return;
          const name = dialog.player.name;
          setDialog(null);
          void act('kick', { name, reason }, `${name} expulsé.`);
        }}
      />
      <PromptDialog
        open={dialog?.kind === 'msg'}
        title={dialog?.kind === 'msg' ? `Message à ${dialog.player.name}` : ''}
        label="Message"
        confirmLabel="Envoyer"
        onCancel={() => setDialog(null)}
        onConfirm={(message) => {
          if (dialog?.kind !== 'msg') return;
          const name = dialog.player.name;
          setDialog(null);
          void act('msg', { name, message }, `Message envoyé à ${name}.`);
        }}
      />
      <BanDialog
        player={dialog?.kind === 'ban' ? dialog.player : null}
        onCancel={() => setDialog(null)}
        onConfirm={(reason) => {
          if (dialog?.kind !== 'ban') return;
          const name = dialog.player.name;
          setDialog(null);
          void act('ban', { name, reason }, `${name} banni.`);
        }}
      />
    </div>
  );
}

function BanDialog({ player, onCancel, onConfirm }: { player: PlayerInfo | null; onCancel: () => void; onConfirm: (reason: string) => void }) {
  const [reason, setReason] = useState('');
  useEffect(() => setReason(''), [player]);
  return (
    <ConfirmDialog open={player !== null} title={`Bannir ${player?.name ?? ''} ?`} confirmLabel="Bannir" danger onCancel={onCancel} onConfirm={() => onConfirm(reason)}>
      <p>Le joueur sera déconnecté et ne pourra plus revenir tant qu’il n’est pas débanni.</p>
      <label className="form compact ban-reason">
        Raison
        <input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="Ex. Grief au spawn" />
      </label>
    </ConfirmDialog>
  );
}
