# BacktestLab — Simulador de Backtesting de Cripto e Ações

Aplicação web full-stack para simular, comparar e exportar estratégias de investimento (**SMA**, **RSI** e **DCA**) frente ao benchmark **Buy & Hold** sobre dados históricos diários de criptomoedas e ações (`BTC`, `ETH`, `SPY`, `AAPL`).

Desenvolvido para a avaliação **A2 de Desenvolvimento Web I** e estruturado como ferramenta real de validação de estratégias e exportação de séries temporais em JSON para vídeos (Remotion).

---

## Stack e Arquitetura Enxuta

- **Backend:** Node.js (ESM) + Express 4 + `pg` (SQL puro, sem ORM) + `bcryptjs` + `jsonwebtoken` + `cookie-parser`
- **Banco de Dados:** PostgreSQL 16 (`database/schema.sql` e `database/seed.sql`)
- **Frontend:** HTML5 semântico, CSS3 responsivo (Editorial Dark Data Dashboard) e JavaScript puro com `fetch` e `Chart.js` via CDN
- **Testes:** `node:test` nativo em `tests/api.test.js`
- **Infraestrutura:** Docker + Docker Compose e suporte a HTTPS (certificado local ou proxy reverso/PaaS)

### Estrutura do Repositório

```text
BacktestingSite/
├── src/
│   ├── server.js      # Servidor Express/HTTPS, arquivos estáticos e handler global (404/500)
│   ├── db.js          # Pool pg + inicialização automática de schema.sql e seed.sql
│   ├── auth.js        # Cadastro, login, logout, hash bcrypt, JWT em cookie HttpOnly e middlewares 401/403
│   ├── backtest.js    # Motor matemático puro (SMA, RSI, DCA vs. Buy & Hold, ROI e Max Drawdown)
│   └── routes.js      # Rotas REST com validação no servidor e queries SQL diretas
├── public/
│   ├── index.html     # Simulador principal, KPIs, gráfico Chart.js, estratégias e histórico
│   ├── admin.html     # Painel administrativo de ativos e candles históricos
│   ├── styles.css     # Visual Editorial Dark (#0B0F17, tabular-nums, responsivo)
│   └── app.js         # Consumo da API via fetch, atualização do DOM e gráficos
├── database/
│   ├── schema.sql     # Criação das 5 tabelas, constraints UNIQUE e índices
│   └── seed.sql       # Seed idempotente: 2 usuários, 4 ativos, 2 anos de candles e 3 estratégias
├── tests/
│   └── api.test.js    # Testes unitários do motor e testes de integração da API REST
├── Dockerfile
├── docker-compose.yml
└── .env.example
```

---

## Banco de Dados

O PostgreSQL é inicializado automaticamente ao subir a aplicação (`initDb()` em `src/db.js`), executando `schema.sql` e `seed.sql` de forma idempotente (`ON CONFLICT DO NOTHING`):

| Tabela | Descrição |
| --- | --- |
| `users` | Usuários (`name`, `email` único, `password_hash` bcrypt, `role`: `USER` ou `ADMIN`) |
| `assets` | Ativos negociáveis (`ticker` único, `name`, `market`: `CRYPTO`/`STOCK`, `currency`) |
| `candles` | Cotações diárias OHLCV (`asset_id`, `date` único por ativo, `open`, `high`, `low`, `close`, `volume`) |
| `strategies` | Estratégias por usuário (`user_id` + `name` único, `type`: `SMA`/`RSI`/`DCA`, `params` JSONB) |
| `backtests` | Resultados salvos (métricas comparativas + `equity_curve` JSONB) |

**Dados offline garantidos:** o `seed.sql` gera **2 anos de histórico diário** (`2024-01-01` a `2025-12-31`) para `BTC` e `ETH` (7 dias/semana) e `SPY` e `AAPL` (dias úteis), eliminando dependência de API externa durante apresentações ao vivo.

---

## Como Executar com Docker Compose

```bash
docker compose up --build
```

A aplicação ficará disponível em **http://localhost:3000** (e o PostgreSQL em `localhost:5432`).

### Contas de Exemplo (Seed)

| Perfil | E-mail | Senha | Permissões |
| --- | --- | --- | --- |
| `USER` | `user@backtest.local` | `User123!` | CRUD das próprias estratégias, rodar/exportar/excluir seus backtests |
| `ADMIN` | `admin@backtest.local` | `Admin123!` | Tudo do `USER` + CRUD de ativos e candles em `/admin.html` |

---

## Testes Automatizados

Com o banco do Docker rodando (`docker compose up -d db`), execute a suíte completa (`node:test`):

```bash
npm test
```

A suíte em `tests/api.test.js` valida o motor matemático (`SMA`, `RSI`, `DCA`) e todos os fluxos da API REST, incluindo os códigos de status `200`, `201`, `204`, `400`, `401`, `403`, `404` e `409`, removendo os registros temporários ao final.

---

## Endpoints da API REST

### Saúde e Autenticação

| Método | Rota | Acesso | Códigos | Descrição |
| --- | --- | --- | --- | --- |
| `GET` | `/api/health` | Público | `200`, `500` | Status da aplicação e contagem de registros no banco |
| `POST` | `/api/auth/register` | Público | `201`, `400`, `409` | Cadastra usuário `USER` com hash `bcryptjs` e cookie `HttpOnly` |
| `POST` | `/api/auth/login` | Público | `200`, `400`, `401` | Autentica credenciais e emite JWT em cookie `HttpOnly` |
| `POST` | `/api/auth/logout` | Público | `204` | Remove o cookie de sessão |
| `GET` | `/api/auth/me` | Autenticado | `200`, `401` | Retorna o perfil do usuário logado |

### Ativos e Candles

| Método | Rota | Acesso | Códigos | Descrição |
| --- | --- | --- | --- | --- |
| `GET` | `/api/assets` | Público | `200` | Lista ativos com quantidade de candles e último fechamento |
| `GET` | `/api/assets/:id/candles` | Público | `200`, `400`, `404` | Lista série histórica OHLCV (aceita `?startDate=&endDate=`) |
| `POST` | `/api/assets` | `ADMIN` | `201`, `400`, `401`, `403`, `409` | Cria novo ativo |
| `PUT` | `/api/assets/:id` | `ADMIN` | `200`, `400`, `401`, `403`, `404`, `409` | Atualiza dados de um ativo |
| `DELETE` | `/api/assets/:id` | `ADMIN` | `204`, `400`, `401`, `403`, `404` | Remove ativo e candles vinculados |
| `POST` | `/api/assets/:id/candles` | `ADMIN` | `201`, `400`, `401`, `403`, `404` | Insere ou atualiza candle(s) diário(s) validando OHLC |

### Estratégias e Backtests

| Método | Rota | Acesso | Códigos | Descrição |
| --- | --- | --- | --- | --- |
| `GET` | `/api/strategies` | Autenticado | `200`, `401` | Lista estratégias do usuário |
| `GET` | `/api/strategies/:id` | Dono / `ADMIN` | `200`, `401`, `403`, `404` | Detalhes de uma estratégia |
| `POST` | `/api/strategies` | Autenticado | `201`, `400`, `401`, `409` | Cria estratégia (`SMA`, `RSI` ou `DCA`) |
| `PUT` | `/api/strategies/:id` | Dono / `ADMIN` | `200`, `400`, `401`, `403`, `404`, `409` | Edita estratégia |
| `DELETE` | `/api/strategies/:id` | Dono / `ADMIN` | `204`, `401`, `403`, `404` | Remove estratégia |
| `GET` | `/api/backtests` | Autenticado | `200`, `401` | Lista histórico de simulações do usuário |
| `GET` | `/api/backtests/:id` | Dono / `ADMIN` | `200`, `401`, `403`, `404` | Retorna backtest completo com curva diária |
| `POST` | `/api/backtests` | Autenticado | `201`, `400`, `401`, `403`, `404` | Executa backtest e salva resultado |
| `GET` | `/api/backtests/:id/export` | Dono / `ADMIN` | `200`, `401`, `403`, `404` | Exporta JSON estruturado para gráficos/vídeos (`?download=1`) |
| `DELETE` | `/api/backtests/:id` | Dono / `ADMIN` | `204`, `401`, `403`, `404` | Exclui backtest |

### Formato do JSON Exportado (`/api/backtests/:id/export`)

```json
{
  "schemaVersion": "1.0",
  "exportedAt": "2026-12-07T18:00:00.000Z",
  "backtestId": 1,
  "asset": { "ticker": "BTC", "name": "Bitcoin", "market": "CRYPTO", "currency": "USD" },
  "strategy": { "name": "Cruzamento SMA 9/21", "type": "SMA", "params": { "shortPeriod": 9, "longPeriod": 21 } },
  "period": { "startDate": "2024-01-01", "endDate": "2025-12-31", "dataPoints": 731 },
  "metrics": {
    "initialCapital": 10000,
    "finalBalance": 19840.25,
    "roiPercent": 98.4,
    "buyHoldFinal": 21761.32,
    "buyHoldRoiPercent": 117.61,
    "outperformancePercent": -19.21,
    "maxDrawdownPercent": 16.4,
    "totalTrades": 24
  },
  "series": [
    { "date": "2024-01-01", "price": 42500, "strategy": 10000, "buyHold": 10000, "signal": null }
  ]
}
```

---

## Segurança e Autenticação

- **Hash de senhas:** `bcryptjs` com salt (custo 10) — nenhuma senha é armazenada ou retornada em texto puro.
- **Sessão stateless segura:** JWT assinado enviado em cookie `HttpOnly` com `SameSite=Lax` e flag `Secure` habilitada automaticamente em conexões HTTPS (incluindo atrás de proxy reverso via `trust proxy` e `X-Forwarded-Proto`).
- **Autorização em duas camadas:** rotas administrativas exigem `role === 'ADMIN'` (`403 Forbidden`), e estratégias/backtests verificam a posse `user_id === req.user.id` (`403 Forbidden`).

---

## Acesso via HTTPS e Deploy

O servidor (`src/server.js`) suporta **HTTPS** de duas formas:

### Opção 1 — Deploy público com HTTPS automático (Render / Railway / Fly.io)
1. Suba o repositório no GitHub e crie um **Web Service** (usando o `Dockerfile` ou `npm start`) + um banco **PostgreSQL** gerenciado.
2. Configure as variáveis de ambiente:
   - `DATABASE_URL` (fornecida pelo serviço PostgreSQL)
   - `DATABASE_SSL=true`
   - `JWT_SECRET` (chave longa e aleatória)
   - `NODE_ENV=production`
3. A plataforma fornece certificado TLS/HTTPS automático; o Express reconhece o proxy via `app.set('trust proxy', 1)` e marca o cookie de sessão como `Secure`.

### Opção 2 — HTTPS local com certificado (`mkcert` ou OpenSSL)
1. Gere um certificado local na pasta `certs/` (ignorada pelo `.gitignore`):
   ```bash
   mkdir -p certs
   mkcert -key-file certs/localhost-key.pem -cert-file certs/localhost.pem localhost 127.0.0.1
   ```
   *(Alternativa com OpenSSL autoassinado: `openssl req -x509 -newkey rsa:2048 -nodes -keyout certs/localhost-key.pem -out certs/localhost.pem -days 365 -subj "/CN=localhost"`)*
2. Defina no `.env` (ou na linha de comando) com o PostgreSQL rodando:
   ```env
   DATABASE_URL=postgres://backtest:backtest123@localhost:5432/backtesting
   TLS_KEY_PATH=./certs/localhost-key.pem
   TLS_CERT_PATH=./certs/localhost.pem
   ```
3. Inicie com `npm start` e acesse **https://localhost:3000**.
