import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const seedPath = path.join(rootDir, 'database', 'seed.sql');

const BINANCE_ASSETS = [
  { ticker: 'BTC', symbol: 'BTCUSDT', name: 'Bitcoin', market: 'CRYPTO', currency: 'USD' },
  { ticker: 'ETH', symbol: 'ETHUSDT', name: 'Ethereum', market: 'CRYPTO', currency: 'USD' },
  { ticker: 'SOL', symbol: 'SOLUSDT', name: 'Solana', market: 'CRYPTO', currency: 'USD' },
];

const STOCK_ASSETS = [
  { ticker: 'SPY', symbol: 'SPY', name: 'SPDR S&P 500 ETF', market: 'STOCK', currency: 'USD', fallbackBase: 470, fallbackDrift: 0.00042, fallbackVol: 0.009, fallbackVolBase: 68000000 },
  { ticker: 'AAPL', symbol: 'AAPL', name: 'Apple Inc.', market: 'STOCK', currency: 'USD', fallbackBase: 185, fallbackDrift: 0.00046, fallbackVol: 0.013, fallbackVolBase: 52000000 },
];

function formatDateUtc(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function round(n, decimals = 4) {
  const factor = 10 ** decimals;
  return Math.round(n * factor) / factor;
}

async function fetchBinanceCandles(symbol, limit = 1000) {
  const url = `https://data-api.binance.vision/api/v3/klines?symbol=${symbol}&interval=1d&limit=${limit}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'BacktestLab-Seed/1.0' } });
  if (!res.ok) {
    throw new Error(`Binance ${symbol} falhou com HTTP ${res.status}`);
  }
  const rows = await res.json();
  return rows.map((r) => {
    const open = round(Number(r[1]), 4);
    const high = round(Number(r[2]), 4);
    const low = round(Number(r[3]), 4);
    const close = round(Number(r[4]), 4);
    const volume = round(Number(r[5]), 2);
    return {
      date: formatDateUtc(r[0]),
      open,
      high: Math.max(high, open, close),
      low: Math.min(low, open, close),
      close,
      volume,
    };
  });
}

async function fetchYahooCandles(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?range=4y&interval=1d`;
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      Accept: 'application/json',
    },
  });
  if (!res.ok) {
    throw new Error(`Yahoo ${symbol} falhou com HTTP ${res.status}`);
  }
  const json = await res.json();
  const result = json?.chart?.result?.[0];
  const timestamps = result?.timestamp || [];
  const quote = result?.indicators?.quote?.[0];
  if (!timestamps.length || !quote) {
    throw new Error(`Yahoo ${symbol} sem dados de candles`);
  }

  const candles = [];
  for (let i = 0; i < timestamps.length; i++) {
    const o = Number(quote.open?.[i]);
    const h = Number(quote.high?.[i]);
    const l = Number(quote.low?.[i]);
    const c = Number(quote.close?.[i]);
    const v = Number(quote.volume?.[i] ?? 0);
    if (![o, h, l, c].every((x) => Number.isFinite(x) && x > 0)) continue;

    const open = round(o, 4);
    const close = round(c, 4);
    const high = round(Math.max(h, open, close), 4);
    const low = round(Math.min(l, open, close), 4);
    candles.push({
      date: formatDateUtc(timestamps[i] * 1000),
      open,
      high,
      low,
      close,
      volume: Number.isFinite(v) && v >= 0 ? round(v, 2) : 0,
    });
  }

  // Remove possíveis datas duplicadas mantendo a última ocorrência e limita aos últimos ~1000 dias úteis
  const byDate = new Map();
  for (const candle of candles) byDate.set(candle.date, candle);
  return [...byDate.values()].slice(-1000);
}

function generateFallbackStockCandles(cfg, endDateStr) {
  const candles = [];
  const start = new Date('2024-01-02T00:00:00Z');
  const end = new Date(`${endDateStr}T00:00:00Z`);
  let prevClose = cfg.fallbackBase;
  let t = 0;
  const seedShift = cfg.ticker === 'SPY' ? 1.1 : 2.7;

  for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    const rawClose = Math.max(
      1,
      cfg.fallbackBase *
        Math.exp(
          cfg.fallbackDrift * t +
            0.07 * Math.sin(t / 35 + seedShift) +
            0.035 * Math.cos(t / 14 + seedShift * 1.4) +
            cfg.fallbackVol * Math.sin(t * 0.91 + seedShift * 2.1)
        )
    );
    const open = round(prevClose, 4);
    const close = round(rawClose, 4);
    const high = round(Math.max(open, close) * (1 + cfg.fallbackVol * (0.4 + 0.4 * Math.abs(Math.sin(t * 1.2)))), 4);
    const low = round(Math.min(open, close) * (1 - cfg.fallbackVol * (0.4 + 0.4 * Math.abs(Math.cos(t * 1.1)))), 4);
    const volume = round(cfg.fallbackVolBase * (0.75 + 0.5 * Math.abs(Math.sin(t * 0.5))), 2);
    candles.push({ date: d.toISOString().slice(0, 10), open, high, low, close, volume });
    prevClose = close;
    t++;
  }
  return candles;
}

function buildCandleInsertBlock(ticker, candles) {
  const values = candles
    .map(
      (c) =>
        `  ('${c.date}', ${c.open}, ${c.high}, ${c.low}, ${c.close}, ${c.volume})`
    )
    .join(',\n');

  return `-- Histórico real de ${ticker} (${candles.length} candles: ${candles[0].date} a ${candles[candles.length - 1].date})
INSERT INTO candles (asset_id, date, open, high, low, close, volume)
SELECT a.id, v.date::date, v.open, v.high, v.low, v.close, v.volume
FROM assets a
CROSS JOIN (VALUES
${values}
) AS v(date, open, high, low, close, volume)
WHERE a.ticker = '${ticker}'
ON CONFLICT (asset_id, date) DO NOTHING;`;
}

async function main() {
  const allSeries = [];

  for (const asset of BINANCE_ASSETS) {
    console.log(`Buscando candles reais da Binance para ${asset.ticker} (${asset.symbol})...`);
    const candles = await fetchBinanceCandles(asset.symbol, 1000);
    console.log(`  -> ${candles.length} candles (${candles[0].date} até ${candles[candles.length - 1].date})`);
    allSeries.push({ ticker: asset.ticker, candles });
  }

  const latestCryptoDate = allSeries[0].candles[allSeries[0].candles.length - 1].date;

  for (const asset of STOCK_ASSETS) {
    try {
      console.log(`Buscando candles reais do Yahoo Finance para ${asset.ticker}...`);
      const candles = await fetchYahooCandles(asset.symbol);
      console.log(`  -> ${candles.length} candles (${candles[0].date} até ${candles[candles.length - 1].date})`);
      allSeries.push({ ticker: asset.ticker, candles });
    } catch (err) {
      console.warn(`  -> Yahoo indisponível para ${asset.ticker} (${err.message}), usando fallback até ${latestCryptoDate}`);
      const candles = generateFallbackStockCandles(asset, latestCryptoDate);
      allSeries.push({ ticker: asset.ticker, candles });
    }
  }

  const sql = `-- Contas de exemplo (senhas com hash bcryptjs):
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
  ('SOL', 'Solana', 'CRYPTO', 'USD'),
  ('SPY', 'SPDR S&P 500 ETF', 'STOCK', 'USD'),
  ('AAPL', 'Apple Inc.', 'STOCK', 'USD')
ON CONFLICT (ticker) DO NOTHING;

-- Candles diários históricos (gerados via scripts/generate-seed.mjs)
${allSeries.map((s) => buildCandleInsertBlock(s.ticker, s.candles)).join('\n\n')}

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
    ('Cruzamento SMA 9/21', 'SMA_CROSS', '{"shortPeriod": 9, "longPeriod": 21, "feePercent": 0.1, "stopLossPercent": 0}', 'Compra quando a média simples curta cruza acima da longa e vende no cruzamento inverso.'),
    ('Cruzamento EMA 12/26', 'EMA_CROSS', '{"shortPeriod": 12, "longPeriod": 26, "feePercent": 0.1, "stopLossPercent": 8}', 'Médias exponenciais mais ágeis com stop-loss de 8%.'),
    ('RSI Clássico 30/70', 'RSI', '{"period": 14, "oversold": 30, "overbought": 70, "feePercent": 0.1, "stopLossPercent": 0}', 'Compra em sobrevenda (RSI abaixo de 30) e vende em sobrecompra (acima de 70).'),
    ('Bandas de Bollinger 20/2', 'BOLLINGER', '{"period": 20, "stdDev": 2, "feePercent": 0.1, "stopLossPercent": 0}', 'Reversão à média: compra abaixo da banda inferior e vende acima da banda superior.'),
    ('Rompimento Donchian 20/10', 'DONCHIAN', '{"entryPeriod": 20, "exitPeriod": 10, "feePercent": 0.1, "stopLossPercent": 0}', 'Seguidor de tendência: compra ao romper a máxima de 20 dias e sai ao perder a mínima de 10 dias.'),
    ('DCA Semanal', 'DCA', '{"intervalDays": 7, "amountPerBuy": 250, "feePercent": 0.1, "stopLossPercent": 0}', 'Aporte recorrente de $250 a cada 7 dias, independente do preço.')
) AS s(name, type, params, description)
WHERE u.email = 'user@backtest.local'
ON CONFLICT (user_id, name) DO NOTHING;
`;

  await fs.writeFile(seedPath, sql, 'utf8');
  console.log(`\nseed.sql atualizado com sucesso em ${seedPath}!`);
}

main().catch((err) => {
  console.error('Erro ao gerar seed:', err);
  process.exit(1);
});
