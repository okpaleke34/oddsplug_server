#!/bin/bash
# Builds the image for amd64 and arm64 and pushes it to ghcr.io as :latest, :YYYYMMDD and :YYYYMMDD-HHMM.
# Used on its own or by the prod deploy script, which passes:
#   IMAGE_STAMP  the YYYYMMDD-HHMM tag to use (so the caller knows the exact tag)
#   DIGEST_FILE  a file to write the pushed image digest (sha256:...) to
set -euo pipefail

if [ -z "${GHCR_TOKEN:-}" ]; then
  echo "Error: GHCR_TOKEN not set. Export it first." >&2
  exit 1
fi

USERNAME="okpaleke34"
IMAGE_NAME="oddsplug-api-ghcr"
REPO="ghcr.io/${USERNAME}/${IMAGE_NAME}"
STAMP="${IMAGE_STAMP:-$(date +%Y%m%d-%H%M)}"   # computed once: every tag below is from the same moment
DAY="${STAMP%%-*}"
META="$(mktemp -t ghcr-meta)"
trap 'rm -f "$META"' EXIT

echo "Logging in to ghcr.io as $USERNAME (to push $IMAGE_NAME)..."
echo "$GHCR_TOKEN" | docker login ghcr.io -u "$USERNAME" --password-stdin

echo "Building and pushing the amd64 + arm64 image (default Docker Desktop builder)..."
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  --tag "${REPO}:latest" \
  --tag "${REPO}:${DAY}" \
  --tag "${REPO}:${STAMP}" \
  --metadata-file "$META" \
  --push \
  --provenance=false \
  --sbom=false \
  .

DIGEST="$(grep -o '"containerimage.digest": *"sha256:[0-9a-f]*"' "$META" | grep -o 'sha256:[0-9a-f]*' | head -1 || true)"
if [ -z "$DIGEST" ]; then
  echo "Error: pushed, but the image digest was not found in the build output." >&2
  exit 1
fi
if [ -n "${DIGEST_FILE:-}" ]; then echo "$DIGEST" > "$DIGEST_FILE"; fi

echo "Success! Pushed (digest $DIGEST):"
echo "  ${REPO}:latest"
echo "  ${REPO}:${DAY}"
echo "  ${REPO}:${STAMP}"
