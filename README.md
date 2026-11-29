# Recta (pessoal, self-hosted)

> **Este projeto é uma versão adaptada do [Recta](https://recta.app), criado por [O Primo Dev](https://www.oprimo.dev).**
> Parti do código aberto original e o adaptei às minhas necessidades. Este repositório **não é oficial**
> e não tem vínculo com os autores originais. Veja os [créditos](#créditos-e-licença).

Controle financeiro pessoal, para uma pessoa só, alimentado pelo Meu Pluggy. Monorepo:

| Pasta | O quê |
|---|---|
| `apps/api` | Backend (Fastify, Prisma, PostgreSQL) |
| `apps/web` | Frontend (React, Vite, Tailwind) |
| `deploy`, `docs` | Instalação em um Raspberry Pi |

## O que muda em relação ao original

- Uso por uma pessoa só: sem cadastro, Firebase ou grupos familiares. O acesso usa uma senha e sessão em cookie.
- Importação automática de contas, cartões, faturas e investimentos pelo Meu Pluggy (Open Finance).
- Backend com novo modelo de dados e regras para faturas, parcelas, estornos e transferências entre contas próprias.
- Regras de categorização, recorrências, previsão de saldo, insights e patrimônio (bens e financiamentos).
- Backend e frontend em um só repositório, com Docker e guia de instalação em um Raspberry Pi.

## Requisitos

- Node 24 (`.nvmrc`; mínimo 22)
- Docker (Postgres local)

## Rodar localmente

```bash
npm install
npm run db:up                         # Postgres 16 em 127.0.0.1:5432 (bancos recta_dev e recta_test_v2)
cp apps/api/.env.example apps/api/.env
npm run db:generate -w apps/api
npm run db:deploy -w apps/api         # aplica as migrations
npm run set-password -w apps/api     # define a senha de acesso (pede duas vezes)
npm run dev:api                       # API em http://127.0.0.1:3000/api
npm run dev:web                       # app em http://localhost:5173 (proxy /api → 3000)
```

## Acesso

Uma senha só, sem usuários. A sessão dura 30 minutos (`SESSION_TTL_MINUTES`) e não é renovada
pelo uso: quando acaba, o app trava a tela e pede a senha de novo, mantendo o que estava aberto.
O cabeçalho mostra o tempo restante e avisa quando faltam 5 minutos.

- Senha guardada só como hash scrypt; sessão em cookie `HttpOnly`/`SameSite=Strict`, e só o hash do token vai para o banco.
- Depois de 5 senhas erradas, cada nova tentativa espera 30 s, dobrando até 15 min (persistido no banco).
- Toda rota em `/api` exige sessão, exceto `GET /api/health`, `POST /api/auth/login` e `POST /api/auth/logout`.
- Trocar a senha (`npm run set-password -w apps/api`) encerra todas as sessões.

## Conectar bancos (Meu Pluggy)

1. Conecte seus bancos em [meu.pluggy.ai](https://meu.pluggy.ai).
2. No [Dashboard da Pluggy](https://dashboard.pluggy.ai), abra o app de demonstração, conecte os itens do Meu Pluggy e copie o Client ID e o Client Secret.
3. Preencha `PLUGGY_CLIENT_ID` e `PLUGGY_CLIENT_SECRET` em `apps/api/.env` e reinicie a API.
4. No Recta, em **Conexões**, cole o ID de cada item.

Se precisar refazer uma conexão no Meu Pluggy (item novo), remova a antiga no Recta (ou deixe: a Pluggy deixa de encontrá-la) e cadastre o ID novo. As contas e o histórico são reaproveitados, sem duplicar.

O Meu Pluggy atualiza os dados uma vez por dia; o Recta verifica a cada 3 horas (`SYNC_CRON`) e logo
depois de iniciar. Para testar sem banco real: `npm run pluggy:sandbox-item -w apps/api`.

## Build único

```bash
npm run build
WEB_DIST_DIR=../web/dist npm run start -w apps/api   # API + app na mesma origem
```

## Testes

```bash
npm run db:up
npm test
```

Os testes usam o banco `recta_test_v2`, que é apagado a cada teste. `npm run typecheck` roda o `tsc` do backend.

## Backup

```bash
npm run db:backup                                   # backups/recta_dev-AAAAMMDD-HHMMSS.sql.gz (guarda os 30 mais recentes)
npm run db:restore -- backups/recta_dev-....sql.gz  # substitui os dados atuais (pede confirmação)
```

A pasta `backups/` fica fora do git. Use `DB_NAME=outro_banco` para outro banco.

## Raspberry Pi

`npm run release` gera a imagem arm64 e os arquivos para enviar. O passo a passo está em [docs/DEPLOY-PI.md](docs/DEPLOY-PI.md).

## Segredos

Credenciais (Pluggy etc.) ficam só em `apps/api/.env` (no Mac) e no `.env` do Pi, fora do git e da imagem. Nunca no código nem no chat.

## Créditos e licença

O Recta foi criado e é mantido por **[O Primo Dev](https://www.oprimo.dev)**. O produto oficial está em [recta.app](https://recta.app).

| Nesta versão | Repositório original | Commit de partida |
|---|---|---|
| `apps/api` | [lucianodiisouza/recta-selfhosted-backend](https://github.com/lucianodiisouza/recta-selfhosted-backend) | `32b8713` |
| `apps/web` | [lucianodiisouza/recta-selfhosted-frontend](https://github.com/lucianodiisouza/recta-selfhosted-frontend) | `9055c4e` |

Obrigado a O Primo Dev e a todas as pessoas que contribuíram com o projeto original.

Os dois repositórios originais se declaram **MIT**. O aviso de direitos autorais e o texto da licença
(© 2026 O Primo Dev) estão em [LICENSE](LICENSE), e as adaptações seguem a mesma licença. O nome e a marca Recta
são dos autores originais. Problemas desta versão devem ser relatados aqui, não a eles.
