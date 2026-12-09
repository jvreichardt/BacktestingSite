# BacktestLab

Aplicação web de backtesting de estratégias de investimento (**SMA_CROSS**, **EMA_CROSS**, **RSI**, **BOLLINGER**, **DONCHIAN** e **DCA**) comparadas ao **Buy & Hold**, usando histórico diário real de criptomoedas e ações (`BTC`, `ETH`, `SOL`, `SPY` e `AAPL`) até dezembro de 2026.

O projeto foi desenvolvido para a disciplina de **Desenvolvimento Web I (A2)** e também funciona como ferramenta real para validar estratégias com taxa, stop-loss, gráfico interativo de candles e exportação em JSON para vídeos (Remotion).

**Deploy (HTTPS):** https://backtestlab-dl9h.onrender.com/

---

## Pré-requisitos

Antes de rodar o projeto localmente, tenha instalado na máquina:

- **Git** — para clonar o repositório.
- **Docker Desktop** (com `docker compose`) — sobe automaticamente a aplicação Node.js e o banco PostgreSQL.
- **Node.js 20+** _(opcional)_ — necessário para rodar os testes automatizados (`npm test`) ou atualizar o `seed.sql` com o script gerador.

---

## Como rodar o projeto

1. Clone o repositório e entre na pasta:

```bash
git clone https://github.com/jvreichardt/BacktestingSite.git
cd BacktestingSite
```

2. Suba a aplicação e o banco PostgreSQL com Docker Compose:

```bash
docker compose up --build
```

Na inicialização, o servidor espera o PostgreSQL ficar pronto e executa automaticamente `database/schema.sql` (tabelas e migrações idempotentes) e `database/seed.sql` (usuários, 5 ativos, ~5.000 candles diários reais até dez/2026 e 6 estratégias de exemplo).

3. Acesse no navegador: **http://localhost:3000**

Para derrubar os containers quando terminar:

```bash
docker compose down
```

### Contas de exemplo (já criadas no seed)

| Perfil | E-mail | Senha | O que pode fazer |
| --- | --- | --- | --- |
| `USER` | `user@backtest.local` | `User123!` | Criar/editar/excluir suas estratégias, rodar backtests e exportar JSON |
| `ADMIN` | `admin@backtest.local` | `Admin123!` | Tudo do `USER` + gerenciar ativos, sincronizar candles reais e editar histórico em `/admin.html` |

---

## Rodando os testes automatizados

Com o banco do Docker rodando (`docker compose up -d db`), instale as dependências e execute os testes nativos (`node:test`):

```bash
npm install
npm test
```

O arquivo `tests/api.test.js` testa as 6 estratégias, taxas, stop-loss, trades/markers e todos os fluxos da API REST contra o PostgreSQL (`200`, `201`, `204`, `400`, `401`, `403`, `404` e `409`), sem depender de rede externa.

---

## Stack e estrutura do projeto

- **Backend:** Node.js (ESM), Express, `pg` (SQL puro), `bcryptjs`, `jsonwebtoken` e `cookie-parser`
- **Banco de dados:** PostgreSQL 16
- **Frontend:** HTML5 semântico, CSS3 responsivo e JavaScript puro (`fetch` + **TradingView Lightweight Charts v4.2.0** via CDN)
- **Testes:** `node:test` nativo

```text
BacktestingSite/
├── src/
│   ├── server.js      # Configuração do Express, trust proxy, arquivos estáticos e tratamento de erros (400/404/500)
│   ├── db.js          # Pool de conexão com PostgreSQL e inicialização de schema.sql + seed.sql
│   ├── auth.js        # Cadastro, login, logout, hash bcrypt, cookie HttpOnly e middlewares 401/403
│   ├── backtest.js    # Motor puro das 6 estratégias (SMA, EMA, RSI, Bollinger, Donchian, DCA), taxas e stop-loss
│   └── routes.js      # Rotas REST com validação no servidor, sync de candles e queries SQL
├── public/
│   ├── index.html     # Workspace lado a lado: simulador guiado, quadro explicativo, KPIs e 3 abas interativas
│   ├── admin.html     # Painel administrativo de ativos, botão de sincronização real e inserção manual de candle
│   ├── styles.css     # Estilos responsivos (tema dark, Inter + JetBrains Mono)
│   └── app.js         # Chamadas fetch, DOM e gráficos interativos com Lightweight Charts v4.2.0
├── database/
│   ├── schema.sql     # Definição das 5 tabelas e índices
│   └── seed.sql       # Dados reais (~1.000 candles/ativo até dez/2026) com ON CONFLICT DO NOTHING
├── scripts/
│   └── generate-seed.mjs # Script pontual para regenerar o seed.sql com dados reais (Binance Vision / Yahoo)
├── tests/
│   └── api.test.js    # Testes unitários e de integração da API
├── Dockerfile
├── docker-compose.yml
└── .env.example
```

---

## Banco de dados e dados reais offline

O banco possui 5 tabelas relacionais:

- `users`: contas com senha em hash `bcryptjs` e perfil `role` (`USER` ou `ADMIN`).
- `assets`: ativos (`BTC`, `ETH`, `SOL`, `SPY`, `AAPL`) com `ticker` único, mercado (`CRYPTO`/`STOCK`) e moeda.
- `candles`: preços diários reais (`open`, `high`, `low`, `close`, `volume`) com chave única `(asset_id, date)`.
- `strategies`: estratégias por usuário (`SMA_CROSS`, `EMA_CROSS`, `RSI`, `BOLLINGER`, `DONCHIAN`, `DCA`) com parâmetros + `feePercent` e `stopLossPercent` em `JSONB`.
- `backtests`: simulações salvas com métricas, `equity_curve` e `trades` em `JSONB`.

Os candles reais já ficam gravados no `seed.sql` (gerado via `scripts/generate-seed.mjs`), garantindo que a aplicação nunca falhe se uma API externa estiver indisponível — e o perfil `ADMIN` ainda pode atualizar o histórico sob demanda clicando em **Sincronizar Histórico Real**.

---

## Autenticação e controle de acesso

- Senhas salvas com hash `bcryptjs` (custo 10), nunca em texto puro.
- Login e cadastro emitem JWT em cookie `HttpOnly` (`SameSite=Lax`, com `Secure` automático em HTTPS via `trust proxy`).
- Rotas protegidas exigem `requireAuth` (`401`), rotas administrativas exigem `requireAdmin` (`403`) e estratégias/backtests validam a posse `user_id === req.user.id` (`403`).

---

## Endpoints da API

### Saúde e Autenticação
- `GET /api/health` — verifica conexão com o PostgreSQL e contagens (`200`, `500`)
- `POST /api/auth/register` — cria conta `USER` (`201`, `400`, `409`)
- `POST /api/auth/login` — autentica e grava cookie `HttpOnly` (`200`, `400`, `401`)
- `POST /api/auth/logout` — limpa o cookie de sessão (`204`)
- `GET /api/auth/me` — retorna o usuário autenticado (`200`, `401`)

### Ativos e Candles
- `GET /api/assets` — lista ativos com último preço e data do último candle (`200`)
- `GET /api/assets/:id/candles` — retorna candles OHLCV com filtro `?startDate=&endDate=` (`200`, `400`, `404`)
- `POST /api/assets` — cria ativo, apenas `ADMIN` (`201`, `400`, `401`, `403`, `409`)
- `PUT /api/assets/:id` — atualiza ativo, apenas `ADMIN` (`200`, `400`, `401`, `403`, `404`, `409`)
- `DELETE /api/assets/:id` — remove ativo, apenas `ADMIN` (`204`, `401`, `403`, `404`)
- `POST /api/assets/:id/sync` — sincroniza candles reais recentes via Binance Vision / Yahoo Finance, apenas `ADMIN` (`200`, `400`, `401`, `403`, `404`)
- `POST /api/assets/:id/candles` — insere ou atualiza candle(s) manualmente validando OHLC, apenas `ADMIN` (`201`, `400`, `401`, `403`, `404`)

### Estratégias e Backtests
- `GET /api/strategies` — lista estratégias do usuário (`200`, `401`)
- `GET /api/strategies/:id` — busca uma estratégia (`200`, `401`, `403`, `404`)
- `POST /api/strategies` — cria estratégia validando parâmetros, taxa e stop-loss (`201`, `400`, `401`, `409`)
- `PUT /api/strategies/:id` — edita estratégia (`200`, `400`, `401`, `403`, `404`, `409`)
- `DELETE /api/strategies/:id` — exclui estratégia (`204`, `401`, `403`, `404`)
- `GET /api/backtests` — lista histórico de simulações do usuário (`200`, `401`)
- `GET /api/backtests/:id` — retorna backtest completo com `equity_curve`, `trades` e `markers` (`200`, `401`, `403`, `404`)
- `POST /api/backtests` — executa simulação e salva no banco (`201`, `400`, `401`, `403`, `404`)
- `GET /api/backtests/:id/export` — exporta JSON estruturado (`asset`, `strategy`, `period`, `metrics`, `markers`, `trades` e `series`) pronto para vídeos/Remotion; aceita `?download=1` (`200`, `401`, `403`, `404`)
- `DELETE /api/backtests/:id` — exclui backtest (`204`, `401`, `403`, `404`)

---

## Variáveis de ambiente

Veja [.env.example](.env.example). Em produção (Render/Railway), configure:

- `DATABASE_URL` — string de conexão do PostgreSQL
- `DATABASE_SSL=true` — habilita SSL na conexão com o banco gerenciado
- `JWT_SECRET` — chave secreta para assinatura dos tokens
- `NODE_ENV=production`
