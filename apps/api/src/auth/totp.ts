import { Secret, TOTP } from 'otpauth';
import QRCode from 'qrcode';

const ISSUER = 'T2GANG MC Dashboard';
const PERIOD = 30;

function build(secretBase32: string, label = 'compte') {
  return new TOTP({
    issuer: ISSUER,
    label,
    algorithm: 'SHA1', // le seul vraiment compatible avec toutes les applis
    digits: 6,
    period: PERIOD,
    secret: Secret.fromBase32(secretBase32),
  });
}

export function generateTotpSecret(): string {
  return new Secret({ size: 20 }).base32;
}

export async function buildEnrollment(secretBase32: string, username: string) {
  const otpauthUri = build(secretBase32, username).toString();
  const qrCodeDataUrl = await QRCode.toDataURL(otpauthUri, { margin: 1, width: 240 });
  return { otpauthUri, qrCodeDataUrl, secret: secretBase32 };
}

/**
 * Vérifie un code (tolérance ±1 période pour le décalage d'horloge).
 * Renvoie le numéro de période utilisé, pour refuser qu'un même code serve
 * deux fois (anti-rejeu), ou null si le code est faux.
 */
export function verifyTotp(secretBase32: string, code: string, lastUsedStep: number, now = Date.now()): number | null {
  const clean = code.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) return null;
  const delta = build(secretBase32).validate({ token: clean, window: 1, timestamp: now });
  if (delta === null) return null;
  const step = Math.floor(now / 1000 / PERIOD) + delta;
  if (step <= lastUsedStep) return null;
  return step;
}
