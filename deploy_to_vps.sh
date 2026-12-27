#!/bin/bash

# ---------------------------------------
# Deployment Script for Oddsplug VPS (Docker) #
# ---------------------------------------

# CONFIG — UPDATE THESE
VPS_PORT="22"
VPS_USER="okpaleke34"
VPS_HOST="185.207.251.227"
VPS_PATH="/opt/oddsplug_api"
BACKUP_ROOT="/opt/oddsplug_backups"   # must be writable by VPS_USER (see the check on the server below)
ZIP_NAME="oddsplug_vps_deploy.zip"

# .env files are NEVER packed or overwritten: the server keeps its own $VPS_PATH/.env
ENV_FILES_RE='(^|/)\.env($|\.)'   # .env, .env.production, src/.env.local ...

# Colors for beauty
GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

echo ""
echo "============================================================"
echo "   Oddsplug VPS (Docker) Deployment"
echo "   Target: $VPS_USER@$VPS_HOST:$VPS_PATH"
echo "============================================================"

echo ""
echo "============================================================"
echo "STEP 1: Creating clean production ZIP"
echo "============================================================"
echo "Zipping project (excluding junk)..."
rm -f "$ZIP_NAME"

zip -r "$ZIP_NAME" . \
  -x "*.git*" \
     "node_modules/*" \
     "*.log" \
     "build/*" \
     "dist/*" \
     "coverage/*" \
     ".env" \
     ".env.*" \
     "*/.env" \
     "*/.env.*" \
     ".DS_Store" \
     "*.zip" >/dev/null

# Stop if an .env file got into the zip anyway
if unzip -Z1 "$ZIP_NAME" | grep -Eq "$ENV_FILES_RE"; then
  echo -e "${RED}The ZIP contains an .env file. Nothing was uploaded.${NC}"
  unzip -Z1 "$ZIP_NAME" | grep -E "$ENV_FILES_RE"
  rm -f "$ZIP_NAME"
  exit 1
fi

ZIP_SIZE=$(du -h "$ZIP_NAME" | cut -f1)
echo "ZIP created: $ZIP_NAME ($ZIP_SIZE)"

echo ""
echo "============================================================"
echo "STEP 2: Uploading to VPS"
echo "============================================================"
echo "Uploading $ZIP_NAME..."
scp -P "$VPS_PORT" "$ZIP_NAME" "$VPS_USER@$VPS_HOST:/tmp/$ZIP_NAME" \
    || { echo -e "${RED}SCP failed! Exiting.${NC}"; exit 1; }

echo -e "${GREEN}Upload complete!${NC} Connecting to server..."
echo ""

# The server part stops at the first error (set -e): then this script stops too, instead of saying "complete"
ssh -p "$VPS_PORT" "$VPS_USER@$VPS_HOST" bash << EOF || { echo -e "${RED}Deployment on the server FAILED (see above). Nothing after the failed step was done.${NC}"; rm -f "$ZIP_NAME"; exit 1; }
set -e

echo ""
echo "------------------------------------------------------------"
echo "Server Deployment Begins (Docker)"
echo "------------------------------------------------------------"

# Checks first: runs as $VPS_USER (not root), so the folders must belong to that user
fail() { echo -e "${RED}\$1${NC}"; rm -f "/tmp/$ZIP_NAME"; exit 1; }
[ -d "$VPS_PATH" ] && [ -w "$VPS_PATH" ] || fail "$VPS_PATH is missing or not writable by $VPS_USER. Once, as root: mkdir -p $VPS_PATH && chown $VPS_USER: $VPS_PATH"
mkdir -p "$BACKUP_ROOT" 2>/dev/null || true; [ -w "$BACKUP_ROOT" ] || fail "$BACKUP_ROOT is not writable by $VPS_USER. Once, as root: mkdir -p $BACKUP_ROOT && chown $VPS_USER: $BACKUP_ROOT"
# docker-compose.yml mounts .env: without the file Docker would create a FOLDER called .env
[ -f "$VPS_PATH/.env" ] || fail "$VPS_PATH/.env is missing. Copy the server's .env there first (it is never uploaded by this script)."
docker info >/dev/null 2>&1 || fail "$VPS_USER cannot use Docker. Once, as root: usermod -aG docker $VPS_USER (then log in again)"
if unzip -Z1 "/tmp/$ZIP_NAME" | grep -Eq '$ENV_FILES_RE'; then fail "The uploaded ZIP contains an .env file. Nothing was changed."; fi

cd "$VPS_PATH"

# Backup current version
echo ""
echo "Backing up current app..."
BACKUP_DIR="backup.\$(date +%Y%m%d_%H%M%S)"
mkdir -p -m 700 "$BACKUP_ROOT/\$BACKUP_DIR"   # it holds a copy of .env: only $VPS_USER can read it
echo "Copying current state to backup (excluding new zip)..."

shopt -s extglob dotglob nullglob
cp -a !(oddsplug_vps_deploy.zip|*.zip) "$BACKUP_ROOT/\$BACKUP_DIR"/ 2>/dev/null || true
shopt -u extglob dotglob nullglob

echo -e "${GREEN}Backup created: $BACKUP_ROOT/\$BACKUP_DIR${NC}"

# Extract new version
echo ""
echo "Extracting new code..."
# -x: an .env file is never written, even if one were in the ZIP
unzip -o "/tmp/$ZIP_NAME" -x '.env' '.env.*' '*/.env' '*/.env.*' >/dev/null
rm -f "/tmp/$ZIP_NAME"
echo -e "${GREEN}New version extracted!${NC}"

# Restart Docker
echo ""
echo "Rebuilding & restarting Docker services (zero-downtime)..."
docker compose up -d --build --force-recreate --remove-orphans
echo -e "${GREEN}Docker containers updated and running!${NC}"

echo ""
echo "Cleaning old backups (keep last 5)..."
cd "$BACKUP_ROOT"
ls -1dt backup.* 2>/dev/null | tail -n +6 | xargs rm -rf || true

echo ""
echo "------------------------------------------------------------"
echo -e "${GREEN}VPS DEPLOYMENT COMPLETED SUCCESSFULLY!${NC}"
echo "------------------------------------------------------------"
EOF

# Cleanup
rm -f "$ZIP_NAME"
echo ""
echo "============================================================"
echo -e "${GREEN}DEPLOYMENT COMPLETE — VPS is now running latest code!${NC}"
echo "============================================================"


