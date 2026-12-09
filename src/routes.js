import express from 'express';
import { query } from './db.js';
import { requireAuth, requireAdmin } from './auth.js';
import {
  getMinCandlesRequired,
  runBacktest,
  validateRiskParams,
  validateStrategyParams,
} from './backtest.js';

export const apiRouter = express.Router();

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const SYNC_SOURCES = {
  BTC: { provider: 'binance', symbol: 'BTCUSDT' },
  ETH: { provider: 'binance', symbol: 'ETHUSDT' },
  SOL: { provider: 'binance', symbol: 'SOLUSDT' },
  SPY: { provider: 'yahoo', symbol: 'SPY' },
  AAPL: { provider: 'yahoo', symbol: 'AAPL' },
};

function parsePositiveInt(value) {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function isValidDateString(value) {
  if (typeof value !== 'string' || !DATE_REGEX.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function round(n, decimals = 4) {
  const factor = 10 ** decimals;
  return Math.round(n * factor) / factor;
}

function buildMarkersFromBacktest(equityCurve = [], trades = []) {
  const stopDates = new Set(
    (Array.isArray(trades) ? trades : [])
      .filter((t) => t.reason === 'STOP_LOSS')
      .map((t) => t.exitDate)
  );
  return (Array.isArray(equityCurve) ? equityCurve : [])
    .filter((p) => p.signal === 'BUY' || p.signal === 'SELL')
    .map((p) => ({
      time: p.date,
      type: p.signal,
      price: p.price,
      reason: p.signal === 'SELL' && stopDates.has(p.date) ? 'STOP_LOSS' : 'SIGNAL',
    }));
}

function calcWinRate(trades = []) {
  if (!Array.isArray(trades) || trades.length === 0) return 0;
  const wins = trades.filter((t) => Number(t.pnl) > 0).length;
  return Math.round((wins / trades.length) * 10000) / 100;
}

async function fetchExternalCandles(source) {
  if (source.provider === 'binance') {
    const url = `https://data-api.binance.vision/api/v3/klines?symbol=${source.symbol}&interval=1d&limit=1000`;
    const res = await fetch(url, { headers: { 'User-Agent': 'BacktestLab/1.0' } });
    if (!res.ok) {
      throw new Error(`Fonte Binance retornou HTTP ${res.status}`);
    }
    const rows = await res.json();
    return rows.map((r) => {
      const open = round(Number(r[1]), 4);
      const close = round(Number(r[4]), 4);
      const high = round(Math.max(Number(r[2]), open, close), 4);
      const low = round(Math.min(Number(r[3]), open, close), 4);
      const volume = round(Number(r[5]), 2);
      return {
        date: new Date(r[0]).toISOString().slice(0, 10),
        open,
        high,
        low,
        close,
        volume,
      };
    });
  }

  if (source.provider === 'yahoo') {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${source.symbol}?range=4y&interval=1d`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: 'application/json',
      },
    });
    if (!res.ok) {
      throw new Error(`Fonte Yahoo Finance retornou HTTP ${res.status}`);
    }
    const json = await res.json();
    const result = json?.chart?.result?.[0];
    const timestamps = result?.timestamp || [];
    const quote = result?.indicators?.quote?.[0];
    if (!timestamps.length || !quote) {
      throw new Error('Fonte Yahoo Finance não retornou candles válidos');
    }

    const byDate = new Map();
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
      const date = new Date(timestamps[i] * 1000).toISOString().slice(0, 10);
      byDate.set(date, {
        date,
        open,
        high,
        low,
        close,
        volume: Number.isFinite(v) && v >= 0 ? round(v, 2) : 0,
      });
    }
    return [...byDate.values()].slice(-1000);
  }

  return [];
}

// ============================================================================
// ATIVOS E CANDLES
// ============================================================================

apiRouter.get('/assets', async (_req, res, next) => {
  try {
    const result = await query(
      `SELECT
         a.id,
         a.ticker,
         a.name,
         a.market,
         a.currency,
         a.created_at,
         COUNT(c.id)::int AS candle_count,
         TO_CHAR(MIN(c.date), 'YYYY-MM-DD') AS first_date,
         TO_CHAR(MAX(c.date), 'YYYY-MM-DD') AS last_date,
         (SELECT close::float FROM candles WHERE asset_id = a.id ORDER BY date DESC LIMIT 1) AS last_close
       FROM assets a
       LEFT JOIN candles c ON c.asset_id = a.id
       GROUP BY a.id
       ORDER BY a.market, a.ticker`
    );
    const assets = result.rows.map((row) => ({
      ...row,
      sync_supported: Boolean(SYNC_SOURCES[row.ticker]),
    }));
    return res.status(200).json({ assets });
  } catch (err) {
    return next(err);
  }
});

apiRouter.get('/assets/:id/candles', async (req, res, next) => {
  try {
    const assetId = parsePositiveInt(req.params.id);
    if (!assetId) {
      return res.status(400).json({ error: 'ID do ativo inválido' });
    }

    const assetRes = await query(
      'SELECT id, ticker, name, market, currency FROM assets WHERE id = $1',
      [assetId]
    );
    if (!assetRes.rows[0]) {
      return res.status(404).json({ error: 'Ativo não encontrado' });
    }

    const { startDate, endDate } = req.query;
    const conditions = ['asset_id = $1'];
    const params = [assetId];

    if (startDate) {
      if (!isValidDateString(startDate)) {
        return res.status(400).json({ error: 'startDate inválida (use YYYY-MM-DD)' });
      }
      params.push(startDate);
      conditions.push(`date >= $${params.length}`);
    }
    if (endDate) {
      if (!isValidDateString(endDate)) {
        return res.status(400).json({ error: 'endDate inválida (use YYYY-MM-DD)' });
      }
      params.push(endDate);
      conditions.push(`date <= $${params.length}`);
    }

    const candlesRes = await query(
      `SELECT
         TO_CHAR(date, 'YYYY-MM-DD') AS date,
         open::float,
         high::float,
         low::float,
         close::float,
         volume::float
       FROM candles
       WHERE ${conditions.join(' AND ')}
       ORDER BY date ASC`,
      params
    );

    return res.status(200).json({
      asset: assetRes.rows[0],
      candles: candlesRes.rows,
    });
  } catch (err) {
    return next(err);
  }
});

apiRouter.post('/assets', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const ticker = typeof req.body?.ticker === 'string' ? req.body.ticker.trim().toUpperCase() : '';
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const market = typeof req.body?.market === 'string' ? req.body.market.trim().toUpperCase() : '';
    const currency = typeof req.body?.currency === 'string' && req.body.currency.trim()
      ? req.body.currency.trim().toUpperCase()
      : 'USD';

    if (!/^[A-Z0-9.-]{1,16}$/.test(ticker)) {
      return res.status(400).json({ error: 'Ticker inválido (use 1 a 16 letras/números)' });
    }
    if (name.length < 2 || name.length > 120) {
      return res.status(400).json({ error: 'Nome do ativo deve ter entre 2 e 120 caracteres' });
    }
    if (!['CRYPTO', 'STOCK'].includes(market)) {
      return res.status(400).json({ error: 'Mercado inválido. Use CRYPTO ou STOCK' });
    }
    if (currency.length < 2 || currency.length > 8) {
      return res.status(400).json({ error: 'Moeda inválida' });
    }

    const result = await query(
      `INSERT INTO assets (ticker, name, market, currency)
       VALUES ($1, $2, $3, $4)
       RETURNING id, ticker, name, market, currency, created_at`,
      [ticker, name, market, currency]
    );
    return res.status(201).json({ asset: result.rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'Já existe um ativo com este ticker' });
    }
    return next(err);
  }
});

apiRouter.put('/assets/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const assetId = parsePositiveInt(req.params.id);
    if (!assetId) {
      return res.status(400).json({ error: 'ID do ativo inválido' });
    }

    const ticker = typeof req.body?.ticker === 'string' ? req.body.ticker.trim().toUpperCase() : '';
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const market = typeof req.body?.market === 'string' ? req.body.market.trim().toUpperCase() : '';
    const currency = typeof req.body?.currency === 'string' && req.body.currency.trim()
      ? req.body.currency.trim().toUpperCase()
      : 'USD';

    if (!/^[A-Z0-9.-]{1,16}$/.test(ticker)) {
      return res.status(400).json({ error: 'Ticker inválido (use 1 a 16 letras/números)' });
    }
    if (name.length < 2 || name.length > 120) {
      return res.status(400).json({ error: 'Nome do ativo deve ter entre 2 e 120 caracteres' });
    }
    if (!['CRYPTO', 'STOCK'].includes(market)) {
      return res.status(400).json({ error: 'Mercado inválido. Use CRYPTO ou STOCK' });
    }
    if (currency.length < 2 || currency.length > 8) {
      return res.status(400).json({ error: 'Moeda inválida' });
    }

    const result = await query(
      `UPDATE assets
       SET ticker = $1, name = $2, market = $3, currency = $4
       WHERE id = $5
       RETURNING id, ticker, name, market, currency, created_at`,
      [ticker, name, market, currency, assetId]
    );

    if (!result.rows[0]) {
      return res.status(404).json({ error: 'Ativo não encontrado' });
    }
    return res.status(200).json({ asset: result.rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'Já existe um ativo com este ticker' });
    }
    return next(err);
  }
});

apiRouter.delete('/assets/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const assetId = parsePositiveInt(req.params.id);
    if (!assetId) {
      return res.status(400).json({ error: 'ID do ativo inválido' });
    }

    const result = await query('DELETE FROM assets WHERE id = $1 RETURNING id', [assetId]);
    if (!result.rows[0]) {
      return res.status(404).json({ error: 'Ativo não encontrado' });
    }
    return res.status(204).end();
  } catch (err) {
    return next(err);
  }
});

apiRouter.post('/assets/:id/sync', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const assetId = parsePositiveInt(req.params.id);
    if (!assetId) {
      return res.status(400).json({ error: 'ID do ativo inválido' });
    }

    const assetRes = await query('SELECT id, ticker, name FROM assets WHERE id = $1', [assetId]);
    const asset = assetRes.rows[0];
    if (!asset) {
      return res.status(404).json({ error: 'Ativo não encontrado' });
    }

    const source = SYNC_SOURCES[asset.ticker];
    if (!source) {
      return res.status(400).json({
        error: `Sincronização automática não suportada para ${asset.ticker}. Ativos suportados: ${Object.keys(SYNC_SOURCES).join(', ')}`,
      });
    }

    let candles;
    try {
      candles = await fetchExternalCandles(source);
    } catch (fetchErr) {
      return res.status(502).json({ error: `Falha ao consultar fonte externa: ${fetchErr.message}` });
    }

    if (!candles.length) {
      return res.status(502).json({ error: 'Nenhum candle retornado pela fonte externa' });
    }

    const dates = candles.map((c) => c.date);
    const opens = candles.map((c) => c.open);
    const highs = candles.map((c) => c.high);
    const lows = candles.map((c) => c.low);
    const closes = candles.map((c) => c.close);
    const volumes = candles.map((c) => c.volume);

    await query(
      `INSERT INTO candles (asset_id, date, open, high, low, close, volume)
       SELECT $1, d, o, h, l, c, v
       FROM UNNEST($2::date[], $3::numeric[], $4::numeric[], $5::numeric[], $6::numeric[], $7::numeric[])
         AS t(d, o, h, l, c, v)
       ON CONFLICT (asset_id, date) DO UPDATE
       SET open = EXCLUDED.open,
           high = EXCLUDED.high,
           low = EXCLUDED.low,
           close = EXCLUDED.close,
           volume = EXCLUDED.volume`,
      [assetId, dates, opens, highs, lows, closes, volumes]
    );

    return res.status(200).json({
      syncedCount: candles.length,
      latestDate: candles[candles.length - 1].date,
    });
  } catch (err) {
    return next(err);
  }
});

apiRouter.post('/assets/:id/candles', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const assetId = parsePositiveInt(req.params.id);
    if (!assetId) {
      return res.status(400).json({ error: 'ID do ativo inválido' });
    }

    const assetCheck = await query('SELECT id FROM assets WHERE id = $1', [assetId]);
    if (!assetCheck.rows[0]) {
      return res.status(404).json({ error: 'Ativo não encontrado' });
    }

    const items = Array.isArray(req.body?.candles) ? req.body.candles : [req.body];
    if (items.length === 0 || items.length > 1000) {
      return res.status(400).json({ error: 'Envie entre 1 e 1000 candles por requisição' });
    }

    const normalized = [];
    for (const item of items) {
      const date = item?.date;
      const open = Number(item?.open);
      const high = Number(item?.high);
      const low = Number(item?.low);
      const close = Number(item?.close);
      const volume = item?.volume === undefined ? 0 : Number(item.volume);

      if (!isValidDateString(date)) {
        return res.status(400).json({ error: `Data de candle inválida: ${date}` });
      }
      if (![open, high, low, close].every((v) => Number.isFinite(v) && v > 0)) {
        return res.status(400).json({ error: 'Preços OHLC devem ser números positivos' });
      }
      if (low > high || low > Math.min(open, close) || high < Math.max(open, close)) {
        return res.status(400).json({ error: 'Valores inconsistentes: verifique low <= open/close <= high' });
      }
      if (!Number.isFinite(volume) || volume < 0) {
        return res.status(400).json({ error: 'Volume deve ser maior ou igual a zero' });
      }

      normalized.push({ date, open, high, low, close, volume });
    }

    for (const c of normalized) {
      await query(
        `INSERT INTO candles (asset_id, date, open, high, low, close, volume)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (asset_id, date) DO UPDATE
         SET open = EXCLUDED.open,
             high = EXCLUDED.high,
             low = EXCLUDED.low,
             close = EXCLUDED.close,
             volume = EXCLUDED.volume`,
        [assetId, c.date, c.open, c.high, c.low, c.close, c.volume]
      );
    }

    return res.status(201).json({ inserted: normalized.length });
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// ESTRATÉGIAS DO USUÁRIO
// ============================================================================

apiRouter.get('/strategies', requireAuth, async (req, res, next) => {
  try {
    const result = await query(
      `SELECT id, user_id, name, type, params, description, created_at, updated_at
       FROM strategies
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [req.user.id]
    );
    return res.status(200).json({ strategies: result.rows });
  } catch (err) {
    return next(err);
  }
});

apiRouter.get('/strategies/:id', requireAuth, async (req, res, next) => {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      return res.status(400).json({ error: 'ID da estratégia inválido' });
    }

    const result = await query(
      'SELECT id, user_id, name, type, params, description, created_at, updated_at FROM strategies WHERE id = $1',
      [id]
    );
    const strategy = result.rows[0];
    if (!strategy) {
      return res.status(404).json({ error: 'Estratégia não encontrada' });
    }
    if (strategy.user_id !== req.user.id && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Você não tem permissão para acessar esta estratégia' });
    }
    return res.status(200).json({ strategy });
  } catch (err) {
    return next(err);
  }
});

apiRouter.post('/strategies', requireAuth, async (req, res, next) => {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const type = typeof req.body?.type === 'string' ? req.body.type.trim().toUpperCase() : '';
    const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';

    if (name.length < 2 || name.length > 120) {
      return res.status(400).json({ error: 'Nome da estratégia deve ter entre 2 e 120 caracteres' });
    }

    const check = validateStrategyParams(type, req.body?.params);
    if (!check.valid) {
      return res.status(400).json({ error: check.error });
    }

    const result = await query(
      `INSERT INTO strategies (user_id, name, type, params, description)
       VALUES ($1, $2, $3, $4::jsonb, $5)
       RETURNING id, user_id, name, type, params, description, created_at, updated_at`,
      [req.user.id, name, type, JSON.stringify(check.params), description]
    );
    return res.status(201).json({ strategy: result.rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'Você já possui uma estratégia com este nome' });
    }
    return next(err);
  }
});

apiRouter.put('/strategies/:id', requireAuth, async (req, res, next) => {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      return res.status(400).json({ error: 'ID da estratégia inválido' });
    }

    const existing = await query('SELECT id, user_id FROM strategies WHERE id = $1', [id]);
    if (!existing.rows[0]) {
      return res.status(404).json({ error: 'Estratégia não encontrada' });
    }
    if (existing.rows[0].user_id !== req.user.id && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Você não tem permissão para editar esta estratégia' });
    }

    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const type = typeof req.body?.type === 'string' ? req.body.type.trim().toUpperCase() : '';
    const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';

    if (name.length < 2 || name.length > 120) {
      return res.status(400).json({ error: 'Nome da estratégia deve ter entre 2 e 120 caracteres' });
    }

    const check = validateStrategyParams(type, req.body?.params);
    if (!check.valid) {
      return res.status(400).json({ error: check.error });
    }

    const result = await query(
      `UPDATE strategies
       SET name = $1, type = $2, params = $3::jsonb, description = $4, updated_at = NOW()
       WHERE id = $5
       RETURNING id, user_id, name, type, params, description, created_at, updated_at`,
      [name, type, JSON.stringify(check.params), description, id]
    );
    return res.status(200).json({ strategy: result.rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'Você já possui uma estratégia com este nome' });
    }
    return next(err);
  }
});

apiRouter.delete('/strategies/:id', requireAuth, async (req, res, next) => {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      return res.status(400).json({ error: 'ID da estratégia inválido' });
    }

    const existing = await query('SELECT id, user_id FROM strategies WHERE id = $1', [id]);
    if (!existing.rows[0]) {
      return res.status(404).json({ error: 'Estratégia não encontrada' });
    }
    if (existing.rows[0].user_id !== req.user.id && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Você não tem permissão para excluir esta estratégia' });
    }

    await query('DELETE FROM strategies WHERE id = $1', [id]);
    return res.status(204).end();
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// BACKTESTS E EXPORTAÇÃO JSON (REMOTION)
// ============================================================================

apiRouter.get('/backtests', requireAuth, async (req, res, next) => {
  try {
    const result = await query(
      `SELECT
         b.id,
         b.strategy_id,
         b.asset_id,
         s.name AS strategy_name,
         s.type AS strategy_type,
         s.params AS strategy_params,
         a.ticker AS asset_ticker,
         a.name AS asset_name,
         TO_CHAR(b.start_date, 'YYYY-MM-DD') AS start_date,
         TO_CHAR(b.end_date, 'YYYY-MM-DD') AS end_date,
         b.initial_capital::float,
         b.final_balance::float,
         b.roi_percent::float,
         b.buy_hold_final::float,
         b.buy_hold_roi_percent::float,
         b.max_drawdown_percent::float,
         b.total_trades,
         b.trades,
         b.created_at
       FROM backtests b
       JOIN strategies s ON s.id = b.strategy_id
       JOIN assets a ON a.id = b.asset_id
       WHERE b.user_id = $1
       ORDER BY b.created_at DESC`,
      [req.user.id]
    );
    const backtests = result.rows.map(({ trades, ...rest }) => ({
      ...rest,
      win_rate_percent: calcWinRate(trades),
    }));
    return res.status(200).json({ backtests });
  } catch (err) {
    return next(err);
  }
});

apiRouter.get('/backtests/:id', requireAuth, async (req, res, next) => {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      return res.status(400).json({ error: 'ID do backtest inválido' });
    }

    const result = await query(
      `SELECT
         b.id,
         b.user_id,
         b.strategy_id,
         b.asset_id,
         s.name AS strategy_name,
         s.type AS strategy_type,
         s.params AS strategy_params,
         s.description AS strategy_description,
         a.ticker AS asset_ticker,
         a.name AS asset_name,
         a.market AS asset_market,
         a.currency AS asset_currency,
         TO_CHAR(b.start_date, 'YYYY-MM-DD') AS start_date,
         TO_CHAR(b.end_date, 'YYYY-MM-DD') AS end_date,
         b.initial_capital::float,
         b.final_balance::float,
         b.roi_percent::float,
         b.buy_hold_final::float,
         b.buy_hold_roi_percent::float,
         b.max_drawdown_percent::float,
         b.total_trades,
         b.equity_curve,
         b.trades,
         b.created_at
       FROM backtests b
       JOIN strategies s ON s.id = b.strategy_id
       JOIN assets a ON a.id = b.asset_id
       WHERE b.id = $1`,
      [id]
    );

    const row = result.rows[0];
    if (!row) {
      return res.status(404).json({ error: 'Backtest não encontrado' });
    }
    if (row.user_id !== req.user.id && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Você não tem permissão para acessar este backtest' });
    }

    const trades = Array.isArray(row.trades) ? row.trades : [];
    const backtest = {
      ...row,
      trades,
      markers: buildMarkersFromBacktest(row.equity_curve, trades),
      win_rate_percent: calcWinRate(trades),
    };

    return res.status(200).json({ backtest });
  } catch (err) {
    return next(err);
  }
});

apiRouter.post('/backtests', requireAuth, async (req, res, next) => {
  try {
    const strategyId = parsePositiveInt(req.body?.strategyId);
    const assetId = parsePositiveInt(req.body?.assetId);
    const startDate = req.body?.startDate;
    const endDate = req.body?.endDate;
    const initialCapital = Number(req.body?.initialCapital);

    if (!strategyId || !assetId) {
      return res.status(400).json({ error: 'strategyId e assetId válidos são obrigatórios' });
    }
    if (!Number.isFinite(initialCapital) || initialCapital <= 0 || initialCapital > 100000000) {
      return res.status(400).json({ error: 'Capital inicial deve ser maior que zero' });
    }
    if (!isValidDateString(startDate) || !isValidDateString(endDate)) {
      return res.status(400).json({ error: 'Datas inválidas. Use o formato YYYY-MM-DD' });
    }
    if (startDate >= endDate) {
      return res.status(400).json({ error: 'A data inicial deve ser anterior à data final' });
    }

    const stratRes = await query(
      'SELECT id, user_id, name, type, params, description FROM strategies WHERE id = $1',
      [strategyId]
    );
    const strategy = stratRes.rows[0];
    if (!strategy) {
      return res.status(404).json({ error: 'Estratégia não encontrada' });
    }
    if (strategy.user_id !== req.user.id && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Você não tem permissão para rodar backtest com esta estratégia' });
    }

    const effectiveParams = { ...strategy.params };
    if (req.body?.feePercent !== undefined || req.body?.stopLossPercent !== undefined) {
      const riskCheck = validateRiskParams({
        feePercent: req.body?.feePercent ?? strategy.params?.feePercent,
        stopLossPercent: req.body?.stopLossPercent ?? strategy.params?.stopLossPercent,
      });
      if (!riskCheck.valid) {
        return res.status(400).json({ error: riskCheck.error });
      }
      effectiveParams.feePercent = riskCheck.feePercent;
      effectiveParams.stopLossPercent = riskCheck.stopLossPercent;
    }

    const assetRes = await query(
      'SELECT id, ticker, name, market, currency FROM assets WHERE id = $1',
      [assetId]
    );
    const asset = assetRes.rows[0];
    if (!asset) {
      return res.status(404).json({ error: 'Ativo não encontrado' });
    }

    const candlesRes = await query(
      `SELECT
         TO_CHAR(date, 'YYYY-MM-DD') AS date,
         open::float,
         high::float,
         low::float,
         close::float,
         volume::float
       FROM candles
       WHERE asset_id = $1 AND date >= $2 AND date <= $3
       ORDER BY date ASC`,
      [assetId, startDate, endDate]
    );

    const candles = candlesRes.rows;
    const minRequired = getMinCandlesRequired(strategy.type, effectiveParams);

    if (candles.length < minRequired) {
      return res.status(400).json({
        error: `Período insuficiente: são necessários pelo menos ${minRequired} candles (encontrados ${candles.length})`,
      });
    }

    const sim = runBacktest({
      candles,
      type: strategy.type,
      params: effectiveParams,
      initialCapital,
    });

    const insertRes = await query(
      `INSERT INTO backtests (
         user_id, strategy_id, asset_id, start_date, end_date,
         initial_capital, final_balance, roi_percent,
         buy_hold_final, buy_hold_roi_percent,
         max_drawdown_percent, total_trades, equity_curve, trades
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14::jsonb)
       RETURNING id, created_at`,
      [
        req.user.id,
        strategy.id,
        asset.id,
        candles[0].date,
        candles[candles.length - 1].date,
        sim.initialCapital,
        sim.finalBalance,
        sim.roiPercent,
        sim.buyHoldFinal,
        sim.buyHoldRoiPercent,
        sim.maxDrawdownPercent,
        sim.totalTrades,
        JSON.stringify(sim.equityCurve),
        JSON.stringify(sim.trades),
      ]
    );

    const saved = insertRes.rows[0];

    return res.status(201).json({
      backtest: {
        id: saved.id,
        user_id: req.user.id,
        strategy_id: strategy.id,
        asset_id: asset.id,
        strategy_name: strategy.name,
        strategy_type: strategy.type,
        strategy_params: effectiveParams,
        asset_ticker: asset.ticker,
        asset_name: asset.name,
        start_date: candles[0].date,
        end_date: candles[candles.length - 1].date,
        initial_capital: sim.initialCapital,
        final_balance: sim.finalBalance,
        roi_percent: sim.roiPercent,
        buy_hold_final: sim.buyHoldFinal,
        buy_hold_roi_percent: sim.buyHoldRoiPercent,
        max_drawdown_percent: sim.maxDrawdownPercent,
        win_rate_percent: sim.winRatePercent,
        total_trades: sim.totalTrades,
        equity_curve: sim.equityCurve,
        trades: sim.trades,
        markers: sim.markers,
        created_at: saved.created_at,
      },
    });
  } catch (err) {
    return next(err);
  }
});

apiRouter.get('/backtests/:id/export', requireAuth, async (req, res, next) => {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      return res.status(400).json({ error: 'ID do backtest inválido' });
    }

    const result = await query(
      `SELECT
         b.id,
         b.user_id,
         s.name AS strategy_name,
         s.type AS strategy_type,
         s.params AS strategy_params,
         s.description AS strategy_description,
         a.ticker AS asset_ticker,
         a.name AS asset_name,
         a.market AS asset_market,
         a.currency AS asset_currency,
         TO_CHAR(b.start_date, 'YYYY-MM-DD') AS start_date,
         TO_CHAR(b.end_date, 'YYYY-MM-DD') AS end_date,
         b.initial_capital::float,
         b.final_balance::float,
         b.roi_percent::float,
         b.buy_hold_final::float,
         b.buy_hold_roi_percent::float,
         b.max_drawdown_percent::float,
         b.total_trades,
         b.equity_curve,
         b.trades,
         b.created_at
       FROM backtests b
       JOIN strategies s ON s.id = b.strategy_id
       JOIN assets a ON a.id = b.asset_id
       WHERE b.id = $1`,
      [id]
    );

    const row = result.rows[0];
    if (!row) {
      return res.status(404).json({ error: 'Backtest não encontrado' });
    }
    if (row.user_id !== req.user.id && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Você não tem permissão para exportar este backtest' });
    }

    const trades = Array.isArray(row.trades) ? row.trades : [];
    const markers = buildMarkersFromBacktest(row.equity_curve, trades);

    const payload = {
      schemaVersion: '1.1',
      exportedAt: new Date().toISOString(),
      backtestId: row.id,
      asset: {
        ticker: row.asset_ticker,
        name: row.asset_name,
        market: row.asset_market,
        currency: row.asset_currency,
      },
      strategy: {
        name: row.strategy_name,
        type: row.strategy_type,
        params: row.strategy_params,
        description: row.strategy_description,
      },
      period: {
        startDate: row.start_date,
        endDate: row.end_date,
        dataPoints: Array.isArray(row.equity_curve) ? row.equity_curve.length : 0,
      },
      metrics: {
        initialCapital: row.initial_capital,
        finalBalance: row.final_balance,
        roiPercent: row.roi_percent,
        buyHoldFinal: row.buy_hold_final,
        buyHoldRoiPercent: row.buy_hold_roi_percent,
        outperformancePercent: Math.round((row.roi_percent - row.buy_hold_roi_percent) * 100) / 100,
        maxDrawdownPercent: row.max_drawdown_percent,
        winRatePercent: calcWinRate(trades),
        totalTrades: row.total_trades,
      },
      markers,
      trades,
      series: row.equity_curve,
    };

    if (req.query.download === '1') {
      const filename = `backtest-${row.id}-${row.asset_ticker.toLowerCase()}.json`;
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    }

    return res.status(200).json(payload);
  } catch (err) {
    return next(err);
  }
});

apiRouter.delete('/backtests/:id', requireAuth, async (req, res, next) => {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      return res.status(400).json({ error: 'ID do backtest inválido' });
    }

    const existing = await query('SELECT id, user_id FROM backtests WHERE id = $1', [id]);
    if (!existing.rows[0]) {
      return res.status(404).json({ error: 'Backtest não encontrado' });
    }
    if (existing.rows[0].user_id !== req.user.id && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Você não tem permissão para excluir este backtest' });
    }

    await query('DELETE FROM backtests WHERE id = $1', [id]);
    return res.status(204).end();
  } catch (err) {
    return next(err);
  }
});
