import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Cloud, Fingerprint, KeyRound, Pencil, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { ROLE_LABELS, type PasskeyInfo } from '@mcd/shared';
import { api, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { crewFor } from '../lib/crew';
import { guessDeviceName, passkeysSupported, registerPasskey } from '../lib/passkeys';
import { useToast } from '../lib/toast';
import { Avatar } from '../components/Crew';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { PromptDialog } from '../components/PromptDialog';

const dateFmt = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
const errMsg = (err: unknown) => (err instanceof ApiRequestError || err instanceof Error ? err.message : 'Erreur inattendue.');

export function AccountPage() {
  const { me } = useAuth();
  const toast = useToast();
  const [keys, setKeys] = useState<PasskeyInfo[] | null>(null);
  const [dialog, setDialog] = useState<{ kind: 'add' } | { kind: 'rename' | 'delete'; key: PasskeyInfo } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setKeys((await api<{ passkeys: PasskeyInfo[] }>('/api/auth/passkeys')).passkeys);
    } catch (err) {
      toast('error', errMsg(err));
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!me) return null;
  const member = crewFor(me.user.username);

  const add = async (name: string) => {
    setDialog(null);
    setBusy(true);
    try {
      await registerPasskey(name);
      toast('success', 'Clé d’accès ajoutée. Tu peux maintenant te connecter avec !');
      await load();
    } catch (err) {
      toast('error', errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div className="account-head">
          <Avatar username={me.user.username} size={56} />
          <div>
            <h1>{member?.name ?? me.user.username}</h1>
            <p className="muted">
              Identifiant <code>{me.user.username}</code> · {ROLE_LABELS[me.user.role]}
            </p>
          </div>
        </div>
      </div>

      <div className="stack">
        <section className="card subsection">
          <h2>
            <Fingerprint size={18} /> Clés d’accès
          </h2>
          <p className="muted">
            Connecte-toi sans mot de passe avec <strong>Windows Hello</strong>, <strong>Touch ID / Face ID</strong> (Mac, iPhone, iPad), ton téléphone Android ou une
            clé USB. C’est plus sûr qu’un mot de passe et ça vaut une double authentification.
          </p>
          {!passkeysSupported() && <div className="callout callout-warn">Ce navigateur ne gère pas les clés d’accès.</div>}

          {keys === null && <div className="skeleton" style={{ height: 60 }} />}
          {keys?.length === 0 && <p className="muted">Aucune clé pour l’instant.</p>}
          {keys && keys.length > 0 && (
            <div className="key-list">
              {keys.map((k) => (
                <div key={k.id} className="key-row">
                  <KeyRound size={18} className="text-accent" />
                  <div className="grow">
                    <div className="key-name">
                      {k.name}
                      {k.synced && (
                        <span className="badge badge-wl" title="Synchronisée entre tes appareils (trousseau iCloud, Google…)">
                          <Cloud size={11} /> synchronisée
                        </span>
                      )}
                    </div>
                    <div className="muted small">
                      Ajoutée le {dateFmt.format(new Date(k.createdAt))}
                      {k.lastUsedAt ? ` · utilisée le ${dateFmt.format(new Date(k.lastUsedAt))}` : ' · jamais utilisée'}
                    </div>
                  </div>
                  <button className="icon-btn" title="Renommer" onClick={() => setDialog({ kind: 'rename', key: k })}>
                    <Pencil size={15} />
                  </button>
                  <button className="icon-btn danger" title="Supprimer" onClick={() => setDialog({ kind: 'delete', key: k })}>
                    <Trash2 size={15} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {passkeysSupported() && (
            <div>
              <button className="btn btn-primary btn-sm" onClick={() => setDialog({ kind: 'add' })} disabled={busy}>
                <Plus size={15} /> {busy ? 'En attente de l’appareil…' : 'Ajouter une clé d’accès'}
              </button>
            </div>
          )}
        </section>

        <PasswordCard />

        <section className="card subsection">
          <h2>
            <ShieldCheck size={18} /> Validation en deux étapes (code)
          </h2>
          <p className="muted">
            {me.user.totpEnabled
              ? 'Activée : un code de ton application d’authentification est demandé après le mot de passe.'
              : me.user.role === 'admin'
                ? 'Obligatoire pour un admin.'
                : 'Pas activée. Une clé d’accès protège ton compte encore mieux, et plus simplement.'}
          </p>
          <p className="muted small">Téléphone perdu ? L’admin peut la réinitialiser (commande reset-2fa, voir le README).</p>
        </section>
      </div>

      <PromptDialog
        open={dialog?.kind === 'add'}
        title="Nouvelle clé d’accès"
        label="Nom de l’appareil"
        initial={guessDeviceName()}
        confirmLabel="Continuer"
        help="Ton appareil va te demander ton empreinte, ton visage ou ton code. Sur un PC sans biométrie, tu peux aussi scanner un QR code avec ton téléphone."
        onCancel={() => setDialog(null)}
        onConfirm={(name) => void add(name)}
      />
      <PromptDialog
        open={dialog?.kind === 'rename'}
        title="Renommer la clé"
        label="Nom"
        initial={dialog?.kind === 'rename' ? dialog.key.name : ''}
        confirmLabel="Renommer"
        onCancel={() => setDialog(null)}
        onConfirm={(name) => {
          if (dialog?.kind !== 'rename') return;
          const id = dialog.key.id;
          setDialog(null);
          void api(`/api/auth/passkeys/${encodeURIComponent(id)}`, { method: 'PATCH', body: { name } })
            .then(load)
            .catch((err) => toast('error', errMsg(err)));
        }}
      />
      <ConfirmDialog
        open={dialog?.kind === 'delete'}
        title="Supprimer cette clé d’accès ?"
        confirmLabel="Supprimer"
        danger
        onCancel={() => setDialog(null)}
        onConfirm={() => {
          if (dialog?.kind !== 'delete') return;
          const id = dialog.key.id;
          setDialog(null);
          void api(`/api/auth/passkeys/${encodeURIComponent(id)}`, { method: 'DELETE' })
            .then(() => (toast('success', 'Clé supprimée.'), load()))
            .catch((err) => toast('error', errMsg(err)));
        }}
      >
        <p>
          « {dialog?.kind === 'delete' ? dialog.key.name : ''} » ne pourra plus servir à se connecter. Pense aussi à la retirer de ton gestionnaire (trousseau, Windows
          Hello) si tu ne t’en sers plus.
        </p>
      </ConfirmDialog>
    </div>
  );
}

function PasswordCard() {
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (next !== confirm) return setError('Les deux nouveaux mots de passe ne correspondent pas.');
    if (next.length < 12) return setError('12 caractères minimum.');
    setBusy(true);
    try {
      await api('/api/auth/password', { method: 'POST', body: { current, next } });
      toast('success', 'Mot de passe changé. Tes autres appareils sont déconnectés.');
      setCurrent('');
      setNext('');
      setConfirm('');
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card subsection">
      <h2>
        <KeyRound size={18} /> Mot de passe
      </h2>
      <form className="form compact" onSubmit={submit}>
        <label>
          Mot de passe actuel
          <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
        </label>
        <label>
          Nouveau mot de passe <span className="muted small">(12 caractères min., une phrase c’est parfait)</span>
          <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={12} />
        </label>
        <label>
          Confirme le nouveau
          <input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
        </label>
        {error && <p className="form-error">{error}</p>}
        <div>
          <button className="btn btn-primary btn-sm" disabled={busy}>
            {busy ? 'Enregistrement…' : 'Changer le mot de passe'}
          </button>
        </div>
      </form>
    </section>
  );
}
