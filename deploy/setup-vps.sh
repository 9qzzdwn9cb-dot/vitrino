#!/usr/bin/env bash
# Installation unique d'un serveur Ubuntu 24.04 neuf pour Vitro : site-template (:3000), QG (:3001), backend (:8000).
# À lancer en root : bash setup-vps.sh git@github.com:<compte>/<depot>.git
# Idempotent : peut être relancé sans casse.
set -euo pipefail

REPO="${1:?Usage : bash setup-vps.sh <url SSH du dépôt GitHub>}"
APP_USER=vitro
BASE=/opt/vitro
# Clé publique ed25519 de github.com (publiée sur docs.github.com, « GitHub's SSH key fingerprints »).
GITHUB_HOSTKEY='github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl'

[ "$(id -u)" -eq 0 ] || { echo "À lancer en root." >&2; exit 1; }

echo "== 1. Mises à jour et paquets de base"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get upgrade -yq -o Dpkg::Options::=--force-confold
apt-get install -yq ca-certificates curl gnupg git ufw unattended-upgrades
# Python 3.12 (version d'Ubuntu 24.04) + venv. Pillow, segno, pywebpush, cryptography : roues binaires, aucune librairie système en plus.
apt-get install -yq python3 python3-venv python3-pip
dpkg-reconfigure -f noninteractive unattended-upgrades   # correctifs de sécurité automatiques

echo "== 2. Node.js 22 (dépôt officiel NodeSource, paquets signés)"
if ! node --version 2>/dev/null | grep -q '^v22\.'; then
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
  apt-get update -q && apt-get install -yq nodejs
fi

echo "== 3. cloudflared (dépôt officiel Cloudflare)"
if ! command -v cloudflared >/dev/null; then
  curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg -o /usr/share/keyrings/cloudflare-main.gpg
  echo "deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main" > /etc/apt/sources.list.d/cloudflared.list
  apt-get update -q && apt-get install -yq cloudflared
fi

echo "== 4. Mémoire d'appoint (swap 2 Go) pour la construction des sites"
# Suffisant : deploy.sh construit les deux apps Next l'une après l'autre (~1,3 Go chacune au pic) et les services
# plafonnent leur mémoire (API 0,8 Go, QG 0,7 Go, site 1,2 Go) : 4 Go de RAM + 2 Go de swap couvrent le pic.
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "== 5. Pare-feu : SSH uniquement (le site passe par le tunnel, aucun port web ouvert)"
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw --force enable

echo "== 6. SSH : connexion par clé uniquement"
# 00- : sshd garde la PREMIÈRE valeur lue ; ce fichier doit passer avant ceux de l'hébergeur (50-cloud-init…).
rm -f /etc/ssh/sshd_config.d/90-vitro.conf
cat > /etc/ssh/sshd_config.d/00-vitro.conf <<'CONF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
CONF
sshd -t
systemctl reload ssh
sshd -T | grep -Ei '^(passwordauthentication|permitrootlogin|kbdinteractiveauthentication) '

echo "== 7. Utilisateurs, clé de déploiement GitHub (lecture seule) et droits"
# « vitro » : compte de déploiement et de construction. Un compte système par service (aucune connexion possible) :
# ils ne peuvent pas lire le /proc/<pid>/environ les uns des autres. Idempotent : sert aussi à migrer un ancien serveur.
id "$APP_USER" >/dev/null 2>&1 || useradd --system --create-home --home-dir "$BASE" --shell /bin/bash "$APP_USER"
for svc in site qg api; do
  id "vitro-$svc" >/dev/null 2>&1 || useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin \
    --user-group "vitro-$svc"
done
# Le compte de déploiement doit pouvoir donner à .next son groupe d'exécution (voir deploy.sh).
usermod -aG vitro-site,vitro-qg "$APP_USER"
# /opt/vitro : traversable par le groupe « vitro » (les services y lisent le code), fermé aux autres.
chown "$APP_USER:$APP_USER" "$BASE" && chmod 750 "$BASE"
install -d -m 700 -o "$APP_USER" -g "$APP_USER" "$BASE/.ssh"
cd "$BASE"   # /root est inaccessible au compte vitro
if [ ! -f "$BASE/.ssh/id_ed25519" ]; then
  sudo -u "$APP_USER" ssh-keygen -q -t ed25519 -N "" -C "vitro-deploy" -f "$BASE/.ssh/id_ed25519"
fi
echo "$GITHUB_HOSTKEY" > "$BASE/.ssh/known_hosts"
chown "$APP_USER:$APP_USER" "$BASE/.ssh/known_hosts" && chmod 644 "$BASE/.ssh/known_hosts"

# Le compte vitro peut seulement redémarrer ses trois services et reprendre la propriété des deux dossiers .next
# (utilisé par deploy.sh) : commandes exactes, sans argument libre. Next.js crée certains dossiers de cache en 755
# (umask sans effet), que vitro ne peut pas supprimer. --no-dereference : un lien du cache n'atteint rien d'autre.
TMP_SUDO=$(mktemp)
{
  printf '%s ALL=(root) NOPASSWD: /usr/bin/systemctl restart vitro-site, /usr/bin/systemctl restart vitro-qg, ' "$APP_USER"
  printf '/usr/bin/systemctl restart vitro-api, '
  printf '/usr/bin/chown -R --no-dereference %s %s/app/site-template/.next, ' "$APP_USER" "$BASE"
  printf '/usr/bin/chown -R --no-dereference %s %s/app/dashboard/.next\n' "$APP_USER" "$BASE"
} > "$TMP_SUDO"
visudo -cf "$TMP_SUDO" >/dev/null
install -m 440 "$TMP_SUDO" /etc/sudoers.d/vitro && rm -f "$TMP_SUDO"

echo "== 8. Fichiers de variables (à remplir ; propriétaire vitro, mode 600)"
# Lus par systemd (root) au lancement et par deploy.sh (vitro) : illisibles pour les comptes des services.
if [ ! -f "$BASE/site.env" ]; then
  cat > "$BASE/site.env" <<'ENV'
# Une ligne = CLE=valeur. Espaces autorisés dans la valeur, PAS de guillemets. Lignes vides et # ignorées.
SUPABASE_URL=
SUPABASE_PUBLISHABLE_KEY=
PREVIEW_BASE_DOMAIN=vitrino.test
MARKETING_DOMAIN=vitrino.test
BRAND_NAME=Vitrino
REVALIDATE_SECRET=
# Espace de gestion du commerçant (/gerer) : même secret que VITRO_MERCHANT_API_SECRET de api.env.
VITRO_API_URL=http://127.0.0.1:8000
MERCHANT_API_SECRET=
# Mentions légales des sites : à renseigner avant les premiers vrais clients.
HOSTING_NAME=
HOSTING_ADDRESS=
HOSTING_PHONE=
HOSTING_URL=
BRAND_LEGAL_NAME=
BRAND_SIRET=
BRAND_CONTACT=
BRAND_ADDRESS=
BRAND_PHONE=
FOUNDER_WHATSAPP=
ENV
fi
# Serveur créé par une ancienne version : ajoute les variables manquantes (vides), sans toucher aux autres.
for key in HOSTING_NAME HOSTING_ADDRESS HOSTING_PHONE HOSTING_URL BRAND_LEGAL_NAME BRAND_SIRET BRAND_CONTACT BRAND_ADDRESS BRAND_PHONE FOUNDER_WHATSAPP; do
  grep -q "^$key=" "$BASE/site.env" || echo "$key=" >> "$BASE/site.env"
done
grep -q "^VITRO_API_URL=" "$BASE/site.env" || echo "VITRO_API_URL=http://127.0.0.1:8000" >> "$BASE/site.env"
grep -q "^MERCHANT_API_SECRET=" "$BASE/site.env" || echo "MERCHANT_API_SECRET=" >> "$BASE/site.env"
chown "$APP_USER:$APP_USER" "$BASE/site.env" && chmod 600 "$BASE/site.env"

# Une valeur par ligne, sans espaces ni guillemets (lu par systemd ET par deploy.sh). Les secrets restent vides ici.
if [ ! -f "$BASE/api.env" ]; then
  cat > "$BASE/api.env" <<'ENV'
# Une ligne = CLE=valeur. Espaces autorisés dans la valeur, PAS de guillemets. Lignes vides et # ignorées.
# --- Backend (backend/core/config.py) : toutes préfixées VITRO_ ---
VITRO_ENV=production
VITRO_PREVIEW_BASE_DOMAIN=vitrino.test
VITRO_MARKETING_DOMAIN=
VITRO_BRAND_NAME=Vitrino
VITRO_SITE_TEMPLATE_URL=http://127.0.0.1:3000
VITRO_DASHBOARD_ORIGIN=https://qg.vitrino.test
VITRO_SUPABASE_URL=
VITRO_SUPABASE_SECRET_KEY=
VITRO_GEMINI_API_KEY=
VITRO_GEMINI_MODEL=gemini-3.8-flash
VITRO_APIFY_API_TOKEN=
VITRO_PAGESPEED_API_KEY=
VITRO_STRIPE_SECRET_KEY=
VITRO_STRIPE_WEBHOOK_SECRET=
VITRO_WHATSAPP_ACCESS_TOKEN=
VITRO_WHATSAPP_PHONE_NUMBER_ID=
VITRO_WHATSAPP_VERIFY_TOKEN=
VITRO_WHATSAPP_APP_SECRET=
VITRO_OUTREACH_SENDER_NAME=Alex
VITRO_DASHBOARD_API_SECRET=
VITRO_MERCHANT_API_SECRET=
VITRO_DAILY_BUDGET_USD=1.0
VITRO_REVALIDATE_SECRET=
VITRO_CUSTOM_DOMAIN_CNAME_TARGET=origine.vitrino.test
# Certificats des domaines clients (Cloudflare for SaaS) : jeton limité à la zone, « SSL and Certificates : Edit ».
VITRO_CLOUDFLARE_API_TOKEN=
VITRO_CLOUDFLARE_ZONE_ID=
VITRO_VAPID_PUBLIC_KEY=
VITRO_VAPID_PRIVATE_KEY=
VITRO_VAPID_SUBJECT=
# E-mail du commerçant à chaque demande de devis : clé Resend « Sending access » limitée à mail.<domaine>.
VITRO_RESEND_API_KEY=
VITRO_QUOTE_EMAIL_FROM=Vitrino <devis@mail.vitrino.test>
ENV
fi
grep -q "^VITRO_MERCHANT_API_SECRET=" "$BASE/api.env" || echo "VITRO_MERCHANT_API_SECRET=" >> "$BASE/api.env"
grep -q "^VITRO_RESEND_API_KEY=" "$BASE/api.env" || echo "VITRO_RESEND_API_KEY=" >> "$BASE/api.env"
grep -q "^VITRO_CLOUDFLARE_API_TOKEN=" "$BASE/api.env" || echo "VITRO_CLOUDFLARE_API_TOKEN=" >> "$BASE/api.env"
grep -q "^VITRO_CLOUDFLARE_ZONE_ID=" "$BASE/api.env" || echo "VITRO_CLOUDFLARE_ZONE_ID=" >> "$BASE/api.env"
chown "$APP_USER:$APP_USER" "$BASE/api.env" && chmod 600 "$BASE/api.env"

if [ ! -f "$BASE/qg.env" ]; then
  cat > "$BASE/qg.env" <<'ENV'
# Une ligne = CLE=valeur. Espaces autorisés dans la valeur, PAS de guillemets. Lignes vides et # ignorées.
# --- QG (dashboard/src/lib/env.ts) ---
SUPABASE_URL=
SUPABASE_PUBLISHABLE_KEY=
SUPABASE_SECRET_KEY=
DASHBOARD_ADMIN_EMAILS=
DASHBOARD_URL=https://qg.vitrino.test
SITE_TEMPLATE_URL=http://127.0.0.1:3000
SITE_PREVIEW_URL=https://{slug}.vitrino.test
REVALIDATE_SECRET=
VITRO_API_URL=http://127.0.0.1:8000
VITRO_API_SECRET=
PREVIEW_BASE_DOMAIN=vitrino.test
MARKETING_DOMAIN=
BRAND_NAME=Vitrino
ENV
fi
chown "$APP_USER:$APP_USER" "$BASE/qg.env" && chmod 600 "$BASE/qg.env"

echo "== 9. Services systemd"
DEPLOY_DIR="$BASE/app/deploy"

if ! sudo -u "$APP_USER" git -C "$BASE/app" rev-parse >/dev/null 2>&1; then
  echo
  echo "Ajoutez cette clé dans GitHub > dépôt > Settings > Deploy keys (SANS cocher « Allow write access ») :"
  echo
  cat "$BASE/.ssh/id_ed25519.pub"
  echo
  read -r -p "Appuyez sur Entrée une fois la clé ajoutée… " _ </dev/tty
  sudo -H -u "$APP_USER" git clone --quiet --branch main "$REPO" "$BASE/app"
fi
for unit in vitro-site vitro-qg vitro-api; do
  [ -f "$DEPLOY_DIR/$unit.service" ] || { echo "deploy/$unit.service absent de la branche main : faites git push depuis le Mac d'abord." >&2; exit 1; }
  install -m 644 "$DEPLOY_DIR/$unit.service" "/etc/systemd/system/$unit.service"
done
systemctl daemon-reload
systemctl enable vitro-site vitro-qg vitro-api >/dev/null

echo
echo "✓ Serveur prêt. Étapes suivantes (procédure de déploiement privée) :"
echo "  1. Remplir $BASE/site.env, $BASE/api.env et $BASE/qg.env  (nano …)"
echo "  2. Construire et lancer :  sudo -H -u $APP_USER $BASE/app/deploy/deploy.sh"
echo "  3. Brancher le tunnel Cloudflare"
echo "  (Si des services tournaient déjà : deploy.sh les redémarre avec les nouveaux fichiers .service.)"
[ -f /var/run/reboot-required ] && echo "⚠ Un redémarrage est conseillé (nouveau noyau) : reboot" || true
