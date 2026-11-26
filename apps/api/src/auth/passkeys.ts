import { randomBytes } from 'node:crypto';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { Db } from '../db.js';
import type { UserRow } from './users.js';

/**
 * Clés d'accès (WebAuthn / passkeys). Le navigateur et l'appareil (Windows Hello,
 * Touch ID, Face ID, trousseau iCloud, Google, clé USB…) gardent la clé privée ;
 * le dashboard ne stocke que la clé publique. On exige la vérification de
 * l'utilisateur (biométrie ou code de l'appareil) : c'est donc une double
 * authentification à elle seule (possession de l'appareil + biométrie/code).
 */

export interface PasskeyRow {
  id: string;
  user_id: number;
  public_key: Uint8Array;
  counter: number;
  transports: string | null;
  name: string;
  device_type: string | null;
  backed_up: number;
  created_at: number;
  last_used_at: number | null;
}

export class PasskeyError extends Error {}

const CHALLENGE_TTL = 5 * 60_000;
const RP_NAME = 'T2GANG MC Dashboard';

export class PasskeyService {
  readonly rpID: string;

  constructor(
    private db: Db,
    private origin: string,
  ) {
    this.rpID = new URL(origin).hostname;
  }

  list(userId: number) {
    const rows = this.db
      .prepare('SELECT id, name, device_type, backed_up, created_at, last_used_at FROM webauthn_credentials WHERE user_id = ? ORDER BY created_at')
      .all(userId) as Pick<PasskeyRow, 'id' | 'name' | 'device_type' | 'backed_up' | 'created_at' | 'last_used_at'>[];
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      synced: Boolean(r.backed_up),
      createdAt: new Date(r.created_at).toISOString(),
      lastUsedAt: r.last_used_at ? new Date(r.last_used_at).toISOString() : null,
    }));
  }

  count(userId: number): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM webauthn_credentials WHERE user_id = ?').get(userId) as { n: number }).n;
  }

  remove(userId: number, id: string): boolean {
    return this.db.prepare('DELETE FROM webauthn_credentials WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
  }

  rename(userId: number, id: string, name: string): boolean {
    return this.db.prepare('UPDATE webauthn_credentials SET name = ? WHERE id = ? AND user_id = ?').run(name, id, userId).changes > 0;
  }

  private saveChallenge(challenge: string, purpose: 'register' | 'login', userId: number | null) {
    this.db.prepare('DELETE FROM webauthn_challenges WHERE expires_at <= ?').run(Date.now());
    const id = randomBytes(16).toString('base64url');
    this.db
      .prepare('INSERT INTO webauthn_challenges (id, challenge, user_id, purpose, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, challenge, userId, purpose, Date.now() + CHALLENGE_TTL);
    return id;
  }

  /** Un défi ne sert qu'une fois : on le supprime en le lisant. */
  private takeChallenge(id: string, purpose: 'register' | 'login', userId: number | null) {
    const row = this.db.prepare('SELECT * FROM webauthn_challenges WHERE id = ?').get(id) as
      | { challenge: string; user_id: number | null; purpose: string; expires_at: number }
      | undefined;
    this.db.prepare('DELETE FROM webauthn_challenges WHERE id = ?').run(id);
    if (!row || row.purpose !== purpose || row.expires_at <= Date.now() || (userId !== null && row.user_id !== userId)) {
      throw new PasskeyError('Demande expirée, recommence.');
    }
    return row.challenge;
  }

  // ── Ajouter une clé ──────────────────────────────────────────────────
  async registrationOptions(user: UserRow) {
    const existing = this.db.prepare('SELECT id, transports FROM webauthn_credentials WHERE user_id = ?').all(user.id) as { id: string; transports: string | null }[];
    const options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID: this.rpID,
      userName: user.username,
      userDisplayName: user.username,
      userID: new TextEncoder().encode(`mcd-user-${user.id}`),
      attestationType: 'none',
      // une même clé ne peut pas être enregistrée deux fois
      excludeCredentials: existing.map((c) => ({ id: c.id, transports: c.transports ? (JSON.parse(c.transports) as AuthenticatorTransport[]) : undefined })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    return { challengeId: this.saveChallenge(options.challenge, 'register', user.id), options };
  }

  async register(user: UserRow, challengeId: string, response: RegistrationResponseJSON, name: string) {
    const expectedChallenge = this.takeChallenge(challengeId, 'register', user.id);
    const result = await verifyRegistrationResponse({
      response,
      expectedChallenge,
      expectedOrigin: this.origin,
      expectedRPID: this.rpID,
      requireUserVerification: true,
    }).catch((err: Error) => {
      throw new PasskeyError(`Clé refusée : ${err.message}`);
    });
    if (!result.verified) throw new PasskeyError('Clé refusée.');
    const { credential, credentialDeviceType, credentialBackedUp } = result.registrationInfo;
    this.db
      .prepare(
        `INSERT INTO webauthn_credentials (id, user_id, public_key, counter, transports, name, device_type, backed_up, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        credential.id,
        user.id,
        credential.publicKey,
        credential.counter,
        credential.transports ? JSON.stringify(credential.transports) : null,
        name,
        credentialDeviceType,
        credentialBackedUp ? 1 : 0,
        Date.now(),
      );
    return { id: credential.id };
  }

  // ── Se connecter avec une clé ────────────────────────────────────────
  async loginOptions() {
    // Pas de liste de clés : le navigateur propose celles enregistrées pour ce site (clés « découvrables »)
    const options = await generateAuthenticationOptions({ rpID: this.rpID, userVerification: 'required' });
    return { challengeId: this.saveChallenge(options.challenge, 'login', null), options };
  }

  /** Vérifie la signature et renvoie l'identifiant de l'utilisateur. */
  async login(challengeId: string, response: AuthenticationResponseJSON): Promise<{ userId: number; credentialName: string }> {
    const expectedChallenge = this.takeChallenge(challengeId, 'login', null);
    const row = this.db.prepare('SELECT * FROM webauthn_credentials WHERE id = ?').get(response.id) as PasskeyRow | undefined;
    if (!row) throw new PasskeyError('Clé d’accès inconnue sur ce dashboard (supprimée ?).');
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin: this.origin,
      expectedRPID: this.rpID,
      requireUserVerification: true,
      credential: {
        id: row.id,
        publicKey: new Uint8Array(row.public_key),
        counter: row.counter,
        transports: row.transports ? (JSON.parse(row.transports) as AuthenticatorTransport[]) : undefined,
      },
    }).catch((err: Error) => {
      throw new PasskeyError(`Connexion refusée : ${err.message}`);
    });
    if (!result.verified) throw new PasskeyError('Connexion refusée.');
    this.db
      .prepare('UPDATE webauthn_credentials SET counter = ?, last_used_at = ?, backed_up = ? WHERE id = ?')
      .run(result.authenticationInfo.newCounter, Date.now(), result.authenticationInfo.credentialBackedUp ? 1 : 0, row.id);
    return { userId: row.user_id, credentialName: row.name };
  }
}
