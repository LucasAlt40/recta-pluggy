# Recta no Raspberry Pi

Os arquivos ficam em `deploy/`. No Pi, tudo fica em `~/recta`, e os scripts e comandos `docker` rodam com `sudo` (o usuário fica fora do grupo `docker` de propósito: entrar nele equivale a virar administrador). **Nunca use `docker compose down -v`: apaga o banco.**

| Arquivo | Para quê |
|---|---|
| `docker-compose.yml` | Postgres (sem porta publicada e sem internet), migração e Recta (só em `127.0.0.1:3000`) |
| `env.exemplo` | Modelo do `.env`, que guarda os segredos e existe só no Pi |
| `atualizar.sh VERSAO` | Instala ou atualiza; se já houver dados, faz backup antes |
| `backup.sh` / `restaurar.sh ARQUIVO` | Backup em `backups/` e restauração (tudo ou nada; salva os dados atuais antes) |
| `conferir.sql` | Linhas e impressão digital de cada tabela, para comparar dois servidores sem mostrar dados |

## Nova versão

No Mac, `npm run release` gera `release/VERSAO/`. Envie os arquivos para `~/recta` com `scp` e, no Pi, rode `sudo ./atualizar.sh VERSAO`.

Se a migração falhar, a versão nova não sobe, **mas a antiga já foi parada**. Para voltar: `sudo ./atualizar.sh VERSAO_ANTERIOR`.
Se a versão nova já tiver mudado o banco, restaure também o backup feito na atualização.

## Primeira instalação

1. Enviar os arquivos, criar o `.env` com uma senha de banco aleatória (`openssl rand -hex 24`) e rodar `sudo ./atualizar.sh VERSAO`. Não gere outra senha depois: o banco guarda a da primeira subida.
2. Conferir `vcgencmd get_throttled` e `vcgencmd measure_temp` sob carga, antes da troca definitiva. O valor soma estes códigos; os da direita ficam marcados até reiniciar:
   - `0x1` / `0x10000`: tensão baixa agora / desde que ligou. Trocar a fonte (e o cabo) antes de confiar dados ao Pi.
   - `0x2` / `0x20000`: frequência do processador limitada. Sem o código de tensão baixa, a suspeita principal é calor; confirmar pela temperatura.
   - `0x4` / `0x40000`: desempenho reduzido. `0x8` / `0x80000`: limite de temperatura. Conferir tensão e calor.
3. Restaurar uma cópia e comparar com o Mac, **antes de usar o Recta no Pi** (o uso muda os dados):
   `sudo docker compose exec -T db psql -U recta -d recta -q < conferir.sql | sha256sum`
4. Configurar o HTTPS (Tailscale) e testar no celular, ainda com `SYNC_ENABLED=false`.

## Troca definitiva

1. No Mac: parar a API e pôr `SYNC_ENABLED=false` em `apps/api/.env`. Isso bloqueia toda chamada à Pluggy: agendamento, abertura do app e sincronização manual.
2. Fazer o backup final no Mac, restaurar no Pi e comparar.
3. No Pi: trocar a senha de acesso (o backup traz a do Mac) com `sudo docker compose exec recta node dist/scripts/set-password.js`.
4. Conferir as chaves da Pluggy, pôr `SYNC_ENABLED=true` no `.env` do Pi e rodar `sudo docker compose up -d --wait`.
5. Guardar os dados do Mac até o Pi estar conferido.

Se precisar voltar ao Mac: primeiro `SYNC_ENABLED=false` no Pi (e `sudo docker compose up -d --wait`), depois levar um backup do Pi para o Mac, e só então religar lá. Nunca os dois com `true`.

## Início limpo

`sudo ./comecar-limpo.sh` apaga tudo menos o carro (com financiamento, avaliações e a regra das parcelas), as conexões ativas, as categorias do sistema, as preferências, os dados que identificam transferências próprias e a senha. Pede para digitar `LIMPAR`, faz backup antes e é tudo ou nada. Ao voltar, com `SYNC_ENABLED=true`, busca de novo até 400 dias de histórico na Pluggy (faturas, parcelas e médias precisam dos meses anteriores). Para desfazer: `sudo ./restaurar.sh backups/ARQUIVO` com o backup feito pelo script.

## Backup diário

`recta-backup.timer` roda `backup.sh` às 04:30 (Brasília); se o Pi estava desligado, roda quando ele ligar. Os 30 mais recentes ficam em `~/recta/backups` (arquivos do administrador, ligados ao cartão SD).

- Instalar: em `~/recta`, com o usuário normal, rodar `sed "s/USUARIO/$USER/" recta-backup.service | sudo tee /etc/systemd/system/recta-backup.service`. Depois, copiar `recta-backup.timer` para `/etc/systemd/system/`, rodar `sudo systemctl daemon-reload` e `sudo systemctl enable --now recta-backup.timer`.
- Testar: `sudo systemctl start recta-backup.service`. Ver o resultado: `systemctl status recta-backup.service` e `systemctl list-timers recta-backup.timer`.

### Cópia criptografada no Google Drive (opcional, não ativada)

**Por padrão, o backup fica só no Pi.** Se o cartão SD falhar, o banco e os backups podem se perder juntos. O que segue só vale se o envio for ativado.

`enviar-drive.sh` criptografa com `age` e envia com `rclone` os backups que ainda não estão em `Recta-backups`. Depois de confirmar que o mais novo chegou, manda para a lixeira os que têm mais de 90 dias. `recta-backup-drive.conf` (trocar `USUARIO` do mesmo jeito) faz isso rodar logo após o backup diário; se o envio falhar, o backup local continua salvo e o serviço aparece como `failed`.

- **Chave:** a privada fica **só fora do Pi** (gerenciador de senhas). Sem ela, ninguém abre os backups, nem o dono. O Pi guarda só a pública, em `~/recta/chave-publica.txt`.
- **Google:** é preciso ter um cliente OAuth próprio (tipo *Desktop app*), porque o do `rclone` está sendo desativado em 2026. O app precisa ser publicado: em *Testing*, a autorização expira em uma semana. Usar a permissão `drive.file`: o `rclone` só vê os arquivos que ele mesmo criar.
- **Conexão:** remoto `recta-drive`, configurado com `sudo rclone config` no Pi e um túnel SSH na porta 53682. A autorização fica em `/root/.config/rclone/rclone.conf`.
- **Recuperar no Mac:** baixar o `.age` pelo site do Drive e rodar `age -d -i CHAVE_PRIVADA -o recta.sql.gz ARQUIVO.age` e `gzip -t recta.sql.gz`. Depois, usar `restaurar.sh` no servidor.

## Memória medida no Mac (arm64, 2026-11-28)

| Contêiner | Pico | Limite |
|---|---|---|
| recta | 153 MiB | 384 MiB |
| db | 101 MiB | 256 MiB |
| migrate (só ao iniciar) | 109 MiB | 384 MiB |

Uso simulado com 5 clientes ao mesmo tempo. 

Primeira importação completa (alguns bancos, milhares de transações) com a imagem `20261128-2211`, 15% de um núcleo do Mac para cada contêiner e os limites acima: 183 s até terminar a importação e pico do Recta de 247 MiB, sem falta de memória nem reinícios. É uma simulação: o tempo no Pi ainda **não** foi medido.
