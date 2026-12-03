#!/usr/bin/env bash
# REENLO Invoice — install or update on an Ubuntu/Debian VPS.
# Run as root:  bash install.sh   (safe to run again later to update)
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/ahmedalamin757/reenlo-invoice.git}"
DIR=/opt/reenlo-invoice
say(){ printf '\n\033[1;31m▸\033[0m %s\n' "$*"; }
ask(){ local v; read -r -p "$1: " v < /dev/tty; echo "$v"; }

[ "$(id -u)" = 0 ] || { echo "Please run as root (or with sudo)."; exit 1; }

say "Checking Docker"
if ! command -v docker >/dev/null 2>&1; then
  apt-get update -y && apt-get install -y curl git
  curl -fsSL https://get.docker.com | sh
fi
command -v git >/dev/null 2>&1 || apt-get install -y git

say "Getting the app"
if [ -d "$DIR/.git" ]; then git -C "$DIR" pull --ff-only; else git clone "$REPO_URL" "$DIR"; fi
cd "$DIR"

if [ ! -f .env ]; then
  say "First-time setup"
  DOMAIN=$(ask "Domain for the app (e.g. invoice.reenlo.com)")
  ADMIN_EMAIL=$(ask "Your Google email (you will be the admin)")
  GOOGLE_CLIENT_ID=$(ask "Google OAuth Client ID")
  printf 'DOMAIN=%s\nADMIN_EMAIL=%s\nGOOGLE_CLIENT_ID=%s\n' "$DOMAIN" "$ADMIN_EMAIL" "$GOOGLE_CLIENT_ID" > .env
  chmod 600 .env
fi
set -a; . ./.env; set +a
mkdir -p data backups && chown -R 1000:1000 data backups

MYIP=$(curl -fsS -4 https://api.ipify.org || true)
DNSIP=$(getent ahostsv4 "$DOMAIN" | awk 'NR==1{print $1}' || true)
if [ -n "$MYIP" ] && [ "$DNSIP" != "$MYIP" ]; then
  echo "⚠  $DOMAIN points to '${DNSIP:-nothing}', but this VPS is $MYIP."
  echo "   Add an A record in Hostinger DNS:  $(echo "$DOMAIN" | cut -d. -f1)  →  $MYIP   (then wait a few minutes)"
fi

PORTS_BUSY=""
if ss -ltnpH '( sport = :80 or sport = :443 )' 2>/dev/null | grep -v docker-proxy | grep -q .; then
  # something other than our own Caddy is using 80/443
  if ! docker ps --format '{{.Names}}' | grep -q 'reenlo-invoice.*caddy'; then PORTS_BUSY=1; fi
fi

say "Starting"
if [ -z "$PORTS_BUSY" ]; then
  docker compose --profile proxy up -d --build
  URL="https://$DOMAIN"
else
  docker compose up -d --build app
  URL="(behind your existing web server)"
  echo "⚠  Another web server is already using ports 80/443 on this VPS (probably your other website)."
  echo "   The app is running at http://127.0.0.1:3000 — add a reverse proxy for $DOMAIN → 127.0.0.1:3000 in that web server."
fi

say "Daily backup at 3:00 AM (kept 14 days) → $DIR/backups"
cat > /etc/cron.d/reenlo-invoice <<CRON
0 3 * * * root cd $DIR && docker compose exec -T app node -e "require('node:sqlite');const {DatabaseSync}=require('node:sqlite');new DatabaseSync('/data/invoice.db').exec(\"VACUUM INTO '/data/backup-\$(date +\%F).db'\")" && mv data/backup-*.db backups/ && find backups -name '*.db' -mtime +14 -delete
CRON

sleep 3
docker compose ps
say "Done!  Open $URL and sign in with $ADMIN_EMAIL"
