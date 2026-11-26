import { useEffect, useState, type FormEvent } from 'react';
import { Fingerprint } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { ApiRequestError } from '../lib/api';
import { CREW } from '../lib/crew';
import { loginWithPasskey, passkeysSupported } from '../lib/passkeys';
import { PortraitCard } from '../components/Crew';

const REMEMBER_KEY = 'mcd.remember';
const LAST_USER_KEY = 'mcd.lastUser';

function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writePref(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* navigation privée */
  }
}

export function Login() {
  const { login, refresh } = useAuth();
  const [remember, setRemember] = useState(readPref(REMEMBER_KEY) === '1');
  const [username, setUsername] = useState(remember ? (readPref(LAST_USER_KEY) ?? '') : '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'password' | 'passkey' | null>(null);
  const [nope, setNope] = useState(0);
  const [showHelp, setShowHelp] = useState(false);
  const canPasskey = passkeysSupported();

  const savePrefs = (user: string | null) => {
    writePref(REMEMBER_KEY, remember ? '1' : null);
    writePref(LAST_USER_KEY, remember && user ? user : null);
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy('password');
    setError(null);
    try {
      savePrefs(username);
      await login(username, password, remember);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : 'Erreur inattendue.');
      setPassword('');
      setNope((n) => n + 1);
    } finally {
      setBusy(null);
    }
  }

  async function passkey() {
    setBusy('passkey');
    setError(null);
    try {
      savePrefs(username || null);
      await loginWithPasskey(remember);
      await refresh();
    } catch (err) {
      setError((err as Error).message);
      setNope((n) => n + 1);
    } finally {
      setBusy(null);
    }
  }

  return (
    <AuthCard title="Connexion" subtitle="Le QG du T2GANG. Pilote le serveur Minecraft." nope={nope}>
      {canPasskey && (
        <>
          <button type="button" className="btn btn-passkey" onClick={() => void passkey()} disabled={busy !== null}>
            <Fingerprint size={18} /> {busy === 'passkey' ? 'En attente de l’appareil…' : 'Se connecter avec une clé d’accès'}
          </button>
          <div className="or-sep">
            <span>ou</span>
          </div>
        </>
      )}
      <form onSubmit={submit} className="form" style={canPasskey ? { marginTop: 0 } : undefined}>
        <label>
          Identifiant
          <input autoComplete="username webauthn" value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus={!username} />
        </label>
        <label>
          Mot de passe
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            autoFocus={Boolean(username)}
          />
        </label>
        <label className="check remember">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          <span>
            Se souvenir de moi <span className="muted">(30 jours sur cet appareil)</span>
          </span>
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button className="btn btn-primary" disabled={busy !== null}>
          {busy === 'password' ? 'Connexion…' : 'Se connecter'}
        </button>
        <button type="button" className="link-btn forgot" onClick={() => setShowHelp((v) => !v)} aria-expanded={showHelp}>
          Mot de passe oublié ?
        </button>
        {showHelp && (
          <div className="forgot-help">
            <p>Pas d’e-mail de récupération : c’est voulu, ça ferait une porte d’entrée de plus.</p>
            <ul>
              <li>
                <strong>Téo ou un pote</strong> : demande à Thomas, il te remet un mot de passe.
              </li>
              <li>
                <strong>Admin</strong> : sur la machine, dans le dossier du projet :
                <code>docker compose exec -it dashboard node apps/api/dist/cli.js set-password thomas</code>
              </li>
              <li>Le plus simple pour ne plus jamais l’oublier : une clé d’accès (empreinte ou visage), à ajouter dans « Mon compte ».</li>
            </ul>
          </div>
        )}
      </form>
    </AuthCard>
  );
}

/**
 * Cadre des pages de connexion, avec les portraits de Thomas et Téo de chaque côté.
 * `nope` : à chaque incrément (erreur), les portraits secouent la tête.
 */
export function AuthCard({ title, subtitle, children, nope = 0 }: { title: string; subtitle?: string; children: React.ReactNode; nope?: number }) {
  const [shaking, setShaking] = useState(false);
  useEffect(() => {
    if (!nope) return;
    setShaking(true);
    const t = setTimeout(() => setShaking(false), 650);
    return () => clearTimeout(t);
  }, [nope]);

  const [left, right] = CREW;
  return (
    <div className="auth-page">
      <div className="auth-scene">
        {left && <PortraitCard member={left} side="left" mood={shaking ? 'nope' : 'calm'} />}
        <div className="auth-card">
          <div className="auth-brand">
            <div className="auth-faces" aria-hidden>
              {CREW.map((m) => (
                <img key={m.id} src={m.face} alt="" />
              ))}
            </div>
            <span>
              <span className="brand-t2">T2GANG</span> MC Dashboard
            </span>
          </div>
          <h1>{title}</h1>
          {subtitle && <p className="muted">{subtitle}</p>}
          {children}
        </div>
        {right && <PortraitCard member={right} side="right" mood={shaking ? 'nope' : 'calm'} />}
      </div>
    </div>
  );
}
