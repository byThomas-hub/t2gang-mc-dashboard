import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { hasPermission, type AuthStage, type Permission } from '@mcd/shared';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import { getSession, touchSession, type SessionRow } from './sessions.js';
import { findUserById, type UserRow } from './users.js';

/**
 * Chaque route /api DOIT déclarer son niveau d'accès dans `config.access`.
 * Une route qui l'oublie fait échouer le démarrage : sécurisé par défaut.
 */
export type Access =
  | { kind: 'public' }
  | { kind: 'pending'; stages: AuthStage[] } // mot de passe validé, 2FA en cours
  | { kind: 'authenticated' } // session complète, sans permission particulière
  | { kind: 'permission'; permission: Permission };

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: Access;
  }
  interface FastifyRequest {
    session?: SessionRow;
    user?: UserRow;
  }
}

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export const sessionCookieName = (secure: boolean) => (secure ? '__Host-mcd_session' : 'mcd_session');

function safeEqual(a: string, b: string) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

function deny(reply: FastifyReply, status: number, error: string, message: string) {
  return reply.code(status).send({ error, message });
}

export function registerGuard(app: FastifyInstance, db: Db, config: Config) {
  const cookieName = sessionCookieName(config.cookieSecure);

  app.decorateRequest('session', undefined);
  app.decorateRequest('user', undefined);

  app.addHook('onRoute', (route) => {
    if (route.url.startsWith('/api') && !route.config?.access) {
      throw new Error(`La route ${route.method} ${route.url} ne déclare pas config.access`);
    }
  });

  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    const access = req.routeOptions.config?.access;
    if (!access) return; // fichiers statiques de l'interface, 404…

    // 1. Anti-CSRF niveau 1 : toute requête qui modifie quelque chose doit venir de notre origine.
    //    Couvre aussi /login et la 2FA, qui n'ont pas encore de session, et les WebSockets
    //    (un autre site pourrait sinon ouvrir la console avec le cookie de l'utilisateur).
    const isWebSocket = req.headers.upgrade?.toLowerCase() === 'websocket';
    if (isWebSocket && req.headers.origin !== config.publicOrigin) {
      return deny(reply, 403, 'bad_origin', 'Requête refusée : origine inconnue.');
    }
    if (UNSAFE_METHODS.has(req.method)) {
      const origin = req.headers.origin;
      const fetchSite = req.headers['sec-fetch-site'];
      const sameOrigin = origin ? origin === config.publicOrigin : fetchSite === 'same-origin';
      if (!sameOrigin) return deny(reply, 403, 'bad_origin', 'Requête refusée : origine inconnue.');
    }

    // 2. Chargement de la session
    const token = req.cookies[cookieName];
    if (token) {
      const session = getSession(db, token);
      const user = session ? findUserById(db, session.user_id) : undefined;
      if (session && user) {
        req.session = session;
        req.user = user;
      }
    }

    if (access.kind === 'public') return;

    const session = req.session;
    const user = req.user;
    if (!session || !user) return deny(reply, 401, 'unauthenticated', 'Connexion requise.');

    // 3. Anti-CSRF niveau 2 : jeton lié à la session, envoyé en en-tête
    if (UNSAFE_METHODS.has(req.method)) {
      const header = req.headers['x-csrf-token'];
      if (typeof header !== 'string' || !safeEqual(header, session.csrf_token)) {
        return deny(reply, 403, 'bad_csrf', 'Jeton de sécurité invalide. Recharge la page.');
      }
    }

    // 4. Étape de connexion et permissions
    if (access.kind === 'pending') {
      if (!access.stages.includes(session.stage)) {
        return deny(reply, 403, 'wrong_stage', 'Étape de connexion invalide.');
      }
      return;
    }
    if (session.stage !== 'done') {
      return deny(reply, 403, 'totp_required', 'Validation en deux étapes requise.');
    }
    if (access.kind === 'permission' && !hasPermission(user.role, access.permission)) {
      return deny(reply, 403, 'forbidden', "Ton rôle ne permet pas cette action.");
    }
    touchSession(db, session);
  });
}
