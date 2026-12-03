#!/usr/bin/env bash
# REENLO Invoice — install or update on the Hostinger VPS (Ubuntu + CloudPanel).
# Run as root:  bash install.sh        (safe to run again)
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/ahmedalamin757/invoice.reenlobd.com.git}"
DIR=/opt/reenlo-invoice
say(){ printf '\n\033[1;31m▸\033[0m %s\n' "$*"; }
ask(){ local v; read -r -p "$1: " v < /dev/tty; echo "$v"; }

[ "$(id -u)" = 0 ] || { echo "Please run as root (or with sudo)."; exit 1; }

say "Checking Docker"
if ! command -v docker >/dev/null 2>&1; then
  apt-get update -y && apt-get install -y curl git
  curl -fsSL https://get.docker.com | sh
fi
command -v git >/dev/null 2>&1 || { apt-get update -y && apt-get install -y git; }

say "Getting the app"
if [ -d "$DIR/.git" ]; then git -C "$DIR" pull --ff-only; else git clone "$REPO_URL" "$DIR"; fi
cd "$DIR"

OLD_CID=""
if [ -f .env ]; then OLD_CID=$(grep -oE '[A-Za-z0-9-]+\.apps\.googleusercontent\.com' .env | head -1 || true); fi
if [ -f .env ] && ! grep -q "^ADMIN_EMAIL=.*@" .env; then rm -f .env; fi
if [ ! -f .env ]; then
  say "First-time setup"
  while :; do DOMAIN=$(ask "1/3  Domain — just press Enter for invoice.reenlobd.com"); DOMAIN=${DOMAIN:-invoice.reenlobd.com}
    [[ "$DOMAIN" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ && "$DOMAIN" != *googleusercontent* ]] && break; echo "   ✗ That is not a domain. Just press Enter."; done
  while :; do ADMIN_EMAIL=$(ask "2/3  Your Gmail address (you will be the admin)"); ADMIN_EMAIL=$(echo "$ADMIN_EMAIL" | tr -d ' ' | tr 'A-Z' 'a-z')
    [[ "$ADMIN_EMAIL" =~ ^[^@]+@[^@]+\.[^@]+$ ]] && break; echo "   ✗ Please type an email like name@gmail.com"; done
  while :; do
    if [ -n "$OLD_CID" ]; then GOOGLE_CLIENT_ID=$(ask "3/3  Google Client ID — just press Enter to use the saved one ($OLD_CID)"); GOOGLE_CLIENT_ID=${GOOGLE_CLIENT_ID:-$OLD_CID}
    else GOOGLE_CLIENT_ID=$(ask "3/3  Google OAuth Client ID (ends with .apps.googleusercontent.com)"); fi
    GOOGLE_CLIENT_ID=$(echo "$GOOGLE_CLIENT_ID" | tr -d ' ')
    [[ "$GOOGLE_CLIENT_ID" == *.apps.googleusercontent.com ]] && break; echo "   ✗ Paste the Client ID from Google Cloud (it ends with .apps.googleusercontent.com)"; done
  echo; echo "   Domain: $DOMAIN"; echo "   Admin:  $ADMIN_EMAIL"; echo "   Client: $GOOGLE_CLIENT_ID"
  printf 'DOMAIN=%s\nADMIN_EMAIL=%s\nGOOGLE_CLIENT_ID=%s\nAPP_PORT=3700\n' "$DOMAIN" "$ADMIN_EMAIL" "$GOOGLE_CLIENT_ID" > .env
  chmod 600 .env
fi
set -a; . ./.env; set +a
APP_PORT=${APP_PORT:-3700}
mkdir -p data backups && chown -R 1000:1000 data backups

say "Starting the app"
if ss -ltnpH '( sport = :80 or sport = :443 )' 2>/dev/null | grep -v docker-proxy | grep -q .; then
  # CloudPanel (nginx) owns 80/443 — run the app privately; CloudPanel serves it with SSL.
  docker compose up -d --build app
  BEHIND_PANEL=1
else
  docker compose --profile proxy up -d --build
  BEHIND_PANEL=
fi

say "Auto-update every 2 minutes from GitHub, and daily backup at 3:00 AM"
cat > /usr/local/bin/reenlo-invoice-update <<UPD
#!/usr/bin/env bash
cd $DIR || exit 0
git fetch -q origin main || exit 0
if [ "\$(git rev-parse HEAD)" != "\$(git rev-parse origin/main)" ]; then
  git reset -q --hard origin/main
  docker compose up -d --build app >> $DIR/update.log 2>&1 && echo "\$(date) updated to \$(git rev-parse --short HEAD)" >> $DIR/update.log
fi
UPD
chmod +x /usr/local/bin/reenlo-invoice-update
cat > /etc/cron.d/reenlo-invoice <<CRON
*/2 * * * * root /usr/local/bin/reenlo-invoice-update
0 3 * * * root cd $DIR && docker compose exec -T app node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync('/data/invoice.db').exec(\"VACUUM INTO '/data/backup-\$(date +\%F).db'\")" && mv data/backup-*.db backups/ && find backups -name '*.db' -mtime +14 -delete
CRON

sleep 4
if curl -fsS "http://127.0.0.1:$APP_PORT/api/config" >/dev/null; then say "App is running on 127.0.0.1:$APP_PORT ✔"; else echo "⚠ App did not answer yet — run: cd $DIR && docker compose logs app"; fi
if [ -n "$BEHIND_PANEL" ]; then
  cat <<MSG

Last step — in CloudPanel (https://$(curl -fsS -4 https://api.ipify.org 2>/dev/null || echo YOUR-VPS-IP):8443):
  1. Add Site → Create a Reverse Proxy
       Domain Name:      $DOMAIN
       Reverse Proxy Url: http://127.0.0.1:$APP_PORT
  2. Open the new site → SSL/TLS → Actions → New Let's Encrypt Certificate → Create and Install
Then open https://$DOMAIN and sign in with $ADMIN_EMAIL
MSG
else
  say "Done!  Open https://$DOMAIN and sign in with $ADMIN_EMAIL"
fi
