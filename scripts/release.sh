#!/usr/bin/env bash
# Builds the production image for the Raspberry Pi and puts everything to send in release/<version>.
# Usage: npm run release
set -euo pipefail
cd "$(dirname "$0")/.."
version="${1:-$(date +%Y%m%d-%H%M)}"
out="release/${version}"
[[ ! -e "$out" ]] || { echo "Já existe: $out" >&2; exit 1; }
docker buildx build --platform linux/arm64 --provenance=false --sbom=false --load -t "recta:${version}" .
mkdir -p "$out"
docker save --platform linux/arm64 -o "${out}/recta-${version}.tar" "recta:${version}"
(cd "$out" && shasum -a 256 "recta-${version}.tar" > "recta-${version}.tar.sha256")
cp deploy/docker-compose.yml deploy/env.exemplo deploy/*.sql deploy/*.sh deploy/*.service deploy/*.timer deploy/*.conf "$out/"
echo
echo "Versão ${version} pronta em ${out} ($(du -sh "$out" | cut -f1))"
