import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Fingerprint, X } from 'lucide-react';
import type { PasskeyInfo } from '@mcd/shared';
import { api } from '../lib/api';
import { passkeysSupported } from '../lib/passkeys';

const KEY = 'mcd.passkeyNudge';

/** Invitation discrète à créer une clé d'accès, tant qu'on n'en a pas (masquable). */
export function PasskeyNudge() {
  const [show, setShow] = useState(false);

  useEffect(() => {
    let dismissed = false;
    try {
      dismissed = localStorage.getItem(KEY) === 'off';
    } catch {
      /* rien */
    }
    if (dismissed || !passkeysSupported()) return;
    api<{ passkeys: PasskeyInfo[] }>('/api/auth/passkeys')
      .then((r) => setShow(r.passkeys.length === 0))
      .catch(() => undefined);
  }, []);

  if (!show) return null;
  const dismiss = () => {
    setShow(false);
    try {
      localStorage.setItem(KEY, 'off');
    } catch {
      /* rien */
    }
  };
  return (
    <div className="callout nudge">
      <Fingerprint size={20} />
      <div className="grow">
        <strong>Connecte-toi avec ton empreinte ou ton visage</strong>
        <p>Ajoute une clé d’accès (Windows Hello, Touch ID, Face ID) : plus de mot de passe ni de code à taper.</p>
      </div>
      <Link className="btn btn-primary btn-sm" to="/compte">
        Configurer
      </Link>
      <button className="icon-btn" onClick={dismiss} aria-label="Masquer">
        <X size={16} />
      </button>
    </div>
  );
}
