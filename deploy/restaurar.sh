#!/usr/bin/env bash
# Troca TODOS os dados do Recta pelos de um backup. Uso: ./restaurar.sh arquivo.sql.gz
# A troca é feita de uma vez só: se der erro no meio, os dados atuais continuam como estavam.
set -euo pipefail
cd "$(dirname "$0")"
file="${1:?Informe o arquivo de backup}"
gzip -t "$file" || { echo "Arquivo de backup corrompido: $file" >&2; exit 1; }
if ! gunzip -c "$file" | tail -n 5 | grep "PostgreSQL database dump complete" > /dev/null; then
  echo "Backup incompleto: $file" >&2
  exit 1
fi
read -r -p "Isto troca os dados atuais do Recta pelos de ${file}. Continuar? [s/N] " ok
[[ "$ok" == "s" || "$ok" == "S" ]] || { echo "Cancelado."; exit 1; }

docker compose up -d --wait db
docker compose stop recta
if ! ./backup.sh; then
  echo "Não consegui salvar os dados atuais, então nada foi trocado. O Recta está parado." >&2
  exit 1
fi
if ! { echo 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'; gunzip -c "$file"; } \
  | docker compose exec -T db psql -U recta -d recta -q -1 -v ON_ERROR_STOP=1 > /dev/null; then
  echo "A restauração falhou e nada foi trocado. Para religar: docker compose up -d --wait" >&2
  exit 1
fi
echo "Dados restaurados. Subindo o Recta..."
docker compose up -d --wait --wait-timeout 600
echo "Pronto."
