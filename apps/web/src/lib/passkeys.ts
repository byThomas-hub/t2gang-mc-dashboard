import { browserSupportsWebAuthn, startAuthentication, startRegistration, WebAuthnError } from '@simplewebauthn/browser';
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import type { LoginResponse } from '@mcd/shared';
import { api, ApiRequestError } from './api';

export const passkeysSupported = () => browserSupportsWebAuthn();

/** Message lisible quand l'utilisateur annule ou que l'appareil refuse. */
function explain(err: unknown): Error {
  if (err instanceof ApiRequestError) return err;
  if (err instanceof WebAuthnError) {
    if (err.code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED') return new Error('Cette clé est déjà enregistrée sur ton compte.');
    return new Error('Opération annulée ou refusée par l’appareil.');
  }
  if (err instanceof Error && err.name === 'NotAllowedError') return new Error('Opération annulée (ou délai dépassé).');
  return new Error('La clé d’accès n’a pas fonctionné sur cet appareil.');
}

/** Connexion sans mot de passe : Windows Hello, Touch ID, Face ID, iPhone via QR code… */
export async function loginWithPasskey(remember: boolean): Promise<LoginResponse> {
  try {
    const { challengeId, options } = await api<{ challengeId: string; options: PublicKeyCredentialRequestOptionsJSON }>('/api/auth/passkeys/login/options', {
      method: 'POST',
    });
    const response = await startAuthentication({ optionsJSON: options });
    return await api<LoginResponse>('/api/auth/passkeys/login/verify', { method: 'POST', body: { challengeId, response, remember } });
  } catch (err) {
    throw explain(err);
  }
}

export async function registerPasskey(name: string): Promise<void> {
  try {
    const { challengeId, options } = await api<{ challengeId: string; options: PublicKeyCredentialCreationOptionsJSON }>('/api/auth/passkeys/register/options', {
      method: 'POST',
    });
    const response = await startRegistration({ optionsJSON: options });
    await api('/api/auth/passkeys/register/verify', { method: 'POST', body: { challengeId, response, name } });
  } catch (err) {
    throw explain(err);
  }
}

/** Nom proposé pour la clé, d'après l'appareil utilisé. */
export function guessDeviceName(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Mac OS X/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'PC Windows';
  if (/Android/.test(ua)) return 'Android';
  return 'Mon appareil';
}
