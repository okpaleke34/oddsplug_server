#!/bin/bash

# ---------------------------------------
# Deployment Script for Oddsplug Server #
# ---------------------------------------

# CONFIG

WEBSITE="api.oddsplug.com"

LOCAL_APP_DIR=$(pwd)
export DEPLOY_PORT="21098"
DEPLOY_USER="mysggdsf"
DEPLOY_HOST="premium78.web-hosting.com"
DEPLOY_PATH="/home/mysggdsf/$WEBSITE"
VENV_ACTIVATE="/home/mysggdsf/nodevenv/$WEBSITE/20/bin/activate"

ZIP_NAME="build_deploy.zip"


echo ""
echo "============================================================"
echo "🚀 STEP 1: Building Express.js locally"
echo "============================================================"
npm run build || { echo "❌ Build failed! Exiting."; exit 1; }


echo ""
echo "============================================================"
echo "📦 STEP 2: Creating ZIP"
echo "============================================================"
echo "👉 Zipping build files..."
rm -f $ZIP_NAME
zip -r $ZIP_NAME build package.json package-lock.json >/dev/null

ZIP_SIZE=$(du -k "$ZIP_NAME" | cut -f1)
echo "🔍 ZIP Size: ${ZIP_SIZE} KB"


echo ""
echo "============================================================"
echo "🌐 STEP 3: Uploading & Deploying to Server"
echo "============================================================"
echo "📤 Uploading $ZIP_NAME to server..."
scp -P "$DEPLOY_PORT" "$ZIP_NAME" "$DEPLOY_USER@$DEPLOY_HOST:$DEPLOY_PATH/" \
    || { echo "❌ SCP failed! Exiting."; exit 1; }

echo "✅ Upload complete. Connecting to server..."
echo ""


ssh -p "$DEPLOY_PORT" "$DEPLOY_USER@$DEPLOY_HOST" bash <<EOF

echo ""
echo "------------------------------------------------------------"
echo "🔧 Server Deployment Begins"
echo "------------------------------------------------------------"

cd $DEPLOY_PATH


echo ""
echo "📁 Backing up current build folder..."
if [ -d "build" ]; then
    DATE=\$(date +%Y%m%d_%H%M%S)
    mv build build_\$DATE
    echo "📦 Backup created: build_\$DATE"
else
    echo "ℹ️ No existing build folder found — skipping backup."
fi


echo ""
echo "📂 Extracting new build..."
unzip -o $ZIP_NAME >/dev/null
rm -f $ZIP_NAME
echo "✅ New build extracted!"


echo ""
echo "🔄 Restarting Node.js application..."
source $VENV_ACTIVATE
touch tmp/restart.txt
echo "🚀 App restarted successfully!"


echo ""
echo "🧹 Removing maintenance page..."
rm -f index.html
echo "🔓 Maintenance mode disabled — site is now LIVE!"


echo "------------------------------------------------------------"
echo "🎉 Server Deployment Completed"
echo "------------------------------------------------------------"
EOF


echo ""
echo "============================================================"
echo "🎯 DEPLOYMENT COMPLETE — Your application has been updated!"
echo "============================================================"
