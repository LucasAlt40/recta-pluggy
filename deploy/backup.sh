#!/usr/bin/env bash
# Backup do banco do Recta em ./backups (guarda os 30 mais recentes). Uso: ./backup.sh
set -euo pipefail
cd "$(dirname "$0")"
umask 077
mkdir -p backups
file="backups/recta-$(date +%Y%m%d-%H%M%S).sql.gz"
tmp="${file}.partial"
trap 'rm -f "$tmp"' EXIT
docker compose exec -T db pg_dump -U recta --no-owner --clean --if-exists recta < /dev/null | gzip > "$tmp"
# Um backup cortado nunca pode entrar na lista (tiraria um bom do lugar).
gzip -t "$tmp"
if ! gunzip -c "$tmp" | tail -n 5 | grep "PostgreSQL database dump complete" > /dev/null; then
  echo "Backup incompleto: nada foi salvo." >&2
  exit 1
fi
mv "$tmp" "$file"
find backups -maxdepth 1 -name 'recta-*.sql.gz' | sort -r | tail -n +31 | while read -r old; do rm -f "$old"; done
echo "Backup salvo em $file ($(du -h "$file" | cut -f1))"
