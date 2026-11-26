# Sécurité : ce qui est en place

Mis à jour à chaque étape (état après l'étape 3).

## Authentification
- Mots de passe hachés en **argon2id** (m=19 Mio, t=2), 12 caractères minimum.
- **2FA TOTP obligatoire pour l'admin** : tant qu'elle n'est pas configurée puis validée, la session
  est « en attente » et toutes les routes renvoient 403, sauf celles de la 2FA. Un code déjà utilisé est
  refusé (anti-rejeu).
- Après la 2FA, on émet un **nouveau jeton de session** : un jeton volé avant la 2FA ne sert à rien.
- Compte inconnu ou mauvais mot de passe : même message et même durée de réponse.
- **Limitation** : 5 essais par minute et par IP sur la connexion et la 2FA, et blocage du compte
  15 minutes après 8 échecs.
- Comptes créés **uniquement en ligne de commande** dans le conteneur : il n'y a pas de page
  d'inscription. Mots de passe saisis masqués, jamais en argument.

## Sessions et CSRF
- Cookie `__Host-mcd_session` : `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/`. Seul le hash
  SHA-256 du jeton est stocké en base.
- Expiration : 10 min pour finir la 2FA, 24 h d'inactivité, 7 jours au maximum.
- CSRF : toute requête qui modifie quelque chose doit venir de `PUBLIC_ORIGIN` (en-tête `Origin`), y
  compris la connexion. Une fois connecté, il faut aussi un jeton CSRF lié à la session
  (`X-CSRF-Token`).

## Autorisations
- Chaque route `/api` déclare son accès (`public`, `pending`, `authenticated` ou une permission). Une
  route qui l'oublie **empêche le serveur de démarrer**.
- Rôles admin, modérateur et lecteur, définis dans `packages/shared/src/permissions.ts`.

## Pilotage du serveur (étape 2)
- Commandes Minecraft envoyées **uniquement par RCON**, jamais par un shell. Les caractères de contrôle
  (retour à la ligne…) sont refusés : impossible de glisser une 2e commande. 1000 caractères maximum.
- Messages du compte à rebours encodés en JSON pour `tellraw` (pas d'injection de texte formaté).
- Arrêt forcé réservé à l'admin (permission `server.kill`), avec confirmation explicite.
- Chaque action (démarrage, arrêt, commande…) est enregistrée dans l'historique : qui, IP, quand.
- Console en direct par WebSocket, en lecture seule. Elle vérifie l'origine (pas de « cross-site
  WebSocket hijacking »), revérifie la session chaque minute et se ferme si elle expire. Les commandes
  passent par l'API classique, avec le jeton CSRF.

## Fichiers et paramètres (étape 3)
- Réservés à l'admin (`files.manage`, `settings.manage`) : Téo (modérateur) n'y a pas accès.
- **Confinement** : chaque chemin est normalisé depuis une racine virtuelle (aucun `..` ne remonte),
  puis vérifié **après résolution des liens symboliques** : un lien vers l'extérieur est refusé.
- Exécutables refusés partout (`.sh`, `.bat`, `.exe`, `.so`, `.py`…), `.jar` acceptés seulement dans
  `plugins/` et `mods/`. Taille d'envoi plafonnée (`UPLOAD_MAX_MB`, 512 Mo par défaut).
- Archives : extraction vérifiée entrée par entrée (pas de « zip slip », pas de liens, pas d'exécutables,
  20 Go et 200 000 fichiers au maximum décompressés), sans jamais écraser un fichier existant.
- Écriture atomique (fichier temporaire puis renommage), vérification de syntaxe JSON/YAML/TOML/properties,
  et détection de conflit si le serveur a modifié le fichier entre-temps.
- Suppression = corbeille (30 jours), à côté des serveurs mais hors de leur dossier.
- `server.properties` : valeurs validées (types, bornes, listes) ; `rcon.*`, `server-port` et
  `management-server-*` verrouillés ; les secrets ne sont jamais renvoyés au navigateur. Le mot de passe
  RCON n'est affiché qu'à la demande, et c'est noté dans l'historique.
- Pack de ressources par URL : seulement `https://` vers une adresse publique, redirections revérifiées
  (protection SSRF : impossible de viser le proxy Docker, RCON ou le réseau local). 250 Mo max.
- Le seul point d'entrée public (sans connexion) est le téléchargement du pack par le jeu des joueurs :
  il ne sert que des fichiers nommés par leur SHA1.
- Toutes les opérations sont dans l'historique (avant/après pour les paramètres).

## Infrastructure
- Docker est accessible **uniquement** via `docker-socket-proxy`, sur un réseau interne sans Internet.
  Le socket est monté en lecture seule.
- Le proxy utilise **nos propres règles** (`deploy/docker-proxy.cfg`), car les variables de l'image
  obligeraient à ouvrir `POST=1`, qui autorise aussi la création de conteneurs (= root sur le VPS).
  Liste blanche : lecture de la liste des conteneurs, de leur détail, logs et stats, plus
  `start`/`stop`/`restart`/`kill`. Tout le reste est refusé (création, `exec`, suppression, images,
  volumes, `/info`…), et un nom de conteneur ne peut pas contenir `..`.
- Le dashboard ne pilote que les conteneurs portant les labels `mcd.managed=true` et `mcd.server-id`.
- Le dashboard tourne en utilisateur non-root, sans aucune capability (`cap_drop: ALL`,
  `no-new-privileges`).
- Les fichiers des serveurs sont dans `SERVERS_DIR` (un dossier par serveur), partagé entre Minecraft et le
  dashboard, qui n'y accède qu'à travers ses contrôles de chemins.
- Ports publiés : 80, 443 (Caddy) et 25565. RCON et le port 3000 ne sont **pas** publiés.
- Seule l'IP de Caddy peut fournir `X-Forwarded-For` (`TRUST_PROXY`) : un client ne peut pas usurper
  son IP pour contourner la limitation.
- En-têtes de sécurité (CSP stricte, `frame-ancestors 'none'`, `nosniff`…) et HSTS via Caddy.
- Secrets dans `secrets/`, montés en secrets Docker, jamais dans Git. Logs avec masquage des cookies,
  jetons, mots de passe et codes.

## À faire (étapes suivantes)
- Chiffrer les secrets TOTP en base avec une clé hors base (étape 9).
- Codes de secours 2FA (étape 9). En attendant : `cli.js reset-2fa`.
