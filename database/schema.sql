CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  email VARCHAR(160) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role VARCHAR(10) NOT NULL DEFAULT 'USER' CHECK (role IN ('USER', 'ADMIN')),
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS assets (
  id SERIAL PRIMARY KEY,
  ticker VARCHAR(16) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  market VARCHAR(16) NOT NULL CHECK (market IN ('CRYPTO', 'STOCK')),
  currency VARCHAR(8) NOT NULL DEFAULT 'USD',
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS candles (
  id SERIAL PRIMARY KEY,
  asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  open NUMERIC(14, 4) NOT NULL,
  high NUMERIC(14, 4) NOT NULL,
  low NUMERIC(14, 4) NOT NULL,
  close NUMERIC(14, 4) NOT NULL,
  volume NUMERIC(18, 2) NOT NULL DEFAULT 0,
  UNIQUE (asset_id, date)
);

CREATE TABLE IF NOT EXISTS strategies (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL,
  type VARCHAR(20) NOT NULL CHECK (type IN ('SMA_CROSS', 'EMA_CROSS', 'RSI', 'BOLLINGER', 'DONCHIAN', 'DCA')),
  params JSONB NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, name)
);

CREATE TABLE IF NOT EXISTS backtests (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  strategy_id INTEGER NOT NULL REFERENCES strategies(id) ON DELETE CASCADE,
  asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  initial_capital NUMERIC(14, 2) NOT NULL,
  final_balance NUMERIC(14, 2) NOT NULL,
  roi_percent NUMERIC(10, 2) NOT NULL,
  buy_hold_final NUMERIC(14, 2) NOT NULL,
  buy_hold_roi_percent NUMERIC(10, 2) NOT NULL,
  max_drawdown_percent NUMERIC(10, 2) NOT NULL,
  total_trades INTEGER NOT NULL DEFAULT 0,
  equity_curve JSONB NOT NULL,
  trades JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Migração idempotente para bancos já criados em versões anteriores
ALTER TABLE strategies ALTER COLUMN type TYPE VARCHAR(20);
ALTER TABLE strategies DROP CONSTRAINT IF EXISTS strategies_type_check;
UPDATE strategies SET type = 'SMA_CROSS' WHERE type = 'SMA';
ALTER TABLE strategies
  ADD CONSTRAINT strategies_type_check
  CHECK (type IN ('SMA_CROSS', 'EMA_CROSS', 'RSI', 'BOLLINGER', 'DONCHIAN', 'DCA'));

ALTER TABLE backtests ADD COLUMN IF NOT EXISTS trades JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS idx_candles_asset_date ON candles (asset_id, date);
CREATE INDEX IF NOT EXISTS idx_backtests_user_created ON backtests (user_id, created_at DESC);
