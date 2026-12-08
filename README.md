# BacktestLab

Aplicação web de backtesting de estratégias de investimento (**SMA**, **RSI** e **DCA**) comparadas ao **Buy & Hold**, usando histórico diário de criptomoedas e ações (`BTC`, `ETH`, `SPY` e `AAPL`).

O projeto foi desenvolvido para a disciplina de **Desenvolvimento Web I (A2)** e também serve como ferramenta para testar estratégias e exportar os resultados em JSON para gerar gráficos em vídeo (Remotion).

**Deploy (HTTPS):** _adicione aqui a URL após publicar no Render/Railway_

---

## Pré-requisitos

Antes de rodar o projeto localmente, tenha instalado na máquina:

- **Git** — para clonar o repositório.
- **Docker Desktop** (com `docker compose`) — sobe automaticamente a aplicação Node.js e o banco PostgreSQL.
- **Node.js 20+** _(opcional)_ — necessário apenas se você quiser executar os testes automatizados (`npm test`) direto no seu terminal.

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

Na inicialização, o servidor espera o PostgreSQL ficar pronto e executa automaticamente `database/schema.sql` (criação das tabelas) e `database/seed.sql` (carga inicial de usuários, ativos, 2 anos de candles diários e estratégias de exemplo).

3. Acesse no navegador: **http://localhost:3000**

Para derrubar os containers quando terminar:

```bash
docker compose down
```

### Contas de exemplo (já criadas no seed)

| Perfil | E-mail | Senha | O que pode fazer |
| --- | --- | --- | --- |
| `USER` | `user@backtest.local` | `User123!` | Criar/editar/excluir suas estratégias, rodar backtests e exportar JSON |
| `ADMIN` | `admin@backtest.local` | `Admin123!` | Tudo do `USER` + gerenciar ativos e candles em `/admin.html` |

---

## Rodando os testes automatizados

Com o banco do Docker rodando (`docker compose up -d db`), instale as dependências e execute os testes nativos (`node:test`):

```bash
npm install
npm test
```

O arquivo `tests/api.test.js` testa o motor matemático das estratégias (`SMA`, `RSI` e `DCA`) e os principais fluxos da API REST contra o PostgreSQL, cobrindo os códigos `200`, `201`, `204`, `400`, `401`, `403`, `404` e `409`. Todos os dados criados durante o teste são removidos ao final.

---

## Stack e estrutura do projeto

- **Backend:** Node.js (ESM), Express, `pg` (SQL puro), `bcryptjs`, `jsonwebtoken` e `cookie-parser`
- **Banco de dados:** PostgreSQL 16
- **Frontend:** HTML5 semântico, CSS3 responsivo e JavaScript puro (`fetch` + `Chart.js` via CDN)
- **Testes:** `node:test` nativo

```text
BacktestingSite/
├── src/
│   ├── server.js      # Configuração do Express, arquivos estáticos e tratamento de erros (400/404/500)
│   ├── db.js          # Pool de conexão com PostgreSQL e inicialização de schema.sql + seed.sql
│   ├── auth.js        # Cadastro, login, logout, hash bcrypt, cookie HttpOnly e middlewares 401/403
│   ├── backtest.js    # Cálculo das estratégias SMA, RSI e DCA vs. Buy & Hold
│   └── routes.js      # Rotas REST com validação dos dados e queries SQL
├── public/
│   ├── index.html     # Tela principal (login, KPIs, gráfico, simulador, estratégias e histórico)
│   ├── admin.html     # Painel administrativo de ativos e candles
│   ├── styles.css     # Estilos responsivos (tema dark)
│   └── app.js         # Chamadas fetch, manipulação do DOM e gráfico Chart.js
├── database/
│   ├── schema.sql     # Definição das tabelas e índices
│   └── seed.sql       # Dados iniciais (2 anos de candles diários para BTC, ETH, SPY e AAPL)
├── tests/
│   └── api.test.js    # Testes unitários e de integração da API
├── Dockerfile
├── docker-compose.yml
└── .env.example
```

---

## Banco de dados

O banco possui 5 tabelas relacionais:

- `users`: contas de usuário com senha em hash `bcryptjs` e coluna `role` (`USER` ou `ADMIN`).
- `assets`: ativos disponíveis (`ticker` único, nome, mercado `CRYPTO`/`STOCK` e moeda).
- `candles`: preços diários (`open`, `high`, `low`, `close`, `volume`) com chave única por `(asset_id, date)`.
- `strategies`: estratégias cadastradas por usuário (`SMA`, `RSI`, `DCA`) com parâmetros em `JSONB` e nome único por usuário.
- `backtests`: histórico de simulações com ROI, saldo final, comparação com Buy & Hold, drawdown máximo, total de trades e a curva diária (`equity_curve`) em `JSONB`.

Os 2 anos de candles (`2024-01-01` a `2025-12-31`) ficam gravados diretamente no `seed.sql` (7 dias por semana para cripto e dias úteis para ações), evitando que a aplicação dependa de API externa fora do ar ou limite de requisições.

---

## Autenticação e controle de acesso

- As senhas são armazenadas com hash `bcryptjs` (custo 10), nunca em texto puro.
- No login ou cadastro, o servidor assina um JWT e envia em um cookie `HttpOnly` (`SameSite=Lax`, com `Secure` ativo automaticamente em HTTPS).
- Rotas protegidas exigem o middleware `requireAuth` (retorna `401` sem sessão válida).
- Rotas de gestão de ativos/candles exigem `requireAdmin` (retorna `403` para contas `USER`), e estratégias/backtests validam se o recurso pertence ao usuário autenticado (`403`).

---

## Endpoints da API

### Saúde e Autenticação
- `GET /api/health` — verifica conexão com o PostgreSQL (`200`, `500`)
- `POST /api/auth/register` — cria conta `USER` (`201`, `400`, `409`)
- `POST /api/auth/login` — autentica e grava cookie `HttpOnly` (`200`, `400`, `401`)
- `POST /api/auth/logout` — limpa o cookie de sessão (`204`)
- `GET /api/auth/me` — retorna o usuário autenticado (`200`, `401`)

### Ativos e Candles
- `GET /api/assets` — lista ativos com resumo do histórico (`200`)
- `GET /api/assets/:id/candles` — retorna candles do ativo com filtro opcional `?startDate=&endDate=` (`200`, `400`, `404`)
- `POST /api/assets` — cria ativo, apenas `ADMIN` (`201`, `400`, `401`, `403`, `409`)
- `PUT /api/assets/:id` — atualiza ativo, apenas `ADMIN` (`200`, `400`, `401`, `403`, `404`, `409`)
- `DELETE /api/assets/:id` — remove ativo, apenas `ADMIN` (`204`, `401`, `403`, `404`)
- `POST /api/assets/:id/candles` — adiciona ou atualiza candle(s) validando OHLC, apenas `ADMIN` (`201`, `400`, `401`, `403`, `404`)

### Estratégias e Backtests
- `GET /api/strategies` — lista estratégias do usuário (`200`, `401`)
- `GET /api/strategies/:id` — busca uma estratégia (`200`, `401`, `403`, `404`)
- `POST /api/strategies` — cria estratégia validando parâmetros (`201`, `400`, `401`, `409`)
- `PUT /api/strategies/:id` — edita estratégia (`200`, `400`, `401`, `403`, `404`, `409`)
- `DELETE /api/strategies/:id` — exclui estratégia (`204`, `401`, `403`, `404`)
- `GET /api/backtests` — lista histórico de backtests do usuário (`200`, `401`)
- `GET /api/backtests/:id` — retorna um backtest completo com curva diária (`200`, `401`, `403`, `404`)
- `POST /api/backtests` — executa o backtest e salva no banco (`201`, `400`, `401`, `403`, `404`)
- `GET /api/backtests/:id/export` — exporta JSON estruturado (`asset`, `strategy`, `period`, `metrics` e `series`) pronto para gráficos/Remotion; aceita `?download=1` (`200`, `401`, `403`, `404`)
- `DELETE /api/backtests/:id` — exclui backtest (`204`, `401`, `403`, `404`)

---

## Variáveis de ambiente

Veja [.env.example](.env.example) para referência completa. Em produção (Render/Railway), configure:

- `DATABASE_URL` — string de conexão do PostgreSQL
- `DATABASE_SSL=true` — habilita SSL na conexão com o banco gerenciado
- `JWT_SECRET` — chave secreta para assinatura dos tokens
- `NODE_ENV=production`
