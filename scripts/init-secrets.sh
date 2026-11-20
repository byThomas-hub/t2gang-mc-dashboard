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

if [ ! -f .env ]; then
  cp .env.example .env
  echo "✓ .env créé à partir de .env.example (pense à le relire)."
fi
