import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { runBacktest, validateStrategyParams } from '../src/backtest.js';

if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = 'postgres://backtest:backtest123@localhost:5432/backtesting';
}

const { initDb, pool, query } = await import('../src/db.js');
const { app } = await import('../src/server.js');

let server;
let baseUrl;

const uniqueTag = Date.now();
const testUserEmail = `qa-${uniqueTag}@backtest.local`;
const testTicker = `TST${String(uniqueTag).slice(-5)}`;

let userCookie = '';
let demoUserCookie = '';
let adminCookie = '';
let createdStrategyId = null;
let createdBacktestId = null;
let createdAssetId = null;
let btcAssetId = null;

function extractCookie(response) {
  const raw = response.headers.get('set-cookie');
  if (!raw) return '';
  return raw.split(';')[0];
}

async function req(path, { method = 'GET', body, cookie, rawBody } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined || rawBody !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
  });

  let data = null;
  if (response.status !== 204) {
    try {
      data = await response.json();
    } catch {
      data = null;
    }
  }

  return { status: response.status, data, cookie: extractCookie(response), headers: response.headers };
}

describe('Motor de Backtest (unitário — 6 estratégias + taxas + stop-loss)', () => {
  it('valida parâmetros das 6 estratégias, feePercent e stopLossPercent', () => {
    assert.equal(validateStrategyParams('SMA_CROSS', { shortPeriod: 21, longPeriod: 9 }).valid, false);
    assert.equal(validateStrategyParams('SMA_CROSS', { shortPeriod: 9, longPeriod: 21, feePercent: 0.1, stopLossPercent: 5 }).valid, true);
    assert.equal(validateStrategyParams('EMA_CROSS', { shortPeriod: 12, longPeriod: 26 }).valid, true);
    assert.equal(validateStrategyParams('RSI', { period: 14, oversold: 75, overbought: 30 }).valid, false);
    assert.equal(validateStrategyParams('RSI', { period: 14, oversold: 30, overbought: 70 }).valid, true);
    assert.equal(validateStrategyParams('BOLLINGER', { period: 20, stdDev: 0.1 }).valid, false);
    assert.equal(validateStrategyParams('BOLLINGER', { period: 20, stdDev: 2 }).valid, true);
    assert.equal(validateStrategyParams('DONCHIAN', { entryPeriod: 1, exitPeriod: 10 }).valid, false);
    assert.equal(validateStrategyParams('DONCHIAN', { entryPeriod: 20, exitPeriod: 10 }).valid, true);
    assert.equal(validateStrategyParams('DCA', { intervalDays: 7, amountPerBuy: 0 }).valid, false);
    assert.equal(validateStrategyParams('DCA', { intervalDays: 7, amountPerBuy: 250 }).valid, true);
    assert.equal(validateStrategyParams('SMA_CROSS', { shortPeriod: 9, longPeriod: 21, feePercent: -1 }).valid, false);
    assert.equal(validateStrategyParams('SMA_CROSS', { shortPeriod: 9, longPeriod: 21, stopLossPercent: 105 }).valid, false);
  });

  it('simula todas as 6 estratégias retornando equityCurve, trades, markers e stop-loss', () => {
    const startMs = Date.UTC(2025, 0, 1);
    const candles = Array.from({ length: 120 }, (_, i) => {
      const close = 100 + Math.sin(i / 5) * 28 + i * 0.35;
      return {
        date: new Date(startMs + i * 86400000).toISOString().slice(0, 10),
        open: close * 0.995,
        high: close * 1.03,
        low: close * 0.94,
        close,
      };
    });

    const cases = [
      ['SMA_CROSS', { shortPeriod: 5, longPeriod: 15, feePercent: 0.1, stopLossPercent: 0 }],
      ['EMA_CROSS', { shortPeriod: 6, longPeriod: 16, feePercent: 0.1, stopLossPercent: 8 }],
      ['RSI', { period: 14, oversold: 35, overbought: 65, feePercent: 0.1, stopLossPercent: 0 }],
      ['BOLLINGER', { period: 20, stdDev: 1.5, feePercent: 0.1, stopLossPercent: 0 }],
      ['DONCHIAN', { entryPeriod: 12, exitPeriod: 6, feePercent: 0.1, stopLossPercent: 10 }],
      ['DCA', { intervalDays: 7, amountPerBuy: 1000, feePercent: 0.1, stopLossPercent: 0 }],
    ];

    for (const [type, params] of cases) {
      const result = runBacktest({ candles, type, params, initialCapital: 10000 });
      assert.equal(result.equityCurve.length, candles.length);
      assert.equal(typeof result.roiPercent, 'number');
      assert.equal(typeof result.buyHoldRoiPercent, 'number');
      assert.equal(typeof result.winRatePercent, 'number');
      assert.ok(result.maxDrawdownPercent >= 0);
      assert.ok(result.finalBalance > 0);
      assert.ok(Array.isArray(result.trades));
      assert.ok(Array.isArray(result.markers));
      assert.ok(result.trades.length > 0, `Esperado ao menos 1 trade para ${type}`);
      const t = result.trades[0];
      assert.ok(t.entryDate && t.exitDate && typeof t.pnl === 'number' && typeof t.returnPct === 'number' && t.reason);
    }
  });
});

describe('API REST + PostgreSQL (integração)', () => {
  before(async () => {
    await initDb();
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await query('DELETE FROM users WHERE email = $1', [testUserEmail]).catch(() => {});
    await query('DELETE FROM assets WHERE ticker = $1', [testTicker]).catch(() => {});

    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await pool.end();
  });

  it('GET /api/health retorna 200 com banco conectado e seed real populado', async () => {
    const res = await req('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.data.status, 'ok');
    assert.equal(res.data.database, 'connected');
    assert.ok(res.data.counts.assets >= 5);
    assert.ok(res.data.counts.candles >= 4000);
  });

  it('GET /api/assets retorna BTC, ETH, SOL, SPY e AAPL com candles até dez/2026', async () => {
    const assetsRes = await req('/api/assets');
    assert.equal(assetsRes.status, 200);

    const tickers = assetsRes.data.assets.map((a) => a.ticker);
    for (const t of ['BTC', 'ETH', 'SOL', 'SPY', 'AAPL']) {
      assert.ok(tickers.includes(t), `Ativo ${t} deve existir no seed`);
    }

    const btc = assetsRes.data.assets.find((a) => a.ticker === 'BTC');
    assert.ok(btc.last_date >= '2026-12-01', `BTC deve ter candles até dez/2026 (atual: ${btc.last_date})`);
    btcAssetId = btc.id;

    const notFound = await req('/api/nao-existe');
    assert.equal(notFound.status, 404);

    const badJson = await req('/api/auth/login', { method: 'POST', rawBody: '{json-invalido' });
    assert.equal(badJson.status, 400);
  });

  it('Autenticação: 401 sem sessão, cadastro 201, duplicado 409, login 200, me 200 e logout 204', async () => {
    const unauth = await req('/api/auth/me');
    assert.equal(unauth.status, 401);

    const reg = await req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Usuário QA', email: testUserEmail, password: 'Password123!' },
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.data.user.role, 'USER');
    assert.equal(reg.data.user.password_hash, undefined);
    assert.ok(reg.headers.get('set-cookie')?.includes('HttpOnly'));

    const dup = await req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Duplicado', email: testUserEmail, password: 'Password123!' },
    });
    assert.equal(dup.status, 409);

    const wrongPass = await req('/api/auth/login', {
      method: 'POST',
      body: { email: testUserEmail, password: 'errada' },
    });
    assert.equal(wrongPass.status, 401);

    const login = await req('/api/auth/login', {
      method: 'POST',
      body: { email: testUserEmail, password: 'Password123!' },
    });
    assert.equal(login.status, 200);
    userCookie = login.cookie;
    assert.ok(userCookie.startsWith('token='));

    const me = await req('/api/auth/me', { cookie: userCookie });
    assert.equal(me.status, 200);
    assert.equal(me.data.user.email, testUserEmail);

    const logout = await req('/api/auth/logout', { method: 'POST', cookie: userCookie });
    assert.equal(logout.status, 204);

    userCookie = (
      await req('/api/auth/login', {
        method: 'POST',
        body: { email: testUserEmail, password: 'Password123!' },
      })
    ).cookie;

    demoUserCookie = (
      await req('/api/auth/login', {
        method: 'POST',
        body: { email: 'user@backtest.local', password: 'User123!' },
      })
    ).cookie;

    adminCookie = (
      await req('/api/auth/login', {
        method: 'POST',
        body: { email: 'admin@backtest.local', password: 'Admin123!' },
      })
    ).cookie;
  });

  it('Estratégias: CRUD com novos tipos (BOLLINGER/DONCHIAN/EMA_CROSS), 400, 409, 403 e 404', async () => {
    const noAuth = await req('/api/strategies');
    assert.equal(noAuth.status, 401);

    const invalid = await req('/api/strategies', {
      method: 'POST',
      cookie: userCookie,
      body: { name: 'Inválida', type: 'EMA_CROSS', params: { shortPeriod: 30, longPeriod: 10 } },
    });
    assert.equal(invalid.status, 400);

    const invalidFee = await req('/api/strategies', {
      method: 'POST',
      cookie: userCookie,
      body: { name: 'Taxa Inválida', type: 'BOLLINGER', params: { period: 20, stdDev: 2, feePercent: -0.5 } },
    });
    assert.equal(invalidFee.status, 400);

    const created = await req('/api/strategies', {
      method: 'POST',
      cookie: userCookie,
      body: {
        name: 'Donchian QA 20/10',
        type: 'DONCHIAN',
        params: { entryPeriod: 20, exitPeriod: 10, feePercent: 0.1, stopLossPercent: 10 },
        description: 'Estratégia criada pelo teste automatizado',
      },
    });
    assert.equal(created.status, 201);
    createdStrategyId = created.data.strategy.id;

    const duplicateName = await req('/api/strategies', {
      method: 'POST',
      cookie: userCookie,
      body: { name: 'Donchian QA 20/10', type: 'BOLLINGER', params: { period: 20, stdDev: 2 } },
    });
    assert.equal(duplicateName.status, 409);

    const list = await req('/api/strategies', { cookie: userCookie });
    assert.equal(list.status, 200);
    assert.ok(list.data.strategies.some((s) => s.id === createdStrategyId));

    const updated = await req(`/api/strategies/${createdStrategyId}`, {
      method: 'PUT',
      cookie: userCookie,
      body: {
        name: 'EMA QA 12/26',
        type: 'EMA_CROSS',
        params: { shortPeriod: 12, longPeriod: 26, feePercent: 0.1, stopLossPercent: 8 },
        description: 'Atualizada',
      },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.data.strategy.type, 'EMA_CROSS');

    const forbiddenEdit = await req(`/api/strategies/${createdStrategyId}`, {
      method: 'PUT',
      cookie: demoUserCookie,
      body: { name: 'Hijack', type: 'SMA_CROSS', params: { shortPeriod: 5, longPeriod: 10 } },
    });
    assert.equal(forbiddenEdit.status, 403);

    const missing = await req('/api/strategies/999999', { cookie: userCookie });
    assert.equal(missing.status, 404);
  });

  it('Backtests: 400 (capital/taxa/datas), 201 com trades e markers, export JSON 200, 403 e 204', async () => {
    const badCapital = await req('/api/backtests', {
      method: 'POST',
      cookie: userCookie,
      body: {
        strategyId: createdStrategyId,
        assetId: btcAssetId,
        startDate: '2024-04-01',
        endDate: '2026-12-01',
        initialCapital: -500,
      },
    });
    assert.equal(badCapital.status, 400);

    const badStop = await req('/api/backtests', {
      method: 'POST',
      cookie: userCookie,
      body: {
        strategyId: createdStrategyId,
        assetId: btcAssetId,
        startDate: '2024-04-01',
        endDate: '2026-12-01',
        initialCapital: 10000,
        stopLossPercent: -5,
      },
    });
    assert.equal(badStop.status, 400);

    const run = await req('/api/backtests', {
      method: 'POST',
      cookie: userCookie,
      body: {
        strategyId: createdStrategyId,
        assetId: btcAssetId,
        startDate: '2024-04-01',
        endDate: '2026-12-01',
        initialCapital: 10000,
        feePercent: 0.1,
        stopLossPercent: 8,
      },
    });
    assert.equal(run.status, 201);
    createdBacktestId = run.data.backtest.id;
    assert.ok(Array.isArray(run.data.backtest.equity_curve));
    assert.ok(Array.isArray(run.data.backtest.trades));
    assert.ok(Array.isArray(run.data.backtest.markers));
    assert.ok(run.data.backtest.trades.length > 0);

    const exported = await req(`/api/backtests/${createdBacktestId}/export`, { cookie: userCookie });
    assert.equal(exported.status, 200);
    assert.equal(exported.data.asset.ticker, 'BTC');
    assert.equal(exported.data.strategy.type, 'EMA_CROSS');
    assert.equal(typeof exported.data.metrics.winRatePercent, 'number');
    assert.ok(Array.isArray(exported.data.trades));
    assert.ok(Array.isArray(exported.data.markers));
    assert.ok(exported.data.series.length > 500);

    const forbiddenExport = await req(`/api/backtests/${createdBacktestId}/export`, {
      cookie: demoUserCookie,
    });
    assert.equal(forbiddenExport.status, 403);

    const delBt = await req(`/api/backtests/${createdBacktestId}`, {
      method: 'DELETE',
      cookie: userCookie,
    });
    assert.equal(delBt.status, 204);

    const afterDel = await req(`/api/backtests/${createdBacktestId}`, { cookie: userCookie });
    assert.equal(afterDel.status, 404);

    const delStrat = await req(`/api/strategies/${createdStrategyId}`, {
      method: 'DELETE',
      cookie: userCookie,
    });
    assert.equal(delStrat.status, 204);
  });

  it('Admin: 403 para USER; ADMIN cria ativo (201), 409, sync não suportado (400), candle (201/400), PUT (200) e DELETE (204)', async () => {
    const userBlocked = await req('/api/assets', {
      method: 'POST',
      cookie: userCookie,
      body: { ticker: testTicker, name: 'Ativo Teste', market: 'CRYPTO' },
    });
    assert.equal(userBlocked.status, 403);

    const userSyncBlocked = await req(`/api/assets/${btcAssetId}/sync`, {
      method: 'POST',
      cookie: userCookie,
    });
    assert.equal(userSyncBlocked.status, 403);

    const created = await req('/api/assets', {
      method: 'POST',
      cookie: adminCookie,
      body: { ticker: testTicker, name: 'Ativo Teste', market: 'CRYPTO', currency: 'USD' },
    });
    assert.equal(created.status, 201);
    createdAssetId = created.data.asset.id;

    const dupTicker = await req('/api/assets', {
      method: 'POST',
      cookie: adminCookie,
      body: { ticker: testTicker, name: 'Duplicado', market: 'CRYPTO' },
    });
    assert.equal(dupTicker.status, 409);

    const unsupportedSync = await req(`/api/assets/${createdAssetId}/sync`, {
      method: 'POST',
      cookie: adminCookie,
    });
    assert.equal(unsupportedSync.status, 400);

    const badCandle = await req(`/api/assets/${createdAssetId}/candles`, {
      method: 'POST',
      cookie: adminCookie,
      body: { date: '2026-12-08', open: 100, high: 90, low: 110, close: 105, volume: 1000 },
    });
    assert.equal(badCandle.status, 400);

    const okCandle = await req(`/api/assets/${createdAssetId}/candles`, {
      method: 'POST',
      cookie: adminCookie,
      body: { date: '2026-12-08', open: 100, high: 110, low: 95, close: 105, volume: 1000 },
    });
    assert.equal(okCandle.status, 201);

    const updated = await req(`/api/assets/${createdAssetId}`, {
      method: 'PUT',
      cookie: adminCookie,
      body: { ticker: testTicker, name: 'Ativo Teste Editado', market: 'STOCK', currency: 'USD' },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.data.asset.market, 'STOCK');

    const deleted = await req(`/api/assets/${createdAssetId}`, {
      method: 'DELETE',
      cookie: adminCookie,
    });
    assert.equal(deleted.status, 204);
  });
});
