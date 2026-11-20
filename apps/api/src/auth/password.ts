import { hash, verify } from '@node-rs/argon2';

// argon2id (l'algorithme par défaut de @node-rs/argon2), paramètres
// au-dessus du minimum OWASP (m=19 Mio, t=2, p=1).
const OPTIONS = {
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
};

export const PASSWORD_MIN_LENGTH = 12;

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

export async function verifyPassword(hashed: string, password: string): Promise<boolean> {
  try {
    return await verify(hashed, password);
  } catch {
    return false;
  }
}

/** Hash factice : on vérifie quand même quand l'utilisateur n'existe pas (temps constant). */
let dummyHash: Promise<string> | undefined;
export function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword('mot-de-passe-factice-pour-temps-constant');
  return dummyHash;
}

export function validatePasswordStrength(password: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) {
    return `Le mot de passe doit faire au moins ${PASSWORD_MIN_LENGTH} caractères.`;
  }
  if (password.length > 256) return 'Le mot de passe est trop long (256 caractères max).';
  return null;
}
