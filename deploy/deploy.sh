#!/usr/bin/env bash
# Mise à jour du serveur Vitro : récupère main, construit, relance, contrôle, et revient en arrière en cas d'échec.
#
# Usage (sur le serveur) :
#   sudo -H -u vitro /opt/vitro/app/deploy/deploy.sh [--force] [site|qg|api|all]
#
#   all (défaut)  API + site-template + QG
#   site | qg | api   une seule partie
#   --force       redémarre l'API même si des missions sont en cours (elles seront marquées en échec)
#
# Le déploiement tourne DÉTACHÉ : si la connexion SSH tombe, il continue. Journal : /opt/vitro/deploy.log
# (le suivre : tail -f /opt/vitro/deploy.log). Un verrou (flock) refuse deux déploiements simultanés.
# Codes de sortie : 0 réussi · 1 échec (retour arrière tenté) · 2 usage · 3 missions en cours ou état illisible · 4 verrou.
#
# Ordre : contrôle des missions -> code -> installation/construction (séquentielle : peu de RAM)
#         -> redémarrage API, QG, site -> contrôles de santé.
# Risque résiduel accepté : « .next » est réécrit pendant que l'ancien service tourne encore (coupure courte, ~1-2 min,
# parfois quelques erreurs 500 pendant la construction) ; pas de dossier de construction séparé.
set -euo pipefail

BASE=/opt/vitro
APP=$BASE/app
LOG=$BASE/deploy.log
LOCK=$BASE/deploy.lock
STATUS=$BASE/deploy.status

# ---------------------------------------------------------------------------------------------------------------
# Fonctions communes (parent et enfant)
# ---------------------------------------------------------------------------------------------------------------
FORCE=0
PART=all
for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    site|qg|api|all) PART="$arg" ;;
    *) echo "Usage : deploy.sh [--force] [site|qg|api|all]" >&2; exit 2 ;;
  esac
done

wants() { [ "$PART" = all ] || [ "$PART" = "$1" ]; }

# Valeur d'une variable d'un fichier d'environnement, sans l'exécuter.
envval() { { grep -m1 "^$2=" "$1" 2>/dev/null || true; } | cut -d= -f2- | tr -d '\r'; }

# Lignes CLE=valeur d'un fichier d'environnement, façon systemd : vides et # ignorées, \r retiré, aucune évaluation.
read_env() {
  local line
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    case "$line" in
      ''|'#'*) continue ;;
      [A-Za-z_]*=*) printf '%s\n' "$line" ;;
    esac
  done < "$1"
}

# ---------------------------------------------------------------------------------------------------------------
# PARENT : contrôle des missions, puis lancement détaché de l'enfant et suivi du journal
# ---------------------------------------------------------------------------------------------------------------
check_missions() {  # code 3 (fail-closed) si une mission tourne ou si l'état est illisible
  # API éteinte (premier déploiement, ou arrêtée) : rien à interrompre, on continue.
  curl -fsS -m 3 http://127.0.0.1:8000/health >/dev/null 2>&1 || return 0
  local secret jobs_json active
  secret="$(envval "$BASE/api.env" VITRO_DASHBOARD_API_SECRET)"
  if [ -z "$secret" ]; then
    echo "✗ L'API tourne mais VITRO_DASHBOARD_API_SECRET est vide dans api.env : impossible de lister les missions." >&2
    return 3
  fi
  # Le secret passe par un tube (-K -) : jamais visible dans la liste des processus.
  if ! jobs_json="$(printf 'header = "Authorization: Bearer %s"\n' "$secret" \
        | curl -fsS -m 8 -K - "http://127.0.0.1:8000/jobs?limit=50" 2>/dev/null)"; then
    echo "✗ L'API répond à /health mais pas à /jobs (401, délai dépassé…) : les missions en cours sont inconnues." >&2
    return 3
  fi
  if ! active="$(printf '%s' "$jobs_json" | python3 -c '
import json, sys
jobs = json.load(sys.stdin)["jobs"]
assert isinstance(jobs, list)
print(sum(1 for j in jobs if j.get("status") in ("QUEUED", "RUNNING")))' 2>/dev/null)"; then
    echo "✗ Réponse de l'API illisible : les missions en cours sont inconnues." >&2
    return 3
  fi
  if [ "$active" -gt 0 ]; then
    echo "✗ $active mission(s) en cours : redémarrer l'API les marquerait en échec." >&2
    return 3
  fi
  return 0
}

if [ -z "${VITRO_DEPLOY_CHILD:-}" ]; then
  if wants api && [ "$FORCE" -eq 0 ]; then
    rc=0
    check_missions || rc=$?
    if [ "$rc" -ne 0 ]; then
      echo "  Rien n'a été modifié. Attendez la fin des missions (QG > Missions) ou relancez avec --force." >&2
      exit 3
    fi
  fi
  # Refus rapide si un autre déploiement tourne (l'enfant reprend le verrou lui-même : source de vérité).
  exec 8>"$LOCK"
  if ! flock -n 8; then
    echo "✗ Un déploiement est déjà en cours (voir : tail -f $LOG)." >&2
    exit 4
  fi
  exec 8>&-
  # Copie du script : « git reset » remplace deploy.sh pendant l'exécution et bash lit un script au fur et à mesure.
  copy="$(mktemp "$BASE/.deploy-run.XXXXXX")"
  cp -- "$0" "$copy"
  rm -f "$STATUS"
  : >> "$LOG"
  size_before="$(wc -c < "$LOG")"
  # setsid + nohup : l'enfant survit à la fermeture du terminal ou à une coupure SSH.
  VITRO_DEPLOY_CHILD=1 VITRO_DEPLOY_COPY="$copy" setsid nohup bash "$copy" "$@" >>"$LOG" 2>&1 </dev/null &
  child=$!
  echo "→ Déploiement lancé en arrière-plan (pid $child). Si la connexion tombe, il continue."
  echo "  Journal : tail -f $LOG"
  tail -c +"$((size_before + 1))" -F "$LOG" 2>/dev/null &
  tailer=$!
  while kill -0 "$child" 2>/dev/null; do sleep 1; done
  sleep 1
  kill "$tailer" 2>/dev/null || true
  code="$(cat "$STATUS" 2>/dev/null || echo 1)"
  exit "$code"
fi

# ---------------------------------------------------------------------------------------------------------------
# ENFANT : verrou, code, construction, redémarrage, santé, retour arrière
# ---------------------------------------------------------------------------------------------------------------
trap 'rm -f -- "${VITRO_DEPLOY_COPY:-}"' EXIT
trap '' HUP
exec 9>"$LOCK"
if ! flock -n 9; then
  echo "✗ Un déploiement est déjà en cours." ; echo 4 > "$STATUS"; exit 4
fi
finish() { echo "$1" > "$STATUS"; exit "$1"; }

export HOME=$BASE   # caches npm et pip dans le dossier du compte vitro
export PIP_DISABLE_PIP_VERSION_CHECK=1
export NEXT_TELEMETRY_DISABLED=1
echo
echo "===== Déploiement ($PART) — $(date '+%Y-%m-%d %H:%M:%S %Z') ====="

TOUCHED=()   # parties dont la construction a commencé : seules à reconstruire/redémarrer en cas de retour arrière

touched() { local t; for t in "${TOUCHED[@]:-}"; do [ "$t" = "$1" ] && return 0; done; return 1; }

# Donne à .next le groupe du service (lecture/écriture : cache et pages régénérées), rien d'autre.
grant_runtime() {  # dossier de l'app, groupe
  chgrp -R "$2" "$1/.next" || return 1
  chmod -R g+rwX "$1/.next" || return 1
  find "$1/.next" -type d -exec chmod g+s {} + || return 1
}

build_api() {
  TOUCHED+=(api)
  echo "→ API : environnement Python et dépendances"
  [ -x "$APP/backend/.venv/bin/python" ] || python3 -m venv "$APP/backend/.venv" || return 1
  "$APP/backend/.venv/bin/pip" install --quiet -r "$APP/backend/requirements.txt" || return 1
}

# Reprend la propriété de .next avant de le reconstruire : le service y crée à l'exécution des dossiers en 755
# (route-cache…) que vitro ne pourrait pas supprimer. Seule commande sudo autorisée pour ces deux chemins exacts.
reclaim_next() {  # dossier de l'app
  [ -d "$1/.next" ] || return 0
  if ! sudo -n /usr/bin/chown -R --no-dereference vitro "$1/.next"; then
    echo "  ✗ Impossible de reprendre $1/.next : règle sudo absente ? Relancer setup-vps.sh en root (procédure de déploiement privée)." >&2
    return 1
  fi
}

# Construction d'une app Next : variables du fichier d'environnement passées à `env` (aucune évaluation du fichier).
build_next() {  # nom, dossier, fichier env, groupe
  local -a vars=()
  TOUCHED+=("$1")
  echo "→ $1 : dépendances puis construction (variables de $3)"
  mapfile -t vars < <(read_env "$3")
  npm ci --prefix "$2" --no-audit --no-fund || return 1
  reclaim_next "$2" || return 1
  env "${vars[@]}" NODE_OPTIONS=--max-old-space-size=1280 npm run build --prefix "$2" || return 1
  grant_runtime "$2" "$4" || return 1
}

build_selected() {
  if wants api; then build_api || return 1; fi
  if wants site; then build_next site "$APP/site-template" "$BASE/site.env" vitro-site || return 1; fi
  if wants qg; then build_next qg "$APP/dashboard" "$BASE/qg.env" vitro-qg || return 1; fi
}

wait_for() {  # nom, url, motif attendu, service
  for _ in $(seq 1 40); do
    if curl -fsS -m 3 "$2" 2>/dev/null | grep -q "$3"; then echo "  ✓ $1"; return 0; fi
    sleep 1
  done
  echo "  ✗ $1 ne répond pas : journalctl -u $4 -n 50 --no-pager  (en root)" >&2
  return 1
}

restart_parts() {  # parties (api qg site)
  local ok=0 p
  echo "→ Redémarrage"
  for p in api qg site; do
    touched "$p" || continue
    sudo /usr/bin/systemctl restart "vitro-$p" || ok=1
  done
  # Au plus 40 s d'attente par service ; le résultat est global.
  touched api && { wait_for "API  (127.0.0.1:8000/health)" http://127.0.0.1:8000/health '"status":"ok"' vitro-api || ok=1; }
  touched qg && { wait_for "QG   (127.0.0.1:3001/api/sante)" http://127.0.0.1:3001/api/sante '"ok":true' vitro-qg || ok=1; }
  touched site && { wait_for "Site (127.0.0.1:3000/api/sante)" http://127.0.0.1:3000/api/sante '"ok":true' vitro-site || ok=1; }
  return "$ok"
}

cd "$APP"
PREV="$(git rev-parse HEAD)"
echo "→ Récupération du code (branche main). Commit actuel : ${PREV:0:7}"
if git fetch --quiet origin main && git reset --quiet --hard origin/main; then
  NEW="$(git rev-parse HEAD)"
  echo "  Nouveau commit : ${NEW:0:7}"
  if build_selected && restart_parts; then
    echo "✓ Déploiement réussi ($PART) : ${NEW:0:7}"
    finish 0
  fi
else
  NEW="?"
  echo "✗ Récupération du code impossible (réseau, clé de déploiement ?)." >&2
fi

# ---------------------------------------------------------------------------------------------------------------
# Retour arrière : seulement les parties dont le déploiement avait commencé
# ---------------------------------------------------------------------------------------------------------------
echo >&2
echo "✗ Échec du déploiement de ${NEW:0:7}. Retour au commit précédent ${PREV:0:7}…" >&2
git -C "$APP" reset --quiet --hard "$PREV" || true
ROLLBACK_PARTS=("${TOUCHED[@]:-}")
TOUCHED=()
rb_ok=0
for p in "${ROLLBACK_PARTS[@]:-}"; do
  case "$p" in
    api) build_api || rb_ok=1 ;;
    site) build_next site "$APP/site-template" "$BASE/site.env" vitro-site || rb_ok=1 ;;
    qg) build_next qg "$APP/dashboard" "$BASE/qg.env" vitro-qg || rb_ok=1 ;;
  esac
done
# Même si une reconstruction a échoué : on tente de redémarrer les services concernés.
restart_parts || rb_ok=1
if [ "$rb_ok" -eq 0 ]; then
  echo "↩ Retour arrière réussi : le serveur tourne de nouveau sur ${PREV:0:7}." >&2
  echo "  Cherchez la cause dans ce journal ($LOG)." >&2
  finish 1
fi
echo "✗✗ Le retour arrière a aussi échoué : le serveur est peut-être arrêté ou à moitié à jour." >&2
echo "   Voir les journaux :" >&2
echo "     journalctl -u vitro-api -n 100 --no-pager   (en root)" >&2
echo "     journalctl -u vitro-qg -n 100 --no-pager" >&2
echo "     journalctl -u vitro-site -n 100 --no-pager" >&2
echo "   Puis la procédure de déploiement privée. Journal du déploiement : $LOG" >&2
finish 1
