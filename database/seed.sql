-- Contas de exemplo (senhas com hash bcryptjs):
-- ADMIN: admin@backtest.local / Admin123!
-- USER:  user@backtest.local  / User123!
INSERT INTO users (name, email, password_hash, role)
VALUES
  ('Administrador', 'admin@backtest.local', '$2a$10$Pe.5oEcv4FHntQDhTXQyAel4tLPyrGc/Q7F5Nw5nNEiFMRqAfdpuO', 'ADMIN'),
  ('Usuário Demo', 'user@backtest.local', '$2a$10$pwSXR4CTDw70Cxe2x7qoJOBSoTXrfqYDis.5bkhk4brmkoXA0iR6q', 'USER')
ON CONFLICT (email) DO NOTHING;

-- Ativos iniciais (cripto e ações)
INSERT INTO assets (ticker, name, market, currency)
VALUES
  ('BTC', 'Bitcoin', 'CRYPTO', 'USD'),
  ('ETH', 'Ethereum', 'CRYPTO', 'USD'),
  ('SPY', 'SPDR S&P 500 ETF', 'STOCK', 'USD'),
  ('AAPL', 'Apple Inc.', 'STOCK', 'USD')
ON CONFLICT (ticker) DO NOTHING;

-- 2 anos de candles diários realistas (2024-01-01 a 2025-12-31)
-- Cripto negocia 7 dias por semana; ações apenas dias úteis (segunda a sexta)
WITH asset_cfg(ticker, base_price, drift, vol, wave1, wave2, base_vol) AS (
  VALUES
    ('BTC',  42500.0, 0.00115, 0.028, 0.16, 0.09, 28000000000.0),
    ('ETH',   2280.0, 0.00075, 0.032, 0.20, 0.11, 14000000000.0),
    ('SPY',    472.0, 0.00038, 0.009, 0.06, 0.03,    68000000.0),
    ('AAPL',   185.0, 0.00045, 0.013, 0.09, 0.05,    52000000.0)
),
days AS (
  SELECT
    a.id AS asset_id,
    c.base_price,
    c.drift,
    c.vol,
    c.wave1,
    c.wave2,
    c.base_vol,
    gs::date AS candle_date,
    (gs::date - DATE '2024-01-01')::numeric AS t
  FROM assets a
  JOIN asset_cfg c ON c.ticker = a.ticker
  CROSS JOIN generate_series(DATE '2024-01-01', DATE '2025-12-31', INTERVAL '1 day') AS gs
  WHERE a.market = 'CRYPTO' OR EXTRACT(ISODOW FROM gs) <= 5
),
prices AS (
  SELECT
    asset_id,
    candle_date,
    base_vol,
    vol,
    t,
    GREATEST(
      1.0,
      base_price * EXP(
        drift * t
        + wave1 * SIN(t / 34.0 + asset_id)
        + wave2 * COS(t / 13.0 + asset_id * 1.7)
        + (vol * 1.4) * SIN(t * 0.87 + asset_id * 2.3)
        + (vol * 0.9) * COS(t * 1.63 + asset_id * 0.9)
      )
    ) AS raw_close
  FROM days
),
ohlc AS (
  SELECT
    asset_id,
    candle_date,
    COALESCE(LAG(raw_close) OVER (PARTITION BY asset_id ORDER BY candle_date), raw_close * 0.996) AS open_p,
    raw_close AS close_p,
    vol,
    base_vol,
    t
  FROM prices
)
INSERT INTO candles (asset_id, date, open, high, low, close, volume)
SELECT
  asset_id,
  candle_date,
  ROUND(open_p::numeric, 4),
  ROUND((GREATEST(open_p, close_p) * (1 + vol * (0.35 + 0.45 * ABS(SIN(t * 1.31 + asset_id)))))::numeric, 4),
  ROUND((LEAST(open_p, close_p) * (1 - vol * (0.35 + 0.45 * ABS(COS(t * 1.17 + asset_id)))))::numeric, 4),
  ROUND(close_p::numeric, 4),
  ROUND((base_vol * (0.75 + 0.50 * ABS(SIN(t * 0.53 + asset_id))))::numeric, 2)
FROM ohlc
ON CONFLICT (asset_id, date) DO NOTHING;

-- Estratégias de exemplo para o usuário demo
INSERT INTO strategies (user_id, name, type, params, description)
SELECT
  u.id,
  s.name,
  s.type,
  s.params::jsonb,
  s.description
FROM users u
CROSS JOIN (
  VALUES
    ('Cruzamento SMA 9/21', 'SMA', '{"shortPeriod": 9, "longPeriod": 21}', 'Compra quando a média curta cruza acima da longa e vende no cruzamento inverso.'),
    ('RSI Clássico 30/70', 'RSI', '{"period": 14, "oversold": 30, "overbought": 70}', 'Compra em sobrevenda (RSI abaixo de 30) e realiza lucro em sobrecompra (acima de 70).'),
    ('DCA Semanal', 'DCA', '{"intervalDays": 7, "amountPerBuy": 250}', 'Aporte recorrente de US$ 250 a cada 7 dias, independente do preço.')
) AS s(name, type, params, description)
WHERE u.email = 'user@backtest.local'
ON CONFLICT (user_id, name) DO NOTHING;
