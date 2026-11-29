#!/usr/bin/env bash
# Início limpo: apaga tudo do Recta, menos o carro (com o financiamento e a regra que identifica
# as parcelas dele), as conexões dos bancos e a senha de acesso. Depois, o Recta busca tudo de novo na Pluggy.
# Uso: sudo ./comecar-limpo.sh
# Faz um backup antes. A limpeza é tudo ou nada: se der erro, os dados continuam como estavam.
set -euo pipefail
cd "$(dirname "$0")"
[[ -f comecar-limpo.sql ]] || { echo "Falta o arquivo comecar-limpo.sql." >&2; exit 1; }

echo "Isto apaga transações, marcações de Família, regras, recorrências, orçamentos, metas e avisos."
echo "Ficam: o carro e o financiamento, as conexões dos bancos e a senha de acesso."
read -r -p "Para continuar, digite LIMPAR: " ok
[[ "$ok" == "LIMPAR" ]] || { echo "Cancelado. Nada mudou."; exit 1; }

docker compose up -d --wait db
docker compose stop recta
if ! ./backup.sh; then
  echo "O backup falhou, então nada foi apagado. Para religar: sudo docker compose up -d --wait" >&2
  exit 1
fi
if ! docker compose exec -T db psql -U recta -d recta -q -1 -v ON_ERROR_STOP=1 < comecar-limpo.sql; then
  echo "A limpeza falhou e nada foi apagado. Para religar: sudo docker compose up -d --wait" >&2
  exit 1
fi
docker compose exec -T db psql -U recta -d recta -At -F ': ' < /dev/null \
  -c "SELECT 'Bens e financiamentos mantidos', count(*) FROM manual_assets" \
  -c "SELECT 'Conexões de bancos', count(*) FROM connections" \
  -c "SELECT 'Transações', count(*) FROM transactions"
docker compose up -d --wait --wait-timeout 600
if grep '^SYNC_ENABLED=true' .env > /dev/null; then
  echo "Limpeza feita. Em 15 segundos o Recta começa a buscar tudo na Pluggy; no Pi, isso demora vários minutos."
else
  echo "Limpeza feita, mas a sincronização está desligada (SYNC_ENABLED no .env)."
fi
