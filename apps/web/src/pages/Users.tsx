import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Copy, KeyRound, LogOut, ShieldCheck, ShieldOff, Trash2, UserPlus } from 'lucide-react';
import { PERMISSIONS, ROLE_LABELS, ROLE_PERMISSIONS, ROLES, type Permission, type Role, type UserAdminView } from '@mcd/shared';
import { api, ApiRequestError } from '../lib/api';
import { useToast } from '../lib/toast';
import { Avatar } from '../components/Crew';
import { ConfirmDialog } from '../components/ConfirmDialog';

const errMsg = (err: unknown) => (err instanceof ApiRequestError ? err.message : 'Erreur inattendue.');
const dateFmt = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium' });
const dateTimeFmt = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

const PERMISSION_LABELS: Record<Permission, string> = {
  'server.view': 'Voir le serveur et ses graphiques',
  'server.power': 'Démarrer / arrêter / redémarrer',
  'server.kill': 'Forcer l’arrêt',
  'console.read': 'Lire la console',
  'console.write': 'Envoyer des commandes',
  'players.view': 'Voir les joueurs',
  'players.manage': 'Op, liste blanche, expulser, bannir',
  'logs.read': 'Lire les logs',
  'logs.share': 'Partager un log (mclo.gs)',
  'settings.manage': 'Paramètres du serveur, alertes',
  'files.manage': 'Gestionnaire de fichiers',
  'backups.manage': 'Sauvegardes et restaurations',
  'schedules.manage': 'Tâches planifiées',
  'versions.manage': 'Versions et modpacks',
  'marketplace.manage': 'Plugins, mods, datapacks',
  'audit.read': 'Journal d’activité',
  'users.manage': 'Comptes',
  'servers.manage': 'Créer / supprimer des serveurs, VPS',
};

type Ask =
  | { kind: 'password' | 'reset-2fa' | 'logout' | 'delete'; user: UserAdminView }
  | null;

export function UsersPage() {
  const toast = useToast();
  const [users, setUsers] = useState<UserAdminView[] | null>(null);
  const [username, setUsername] = useState('');
  const [role, setRole] = useState<Role>('moderator');
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<Ask>(null);
  const [secret, setSecret] = useState<{ username: string; password: string } | null>(null);

  const load = useCallback(() => api<{ users: UserAdminView[] }>('/api/users').then((r) => setUsers(r.users)), []);
  useEffect(() => {
    load().catch((err) => toast('error', errMsg(err)));
  }, [load, toast]);

  const run = async <T,>(fn: () => Promise<T>, ok?: string) => {
    setBusy(true);
    try {
      const r = await fn();
      if (ok) toast('success', ok);
      await load();
      return r;
    } catch (err) {
      toast('error', errMsg(err));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const create = async (e: FormEvent) => {
    e.preventDefault();
    const r = await run(() => api<{ username: string; temporaryPassword: string }>('/api/users', { method: 'POST', body: { username, role } }));
    if (r) {
      setSecret({ username: r.username, password: r.temporaryPassword });
      setUsername('');
    }
  };

  const confirm = async () => {
    if (!ask) return;
    const { kind, user } = ask;
    setAsk(null);
    if (kind === 'password') {
      const r = await run(() => api<{ temporaryPassword: string }>(`/api/users/${user.id}/password`, { method: 'POST' }));
      if (r) setSecret({ username: user.username, password: r.temporaryPassword });
    } else if (kind === 'reset-2fa') await run(() => api(`/api/users/${user.id}/reset-2fa`, { method: 'POST' }), `2FA de ${user.username} réinitialisée.`);
    else if (kind === 'logout') await run(() => api(`/api/users/${user.id}/logout`, { method: 'POST' }), `${user.username} est déconnecté partout.`);
    else await run(() => api(`/api/users/${user.id}`, { method: 'DELETE' }), `Compte ${user.username} supprimé.`);
  };

  const ASK_TEXT = {
    password: { title: 'Nouveau mot de passe provisoire ?', label: 'Générer', body: 'L’ancien mot de passe ne marchera plus et toutes ses sessions sont fermées. Tu lui transmettras le nouveau.' },
    'reset-2fa': { title: 'Réinitialiser la 2FA ?', label: 'Réinitialiser', body: 'Son appli d’authentification ET ses clés d’accès sont retirées (téléphone perdu…). Il les reconfigurera à la prochaine connexion.' },
    logout: { title: 'Déconnecter partout ?', label: 'Déconnecter', body: 'Toutes ses sessions sont fermées (et son compte débloqué s’il était verrouillé).' },
    delete: { title: 'Supprimer ce compte ?', label: 'Supprimer', body: 'Le compte, ses sessions et ses clés d’accès sont supprimés. Son historique reste dans le journal d’activité.' },
  } as const;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Utilisateurs</h1>
          <p className="muted">Qui peut se connecter au dashboard, et ce que chacun a le droit de faire. Les administrateurs ont obligatoirement la 2FA.</p>
        </div>
      </div>

      <section className="card">
        <h2 className="card-title">
          <UserPlus size={16} /> Ajouter un compte
        </h2>
        <form className="row-actions wrap" onSubmit={(e) => void create(e)}>
          <input value={username} onChange={(e) => setUsername(e.target.value.trim())} placeholder="Nom d’utilisateur" pattern="[a-zA-Z0-9_.\-]{3,32}" required />
          <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </select>
          <button className="btn btn-primary btn-sm" disabled={busy || username.length < 3}>
            Créer
          </button>
        </form>
        <p className="muted small">Un mot de passe provisoire est généré : tu le donnes à la personne, qui le change ensuite dans « Mon compte ».</p>
      </section>

      {!users && <div className="card skeleton" style={{ height: 200 }} />}
      {users && (
        <section className="card">
          <ul className="market-list">
            {users.map((u) => (
              <li key={u.id} className="market-item user-row">
                <Avatar username={u.username} size={36} />
                <div className="grow market-item-body">
                  <strong>
                    {u.username} {u.isMe && <span className="badge">toi</span>}
                    {u.locked && <span className="badge badge-warn">verrouillé</span>}
                  </strong>
                  <span className="muted small">
                    {u.totpEnabled || u.passkeys ? (
                      <>
                        <ShieldCheck size={12} /> {u.totpEnabled ? '2FA' : ''}
                        {u.totpEnabled && u.passkeys ? ' + ' : ''}
                        {u.passkeys ? `${u.passkeys} clé${u.passkeys > 1 ? 's' : ''} d’accès` : ''}
                      </>
                    ) : (
                      <>
                        <ShieldOff size={12} /> sans 2FA
                      </>
                    )}
                    {' · '}
                    {u.lastSeenAt ? `vu le ${dateTimeFmt.format(u.lastSeenAt)}` : 'jamais connecté'} · {u.sessions} session{u.sessions > 1 ? 's' : ''} · créé le {dateFmt.format(u.createdAt)}
                  </span>
                </div>
                <select
                  value={u.role}
                  disabled={busy || u.isMe}
                  title={u.isMe ? 'Un autre admin doit changer ton rôle' : 'Changer le rôle (la personne devra se reconnecter)'}
                  onChange={(e) => void run(() => api(`/api/users/${u.id}`, { method: 'PATCH', body: { role: e.target.value } }), `${u.username} est maintenant ${ROLE_LABELS[e.target.value as Role].toLowerCase()}.`)}
                >
                  {ROLES.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABELS[r]}
                    </option>
                  ))}
                </select>
                {!u.isMe && (
                  <div className="row-actions">
                    <button className="btn btn-sm btn-ghost" title="Nouveau mot de passe provisoire" onClick={() => setAsk({ kind: 'password', user: u })}>
                      <KeyRound size={14} />
                    </button>
                    <button className="btn btn-sm btn-ghost" title="Réinitialiser la 2FA" disabled={!u.totpEnabled && !u.passkeys} onClick={() => setAsk({ kind: 'reset-2fa', user: u })}>
                      <ShieldOff size={14} />
                    </button>
                    <button className="btn btn-sm btn-ghost" title="Déconnecter partout" onClick={() => setAsk({ kind: 'logout', user: u })}>
                      <LogOut size={14} />
                    </button>
                    <button className="btn btn-sm btn-ghost" title="Supprimer le compte" onClick={() => setAsk({ kind: 'delete', user: u })}>
                      <Trash2 size={14} />
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card">
        <h2 className="card-title">Ce que chaque rôle peut faire</h2>
        <div className="perm-table">
          <div className="perm-row perm-head">
            <span />
            {ROLES.map((r) => (
              <span key={r}>{ROLE_LABELS[r]}</span>
            ))}
          </div>
          {PERMISSIONS.map((p) => (
            <div key={p} className="perm-row">
              <span>{PERMISSION_LABELS[p]}</span>
              {ROLES.map((r) => (
                <span key={r} className={ROLE_PERMISSIONS[r].has(p) ? 'yes' : 'no'}>
                  {ROLE_PERMISSIONS[r].has(p) ? '✓' : '—'}
                </span>
              ))}
            </div>
          ))}
        </div>
      </section>

      <ConfirmDialog open={ask !== null} title={ask ? ASK_TEXT[ask.kind].title : ''} confirmLabel={ask ? ASK_TEXT[ask.kind].label : ''} danger onCancel={() => setAsk(null)} onConfirm={() => void confirm()}>
        <p>
          <strong>{ask?.user.username}</strong>
        </p>
        <p className="muted small">{ask ? ASK_TEXT[ask.kind].body : ''}</p>
      </ConfirmDialog>

      <ConfirmDialog open={secret !== null} title="Mot de passe provisoire" confirmLabel="C’est noté" onCancel={() => setSecret(null)} onConfirm={() => setSecret(null)}>
        <p>
          Pour <strong>{secret?.username}</strong> — il ne sera plus affiché :
        </p>
        <div className="secret-box">
          <code>{secret?.password}</code>
          <button
            className="btn btn-sm btn-ghost"
            onClick={() => void navigator.clipboard.writeText(secret?.password ?? '').then(() => toast('success', 'Copié.'))}
          >
            <Copy size={14} /> Copier
          </button>
        </div>
        <p className="muted small">Transmets-le par un canal privé (message direct), pas dans un salon. La personne le change ensuite dans « Mon compte ».</p>
      </ConfirmDialog>
    </div>
  );
}
