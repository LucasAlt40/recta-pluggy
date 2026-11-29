#!/usr/bin/env bash
# Criptografa os backups locais e envia ao Google Drive os que ainda não estão lá.
# Roda depois do backup diário. Uso manual: sudo ./enviar-drive.sh
# Só a chave pública fica no Pi: ela criptografa, mas não abre os backups.
set -euo pipefail
cd "$(dirname "$0")"
umask 077
remote="${RECTA_REMOTE:-recta-drive:Recta-backups}"
key="chave-publica.txt"
keep="90d"

if [[ ! -s "$key" ]] || ! grep '^age1' "$key" > /dev/null; then
  echo "Falta a chave pública em $key." >&2
  exit 1
fi
if grep 'AGE-SECRET-KEY' "$key" > /dev/null; then
  echo "A chave PRIVADA está em $key. Tire-a do Pi e coloque só a pública." >&2
  exit 1
fi
mapfile -t files < <(find backups -maxdepth 1 -name 'recta-*.sql.gz' | sort -r)
[[ ${#files[@]} -gt 0 ]] || { echo "Nenhum backup para enviar." >&2; exit 1; }

tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
rclone mkdir "$remote"
# Se a lista falhar, o script para aqui: nada é enviado nem apagado.
sent="$(rclone lsf --files-only "$remote")"
count=0
for file in "${files[@]}"; do # do mais novo para o mais antigo
  name="$(basename "$file").age"
  if grep -Fx -- "$name" <<< "$sent" > /dev/null; then continue; fi
  age -R "$key" -o "$tmp/$name" "$file"
  # O rclone confere o conteúdo depois de enviar e falha se não bater.
  rclone copyto "$tmp/$name" "$remote/$name"
  rm -f -- "$tmp/$name"
  count=$((count + 1))
done

newest="$(basename "${files[0]}").age"
if ! rclone lsf --files-only "$remote" | grep -Fx -- "$newest" > /dev/null; then
  echo "O backup mais novo não apareceu no Drive. Nada foi apagado." >&2
  exit 1
fi
# Só limpa depois de confirmar o mais novo. No Drive, os antigos vão para a lixeira.
rclone delete "$remote" --min-age "$keep" --include 'recta-*.sql.gz.age'
echo "Drive em dia: ${count} enviado(s), mais novo ${newest}"
