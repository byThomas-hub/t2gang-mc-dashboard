# T2GANG MC Dashboard

Panel web auto-hébergé pour piloter le serveur Minecraft du T2GANG (remplace MineBoard/MineStrator).
Le moteur, c'est l'image [`itzg/minecraft-server`](https://docker-minecraft-server.readthedocs.io/) ;
ce projet construit le pilotage autour.

## Architecture

```
Internet ──443/80──▶ caddy (HTTPS) ──▶ dashboard :3000 ──▶ socket-proxy ──▶ docker.sock (lecture seule)
Internet ──25565───▶ mc-main                          └──▶ mc-main:25575 (RCON, réseau interne)
```

| Dossier | Rôle |
|---|---|
| `apps/api` | API Fastify + TypeScript : auth (argon2, 2FA TOTP, sessions, CSRF), rôles, Docker, RCON… |
| `apps/web` | Interface React + Vite, en français, sombre, responsive |
| `packages/shared` | Rôles, permissions et types partagés |
| `deploy/` | `Caddyfile`, `dashboard.Dockerfile` |
| `scripts/` | `init-secrets.sh` (puis installation VPS à l'étape 11) |
| `secrets/` | Mots de passe générés, **jamais dans Git** (garde `restic_password.txt` en lieu sûr !) |

Les fichiers des serveurs sont dans le volume Docker `servers` (un dossier par serveur, créé au
démarrage par `servers-init`) ; les sauvegardes restic dans `data/backups/` (ou `BACKUPS_DIR`).

Seuls 80, 443 et le port du jeu sont publiés. RCON, l'API Docker et le port 3000 du dashboard restent internes.

## Démarrer en local (Docker Desktop)

```bash
./scripts/init-secrets.sh          # crée les secrets (RCON, sauvegardes) et .env
docker compose up -d --build       # 1er lancement : quelques minutes (téléchargement de Minecraft)
docker compose exec -it dashboard node apps/api/dist/cli.js create-user thomas admin
```

Ouvre ensuite <https://localhost>. Le navigateur prévient que le certificat est inconnu : c'est normal en
local, Caddy signe avec sa propre autorité. À la première connexion, l'admin doit activer la 2FA.

Commandes utiles :

```bash
docker compose ps                      # état des services
docker compose logs -f dashboard       # logs du dashboard
docker compose logs -f mc-main         # logs du serveur Minecraft
docker compose exec -it dashboard node apps/api/dist/cli.js reset-2fa thomas   # téléphone perdu
docker compose exec -it dashboard node apps/api/dist/cli.js set-password thomas
docker compose exec -it dashboard node apps/api/dist/cli.js list-users
```

## Développer sans Docker

```bash
npm install
cp apps/api/.env.dev.example apps/api/.env.dev
npm run cli -- create-user thomas admin   # base dans apps/api/data/
npm run dev:api                           # API sur :3000
npm run dev:web                           # interface sur http://localhost:5173
npm test                                  # tests de l'API
```

## Rôles

| Rôle | Peut |
|---|---|
| Administrateur | Tout. 2FA obligatoire. |
| Modérateur | Voir, console (lire/écrire), joueurs, démarrer/arrêter/redémarrer, historique. Pas les fichiers, sauvegardes ni paramètres. |
| Lecteur | Voir l'état, la console, les joueurs et les logs. |

Les permissions sont vérifiées par l'API sur **chaque** route (`packages/shared/src/permissions.ts`).
L'interface ne fait que masquer ce qui n'est pas accessible.
