#!/bin/bash

# ---------------------------------------------------------------------------------------------------------
# Backup API (oes1.oddsplug.com) on the German server (SSH shortcut oes-de, user okpaleke34, /opt/oddsplug_api)
#
# Uploads the code, builds the new image ON THE SERVER first (the running API is not touched while it builds),
# then backs up the folder, keeps the old image as oddsplug-api:before-<stamp> and recreates the api container.
# .env files are NEVER packed, uploaded, copied or overwritten: the server keeps its own /opt/oddsplug_api/.env.
#
# On its own:                 ./deploy_to_vps.sh
# From deploy_server_to_prod.sh: it passes DEPLOY_SSH_SOCK (the shared SSH connection) and DEPLOY_STAMP.
# Exit codes: 0 done, 10 stopped before anything changed on the server, 20 stopped after the server changed.
# ---------------------------------------------------------------------------------------------------------
set -euo pipefail
cd "$(dirname "$0")"

VPS_TARGET="oes-de"                # ~/.ssh/config shortcut
VPS_USER="okpaleke34"
R="${ODP_TEST_ROOT:-}"             # set only by the stand-in tests; empty on a real deploy
VPS_PATH="$R/opt/oddsplug_api"
BACKUP_ROOT="$R/opt/oddsplug_backups"   # must be writable by VPS_USER (checked on the server below)
SERVICE="api"                      # docker-compose.yml in this project
IMAGE="oddsplug-api"
CONTAINER="oddsplug_api"
STAMP="${DEPLOY_STAMP:-$(date +%Y%m%d_%H%M%S)}"
ZIP_NAME="oddsplug_vps_deploy.zip"
REMOTE_ZIP="$R/tmp/oddsplug_vps_deploy.$STAMP.zip"
ENV_FILES_RE='(^|/)\.env($|\.)'    # .env, .env.production, src/.env.local ...

GREEN='\033[0;32m'; RED='\033[0;31m'; YELLOW='\033[1;33m'; NC='\033[0m'

changed=0
SOCK="${DEPLOY_SSH_SOCK:-}"
SOCK_DIR=""
cleanup() {
  rm -f "$ZIP_NAME"
  if [ -n "$SOCK_DIR" ]; then ssh -o ControlPath="$SOCK" -O exit "$VPS_TARGET" >/dev/null 2>&1 || true; rm -rf "$SOCK_DIR"; fi
}
trap cleanup EXIT
way_back() {
  echo "Way back for the backup API (oes-de):"
  echo "  ssh $VPS_TARGET"
  echo "  cd $VPS_PATH && cp -a $BACKUP_ROOT/backup.$STAMP/. $VPS_PATH/ \\"
  echo "    && docker tag $IMAGE:before-$STAMP $IMAGE:latest && docker compose up -d --no-build --no-deps --force-recreate $SERVICE"
}
fail() {
  echo -e "${RED}$1${NC}" >&2
  if [ "$changed" = 1 ]; then way_back >&2; exit 20; fi
  echo "Nothing was changed on the backup API server." >&2; exit 10
}

# One shared SSH connection: log in once, every step below reuses it
connect() {
  if [ -z "$SOCK" ]; then SOCK_DIR="$(mktemp -d -t odp-ssh)"; SOCK="$SOCK_DIR/de"; fi
  if ssh -o ControlPath="$SOCK" -O check "$VPS_TARGET" >/dev/null 2>&1; then return 0; fi
  echo -e "${YELLOW}Login: user $VPS_USER on the German server ($VPS_TARGET, backup API oes1.oddsplug.com), to deploy the backup API.${NC}"
  ssh -o ControlMaster=yes -o ControlPath="$SOCK" -o ControlPersist=1800 -fN "$VPS_TARGET"
}
rsh() { connect && ssh -o ControlMaster=no -o ControlPath="$SOCK" "$VPS_TARGET" "$@"; }
# rbash <args...> < script: runs a bash script on the server with these arguments ($1, $2 ...)
rbash() { local q; q="$(printf '%q ' "$@")"; rsh "bash -s -- $q"; }

echo ""
echo "============================================================"
echo "   Backup API deploy: $VPS_USER@$VPS_TARGET:$VPS_PATH (stamp $STAMP)"
echo "============================================================"

echo ""
echo "STEP 1: Creating the ZIP (no .env, no node_modules, no build)"
rm -f "$ZIP_NAME"
zip -qr "$ZIP_NAME" . \
  -x "*.git*" "node_modules/*" "*.log" "logs/*" "build/*" "dist/*" "coverage/*" "tmp/*" \
     ".env" ".env.*" "*/.env" "*/.env.*" ".DS_Store" "*.zip" || fail "Could not create the ZIP."
if unzip -Z1 "$ZIP_NAME" | grep -Eq "$ENV_FILES_RE"; then fail "The ZIP contains an .env file. Nothing was uploaded."; fi
echo "ZIP created: $ZIP_NAME ($(du -h "$ZIP_NAME" | cut -f1))"

echo ""
echo "STEP 2: Checking the server (read only)"
connect || fail "Login to $VPS_TARGET failed."
rbash "$VPS_PATH" "$BACKUP_ROOT" "$CONTAINER" <<'EOF' || fail "The server check failed (see above)."
set -euo pipefail
docker() { command docker "$@" </dev/null; }   # docker never reads the rest of this script
P="$1"; B="$2"; C="$3"
[ -d "$P" ] && [ -w "$P" ] || { echo "$P is missing or not writable. Once, as root: mkdir -p $P && chown $(id -un): $P"; exit 1; }
mkdir -p "$B" 2>/dev/null || true
[ -w "$B" ] || { echo "$B is not writable. Once, as root: mkdir -p $B && chown $(id -un): $B"; exit 1; }
# docker-compose.yml mounts .env: without the file Docker would create a FOLDER called .env
[ -f "$P/.env" ] || { echo "$P/.env is missing (this script never uploads it)."; exit 1; }
docker info >/dev/null 2>&1 || { echo "$(id -un) cannot use Docker. Once, as root: usermod -aG docker $(id -un)"; exit 1; }
docker inspect -f '{{.Image}}' "$C" >/dev/null 2>&1 || { echo "The container $C is not there: the first deploy must be done by hand."; exit 1; }
echo "Server OK. Running now: $C $(docker inspect -f '{{.Image}}' "$C" | cut -c1-19)"
EOF

echo ""
echo "STEP 3: Uploading the ZIP"
connect || fail "The connection to $VPS_TARGET was lost."
scp -q -o ControlMaster=no -o ControlPath="$SOCK" "$ZIP_NAME" "$VPS_TARGET:$REMOTE_ZIP" || fail "Upload failed."
echo -e "${GREEN}Upload complete.${NC}"

echo ""
echo "STEP 4: Building the new image on the server (the running API is not touched)"
rbash "$REMOTE_ZIP" "$BACKUP_ROOT/incoming.$STAMP" "$IMAGE:new-$STAMP" <<'EOF' || fail "The build on the server failed (see above)."
set -euo pipefail
docker() { command docker "$@" </dev/null; }   # docker never reads the rest of this script
Z="$1"; IN="$2"; NEW="$3"
rm -rf "$IN"; mkdir -p "$IN"
# never an .env file: the ZIP is checked before anything is unpacked
if unzip -Z1 "$Z" | grep -Eq '(^|/)\.env($|\.)'; then echo "The uploaded ZIP holds an .env file."; exit 1; fi
unzip -q -o "$Z" -d "$IN"
if find "$IN" -name '.env' -o -name '.env.*' | grep -q .; then echo "The uploaded ZIP holds an .env file."; exit 1; fi
docker build -t "$NEW" "$IN"
EOF
echo -e "${GREEN}New image built: $IMAGE:new-$STAMP${NC}"

echo ""
echo "STEP 5: Switching the backup API to the new version"
changed=1
rbash "$VPS_PATH" "$BACKUP_ROOT" "$STAMP" "$REMOTE_ZIP" "$IMAGE" "$SERVICE" "$CONTAINER" <<'EOF' || fail "Switching the backup API failed (see above)."
set -euo pipefail
docker() { command docker "$@" </dev/null; }   # docker never reads the rest of this script
P="$1"; B="$2"; S="$3"; Z="$4"; I="$5"; SVC="$6"; C="$7"
echo "Backing up $P to $B/backup.$S (without .env, logs and ZIPs)..."
mkdir -p -m 700 "$B/backup.$S"
cd "$P"
shopt -s extglob dotglob nullglob
items=( !(.env|.env.*|logs|*.zip) )
shopt -u extglob dotglob nullglob
if [ ${#items[@]} -gt 0 ]; then cp -a "${items[@]}" "$B/backup.$S/"; fi
OLD="$(docker inspect -f '{{.Image}}' "$C")"
docker tag "$OLD" "$I:before-$S"
echo "Old image kept as $I:before-$S"
if unzip -Z1 "$Z" | grep -Eq '(^|/)\.env($|\.)'; then echo "The uploaded ZIP holds an .env file."; exit 1; fi
unzip -q -o "$Z"
docker tag "$I:new-$S" "$I:latest"
docker compose up -d --no-build --no-deps --force-recreate "$SVC"
EOF

echo ""
echo "STEP 6: Checking the container runs the new image"
rbash "$IMAGE" "$STAMP" "$CONTAINER" <<'EOF' || fail "The backup API container is not running the new image (see above)."
set -euo pipefail
docker() { command docker "$@" </dev/null; }   # docker never reads the rest of this script
I="$1"; S="$2"; C="$3"
sleep 3
[ "$(docker inspect -f '{{.State.Running}}' "$C")" = true ] || { echo "$C is not running."; exit 1; }
[ "$(docker inspect -f '{{.Image}}' "$C")" = "$(docker image inspect -f '{{.Id}}' "$I:new-$S")" ] || { echo "$C does not run $I:new-$S."; exit 1; }
echo "The backup API runs the new image."
EOF

echo ""
echo "STEP 7: Cleaning up (keeps the last 5 own folder backups and 3 old images)"
# A clean-up problem is only a warning: the deploy above is finished either way.
# Only backups that $VPS_USER owns are deleted (older ones may belong to root and are left alone).
if ! rbash "$IMAGE" "$STAMP" "$BACKUP_ROOT" "$REMOTE_ZIP" <<'EOF'
set -uo pipefail
docker() { command docker "$@" </dev/null; }   # docker never reads the rest of this script
I="$1"; S="$2"; B="$3"; Z="$4"
bad=0
rm -rf "$B/incoming.$S" "$Z" || bad=1
docker rmi "$I:new-$S" >/dev/null || bad=1
cd "$B" || exit 1
# if/then/fi: the loop must end with status 0 also when the last backup is not ours (pipefail)
ls -1dt backup.* 2>/dev/null | while read -r d; do if [ -O "$d" ] && [ ! -L "$d" ] && [ "$d" != "backup.$S" ]; then echo "$d"; fi; done \
  | tail -n +5 | while read -r d; do rm -rf "$d" || { echo "  could not delete $B/$d"; exit 1; }; done || bad=1
skipped="$(ls -1d backup.* 2>/dev/null | while read -r d; do if [ ! -O "$d" ] || [ -L "$d" ]; then echo x; fi; done | grep -c x || true)"
[ "$skipped" = 0 ] || echo "  $skipped old backup(s) are not owned by $(id -un) and were left alone."
docker images "$I" --format '{{.Tag}}' | grep '^before-' | sort -r | tail -n +4 | while read -r t; do docker rmi "$I:$t" >/dev/null || exit 1; done || bad=1
exit $bad
EOF
then
  echo -e "${YELLOW}Warning: the clean-up was not complete (see above). The deploy itself is finished.${NC}"
fi

echo ""
echo -e "${GREEN}Backup API deployed (stamp $STAMP).${NC}"
way_back
