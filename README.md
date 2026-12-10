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

## Telas

Imagens no tamanho de celular, tiradas do banco de demonstração (`npm run demo:seed -w apps/api`).
**Todos os nomes, bancos e valores são inventados.**

| Acesso com uma senha | Início (Meus) | Início (Família) |
|:---:|:---:|:---:|
| <img src="docs/screenshots/login.png" alt="Acesso com uma senha" width="240"> | <img src="docs/screenshots/inicio.png" alt="Início (Meus)" width="240"> | <img src="docs/screenshots/inicio-familia.png" alt="Início (Família)" width="240"> |

| Faturas e dívidas a vencer | Gastos por dia | Ocultar valores |
|:---:|:---:|:---:|
| <img src="docs/screenshots/inicio-cartoes.png" alt="Faturas e dívidas a vencer" width="240"> | <img src="docs/screenshots/inicio-calendario.png" alt="Gastos por dia" width="240"> | <img src="docs/screenshots/valores-ocultos.png" alt="Ocultar valores" width="240"> |

| Cartões | Fatura fechada | Contas |
|:---:|:---:|:---:|
| <img src="docs/screenshots/cartoes.png" alt="Cartões" width="240"> | <img src="docs/screenshots/cartoes-2.png" alt="Fatura fechada" width="240"> | <img src="docs/screenshots/contas.png" alt="Contas" width="240"> |

| Transações | Transações futuras | Relatórios |
|:---:|:---:|:---:|
| <img src="docs/screenshots/transacoes.png" alt="Transações" width="240"> | <img src="docs/screenshots/transacoes-futuras.png" alt="Transações futuras" width="240"> | <img src="docs/screenshots/relatorios-2.png" alt="Relatórios" width="240"> |

| Bens e dívidas | Metas |
|:---:|:---:|
| <img src="docs/screenshots/patrimonio.png" alt="Bens e dívidas" width="240"> | <img src="docs/screenshots/metas.png" alt="Metas" width="240"> |

## O que mudei para atender às minhas necessidades

O Recta original é um produto multiusuário, com cadastro, grupos familiares e lançamentos digitados à mão.
Eu queria outra coisa: um app **só meu**, rodando **na minha casa**, que lesse sozinho o que os bancos
mandam pelo Open Finance e me dissesse quanto vai sobrar no fim do mês. Abaixo está tudo o que mudei,
agrupado por assunto.

### 1. Uma pessoa só, uma senha só

- Saíram cadastro, login com Firebase, convites, grupos familiares (`householdId`), indicações,
  feedback e assinatura/pagamento do original.
- O acesso é uma senha única guardada como hash scrypt. A sessão fica em cookie `HttpOnly` e
  `SameSite=Strict`, dura 30 minutos e **não** é renovada pelo uso: quando acaba, a tela trava e pede a
  senha de novo sem perder o que estava aberto. O cabeçalho mostra o tempo restante.
- Depois de 5 senhas erradas, cada tentativa espera 30 s, dobrando até 15 min (gravado no banco, sobrevive a reinício).
- Toda rota de escrita exige o cabeçalho `X-Requested-With` (proteção contra CSRF).
- A senha é definida por linha de comando (`npm run set-password`); trocar a senha derruba todas as sessões.

### 2. Dados vindos do banco, não digitados

- Integração com o **Meu Pluggy** (gratuito, uso pessoal): cadastro o ID de cada conexão em **Conexões**
  e o Recta importa contas, saldos, cartões, faturas, transações e investimentos.
- Sem webhooks: o Recta consulta a Pluggy a cada 3 horas, ao iniciar e ao entrar no app, e só reimporta
  quando a Pluggy tem dados mais novos. Cada tentativa vira um registro de sincronização visível na tela.
- Importação idempotente: rodar de novo não duplica nada. Refazer uma conexão no Meu Pluggy (item novo)
  reaproveita as contas e o histórico.
- O que vem do banco (valor, data, conta, descrição) não pode ser editado; eu só classifico
  (categoria, Família, observações, como conta). Apagar uma transação do banco só a esconde.
- Lançamento manual em conta do Open Finance é recusado (o banco já manda os movimentos).
- Contas e cartões manuais continuam existindo para o que não está no Open Finance.

### 3. Modelo de dados novo e regras de dinheiro

- Backend reescrito com um esquema novo (sem migração de dados do original): valores com sinal em
  `Decimal`, datas de calendário sem fuso (o bug de uma compra no dia do fechamento cair em duas faturas
  não existe mais) e um registro de auditoria de cada alteração.
- **Cartão de crédito**: a compra conta como gasto **na data da compra**; o pagamento da fatura não é
  gasto, é uma transferência (`CARD_BILL_PAYMENT`). Faturas vêm do banco quando ele informa e são
  estimadas quando não informa.
- **Ligações automáticas** depois de cada sincronização: pagamento de fatura na conta ↔ crédito no cartão,
  transferência entre minhas contas (saída ↔ entrada), e estorno ↔ compra original (o estorno herda a
  categoria e abate o gasto certo). Ligações feitas por mim nunca são desfeitas pelo app.
- Cartões que dividem o mesmo limite (titular e adicional) são tratados como um limite só.
- Parcelas: planos de parcelamento com as parcelas futuras em cada fatura.
- Tirei as "alocações" do original; recorrências manuais viraram **previsões**.

### 4. Organização automática

- **Regras de categorização** por descrição (e faixa de valor), com prioridade. Quando corrijo a categoria
  do mesmo comerciante duas vezes, o app **aprende uma regra** e a aplica ao passado e ao futuro. Cada
  transação mostra de onde veio a categoria (banco, regra, aprendida ou eu).
- **"Novas transações"**: caixa de entrada com o que chegou desde a última vez, para classificar rápido.
- **"Pendências"**: o que o app não conseguiu resolver sozinho (ligações duvidosas, diferenças entre o
  saldo do banco e os movimentos importados, fatura do banco ≠ compras na fatura).
- **Séries recorrentes** encontradas no histórico (assinaturas, salário, contas fixas), com aviso de
  aumento de preço.
- **Insights**: gasto fora do normal por categoria, assinatura que subiu, possível cobrança duplicada,
  compromissos fixos acima da renda, renda que parou de chegar. Os importantes viram notificação.

### 5. Saber quanto vai sobrar

- Tela inicial reorganizada para celular: saldo nos bancos primeiro, depois contas, cartões, dívidas a
  vencer, valores a receber e calendário de gastos.
- **Projeção de caixa** dia a dia até o fim do mês e do mês seguinte: faturas a pagar, parcelas,
  financiamentos, recorrentes e minhas previsões.
- **Patrimônio**: saldos + investimentos + bens manuais (ex.: carro, com avaliações) − dívida dos cartões
  − financiamentos. Financiamento com parcela fixa reconhece sozinho os pagamentos pela descrição e
  calcula multa e juros quando atrasa.
- **Investimentos** importados do banco, com histórico diário. A "aplicação automática" da conta corrente
  não é contada duas vezes.
- **Fatura fechada em destaque**: selo de status (aberta, fechada, paga em parte, paga, vencida), aviso com
  fechamento, valor e vencimento, totais da fatura separados (parcelas, compras à vista, estornos, crédito
  da fatura anterior) e um separador por dia na lista.

### 6. Lançamentos pendentes (o que ainda não caiu)

A Pluggy atualiza uma vez por dia, então registro na hora o que já gastei e ainda não apareceu:

- Despesas, receitas, compras parceladas, transferências entre contas e pagamentos de fatura, com data de hoje ou anterior.
- Quando o banco manda a transação de mesmo valor, o pendente dá baixa sozinho; valor diferente só é sugerido.
- Pendentes **nunca** alteram os números do banco nem os relatórios; a home mostra o saldo do banco e o saldo esperado.
- Do último dia do mês ao dia 5 o app pergunta o que ficou sem resposta ("Ainda não caiu" ou
  "Remover"); o que sobra é limpo no dia 6.
- Baixa só com transação do banco: automática ou escolhida em "Ligar à transação".

### 7. Apple Pay pelo Atalhos do iPhone

- A automação "Transação" do app Atalhos manda cada aproximação para `POST /api/wallet/apple-pay`
  (campos `valor`, `estabelecimento`, `cartao`), com um token gerado na aba **Apple Pay**.
- Cada aproximação vira um pendente, que dá baixa quando o banco manda a compra. O horário de chegada é o
  horário da compra.
- Duplicata (mesmo cartão, valor e comerciante em 10 minutos) é ignorada. Sem retorno do banco em 7 dias
  aparece "talvez recusada"; em 15 dias é limpa (só se o banco já mandou dados depois).
- Aproximações que não dá para lançar (cartão desconhecido, sem valor, moeda estrangeira) esperam por mim nessa aba, e ao abrir o app um aviso mostra as compras novas.

### 8. Meus gastos × gastos da família

Parte das compras nos meus cartões é de pessoas da família. Para separar:

- Etiqueta **Família** em qualquer transação (e em regras).
- **Cartão da família**: um cartão inteiro conta como Família, e ainda posso marcar uma compra dele como "Meu".
  Desligar devolve as compras para Meus, menos as marcadas à mão ou por regra.
- Seletor **Meus · Família · Tudo** no topo da tela inicial (começa em Meus). Faturas, projeção, gastos do
  mês, calendário e parcelas seguem o modo. O dinheiro em caixa é o mesmo nos três.

### 9. Privacidade na tela

- Botão de olho em todas as páginas: **Ocultar valores** troca todos os valores por `R$ ••••`, como nos
  apps de banco (gráficos inclusos). A escolha fica guardada no aparelho.
- `npm run demo:seed -w apps/api` cria um banco de **demonstração** com dados inventados (o nome do banco
  precisa conter `demo`), para mostrar o app sem expor finanças reais.

### 10. Rodar em casa (Raspberry Pi)

- Backend e frontend num só repositório (monorepo npm) e num só processo em produção (a API serve o app).
- Imagem Docker arm64 gerada no computador (`npm run release`) e só executada no Pi; scripts de
  atualização com volta atrás, backup diário com rotação, restauração e verificação, e envio opcional
  do backup cifrado (age + rclone). Guia completo em [docs/DEPLOY-PI.md](docs/DEPLOY-PI.md).
- App instalável (PWA) com layout corrigido para celular; o service worker não guarda mais HTML como JS
  (causa de tela em branco).
- Feito para acesso pela rede privada (por exemplo, Tailscale); portas publicadas só em `127.0.0.1`.

### 11. Qualidade

- Testes automatizados com Vitest contra um Postgres real (320 testes): sincronização com uma Pluggy
  falsa, regras, faturas, ligações, pendentes, Apple Pay, posição e contrato da API usada pelo frontend.
- Tudo em português do Brasil na interface; o frontend manteve as traduções do original.

### Correções da revisão antes de abrir o código

- Uma resposta vazia da Pluggy para investimentos (falha momentânea) não zera mais as posições do patrimônio.
- Nova rota `GET /recurring-transactions/projections`: a aba "Transações futuras" chamava uma rota que não existia.
- `GET /accounts?includeInactive=false` trazia contas inativas (o texto "false" era lido como verdadeiro).
- CSV de transações e de relatórios: aspas e vírgulas não quebram mais colunas, valores saem como número
  (antes o relatório saía "R$ 1.234,56" e, com "Ocultar valores" ligado, "R$ ••••"), proteção contra
  fórmulas e acentos corretos no Excel.
- Relatórios: o anual agora compara com o ano anterior (que não era carregado), as tendências de 6 meses
  passaram a ter dados, o pagamento de fatura deixou de entrar no período de comparação, e a média mensal
  do ano corrente divide só pelos meses que já começaram.
- Sincronização manual e cadastro de conexão esperam até 10 minutos (antes a tela dava erro aos 30 s
  enquanto o servidor seguia importando).
- Aprender regra e detectar séries podem levar até 2 minutos no Pi (antes abortavam aos 20 s).
- Removidos scripts do `package.json` que apontavam para arquivos que não existem mais.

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
