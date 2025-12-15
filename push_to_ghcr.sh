#!/bin/bash

set -euo pipefail

if [ -z "${GHCR_TOKEN:-}" ]; then
  echo "Error: GHCR_TOKEN not set. Export it first." >&2
  exit 1
fi

USERNAME="okpaleke34"
IMAGE_NAME="oddsplug-api-ghcr"
REPO="ghcr.io/${USERNAME}/${IMAGE_NAME}"

echo "Logging in to GHCR..."
echo "$GHCR_TOKEN" | docker login ghcr.io -u "$USERNAME" --password-stdin

echo "Using default Docker Desktop builder (supports multi-platform natively)..."

# Build and push directly with the default builder
echo "Building and pushing multi-platform image..."
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  --tag "${REPO}:latest" \
  --tag "${REPO}:$(date +%Y%m%d)" \
  --tag "${REPO}:$(date +%Y%m%d-%H%M)" \
  --push \
  --provenance=false \
  --sbom=false \
  .

echo "Success! Pushed:"
echo "  ${REPO}:latest"
echo "  ${REPO}:$(date +%Y%m%d)"
echo "  ${REPO}:$(date +%Y%m%d-%H%M)"