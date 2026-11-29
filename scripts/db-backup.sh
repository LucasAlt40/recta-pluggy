#!/usr/bin/env bash
# Backup of the Recta database (dev: recta_dev) into ./backups, compressed, with the date in the name.
# Usage: npm run db:backup            (database from DB_NAME, default recta_dev)
#        DB_NAME=recta npm run db:backup
set -euo pipefail
cd "$(dirname "$0")/.."
DB_NAME="${DB_NAME:-recta_dev}"
mkdir -p backups
file="backups/${DB_NAME}-$(date +%Y%m%d-%H%M%S).sql.gz"
tmp="${file}.partial"
trap 'rm -f "$tmp"' EXIT
docker compose exec -T db pg_dump -U recta --no-owner --clean --if-exists "$DB_NAME" | gzip > "$tmp"
# A failed or cut dump must never enter the rotation (it would push a good backup out).
gzip -t "$tmp"
if ! gunzip -c "$tmp" | tail -n 5 | grep -q "PostgreSQL database dump complete"; then
  echo "Backup incompleto: nada foi salvo." >&2
  exit 1
fi
mv "$tmp" "$file"
# Keep the 30 most recent backups of this database.
/bin/ls -1t backups/"${DB_NAME}"-*.sql.gz 2>/dev/null | tail -n +31 | while read -r old; do rm -f "$old"; done
echo "Backup salvo em $file ($(du -h "$file" | cut -f1))"
