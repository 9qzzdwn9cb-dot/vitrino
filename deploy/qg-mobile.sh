#!/usr/bin/env bash
# QG sur l'iPhone, en HTTPS, depuis n'importe où, tant que ce Mac reste allumé (étape 40).
# DÉVELOPPEMENT SEULEMENT : en production le QG et le backend tournent sur le serveur (procédure de déploiement privée). Ne pas lancer les deux
# backends en même temps (notifications en double, missions lancées deux fois).
#
#   ./deploy/qg-mobile.sh
#
# - Démarre le backend (:8000) et le QG (:3001) s'ils ne tournent pas déjà (build de production du QG).
# - Empêche la mise en veille du Mac tant que le script tourne (caffeinate).
# - Ouvre un tunnel Cloudflare « rapide » (gratuit, sans compte) vers le QG SEULEMENT et affiche son adresse.
#   Le backend, la base et les sites ne sont pas exposés.
# - Ctrl+C : ferme le tunnel et rend la veille normale (le QG et le backend continuent de tourner).
#
# Limites du tunnel rapide : adresse différente à chaque lancement (réinstaller l'icône du QG sur l'iPhone),
# réservé aux essais par Cloudflare. Après l'achat du domaine : tunnel nommé (qg.<domaine>) + Cloudflare Access.
# Connexion sur l'iPhone : « coller le lien » (appui long sur le lien de l'e-mail → Copier le lien).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOGS="${TMPDIR:-/tmp}/vitro-qg-mobile"
mkdir -p "$LOGS"

command -v cloudflared >/dev/null || { echo "cloudflared absent : brew install cloudflared"; exit 1; }

listening() { lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }

wait_port() {  # port, nom
  for _ in $(seq 1 60); do listening "$1" && return 0; sleep 1; done
  echo "$2 ne démarre pas (journal : $LOGS)"; exit 1
}

if ! listening 8000; then
  echo "Démarrage du backend…"
  (cd "$ROOT/backend" && nohup .venv/bin/uvicorn main:app --host 127.0.0.1 --port 8000 >"$LOGS/backend.log" 2>&1 &)
  wait_port 8000 "Le backend"
fi

if ! listening 3001; then
  echo "Démarrage du QG…"
  if [ ! -f "$ROOT/dashboard/.next/BUILD_ID" ]; then
    (cd "$ROOT/dashboard" && npm run build >"$LOGS/build.log" 2>&1) || { echo "Build du QG en échec : $LOGS/build.log"; exit 1; }
  fi
  (cd "$ROOT/dashboard" && nohup npm run start -- -p 3001 >"$LOGS/qg.log" 2>&1 &)
  wait_port 3001 "Le QG"
fi

caffeinate -dimsu &
CAFF=$!
TUNNEL_LOG="$LOGS/tunnel.log"
: >"$TUNNEL_LOG"
cloudflared tunnel --no-autoupdate --url http://localhost:3001 >"$TUNNEL_LOG" 2>&1 &
TUNNEL=$!
trap 'kill "$TUNNEL" "$CAFF" 2>/dev/null; echo; echo "Tunnel fermé, veille normale rétablie."' EXIT INT TERM

URL=""
for _ in $(seq 1 30); do
  URL="$(grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' "$TUNNEL_LOG" | head -1 || true)"
  [ -n "$URL" ] && break
  sleep 1
done
[ -n "$URL" ] || { echo "Tunnel indisponible (journal : $TUNNEL_LOG)"; exit 1; }

echo
echo "QG accessible sur l'iPhone : $URL"
echo "Safari → Partager → Sur l'écran d'accueil. Ctrl+C pour fermer le tunnel."
wait "$TUNNEL"
