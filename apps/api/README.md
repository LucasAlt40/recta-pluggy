# Recta API

Backend do Recta (Fastify 4, Prisma 7, PostgreSQL). Setup, scripts e testes estão no
[README da raiz](../../README.md).

Derivado de [lucianodiisouza/recta-selfhosted-backend](https://github.com/lucianodiisouza/recta-selfhosted-backend)
(MIT, © 2026 O Primo Dev; licença em [LICENSE](LICENSE)).

## Visão geral

- **Auth:** senha única + sessão em cookie (ver README da raiz).
- **Ledger:** `src/ledger/` concentra as regras financeiras (saldos, faturas, transferências,
  parcelas, relatórios). As rotas em `src/modules/` só validam a entrada e formatam a saída no
  contrato que o web usa (`src/ledger/api-shape.ts`).
- **Rotas:** tudo sob `/api`. `GET /api/health` responde `{ status, database, timestamp, uptime }`.
- **Docs da API:** `/api/docs`, só em desenvolvimento.

## Estrutura

```
src/
├── app.ts           # Fastify app
├── index.ts         # entrada (servidor HTTP ou job de recorrências)
├── ledger/          # regras financeiras (sem HTTP)
├── modules/         # rotas HTTP por recurso
├── shared/          # config, db, erros, middleware de sessão, validação
test/
├── helpers/         # banco de teste e fábricas
├── ledger/          # regras do ledger e janelas de fatura
├── api/             # contrato HTTP usado pelo web
└── auth/            # sessão, senha, CSRF, varredura de rotas
```
