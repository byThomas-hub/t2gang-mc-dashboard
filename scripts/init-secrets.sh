#!/usr/bin/env sh
# Génère les secrets locaux (une seule fois). Ne remplace jamais un secret existant.
# Usage : ./scripts/init-secrets.sh
set -eu

cd "$(dirname "$0")/.."
mkdir -p secrets
chmod 700 secrets

gen() {
  file="secrets/$1"
  if [ -s "$file" ]; then
    echo "• $file existe déjà, conservé."
  else
    # 32 octets aléatoires, encodés sans caractères ambigus pour RCON
    openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 40 > "$file"
    chmod 600 "$file"
    echo "✓ $file généré."
  fi
}

gen rcon_password.txt
gen restic_password.txt
gen agent_token.txt
# Clé CurseForge : fichier vide par défaut (à remplir quand tu as ta clé)
[ -f secrets/curseforge_api_key.txt ] || { : > secrets/curseforge_api_key.txt; chmod 600 secrets/curseforge_api_key.txt; echo "✓ secrets/curseforge_api_key.txt créé (vide)."; }
echo "⚠ Copie secrets/restic_password.txt dans ton gestionnaire de mots de passe :"
echo "  sans lui, les sauvegardes ne peuvent pas être restaurées."

if [ ! -f .env ]; then
  cp .env.example .env
  echo "✓ .env créé à partir de .env.example (pense à le relire)."
fi

# Configuration initiale des serveurs Minecraft (ensuite gérée par le dashboard)
mkdir -p deploy/generated
if [ ! -f deploy/generated/servers.json ]; then
  cat > deploy/generated/servers.json <<'JSON'
[
  {
    "id": "main",
    "name": "Serveur principal",
    "type": "VANILLA",
    "version": "26.3",
    "loaderVersion": null,
    "arclightType": null,
    "javaTag": "latest",
    "memory": "2G",
    "aikarFlags": false,
    "jvmXXOpts": [],
    "modpack": null,
    "port": 25565,
    "extraPorts": []
  }
]
JSON
  echo "✓ deploy/generated/servers.json créé (serveur « main », Vanilla 26.3)."
fi
if [ ! -f deploy/generated/servers.yml ]; then
  # Premier rendu ; l'agent le régénère ensuite à chaque changement
  docker run --rm -v "$PWD:/p" -w /p node:24-trixie-slim node -e "
    const s=require('./deploy/generated/servers.json')[0];
    const env={EULA:'TRUE',TZ:'Europe/Paris',VERSION:s.version,MEMORY:s.memory,ENABLE_RCON:'true',RCON_PASSWORD_FILE:'/run/secrets/rcon_password',USE_AIKAR_FLAGS:'false',TYPE:s.type};
    const doc={services:{'servers-init':{command:['sh','-c','mkdir -p /srv/servers/'+s.id+' && chown 1000:1000 /srv/servers /srv/servers/'+s.id]},
      ['mc-'+s.id]:{image:'itzg/minecraft-server:'+s.javaTag,restart:'unless-stopped',tty:true,stdin_open:true,ports:[s.port+':25565'],environment:env,secrets:['rcon_password'],
      volumes:[{type:'volume',source:'servers',target:'/data',volume:{subpath:s.id}}],labels:{'mcd.managed':'true','mcd.server-id':s.id,'mcd.server-name':s.name,'mcd.extra-ports':'[]'},
      depends_on:{'servers-init':{condition:'service_completed_successfully'}},networks:['game']}}};
    require('fs').writeFileSync('deploy/generated/servers.yml','# FICHIER GÉNÉRÉ : voir servers.json'+String.fromCharCode(10)+JSON.stringify(doc,null,2)+String.fromCharCode(10));"
  echo "✓ deploy/generated/servers.yml créé."
fi
grep -q '^COMPOSE_FILE=' .env || printf '\n# Serveurs Minecraft générés par le dashboard\nCOMPOSE_FILE=docker-compose.yml:deploy/generated/servers.yml\n' >> .env
