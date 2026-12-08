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

describe('Motor de Backtest (unitário)', () => {
  it('valida parâmetros de SMA, RSI e DCA corretamente', () => {
    assert.equal(validateStrategyParams('SMA', { shortPeriod: 21, longPeriod: 9 }).valid, false);
    assert.equal(validateStrategyParams('SMA', { shortPeriod: 9, longPeriod: 21 }).valid, true);
    assert.equal(validateStrategyParams('RSI', { period: 14, oversold: 75, overbought: 30 }).valid, false);
    assert.equal(validateStrategyParams('RSI', { period: 14, oversold: 30, overbought: 70 }).valid, true);
    assert.equal(validateStrategyParams('DCA', { intervalDays: 7, amountPerBuy: 0 }).valid, false);
    assert.equal(validateStrategyParams('DCA', { intervalDays: 7, amountPerBuy: 250 }).valid, true);
  });

  it('calcula curva de patrimônio, ROI e drawdown para SMA, RSI e DCA', () => {
    const candles = Array.from({ length: 80 }, (_, i) => ({
      date: `2024-01-${String((i % 28) + 1).padStart(2, '0')}`,
      close: 100 + Math.sin(i / 4) * 25 + i * 0.4,
    }));

    for (const [type, params] of [
      ['SMA', { shortPeriod: 5, longPeriod: 15 }],
      ['RSI', { period: 14, oversold: 35, overbought: 65 }],
      ['DCA', { intervalDays: 7, amountPerBuy: 1000 }],
    ]) {
      const result = runBacktest({ candles, type, params, initialCapital: 10000 });
      assert.equal(result.equityCurve.length, candles.length);
      assert.equal(typeof result.roiPercent, 'number');
      assert.equal(typeof result.buyHoldRoiPercent, 'number');
      assert.ok(result.maxDrawdownPercent >= 0);
      assert.ok(result.finalBalance > 0);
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

  it('GET /api/health retorna 200 com banco conectado e seed populado', async () => {
    const res = await req('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.data.status, 'ok');
    assert.equal(res.data.database, 'connected');
    assert.ok(res.data.counts.assets >= 4);
    assert.ok(res.data.counts.candles >= 2000);
  });

  it('GET /api/assets retorna os ativos iniciais e rota inexistente retorna 404', async () => {
    const assetsRes = await req('/api/assets');
    assert.equal(assetsRes.status, 200);
    const btc = assetsRes.data.assets.find((a) => a.ticker === 'BTC');
    assert.ok(btc, 'Ativo BTC deve existir no seed');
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

    // Login de volta para os próximos testes + sessão do usuário demo e admin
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

  it('Estratégias: CRUD completo, 400 (params inválidos), 409 (nome repetido), 403 (outro usuário) e 404', async () => {
    const noAuth = await req('/api/strategies');
    assert.equal(noAuth.status, 401);

    const invalid = await req('/api/strategies', {
      method: 'POST',
      cookie: userCookie,
      body: { name: 'Inválida', type: 'SMA', params: { shortPeriod: 30, longPeriod: 10 } },
    });
    assert.equal(invalid.status, 400);

    const created = await req('/api/strategies', {
      method: 'POST',
      cookie: userCookie,
      body: {
        name: 'SMA QA 7/20',
        type: 'SMA',
        params: { shortPeriod: 7, longPeriod: 20 },
        description: 'Estratégia criada pelo teste automatizado',
      },
    });
    assert.equal(created.status, 201);
    createdStrategyId = created.data.strategy.id;

    const duplicateName = await req('/api/strategies', {
      method: 'POST',
      cookie: userCookie,
      body: { name: 'SMA QA 7/20', type: 'SMA', params: { shortPeriod: 5, longPeriod: 15 } },
    });
    assert.equal(duplicateName.status, 409);

    const list = await req('/api/strategies', { cookie: userCookie });
    assert.equal(list.status, 200);
    assert.ok(list.data.strategies.some((s) => s.id === createdStrategyId));

    const updated = await req(`/api/strategies/${createdStrategyId}`, {
      method: 'PUT',
      cookie: userCookie,
      body: {
        name: 'SMA QA 8/24',
        type: 'SMA',
        params: { shortPeriod: 8, longPeriod: 24 },
        description: 'Atualizada',
      },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.data.strategy.name, 'SMA QA 8/24');

    const forbiddenEdit = await req(`/api/strategies/${createdStrategyId}`, {
      method: 'PUT',
      cookie: demoUserCookie,
      body: { name: 'Hijack', type: 'SMA', params: { shortPeriod: 5, longPeriod: 10 } },
    });
    assert.equal(forbiddenEdit.status, 403);

    const missing = await req('/api/strategies/999999', { cookie: userCookie });
    assert.equal(missing.status, 404);
  });

  it('Backtests: 400 (capital/datas inválidas), 201 (execução), export JSON 200, 403 e 204', async () => {
    const badCapital = await req('/api/backtests', {
      method: 'POST',
      cookie: userCookie,
      body: {
        strategyId: createdStrategyId,
        assetId: btcAssetId,
        startDate: '2024-01-01',
        endDate: '2025-12-31',
        initialCapital: -500,
      },
    });
    assert.equal(badCapital.status, 400);

    const badDates = await req('/api/backtests', {
      method: 'POST',
      cookie: userCookie,
      body: {
        strategyId: createdStrategyId,
        assetId: btcAssetId,
        startDate: '2025-12-31',
        endDate: '2024-01-01',
        initialCapital: 10000,
      },
    });
    assert.equal(badDates.status, 400);

    const run = await req('/api/backtests', {
      method: 'POST',
      cookie: userCookie,
      body: {
        strategyId: createdStrategyId,
        assetId: btcAssetId,
        startDate: '2024-01-01',
        endDate: '2025-12-31',
        initialCapital: 10000,
      },
    });
    assert.equal(run.status, 201);
    createdBacktestId = run.data.backtest.id;
    assert.ok(Array.isArray(run.data.backtest.equity_curve));
    assert.ok(run.data.backtest.equity_curve.length > 700);

    const exported = await req(`/api/backtests/${createdBacktestId}/export`, { cookie: userCookie });
    assert.equal(exported.status, 200);
    assert.equal(exported.data.schemaVersion, '1.0');
    assert.equal(exported.data.asset.ticker, 'BTC');
    assert.equal(exported.data.strategy.type, 'SMA');
    assert.equal(typeof exported.data.metrics.roiPercent, 'number');
    assert.ok(exported.data.series.length > 700);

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

  it('Admin: USER recebe 403 em /api/assets; ADMIN cria (201), testa 409, insere candle (201/400), edita (200) e exclui (204)', async () => {
    const userBlocked = await req('/api/assets', {
      method: 'POST',
      cookie: userCookie,
      body: { ticker: testTicker, name: 'Ativo Teste', market: 'CRYPTO' },
    });
    assert.equal(userBlocked.status, 403);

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

    const badCandle = await req(`/api/assets/${createdAssetId}/candles`, {
      method: 'POST',
      cookie: adminCookie,
      body: { date: '2026-01-02', open: 100, high: 90, low: 110, close: 105, volume: 1000 },
    });
    assert.equal(badCandle.status, 400);

    const okCandle = await req(`/api/assets/${createdAssetId}/candles`, {
      method: 'POST',
      cookie: adminCookie,
      body: { date: '2026-01-02', open: 100, high: 110, low: 95, close: 105, volume: 1000 },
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
