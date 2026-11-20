import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { LoginResponse, TotpSetupResponse } from '@mcd/shared';
import { api, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useToast } from '../lib/toast';
import { AuthCard } from './Login';

function CodeForm({ endpoint, cta, onError }: { endpoint: string; cta: string; onError?: () => void }) {
  const { refresh, logout } = useAuth();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api<LoginResponse>(endpoint, { method: 'POST', body: { code } });
      await refresh();
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : 'Erreur inattendue.');
      setCode('');
      onError?.();
      if (err instanceof ApiRequestError && err.status === 401 && err.code === 'unauthenticated') await refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="form">
      <label>
        Code à 6 chiffres
        <input
          className="code-input"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="\d{6}"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          required
          autoFocus
        />
      </label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="btn btn-primary" disabled={busy || code.length !== 6}>
        {busy ? 'Vérification…' : cta}
      </button>
      <button type="button" className="btn btn-ghost" onClick={() => logout()}>
        Annuler
      </button>
    </form>
  );
}

export function TotpVerify() {
  const [nope, setNope] = useState(0);
  return (
    <AuthCard title="Validation en deux étapes" subtitle="Saisis le code affiché par ton application d'authentification." nope={nope}>
      <CodeForm endpoint="/api/auth/totp/verify" cta="Valider" onError={() => setNope((n) => n + 1)} />
    </AuthCard>
  );
}

export function TotpSetup() {
  const [setup, setSetup] = useState<TotpSetupResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nope, setNope] = useState(0);
  const toast = useToast();

  const started = useRef(false);

  useEffect(() => {
    // Un seul appel (StrictMode monte deux fois en dev) : chaque appel génère un
    // nouveau secret, il faut que le QR affiché corresponde au dernier.
    if (started.current) return;
    started.current = true;
    api<TotpSetupResponse>('/api/auth/totp/setup', { method: 'POST' })
      .then(setSetup)
      .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Erreur inattendue.'));
  }, []);

  return (
    <AuthCard
      nope={nope}
      title="Active la 2FA"
      subtitle="Obligatoire pour un administrateur. Scanne le QR code avec une appli comme Aegis, 2FAS, Google Authenticator ou 1Password."
    >
      {error && <p className="form-error">{error}</p>}
      {!setup && !error && <div className="skeleton qr-skeleton" />}
      {setup && (
        <div className="totp-setup">
          <img src={setup.qrCodeDataUrl} alt="QR code à scanner" width={200} height={200} className="qr" />
          <details>
            <summary>Je ne peux pas scanner</summary>
            <p className="muted small">Saisis cette clé à la main dans ton application :</p>
            <div className="secret-row">
              <code>{setup.secret.match(/.{1,4}/g)?.join(' ')}</code>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => navigator.clipboard.writeText(setup.secret).then(() => toast('info', 'Clé copiée.'))}
              >
                Copier
              </button>
            </div>
          </details>
        </div>
      )}
      <CodeForm endpoint="/api/auth/totp/confirm" cta="Activer et continuer" onError={() => setNope((n) => n + 1)} />
    </AuthCard>
  );
}
