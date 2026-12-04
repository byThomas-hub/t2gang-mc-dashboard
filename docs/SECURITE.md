# Sécurité : ce qui est en place

Mis à jour à chaque étape (état après l'étape 6).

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

## Clés d'accès (passkeys)
- Connexion sans mot de passe avec Windows Hello, Touch ID / Face ID, Android ou une clé USB (WebAuthn).
  Le dashboard ne stocke que la clé publique ; la clé privée ne quitte jamais l'appareil.
- Vérification de l'utilisateur obligatoire (biométrie ou code de l'appareil) : la clé compte donc comme
  double authentification, y compris pour l'admin.
- Défis à usage unique (5 minutes), liés au domaine du dashboard (une clé créée pour `localhost` ne
  marchera pas sur le VPS : il faudra en recréer une là-bas).
- Ajout réservé à une session complète ; ajout et suppression enregistrés dans l'historique.

## Sessions et CSRF
- Cookie `__Host-mcd_session` : `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/`. Seul le hash
  SHA-256 du jeton est stocké en base.
- Expiration : 10 min pour finir la 2FA, 24 h d'inactivité, 7 jours au maximum. Sans « se souvenir de
  moi », le cookie disparaît à la fermeture du navigateur ; avec, la session dure 30 jours.
- Changer son mot de passe demande l'ancien et déconnecte les autres appareils.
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

## Joueurs, logs et historique (étape 4)
- Actions sur les joueurs (op, liste blanche, kick, ban, message) par RCON uniquement, avec pseudo validé
  (`[A-Za-z0-9_]{1,16}`) et raison sur une seule ligne : pas d'injection de commande.
- Logs lisibles par tous les rôles ; noms de fichiers validés (seulement `logs/` et `crash-reports/`).
- Partage mclo.gs (site public) réservé à modérateur et admin, avec confirmation explicite, et noté dans
  l'historique avec le lien.
- Têtes des joueurs chargées depuis mc-heads.net (les pseudos et UUID sont envoyés à ce service).
- Historique lisible par modérateur et admin ; recherche avec échappement des jokers SQL.

## Sauvegardes et tâches (étape 5)
- restic (version épinglée, empreinte SHA256 vérifiée à la construction) : sauvegardes **chiffrées** avec
  `secrets/restic_password.txt`. **Sans ce fichier, impossible de restaurer** : garde-le dans un
  gestionnaire de mots de passe.
- restic est lancé sans shell, avec des arguments validés (identifiants de sauvegarde hexadécimaux,
  chemins confinés).
- Une sauvegarde qui n'a pas pu lire tous les fichiers est **considérée comme ratée et supprimée**, jamais
  gardée comme « réussie ». Une restauration depuis une sauvegarde vide est refusée.
- Monde cohérent : `save-off` + `save-all flush` avant la copie, `save-on` après (même en cas d'erreur).
- Restauration : sauvegarde « avant restauration » d'abord, serveur arrêté, l'ancien contenu va à la corbeille.
- Copie externe (B2, S3/R2, SFTP) avec les identifiants dans `.env` uniquement ; vérification d'intégrité
  chaque semaine.
- Tâches planifiées et calendrier réservés à l'admin ; commandes validées comme dans la console.

## Versions, modpacks et agent (étape 6)
- Changer de version, de type, de modpack, de mémoire ou de Java oblige à **recréer** le conteneur
  Minecraft. Ce droit-là équivaut à un accès root à la machine : il n'est donc **pas** donné au dashboard.
- **Écart assumé par rapport au cahier des charges** (« Docker passe par docker-socket-proxy ») : une
  petite pièce séparée, `mcd-agent`, a le vrai socket Docker. Elle est volontairement minuscule et bornée :
  - joignable seulement sur un réseau Docker interne (`agent-net`, sans Internet), avec un jeton secret
    (`secrets/agent_token.txt`, comparaison en temps constant) ;
  - n'accepte qu'une **configuration typée** (type dans une liste, version au format strict, mémoire ≤ 32G,
    Java dans une liste, options JVM `-XX` seulement, ports ≥ 1024…), validée par elle-même, jamais
    de texte libre (env, YAML, commande) ; le fichier Compose est généré en JSON (impossible à « casser ») ;
  - ne recrée que les services `mc-<id>`, toujours avec `--no-deps` : jamais le dashboard, Caddy, le
    proxy ni elle-même ; en cas d'échec, l'ancienne configuration est remise ;
  - conteneur en lecture seule, projet monté en lecture seule sauf `deploy/generated/`.
- La configuration vit dans `deploy/generated/servers.yml`, chargé par Compose via `COMPOSE_FILE` : un
  `docker compose up` manuel ne défait jamais un changement de version.
- Version de Minecraft toujours explicite (pas `LATEST`) : pas de mise à jour surprise au redémarrage.
- **Sauvegarde obligatoire** avant tout changement qui touche au monde ; si elle échoue, rien ne change.
  Retour à une version plus ancienne : confirmation explicite.
- Clé CurseForge : fichier secret, lue côté serveur seulement, jamais envoyée au navigateur.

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
- Les fichiers des serveurs sont dans le volume Docker `servers` (un sous-dossier par serveur), partagé
  entre Minecraft et le dashboard, qui n'y accède qu'à travers ses contrôles de chemins.
- Ports publiés : 80, 443 (Caddy) et 25565. RCON et le port 3000 ne sont **pas** publiés.
- Seule l'IP de Caddy peut fournir `X-Forwarded-For` (`TRUST_PROXY`) : un client ne peut pas usurper
  son IP pour contourner la limitation.
- En-têtes de sécurité (CSP stricte, `frame-ancestors 'none'`, `nosniff`…) et HSTS via Caddy.
- Secrets dans `secrets/`, montés en secrets Docker, jamais dans Git. Logs avec masquage des cookies,
  jetons, mots de passe et codes.

## À vérifier au déploiement (étape 11)
- L'IP réelle des clients dans l'historique. En local sous Docker Desktop, on voit la passerelle Docker
  (`172.30.0.128`) au lieu de l'IP du client, ce qui est normal sur Mac ; sur un VPS Linux, l'IP doit être
  la vraie.
- Remplacer le mot de passe partagé de thomas/teo, et faire activer une clé d'accès ou la 2FA à Téo.

## À faire (étapes suivantes)
- Chiffrer les secrets TOTP en base avec une clé hors base (étape 9).
- Codes de secours 2FA (étape 9). En attendant : `cli.js reset-2fa`.
