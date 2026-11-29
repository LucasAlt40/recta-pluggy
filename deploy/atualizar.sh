#!/usr/bin/env bash
# Instala ou atualiza o Recta com uma imagem enviada do Mac. Uso: ./atualizar.sh VERSAO
# Faz um backup antes, se já houver dados.
set -euo pipefail
cd "$(dirname "$0")"
version="${1:?Informe a versão}"
[[ "$version" =~ ^[0-9A-Za-z._-]+$ ]] || { echo "Versão inválida: $version" >&2; exit 1; }
image="recta-${version}.tar"
[[ -f .env ]] || { echo "Falta o arquivo .env (modelo: env.exemplo)." >&2; exit 1; }
chmod 600 .env
previous="$(sed -n 's/^RECTA_VERSION=//p' .env)"

if [[ -f "$image" ]]; then
  echo "Conferindo o arquivo enviado..."
  sha256sum -c "${image}.sha256"
  echo "Carregando a imagem (demora alguns minutos no Pi)..."
  docker load -i "$image"
fi
docker image inspect "recta:${version}" > /dev/null 2>&1 || { echo "A imagem recta:${version} não está neste servidor." >&2; exit 1; }

# As checagens abaixo precisam de uma versão definida, mesmo na primeira instalação.
export RECTA_VERSION="$version"
docker compose up -d --wait --wait-timeout 600 db
has_data="$(docker compose exec -T db psql -U recta -d recta -Atc "SELECT to_regclass('public._prisma_migrations') IS NOT NULL" < /dev/null)"
if [[ "$has_data" == "t" ]]; then
  ./backup.sh
fi

if grep -q '^RECTA_VERSION=' .env; then
  sed -i.antes "s/^RECTA_VERSION=.*/RECTA_VERSION=${version}/" .env
  rm -f .env.antes
else
  printf '\nRECTA_VERSION=%s\n' "$version" >> .env
fi
chmod 600 .env

if docker compose up -d --wait --wait-timeout 600; then
  echo "Recta ${version} no ar."
  [[ -z "$previous" || "$previous" == "$version" ]] || echo "Versão anterior, guardada: ${previous}"
else
  echo >&2
  echo "A versão ${version} não subiu, e o Recta pode estar fora do ar. Veja o motivo com:" >&2
  echo "  docker compose logs --tail 50 migrate recta" >&2
  if [[ -n "$previous" && "$previous" != "$version" ]]; then
    echo "Para voltar: ./atualizar.sh ${previous}" >&2
    echo "Se a versão nova já tiver mudado o banco, restaure também o backup feito agora." >&2
  fi
  exit 1
fi
