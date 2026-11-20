import { useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '../lib/auth';
import { ApiRequestError } from '../lib/api';
import { CREW } from '../lib/crew';
import { PortraitCard } from '../components/Crew';

export function Login() {
  const { login } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [nope, setNope] = useState(0);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(username, password);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : 'Erreur inattendue.');
      setPassword('');
      setNope((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthCard title="Connexion" subtitle="Le QG du T2GANG. Pilote le serveur Minecraft." nope={nope}>
      <form onSubmit={submit} className="form">
        <label>
          Identifiant
          <input autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus />
        </label>
        <label>
          Mot de passe
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="btn btn-primary" disabled={busy}>
          {busy ? 'Connexion…' : 'Se connecter'}
        </button>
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
