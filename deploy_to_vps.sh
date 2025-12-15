#!/bin/bash

# ---------------------------------------
# Deployment Script for Oddsplug VPS (Docker) #
# ---------------------------------------

# CONFIG — UPDATE THESE
VPS_PORT="22"
VPS_USER="root"
VPS_HOST="185.207.251.227"
VPS_PATH="/home/programs/oddsplug_api"
ZIP_NAME="oddsplug_vps_deploy.zip"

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
     ".env.local" \
     ".DS_Store" \
     "*.zip" >/dev/null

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

ssh -p "$VPS_PORT" "$VPS_USER@$VPS_HOST" bash << EOF
set -e

echo ""
echo "------------------------------------------------------------"
echo "Server Deployment Begins (Docker)"
echo "------------------------------------------------------------"

cd "$VPS_PATH"

# Backup current version
echo ""
echo "Backing up current app..."
BACKUP_DIR="backup.\$(date +%Y%m%d_%H%M%S)"
mkdir -p "../oddsplug_backups/\$BACKUP_DIR"
echo "Copying current state to backup (excluding new zip)..."

shopt -s extglob dotglob nullglob
cp -a !(oddsplug_vps_deploy.zip|*.zip) "../oddsplug_backups/\$BACKUP_DIR"/ 2>/dev/null || true
shopt -u extglob dotglob nullglob

echo -e "${GREEN}Backup created: ../oddsplug_backups/\$BACKUP_DIR${NC}"

# Extract new version
echo ""
echo "Extracting new code..."
unzip -o "/tmp/$ZIP_NAME" >/dev/null
rm -f "/tmp/$ZIP_NAME"
echo -e "${GREEN}New version extracted!${NC}"

# Restart Docker
echo ""
echo "Rebuilding & restarting Docker services (zero-downtime)..."
docker compose up -d --build --force-recreate --remove-orphans
echo -e "${GREEN}Docker containers updated and running!${NC}"

echo ""
echo "Cleaning old backups (keep last 5)..."
cd ../oddsplug_backups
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


