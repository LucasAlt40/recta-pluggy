#!/usr/bin/env bash
# Restores a backup made by db-backup.sh. Overwrites the database's current data.
# Usage: npm run db:restore -- backups/recta_dev-20261125-101500.sql.gz
set -euo pipefail
cd "$(dirname "$0")/.."
file="${1:?Informe o arquivo de backup}"
DB_NAME="${DB_NAME:-recta_dev}"
gzip -t "$file" || { echo "Arquivo de backup corrompido: ${file}" >&2; exit 1; }
echo "Dica: pare o Recta antes (as sessões abertas e uma sincronização em andamento são do estado atual)."
read -r -p "Isto substitui os dados atuais de ${DB_NAME} pelo backup ${file}. Continuar? [s/N] " ok
[[ "$ok" == "s" || "$ok" == "S" ]] || { echo "Cancelado."; exit 1; }
gunzip -c "$file" | docker compose exec -T db psql -U recta -q -v ON_ERROR_STOP=1 "$DB_NAME"
echo "Restaurado ${file} em ${DB_NAME}."
