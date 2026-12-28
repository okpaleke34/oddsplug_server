#!/bin/bash
# ---------------------------------------------------------------------------------------------------------
# Production deploy of the API:
#   1. main API   api.oddsplug.com   UK server (oes-uk, okpaleke34, /opt/oddsplug, .env-api), image from ghcr
#   2. backup API oes1.oddsplug.com  German server (oes-de, okpaleke34, /opt/oddsplug_api, .env), via deploy_to_vps.sh
#
# Checks everything first (changes nothing), shows what will happen and the way back, asks once for "yes".
# Stops at the first failure and says what was done, what was not, and how to go back.
# Never changes, uploads or prints an .env file or a setting value.
# ---------------------------------------------------------------------------------------------------------
set -euo pipefail
cd "$(dirname "$0")"

R="${ODP_TEST_ROOT:-}"            # set only by the stand-in tests; empty on a real deploy
GHCR_USER="okpaleke34"
REPO="ghcr.io/okpaleke34/oddsplug-api-ghcr"   # push_to_ghcr.sh
UK="oes-uk"; UK_USER="okpaleke34"; UK_DIR="$R/opt/oddsplug"; UK_ENV="$UK_DIR/.env-api"
DE="oes-de"; DE_USER="okpaleke34"; DE_DIR="$R/opt/oddsplug_api"; DE_ENV="$DE_DIR/.env"
API_URL="https://api.oddsplug.com"
BACKUP_URL="https://oes1.oddsplug.com"
NEEDED=(PAYSTACK_SECRET_KEY BOT_COOKIE_SECRET AUTH_GOOGLE_ID LEGACY_SUBSCRIBE_FROM)
MIN_FREE_GB=20
MAX_OPEN_FILES=60000
IMAGE_STAMP="$(date +%Y%m%d-%H%M)"
DEPLOY_STAMP="$(date +%Y%m%d_%H%M%S)"
JOB_LINE="Payment re-check job is on"
API_CONTAINERS=1   # the main API runs exactly 1 container (replicas: 1 in the compose file): Socket.IO sessions must not jump between containers
WAIT_SECONDS="${DEPLOY_WAIT_SECONDS:-120}"
RETRY_SECONDS="${DEPLOY_RETRY_SECONDS:-30}"   # between pull + up tries (Watchtower)

GREEN='\033[0;32m'; RED='\033[0;31m'; YELLOW='\033[1;33m'; BOLD='\033[1m'; NC='\033[0m'
say()  { echo -e "$*"; }
info() { echo -e "  $*"; }

STEPS=(
  "Checks (nothing is changed)"
  "Build the API image and push it to ghcr"
  "Main API (oes-uk): pull the new image and recreate its container"
  "Main API: final checks"
  "Backup API (oes-de): deploy with deploy_to_vps.sh"
  "Backup API: final checks"
)
cur=0; finished=0
pushed=0; uk_changed=0; de_rc=0
OLD_DIGEST=""; UK_SVC=""; UK_CTR=""; NEW_DIGEST=""
WORK="$(mktemp -d -t odp-deploy)"
DIGEST_FILE="$WORK/digest"

step() { cur=$1; say ""; say "${BOLD}== STEP $cur: ${STEPS[$cur]}${NC}"; }

way_back() {
  local any=0
  if [ "$pushed" = 1 ] || [ "$uk_changed" = 1 ]; then
    any=1
    say "  Main API ($UK): put the old image back as :latest (Watchtower then keeps it), then recreate it ($API_CONTAINERS container):"
    say "    docker buildx imagetools create -t $REPO:latest $REPO@$OLD_DIGEST"
    say "    ssh $UK 'cd $UK_DIR && docker compose pull $UK_SVC && docker compose up -d --no-deps --force-recreate --scale $UK_SVC=$API_CONTAINERS $UK_SVC'"
    if [ "$uk_changed" = 0 ]; then
      say "    (The container was not recreated, but :latest already points to the new image: put the old image back"
      say "     as :latest before Watchtower runs again, or it switches to the new image with the old settings.)"
    fi
  fi
  if [ "$de_rc" = 20 ]; then
    any=1
    say "  Backup API ($DE):"
    say "    ssh $DE"
    say "    cd $DE_DIR && cp -a $R/opt/oddsplug_backups/backup.$DEPLOY_STAMP/. $DE_DIR/ \\"
    say "      && docker tag oddsplug-api:before-$DEPLOY_STAMP oddsplug-api:latest && docker compose up -d --no-build --no-deps --force-recreate api"
  fi
  [ "$any" = 1 ] || say "  Nothing was changed on any server: no way back is needed."
}

on_exit() {
  local rc=$?
  set +e
  if [ "$finished" != 1 ]; then
    say ""
    say "${RED}${BOLD}STOPPED at step $cur: ${STEPS[$cur]}${NC}"
    say "Done:"
    local i; for ((i = 0; i < cur; i++)); do say "  ✓ ${STEPS[$i]}"; done
    [ "$cur" -gt 0 ] || say "  (nothing)"
    say "Not done:"
    for ((i = cur; i < ${#STEPS[@]}; i++)); do say "  ✗ ${STEPS[$i]}"; done
    say "Way back:"
    way_back
  fi
  resume_watchtower
  close_all
  rm -rf "$WORK"
  [ "$finished" = 1 ] || exit $(( rc == 0 ? 1 : rc ))
}
trap on_exit EXIT
trap 'exit 130' INT TERM
die() { say "${RED}$*${NC}" >&2; exit 1; }

# ---- one shared SSH connection per server: you log in once per server --------------------------------------
declare_sock() { echo "$WORK/ssh-$1"; }
connect() {   # connect <shortcut> <user> <server text> <why>
  local s; s="$(declare_sock "$1")"
  if ssh -o ControlPath="$s" -O check "$1" >/dev/null 2>&1; then return 0; fi
  say "${YELLOW}Login: user $2 on $3 ($1), to $4.${NC}"
  ssh -o ControlMaster=yes -o ControlPath="$s" -o ControlPersist=3600 -fN "$1" || die "Login to $1 failed."
}
rsh()   { local h="$1"; shift; ssh -n -o ControlMaster=no -o ControlPath="$(declare_sock "$h")" "$h" "$@"; }
rbash() { local h="$1"; shift; local q; q="$(printf '%q ' "$@")"; ssh -o ControlMaster=no -o ControlPath="$(declare_sock "$h")" "$h" "bash -s -- $q"; }
close_all() { local h; for h in "$UK" "$DE"; do ssh -o ControlPath="$(declare_sock "$h")" -O exit "$h" >/dev/null 2>&1 || true; done; }

# ---- Watchtower is paused while the image is pushed and the containers are recreated --------------------------
# It checks for a new :latest every minute and recreates containers itself, with the OLD settings: on 28 Dec 2026
# it made an extra API container in the middle of a deploy.
watchtower_script() { cat <<'EOF'
set -uo pipefail
docker() { command docker "$@" </dev/null; }   # docker never reads the rest of this script
if [ "$1" = start ]; then docker start "$2" >/dev/null && echo "  Watchtower runs again ($2)"; exit; fi
rows="$(docker ps --format '{{.Names}}|{{.Image}}')" || { echo "  Could not list the containers"; exit 1; }
name="$(printf '%s\n' "$rows" | grep -i '|.*watchtower' | cut -d'|' -f1 | head -n 1 || true)"
[ -n "$name" ] || exit 0
docker stop "$name" >/dev/null || { echo "  Could not pause Watchtower ($name)"; exit 1; }
echo "WT_NAME=$name"
EOF
}
WT_NAME=""   # set while this script keeps Watchtower paused
pause_watchtower() {
  connect "$UK" "$UK_USER" "the UK server (main API api.oddsplug.com)" "pause Watchtower during the deploy"
  rbash "$UK" stop < <(watchtower_script) > "$WORK/wt" || { cat "$WORK/wt"; die "  Watchtower could not be paused."; }
  WT_NAME="$(sed -n 's/^WT_NAME=//p' "$WORK/wt")"
  if [ -n "$WT_NAME" ]; then info "Watchtower is paused ($WT_NAME)"
  else info "${YELLOW}Watchtower is not running, so it was not paused and will not be started${NC}"; fi
}
# After the deploy, or when it stopped before the new image was pushed. After a stop with the new image pushed it stays
# paused, so the containers do not change on their own while you look at the problem.
resume_watchtower() {
  [ -n "$WT_NAME" ] || return 0
  if [ "$finished" = 1 ] || [ "$pushed" = 0 ]; then
    if rbash "$UK" start "$WT_NAME" < <(watchtower_script); then WT_NAME=""; return 0; fi
    say "${RED}  Watchtower did not start. Start it by hand:${NC}"
  else
    say "${YELLOW}Watchtower stays paused, so nothing changes on its own. When the problem is solved, start it:${NC}"
  fi
  say "  ssh $UK 'docker start $WT_NAME'"
}

# ---- remote check scripts (read only) ------------------------------------------------------------------------
# Prints only "NAME: set / missing / empty", never a value
env_names_check() { cat <<'EOF'
set -uo pipefail
F="$1"; shift
[ -f "$F" ] || { echo "  $F is missing"; exit 1; }
bad=0
for n in "$@"; do
  line="$(grep -E "^[[:space:]]*(export[[:space:]]+)?$n[[:space:]]*=" "$F" | tail -n 1 || true)"
  if [ -z "$line" ]; then echo "  $n: missing"; bad=1; continue; fi
  v="${line#*=}"; v="${v%$'\r'}"
  v="${v#"${v%%[![:space:]]*}"}"; v="${v%"${v##*[![:space:]]}"}"
  v="${v#[\"\']}"; v="${v%[\"\']}"
  if [ -z "$v" ]; then echo "  $n: empty"; bad=1
  elif [ "$n" = PAYSTACK_SECRET_KEY ] && [ "${v#sk_live_}" = "$v" ]; then echo "  $n: set, but not a live key (sk_live_...)"; bad=1
  else echo "  $n: set"; fi
done
exit $bad
EOF
}

# Finds the ONE running container started from the ghcr image by docker compose in the folder. Read only.
uk_find() { cat <<'EOF'
set -euo pipefail
docker() { command docker "$@" </dev/null; }   # docker never reads the rest of this script
D="$1"; REPO="$2"
[ -d "$D" ] || { echo "  $D is missing"; exit 1; }
docker info >/dev/null 2>&1 || { echo "  $(id -un) cannot use Docker"; exit 1; }
rows="$(docker ps --format '{{.Names}}|{{.Image}}|{{.Label "com.docker.compose.service"}}|{{.Label "com.docker.compose.project.working_dir"}}' \
  | awk -F'|' -v r="$REPO" '$2 == r || index($2, r ":") == 1' || true)"
n="$(printf '%s\n' "$rows" | grep -c . || true)"
[ "$n" -ge 1 ] || { echo "  No running container from $REPO"; exit 1; }
# One or more containers, all from the same compose service, folder and image
for f in 2 3 4; do
  if [ "$(printf '%s\n' "$rows" | cut -d'|' -f$f | sort -u | grep -c .)" != 1 ]; then
    echo "  The $n containers from $REPO are not all from the same compose service, folder and image:"; printf '%s\n' "$rows" | sed 's/^/    /'; exit 1
  fi
done
IFS='|' read -r first image svc wd <<< "$(printf '%s\n' "$rows" | head -n 1)"
[ "$wd" = "$D" ] && [ -n "$svc" ] || { echo "  $first was not started by docker compose in $D (service '$svc', folder '$wd')"; exit 1; }
case "$image" in "$REPO"|"$REPO:latest") ;; *) echo "  The $svc containers use $image, not :latest: a new push would not reach them"; exit 1;; esac
grep -q '"ghcr.io"' ~/.docker/config.json 2>/dev/null || { echo "  $(id -un) is not logged in to ghcr.io on this server (docker login ghcr.io -u okpaleke34)"; exit 1; }
digs=""
for name in $(printf '%s\n' "$rows" | cut -d'|' -f1); do
  id="$(docker inspect -f '{{.Image}}' "$name")"
  dig="$(docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$id" | grep "^$REPO@" | head -n 1 | cut -d@ -f2 || true)"
  [ -n "$dig" ] || { echo "  The running image of $name has no ghcr digest: there would be no exact way back"; exit 1; }
  digs="$digs$dig"$'\n'
done
[ "$(printf '%s' "$digs" | sort -u | grep -c .)" = 1 ] || { echo "  The $n $svc containers run different images (an update half done?)"; exit 1; }
echo "SVC=$svc"; echo "COUNT=$n"; echo "CTR=$(printf '%s\n' "$rows" | cut -d'|' -f1 | paste -sd, -)"
echo "OLD_DIGEST=$(printf '%s' "$digs" | head -n 1)"
echo "OLD_CREATED=$(docker inspect -f '{{.Created}}' "$first" | cut -c1-19)"
echo "WATCHTOWER=$(docker ps --format '{{.Image}}' | grep -ci watchtower || true)"
# replicas of the service in the compose file (read only; empty if not set). The file is never edited.
F="$D/docker-compose.yaml"
[ -f "$F" ] || { echo "  $F is missing"; exit 1; }
replicas="$(awk -v svc="$svc" '
  function ind(s) { match(s, /^ */); return RLENGTH }
  /^[[:space:]]*(#|$)/ { next }
  { i = ind($0) }
  /^services:[[:space:]]*$/ { inS = 1; sI = -1; next }
  inS && i == 0 { inS = 0 }
  inS && sI < 0 { sI = i }
  inS && i == sI { cur = ($0 ~ ("^ *" svc ":[[:space:]]*$")); next }
  inS && cur && i > sI && $0 ~ /^ *replicas:[[:space:]]*[0-9]+/ { sub(/^ *replicas:[[:space:]]*/, ""); sub(/[^0-9].*$/, ""); print; exit }
' "$F")"
echo "REPLICAS=$replicas"
EOF
}

de_find() { cat <<'EOF'
set -euo pipefail
docker() { command docker "$@" </dev/null; }   # docker never reads the rest of this script
D="$1"; B="$2"
[ -d "$D" ] && [ -w "$D" ] || { echo "  $D is missing or not writable by $(id -un). Once, as root: chown $(id -un): $D"; exit 1; }
[ -d "$B" ] && [ -w "$B" ] || { echo "  $B is missing or not writable by $(id -un). Once, as root: mkdir -p $B && chown $(id -un): $B"; exit 1; }
command -v unzip >/dev/null || { echo "  unzip is missing on this server. Once, as root: apt-get install -y unzip"; exit 1; }
docker info >/dev/null 2>&1 || { echo "  $(id -un) cannot use Docker"; exit 1; }
docker inspect -f '{{.Image}}' oddsplug_api >/dev/null 2>&1 || { echo "  The container oddsplug_api is not there"; exit 1; }
echo "DE_IMAGE=$(docker inspect -f '{{.Image}}' oddsplug_api | cut -c1-19)"
echo "DE_CREATED=$(docker inspect -f '{{.Created}}' oddsplug_api | cut -c1-19)"
EOF
}

# KEY=VALUE lines from a remote check, only known keys, never eval
read_kv() {
  local line k v
  while IFS= read -r line; do
    case "$line" in
      SVC=*|CTR=*|COUNT=*|REPLICAS=*|OLD_DIGEST=*|OLD_CREATED=*|WATCHTOWER=*|DE_IMAGE=*|DE_CREATED=*)
        k="${line%%=*}"; v="${line#*=}"
        case "$k" in SVC) k=UK_SVC;; CTR) k=UK_CTR;; esac
        printf -v "$k" '%s' "$v";;
      *) echo "$line";;
    esac
  done < "$1"
}

http_get() {  # http_get <url> <body file> -> prints the status code
  curl -sS -o "$2" -w '%{http_code}' --max-time 20 -H 'Cache-Control: no-cache' "$1" 2>/dev/null || echo 000
}
wait_sports() {  # wait_sports <base url>
  local t0=$SECONDS code
  while :; do
    code="$(http_get "$1/v1/users/sports?deploycheck=$DEPLOY_STAMP" "$WORK/body")"
    if [ "$code" = 200 ] && grep -q '"status":true' "$WORK/body"; then info "$1/v1/users/sports answers (200)"; return 0; fi
    [ $((SECONDS - t0)) -lt "$WAIT_SECONDS" ] || { say "${RED}  $1/v1/users/sports does not answer (last status $code)${NC}"; return 1; }
    sleep 5
  done
}

# =============================================================================================================
step 0
say "This Mac:"
[ "$(git rev-parse --abbrev-ref HEAD)" = main ] || die "  Not on main (on $(git rev-parse --abbrev-ref HEAD))."
dirty="$(git status --porcelain | grep -vE '\.zip"?$' || true)"
[ -z "$dirty" ] || { say "${RED}  Not everything is committed:${NC}"; echo "$dirty" | sed 's/^/    /'; exit 1; }
info "on main, everything committed: $(git log -1 --format='%h %s')"
node_v="$(node -v 2>/dev/null || true)"
case "$node_v" in v24.*) info "Node $node_v";; *) die "  Node 24 is needed, this is ${node_v:-no node}. Run: nvm use 24.24.0";; esac
free_kb="$(df -Pk . | awk 'NR==2 {print $4}')"
[ "$free_kb" -ge $((MIN_FREE_GB * 1024 * 1024)) ] || die "  Only $((free_kb / 1024 / 1024)) GB free disk; at least $MIN_FREE_GB GB is needed."
info "$((free_kb / 1024 / 1024)) GB free disk"
docker info >/dev/null 2>&1 || die "  Docker is not running. Start Docker Desktop."
info "Docker is running"
open_files="$(sysctl -n kern.num_files)"
[ "$open_files" -lt "$MAX_OPEN_FILES" ] || die "  $open_files files are open (kern.num_files); fewer than $MAX_OPEN_FILES are needed. Close apps or restart the Mac."
info "$open_files open files"
if [ -z "${GHCR_TOKEN:-}" ]; then
  read -rs -p "  GHCR_TOKEN is not set. Paste it (hidden): " GHCR_TOKEN; echo
  [ -n "$GHCR_TOKEN" ] || die "  No GHCR token given."
fi
export GHCR_TOKEN
ghcr_code="$(printf 'user = "%s:%s"\n' "$GHCR_USER" "$GHCR_TOKEN" | curl -sS -K - -o /dev/null -w '%{http_code}' --max-time 20 \
  "https://ghcr.io/token?service=ghcr.io&scope=repository:okpaleke34/oddsplug-api-ghcr:pull,push" 2>/dev/null || echo 000)"
[ "$ghcr_code" = 200 ] || die "  ghcr.io does not accept the GHCR token (status $ghcr_code)."
info "GHCR token accepted by ghcr.io"

say "Main API server:"
connect "$UK" "$UK_USER" "the UK server (main API api.oddsplug.com)" "check its settings and the running API, then deploy it"
rbash "$UK" "$UK_ENV" "${NEEDED[@]}" < <(env_names_check) || die "  Settings in $UK_ENV are not complete (above)."
rbash "$UK" "$UK_DIR" "$REPO" < <(uk_find) > "$WORK/uk" || { cat "$WORK/uk"; die "  The main API on $UK cannot be deployed safely (above)."; }
read_kv "$WORK/uk"
[ -n "$UK_SVC" ] && [ -n "$UK_CTR" ] && [ -n "$OLD_DIGEST" ] && [ "${COUNT:-0}" -ge 1 ] || die "  Could not read the running service, container and image on $UK."
[ "${REPLICAS:-}" = "$API_CONTAINERS" ] || die "  In $UK_DIR/docker-compose.yaml the $UK_SVC service has replicas: ${REPLICAS:-(not set)}. Set it to replicas: $API_CONTAINERS by hand first (this script never edits that file)."
info "compose file: $UK_SVC replicas: $REPLICAS"
info "running: service $UK_SVC, $COUNT container(s) ($UK_CTR), $REPO@${OLD_DIGEST:0:19}…, created $OLD_CREATED"

say "Backup API server:"
connect "$DE" "$DE_USER" "the German server (backup API oes1.oddsplug.com)" "check its settings and the running API, then deploy it"
rbash "$DE" "$DE_ENV" "${NEEDED[@]}" < <(env_names_check) || die "  Settings in $DE_ENV are not complete (above)."
rbash "$DE" "$DE_DIR" "$R/opt/oddsplug_backups" < <(de_find) > "$WORK/de" || { cat "$WORK/de"; die "  The backup API on $DE cannot be deployed (above)."; }
read_kv "$WORK/de"
info "running: container oddsplug_api, image ${DE_IMAGE}…, created $DE_CREATED; $DE_DIR and $R/opt/oddsplug_backups writable, unzip there"

say ""
say "${BOLD}WHAT WILL BE DEPLOYED${NC}"
info "Commit:  $(git log -1 --format='%h %s (%cd)' --date=short)"
info "Image:   $REPO:$IMAGE_STAMP (and :latest), built now for amd64 + arm64"
info "1. Main API   api.oddsplug.com  : $UK $UK_DIR, pull + recreate ONLY service $UK_SVC, containers $COUNT -> $API_CONTAINERS (new settings from .env-api)"
info "2. Backup API oes1.oddsplug.com : $DE $DE_DIR, build there + recreate service api (folder backup.$DEPLOY_STAMP)"
say "${BOLD}WHAT RUNS NOW${NC}"
info "Main API:   $COUNT container(s) $UK_CTR, $REPO@$OLD_DIGEST (created $OLD_CREATED)"
info "Backup API: oddsplug_api, image ${DE_IMAGE}… (created $DE_CREATED)"
info "Watchtower on $UK: $([ "${WATCHTOWER:-0}" -gt 0 ] && echo 'running, paused during the deploy' || echo 'not running')"
say "${BOLD}WAY BACK${NC}"
pushed=1; uk_changed=1; de_rc=20; way_back; pushed=0; uk_changed=0; de_rc=0
say ""
read -r -p "Type yes to deploy: " answer
[ "$answer" = yes ] || die "Not confirmed. Nothing was changed."

# =============================================================================================================
step 1
pause_watchtower
pushed=1   # from here :latest may point to the new image
IMAGE_STAMP="$IMAGE_STAMP" DIGEST_FILE="$DIGEST_FILE" ./push_to_ghcr.sh
NEW_DIGEST="$(cat "$DIGEST_FILE")"
info "pushed $REPO:$IMAGE_STAMP = $NEW_DIGEST"

step 2
connect "$UK" "$UK_USER" "the UK server (main API api.oddsplug.com)" "pull the new image and recreate the main API container"
uk_changed=1
rbash "$UK" "$UK_DIR" "$UK_SVC" "$API_CONTAINERS" "$RETRY_SECONDS" <<'EOF'
set -euo pipefail
docker() { command docker "$@" </dev/null; }   # docker never reads the rest of this script
cd "$1"
for try in 1 2 3; do
  if docker compose pull "$2" && docker compose up -d --no-deps --force-recreate --scale "$2=$3" "$2"; then exit 0; fi
  # Watchtower (left alone) may be replacing the same containers right now: "name already in use", "no such container"
  if [ "$try" -lt 3 ]; then echo "  pull + up failed (try $try of 3); again in $4 s"; sleep "$4"; fi
done
echo "  pull + up failed 3 times."; exit 1
EOF

step 3
connect "$UK" "$UK_USER" "the UK server (main API api.oddsplug.com)" "check the new main API"
rbash "$UK" "$UK_DIR" "$UK_SVC" "$REPO" "$NEW_DIGEST" "$JOB_LINE" "$WAIT_SECONDS" "$API_CONTAINERS" <<'EOF'
set -euo pipefail
docker() { command docker "$@" </dev/null; }   # docker never reads the rest of this script
cd "$1"; SVC="$2"; REPO="$3"; NEW="$4"; JOB="$5"; WAIT="$6"; WANT="$7"
# Wait until it is right (Watchtower or a slow start may still be changing the containers)
t0=$SECONDS
while :; do
  why=""
  ids="$(docker compose ps -q "$SVC" 2>/dev/null || true)"
  n="$(printf '%s\n' "$ids" | grep -c . || true)"
  if [ "$n" != "$WANT" ]; then why="$n $SVC containers run, $WANT expected."
  else
    for cid in $ids; do
      if [ "$(docker inspect -f '{{.State.Running}}' "$cid" 2>/dev/null || true)" != true ]; then why="The $SVC container $cid is not running."; break; fi
      img="$(docker inspect -f '{{.Image}}' "$cid" 2>/dev/null || true)"
      if ! docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$img" 2>/dev/null | grep -qx "$REPO@$NEW"; then
        why="The $SVC container $cid does not run the new image $REPO@$NEW."; break
      fi
      # only a number of 1 or more passes (docker exec fails while a container restarts: empty, not 0)
      jobs="$(docker exec "$cid" sh -c 'grep -F "$1" logs/combined.log 2>/dev/null | grep -cF "\"container\":\"$HOSTNAME\""' sh "$JOB" 2>/dev/null || true)"
      if ! [ "${jobs:-0}" -ge 1 ] 2>/dev/null; then why="The main API log of $cid does not say \"$JOB\"."; break; fi
    done
  fi
  [ -n "$why" ] || break
  [ $((SECONDS - t0)) -lt "$WAIT" ] || { echo "  $why"; exit 1; }
  sleep 3
done
echo "  $n $SVC container(s) run the new image ($REPO@${NEW:0:19}…)"
echo "  the main API log says: $JOB"
EOF
wait_sports "$API_URL"

step 4
connect "$DE" "$DE_USER" "the German server (backup API oes1.oddsplug.com)" "deploy the backup API"
set +e
DEPLOY_SSH_SOCK="$(declare_sock "$DE")" DEPLOY_STAMP="$DEPLOY_STAMP" ./deploy_to_vps.sh
de_rc=$?
set -e
[ "$de_rc" = 0 ] || exit 1

step 5
wait_sports "$BACKUP_URL"
rsh "$DE" "docker inspect -f '{{.State.Running}} {{.Created}}' oddsplug_api" | grep -q '^true ' || die "  oddsplug_api is not running."
info "the backup API runs the image built in this deploy (checked by deploy_to_vps.sh)"

finished=1
say ""
say "${GREEN}${BOLD}DEPLOYED: main API ($UK_SVC on $UK) and backup API (oes1) run $(git log -1 --format=%h).${NC}"
say "Way back, if needed later:"
pushed=1; uk_changed=1; de_rc=20; way_back
