const state = {
  user: null,
  assets: [],
  strategies: [],
  backtests: [],
  activeBacktest: null,
  activeCandles: [],
  activeTab: 'candles',
  candlesChart: null,
  candlesSeries: null,
  equityChart: null,
  equityStrategySeries: null,
  equityBhSeries: null,
  resizeObserver: null,
};

const STRATEGY_DOCS = {
  SMA_CROSS: {
    label: 'Cruzamento SMA',
    how: 'Acompanha a tendência comparando uma média móvel simples curta com uma longa.',
    buy: 'A média simples curta cruza acima da média longa (tendência de alta).',
    sell: 'A média simples curta cruza abaixo da média longa (ou atinge stop-loss).',
  },
  EMA_CROSS: {
    label: 'Cruzamento EMA',
    how: 'Dá mais peso aos preços recentes através de médias móveis exponenciais, reagindo mais rápido que a SMA.',
    buy: 'A EMA curta cruza acima da EMA longa.',
    sell: 'A EMA curta cruza abaixo da EMA longa (ou atinge stop-loss).',
  },
  RSI: {
    label: 'Índice de Força Relativa',
    how: 'Mede momentos de exagero de queda ou alta (oscilador de 0 a 100) para operar reversões.',
    buy: 'O RSI cai abaixo do nível de sobrevenda (ativo descontado).',
    sell: 'O RSI sobe acima do nível de sobrecompra (ou atinge stop-loss).',
  },
  BOLLINGER: {
    label: 'Bandas de Bollinger',
    how: 'Usa média móvel e desvio padrão para criar um canal dinâmico de volatilidade em volta do preço.',
    buy: 'O candle fecha abaixo da banda inferior (preço esticado para baixo).',
    sell: 'O candle fecha acima da banda superior (ou atinge stop-loss).',
  },
  DONCHIAN: {
    label: 'Rompimento Donchian',
    how: 'Estratégia clássica seguidora de tendência baseada em máximas e mínimas de canais recentes.',
    buy: 'O preço rompe acima da máxima dos últimos N dias.',
    sell: 'O preço perde a mínima dos últimos M dias (ou atinge stop-loss).',
  },
  DCA: {
    label: 'Aporte Recorrente (DCA)',
    how: 'Divide o capital em compras periódicas de valor fixo para diluir o preço médio ao longo do tempo.',
    buy: 'A cada N dias (enquanto houver saldo disponível do capital inicial).',
    sell: 'Não vende no meio do caminho — mantém os ativos acumulados até o fim do período.',
  },
};

const REASON_LABELS = {
  SIGNAL: 'Sinal',
  STOP_LOSS: 'Stop-Loss',
  OPEN: 'Em aberto',
  DCA_BUY: 'Aporte DCA',
};

// ============================================================================
// UTILITÁRIOS DE API E FORMATAÇÃO (en-US para moeda)
// ============================================================================

async function api(url, options = {}) {
  const config = {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  };

  const response = await fetch(url, config);
  let data = null;

  if (response.status !== 204) {
    try {
      data = await response.json();
    } catch {
      data = null;
    }
  }

  if (!response.ok) {
    const message = data?.error || `Erro inesperado (HTTP ${response.status})`;
    return { ok: false, status: response.status, error: message, data };
  }

  return { ok: true, status: response.status, data };
}

function showAlert(message, type = 'error', statusCode = null) {
  const box = document.getElementById('alert-box');
  if (!box) return;

  const badge = statusCode
    ? `<span class="badge ${type === 'error' ? 'badge-danger' : 'badge-green'} mono">HTTP ${statusCode}</span>`
    : '';

  box.className = `alert alert-${type}`;
  box.innerHTML = `
    <div class="alert-left">
      ${badge}
      <span>${escapeHtml(message)}</span>
    </div>
    <button type="button" class="btn-link small" aria-label="Fechar alerta">✕</button>
  `;
  box.querySelector('button').addEventListener('click', () => box.classList.add('hidden'));
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function clearAlert() {
  const box = document.getElementById('alert-box');
  if (box) box.classList.add('hidden');
}

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function formatMoney(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '—';
  const sign = num < 0 ? '-' : '';
  return `${sign}$${Math.abs(num).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatPercent(value, withSign = true) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '—';
  const sign = withSign && num > 0 ? '+' : '';
  return `${sign}${num.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}%`;
}

function formatParamsSummary(type, params) {
  if (!params) return '';
  const parts = [];
  if (type === 'SMA_CROSS' || type === 'EMA_CROSS') {
    parts.push(`Curta ${params.shortPeriod}d / Longa ${params.longPeriod}d`);
  } else if (type === 'RSI') {
    parts.push(`RSI(${params.period}) · <${params.oversold} / >${params.overbought}`);
  } else if (type === 'BOLLINGER') {
    parts.push(`BB(${params.period}, ${params.stdDev}σ)`);
  } else if (type === 'DONCHIAN') {
    parts.push(`Alta ${params.entryPeriod}d / Baixa ${params.exitPeriod}d`);
  } else if (type === 'DCA') {
    parts.push(`${formatMoney(params.amountPerBuy)} / ${params.intervalDays}d`);
  }

  const fee = params.feePercent ?? 0.1;
  const stop = params.stopLossPercent ?? 0;
  parts.push(`Taxa ${fee}%`);
  if (Number(stop) > 0) parts.push(`Stop ${stop}%`);
  return parts.join(' · ');
}

function subtractMonths(dateStr, months) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString().slice(0, 10);
}

// ============================================================================
// SESSÃO E CABEÇALHO
// ============================================================================

async function loadSession() {
  const res = await api('/api/auth/me');
  state.user = res.ok ? res.data.user : null;
  renderUserControls();
}

function renderUserControls() {
  const container = document.getElementById('user-controls');
  if (!container) return;

  if (!state.user) {
    container.innerHTML = `<span class="badge mono">Desconectado</span>`;
    return;
  }

  const roleClass = state.user.role === 'ADMIN' ? 'badge-yellow' : 'badge-green';
  container.innerHTML = `
    <span class="badge ${roleClass} mono">${escapeHtml(state.user.role)}</span>
    <span class="small">${escapeHtml(state.user.name)}</span>
    <button type="button" id="btn-logout" class="btn btn-ghost btn-sm">Sair</button>
  `;

  document.getElementById('btn-logout').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' });
    state.user = null;
    window.location.href = '/';
  });
}

async function loadAssets() {
  const res = await api('/api/assets');
  if (res.ok) {
    state.assets = res.data.assets || [];
  }
}

function renderTickerStrip() {
  const strip = document.getElementById('ticker-strip');
  if (!strip) return;

  if (!state.assets.length) {
    strip.innerHTML = `<span class="muted small">Nenhum ativo cadastrado.</span>`;
    return;
  }

  strip.innerHTML = state.assets
    .map(
      (a) => `
      <div class="ticker-chip">
        <span class="ticker-symbol mono">${escapeHtml(a.ticker)}</span>
        <span class="ticker-market mono">${escapeHtml(a.market)}</span>
        <span class="mono">${a.last_close ? formatMoney(a.last_close) : '—'}</span>
        <span class="muted mono small">${a.last_date ? `até ${escapeHtml(a.last_date)}` : ''}</span>
      </div>`
    )
    .join('');
}

// ============================================================================
// AUTENTICAÇÃO
// ============================================================================

function setupAuthForms() {
  const tabs = document.querySelectorAll('[data-auth-tab]');
  const loginForm = document.getElementById('login-form');
  const registerForm = document.getElementById('register-form');

  tabs.forEach((btn) => {
    btn.addEventListener('click', () => {
      clearAlert();
      const target = btn.dataset.authTab;
      tabs.forEach((t) => {
        const active = t.dataset.authTab === target;
        t.classList.toggle('active', active);
        t.setAttribute('aria-selected', String(active));
      });
      loginForm.classList.toggle('hidden', target !== 'login');
      registerForm.classList.toggle('hidden', target !== 'register');
    });
  });

  document.querySelectorAll('[data-demo-login]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const role = btn.dataset.demoLogin;
      document.getElementById('login-email').value =
        role === 'admin' ? 'admin@backtest.local' : 'user@backtest.local';
      document.getElementById('login-password').value =
        role === 'admin' ? 'Admin123!' : 'User123!';
    });
  });

  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearAlert();
    const email = document.getElementById('login-email').value.trim();
    const password = document.getElementById('login-password').value;

    const res = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });

    if (!res.ok) {
      showAlert(res.error, 'error', res.status);
      return;
    }

    state.user = res.data.user;
    renderUserControls();
    await enterDashboard();
    showAlert(`Bem-vindo(a), ${state.user.name}!`, 'success', res.status);
  });

  registerForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearAlert();
    const name = document.getElementById('reg-name').value.trim();
    const email = document.getElementById('reg-email').value.trim();
    const password = document.getElementById('reg-password').value;

    const res = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ name, email, password }),
    });

    if (!res.ok) {
      showAlert(res.error, 'error', res.status);
      return;
    }

    state.user = res.data.user;
    renderUserControls();
    await enterDashboard();
    showAlert('Conta criada com sucesso!', 'success', res.status);
  });
}

// ============================================================================
// DASHBOARD PRINCIPAL
// ============================================================================

async function enterDashboard() {
  document.getElementById('auth-section').classList.add('hidden');
  document.getElementById('dashboard-section').classList.remove('hidden');

  await Promise.all([loadStrategies(), loadBacktests()]);
  renderAssetSelect();
  applyAssetDateRange('all');
  renderStrategyList();
  updateSimulatorExplainer();
  renderBacktestHistory();

  if (state.backtests.length > 0 && !state.activeBacktest) {
    await loadBacktestDetail(state.backtests[0].id);
  }
}

async function loadStrategies() {
  const res = await api('/api/strategies');
  if (res.ok) {
    state.strategies = res.data.strategies || [];
  } else {
    showAlert(res.error, 'error', res.status);
  }
}

async function loadBacktests() {
  const res = await api('/api/backtests');
  if (res.ok) {
    state.backtests = res.data.backtests || [];
  } else {
    showAlert(res.error, 'error', res.status);
  }
}

function getSelectedAsset() {
  const select = document.getElementById('bt-asset');
  const id = Number(select?.value);
  return state.assets.find((a) => a.id === id) || state.assets[0] || null;
}

function applyAssetDateRange(range) {
  const asset = getSelectedAsset();
  const startInput = document.getElementById('bt-start');
  const endInput = document.getElementById('bt-end');
  if (!asset || !startInput || !endInput) return;

  const minDate = asset.first_date || '2024-01-01';
  const maxDate = asset.last_date || '2026-12-08';

  endInput.value = maxDate;
  if (range === '6m') {
    const candidate = subtractMonths(maxDate, 6);
    startInput.value = candidate < minDate ? minDate : candidate;
  } else if (range === '1y') {
    const candidate = subtractMonths(maxDate, 12);
    startInput.value = candidate < minDate ? minDate : candidate;
  } else if (range === '2y') {
    const candidate = subtractMonths(maxDate, 24);
    startInput.value = candidate < minDate ? minDate : candidate;
  } else {
    startInput.value = minDate;
  }
}

function renderAssetSelect() {
  const select = document.getElementById('bt-asset');
  if (!select) return;

  select.innerHTML = state.assets
    .map(
      (a) =>
        `<option value="${a.id}">${escapeHtml(a.ticker)} — ${escapeHtml(a.name)} (${a.candle_count}d)</option>`
    )
    .join('');
}

function updateSimulatorExplainer() {
  const select = document.getElementById('bt-strategy');
  const strat = state.strategies.find((s) => String(s.id) === String(select?.value));

  const titleEl = document.getElementById('exp-title');
  const badgeEl = document.getElementById('exp-badge');
  const howEl = document.getElementById('exp-how');
  const buyEl = document.getElementById('exp-buy');
  const sellEl = document.getElementById('exp-sell');
  const paramsEl = document.getElementById('exp-params');
  const feeInput = document.getElementById('bt-fee');
  const stopInput = document.getElementById('bt-stop');

  if (!strat) {
    titleEl.textContent = 'Nenhuma estratégia selecionada';
    badgeEl.textContent = '—';
    howEl.textContent = 'Crie uma estratégia abaixo para começar.';
    buyEl.textContent = '—';
    sellEl.textContent = '—';
    paramsEl.textContent = '';
    return;
  }

  const doc = STRATEGY_DOCS[strat.type] || STRATEGY_DOCS.SMA_CROSS;
  titleEl.textContent = doc.label;
  badgeEl.textContent = strat.type;
  howEl.textContent = doc.how;
  buyEl.textContent = doc.buy;
  sellEl.textContent = doc.sell;
  paramsEl.textContent = formatParamsSummary(strat.type, strat.params);

  if (feeInput) feeInput.value = strat.params?.feePercent ?? 0.1;
  if (stopInput) stopInput.value = strat.params?.stopLossPercent ?? 0;
}

function renderStrategyList() {
  const select = document.getElementById('bt-strategy');
  const list = document.getElementById('strategy-list');
  if (!select || !list) return;

  if (!state.strategies.length) {
    select.innerHTML = `<option value="">Crie uma estratégia abaixo</option>`;
    list.innerHTML = `<li class="muted small">Você ainda não cadastrou nenhuma estratégia.</li>`;
    updateSimulatorExplainer();
    return;
  }

  const prevSelected = select.value;
  select.innerHTML = state.strategies
    .map((s) => `<option value="${s.id}">[${escapeHtml(s.type)}] ${escapeHtml(s.name)}</option>`)
    .join('');

  if (prevSelected && state.strategies.some((s) => String(s.id) === prevSelected)) {
    select.value = prevSelected;
  }

  list.innerHTML = state.strategies
    .map(
      (s) => `
      <li class="strategy-item">
        <div class="strategy-meta">
          <div class="strategy-head">
            <span class="badge badge-yellow mono">${escapeHtml(s.type)}</span>
            <strong>${escapeHtml(s.name)}</strong>
          </div>
          <span class="mono small muted">${escapeHtml(formatParamsSummary(s.type, s.params))}</span>
          ${s.description ? `<span class="small muted">${escapeHtml(s.description)}</span>` : ''}
        </div>
        <div class="strategy-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-use-strat="${s.id}">Selecionar</button>
          <button type="button" class="btn btn-ghost btn-sm" data-edit-strat="${s.id}">Editar</button>
          <button type="button" class="btn btn-danger btn-sm" data-del-strat="${s.id}">Excluir</button>
        </div>
      </li>`
    )
    .join('');

  list.querySelectorAll('[data-use-strat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      select.value = btn.dataset.useStrat;
      updateSimulatorExplainer();
      select.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  });

  list.querySelectorAll('[data-edit-strat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const strat = state.strategies.find((s) => s.id === Number(btn.dataset.editStrat));
      if (strat) openStrategyEditor(strat);
    });
  });

  list.querySelectorAll('[data-del-strat]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.delStrat);
      if (!confirm('Excluir esta estratégia e os backtests vinculados a ela?')) return;

      const res = await api(`/api/strategies/${id}`, { method: 'DELETE' });
      if (!res.ok) {
        showAlert(res.error, 'error', res.status);
        return;
      }

      showAlert('Estratégia removida.', 'success', res.status);
      await Promise.all([loadStrategies(), loadBacktests()]);
      renderStrategyList();
      updateSimulatorExplainer();
      renderBacktestHistory();
    });
  });
}

function toggleParamFields(type) {
  const isMa = type === 'SMA_CROSS' || type === 'EMA_CROSS';
  document.getElementById('params-ma').classList.toggle('hidden', !isMa);
  document.getElementById('params-rsi').classList.toggle('hidden', type !== 'RSI');
  document.getElementById('params-bollinger').classList.toggle('hidden', type !== 'BOLLINGER');
  document.getElementById('params-donchian').classList.toggle('hidden', type !== 'DONCHIAN');
  document.getElementById('params-dca').classList.toggle('hidden', type !== 'DCA');

  const hint = document.getElementById('editor-explainer');
  const doc = STRATEGY_DOCS[type];
  if (hint && doc) {
    hint.textContent = `${doc.how} Compra: ${doc.buy}`;
  }
}

function openStrategyEditor(strategy = null) {
  const form = document.getElementById('strategy-form');
  form.classList.remove('hidden');

  if (strategy) {
    document.getElementById('strat-form-title').textContent = `Editando: ${strategy.name}`;
    document.getElementById('strat-id').value = strategy.id;
    document.getElementById('strat-name').value = strategy.name;
    document.getElementById('strat-type').value = strategy.type;
    document.getElementById('strat-desc').value = strategy.description || '';
    document.getElementById('param-fee').value = strategy.params?.feePercent ?? 0.1;
    document.getElementById('param-stop').value = strategy.params?.stopLossPercent ?? 0;
    toggleParamFields(strategy.type);

    if (strategy.type === 'SMA_CROSS' || strategy.type === 'EMA_CROSS') {
      document.getElementById('param-short').value = strategy.params.shortPeriod;
      document.getElementById('param-long').value = strategy.params.longPeriod;
    } else if (strategy.type === 'RSI') {
      document.getElementById('param-period').value = strategy.params.period;
      document.getElementById('param-oversold').value = strategy.params.oversold;
      document.getElementById('param-overbought').value = strategy.params.overbought;
    } else if (strategy.type === 'BOLLINGER') {
      document.getElementById('param-bb-period').value = strategy.params.period;
      document.getElementById('param-bb-std').value = strategy.params.stdDev;
    } else if (strategy.type === 'DONCHIAN') {
      document.getElementById('param-don-entry').value = strategy.params.entryPeriod;
      document.getElementById('param-don-exit').value = strategy.params.exitPeriod;
    } else if (strategy.type === 'DCA') {
      document.getElementById('param-interval').value = strategy.params.intervalDays;
      document.getElementById('param-amount').value = strategy.params.amountPerBuy;
    }
  } else {
    document.getElementById('strat-form-title').textContent = 'Nova Estratégia';
    document.getElementById('strat-id').value = '';
    document.getElementById('strat-name').value = '';
    document.getElementById('strat-type').value = 'SMA_CROSS';
    document.getElementById('strat-desc').value = '';
    document.getElementById('param-fee').value = 0.1;
    document.getElementById('param-stop').value = 0;
    toggleParamFields('SMA_CROSS');
  }

  form.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function setupStrategyEditor() {
  const form = document.getElementById('strategy-form');
  const typeSelect = document.getElementById('strat-type');

  document.getElementById('btn-new-strategy').addEventListener('click', () => {
    clearAlert();
    openStrategyEditor(null);
  });

  document.getElementById('btn-cancel-strategy').addEventListener('click', () => {
    form.classList.add('hidden');
  });

  typeSelect.addEventListener('change', () => toggleParamFields(typeSelect.value));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearAlert();

    const id = document.getElementById('strat-id').value;
    const name = document.getElementById('strat-name').value.trim();
    const type = typeSelect.value;
    const description = document.getElementById('strat-desc').value.trim();
    const feePercent = Number(document.getElementById('param-fee').value);
    const stopLossPercent = Number(document.getElementById('param-stop').value);

    let params = { feePercent, stopLossPercent };
    if (type === 'SMA_CROSS' || type === 'EMA_CROSS') {
      params = {
        ...params,
        shortPeriod: Number(document.getElementById('param-short').value),
        longPeriod: Number(document.getElementById('param-long').value),
      };
    } else if (type === 'RSI') {
      params = {
        ...params,
        period: Number(document.getElementById('param-period').value),
        oversold: Number(document.getElementById('param-oversold').value),
        overbought: Number(document.getElementById('param-overbought').value),
      };
    } else if (type === 'BOLLINGER') {
      params = {
        ...params,
        period: Number(document.getElementById('param-bb-period').value),
        stdDev: Number(document.getElementById('param-bb-std').value),
      };
    } else if (type === 'DONCHIAN') {
      params = {
        ...params,
        entryPeriod: Number(document.getElementById('param-don-entry').value),
        exitPeriod: Number(document.getElementById('param-don-exit').value),
      };
    } else if (type === 'DCA') {
      params = {
        ...params,
        intervalDays: Number(document.getElementById('param-interval').value),
        amountPerBuy: Number(document.getElementById('param-amount').value),
      };
    }

    const res = await api(id ? `/api/strategies/${id}` : '/api/strategies', {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify({ name, type, params, description }),
    });

    if (!res.ok) {
      showAlert(res.error, 'error', res.status);
      return;
    }

    form.classList.add('hidden');
    showAlert(id ? 'Estratégia atualizada!' : 'Estratégia criada com sucesso!', 'success', res.status);
    await loadStrategies();
    renderStrategyList();
    if (!id && res.data?.strategy?.id) {
      document.getElementById('bt-strategy').value = String(res.data.strategy.id);
    }
    updateSimulatorExplainer();
  });
}

// ============================================================================
// EXECUÇÃO DE BACKTEST, ABAS E TRADINGVIEW LIGHTWEIGHT CHARTS v4.2.0
// ============================================================================

function setupResultTabs() {
  const buttons = document.querySelectorAll('[data-result-tab]');
  const panes = {
    candles: document.getElementById('tab-candles'),
    equity: document.getElementById('tab-equity'),
    trades: document.getElementById('tab-trades'),
  };

  buttons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.resultTab;
      state.activeTab = target;

      buttons.forEach((b) => {
        const active = b.dataset.resultTab === target;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
      });

      Object.entries(panes).forEach(([key, pane]) => {
        pane.classList.toggle('hidden', key !== target);
      });

      requestAnimationFrame(() => resizeCharts(true));
    });
  });

  document.getElementById('btn-reset-zoom').addEventListener('click', () => {
    if (state.activeTab === 'candles' && state.candlesChart) {
      state.candlesChart.timeScale().fitContent();
    } else if (state.activeTab === 'equity' && state.equityChart) {
      state.equityChart.timeScale().fitContent();
    }
  });
}

function setupBacktestRunner() {
  document.getElementById('bt-asset').addEventListener('change', () => applyAssetDateRange('all'));
  document.getElementById('bt-strategy').addEventListener('change', updateSimulatorExplainer);

  document.querySelectorAll('[data-range]').forEach((btn) => {
    btn.addEventListener('click', () => applyAssetDateRange(btn.dataset.range));
  });

  document.getElementById('backtest-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearAlert();

    const btn = document.getElementById('btn-run-backtest');
    btn.disabled = true;
    btn.textContent = 'Simulando...';

    const payload = {
      strategyId: Number(document.getElementById('bt-strategy').value),
      assetId: Number(document.getElementById('bt-asset').value),
      startDate: document.getElementById('bt-start').value,
      endDate: document.getElementById('bt-end').value,
      initialCapital: Number(document.getElementById('bt-capital').value),
      feePercent: Number(document.getElementById('bt-fee').value),
      stopLossPercent: Number(document.getElementById('bt-stop').value),
    };

    const res = await api('/api/backtests', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    btn.disabled = false;
    btn.textContent = 'Rodar Backtest';

    if (!res.ok) {
      showAlert(res.error, 'error', res.status);
      return;
    }

    await displayBacktestResult(res.data.backtest);
    await loadBacktests();
    renderBacktestHistory();
    showAlert('Backtest concluído e salvo no histórico!', 'success', res.status);
  });

  document.getElementById('btn-export-json').addEventListener('click', () => {
    if (!state.activeBacktest) return;
    window.location.href = `/api/backtests/${state.activeBacktest.id}/export?download=1`;
  });

  document.getElementById('btn-copy-json').addEventListener('click', async () => {
    if (!state.activeBacktest) return;
    const res = await api(`/api/backtests/${state.activeBacktest.id}/export`);
    if (!res.ok) {
      showAlert(res.error, 'error', res.status);
      return;
    }
    try {
      await navigator.clipboard.writeText(JSON.stringify(res.data, null, 2));
      showAlert('JSON estruturado copiado para a área de transferência!', 'success', res.status);
    } catch {
      showAlert('Não foi possível copiar automaticamente. Use o botão Exportar JSON.', 'error');
    }
  });
}

async function loadBacktestDetail(id) {
  const res = await api(`/api/backtests/${id}`);
  if (!res.ok) {
    showAlert(res.error, 'error', res.status);
    return;
  }
  await displayBacktestResult(res.data.backtest);
  renderBacktestHistory();
}

async function displayBacktestResult(bt) {
  state.activeBacktest = bt;

  const candlesRes = await api(
    `/api/assets/${bt.asset_id}/candles?startDate=${encodeURIComponent(bt.start_date)}&endDate=${encodeURIComponent(bt.end_date)}`
  );
  state.activeCandles = candlesRes.ok ? candlesRes.data.candles || [] : [];

  renderKpis(bt);
  renderTradesTable(bt);
  renderInteractiveCharts(bt, state.activeCandles);
}

function renderKpis(bt) {
  const roiEl = document.getElementById('kpi-roi');
  const vsBhEl = document.getElementById('kpi-vs-bh');
  const finalEl = document.getElementById('kpi-final');
  const initialEl = document.getElementById('kpi-initial');
  const ddEl = document.getElementById('kpi-drawdown');
  const winRateEl = document.getElementById('kpi-winrate');
  const bhRoiEl = document.getElementById('kpi-bh-roi');

  const diff = bt.roi_percent - bt.buy_hold_roi_percent;
  roiEl.textContent = formatPercent(bt.roi_percent);
  roiEl.className = `kpi-value mono ${bt.roi_percent >= 0 ? 'pos' : 'neg'}`;

  vsBhEl.textContent = `${formatPercent(diff)} vs. Buy & Hold`;
  vsBhEl.className = `kpi-sub mono ${diff >= 0 ? 'pos' : 'neg'}`;

  finalEl.textContent = formatMoney(bt.final_balance);
  initialEl.textContent = `Capital inicial: ${formatMoney(bt.initial_capital)}`;

  ddEl.textContent = `-${formatPercent(bt.max_drawdown_percent, false)}`;
  ddEl.className = 'kpi-value mono neg';

  const winRate = Number(bt.win_rate_percent ?? 0);
  winRateEl.textContent = `${formatPercent(winRate, false)} · ${bt.total_trades}`;
  bhRoiEl.textContent = `Buy & Hold: ${formatPercent(bt.buy_hold_roi_percent)} (${formatMoney(bt.buy_hold_final)})`;

  document.getElementById('chart-title').textContent = `${bt.asset_ticker} · ${bt.strategy_name}`;
  document.getElementById('chart-subtitle').textContent =
    `${bt.strategy_type} (${formatParamsSummary(bt.strategy_type, bt.strategy_params)}) · ${bt.start_date} até ${bt.end_date}`;

  document.getElementById('trades-tab-count').textContent = String((bt.trades || []).length);
  document.getElementById('btn-reset-zoom').disabled = false;
  document.getElementById('btn-export-json').disabled = false;
  document.getElementById('btn-copy-json').disabled = false;
  document.getElementById('chart-empty').classList.add('hidden');
}

function destroyCharts() {
  if (state.resizeObserver) {
    state.resizeObserver.disconnect();
    state.resizeObserver = null;
  }
  if (state.candlesChart) {
    state.candlesChart.remove();
    state.candlesChart = null;
    state.candlesSeries = null;
  }
  if (state.equityChart) {
    state.equityChart.remove();
    state.equityChart = null;
    state.equityStrategySeries = null;
    state.equityBhSeries = null;
  }
}

function resizeCharts(fit = false) {
  const cEl = document.getElementById('candles-chart');
  const eEl = document.getElementById('equity-chart');

  if (state.candlesChart && cEl && cEl.clientWidth > 0) {
    state.candlesChart.applyOptions({ width: cEl.clientWidth, height: cEl.clientHeight || 410 });
    if (fit) state.candlesChart.timeScale().fitContent();
  }
  if (state.equityChart && eEl && eEl.clientWidth > 0) {
    state.equityChart.applyOptions({ width: eEl.clientWidth, height: eEl.clientHeight || 410 });
    if (fit) state.equityChart.timeScale().fitContent();
  }
}

function renderInteractiveCharts(bt, candles) {
  if (typeof LightweightCharts === 'undefined') return;
  destroyCharts();

  const cEl = document.getElementById('candles-chart');
  const eEl = document.getElementById('equity-chart');
  const cReadout = document.getElementById('candles-readout');
  const eReadout = document.getElementById('equity-readout');

  const commonOptions = {
    layout: {
      background: { color: '#0B0F17' },
      textColor: '#94A3B8',
      fontFamily: "'JetBrains Mono', monospace",
      fontSize: 11,
    },
    grid: {
      vertLines: { color: 'rgba(148, 163, 184, 0.08)' },
      horzLines: { color: 'rgba(148, 163, 184, 0.08)' },
    },
    crosshair: {
      mode: LightweightCharts.CrosshairMode.Normal,
    },
    rightPriceScale: {
      borderColor: 'rgba(148, 163, 184, 0.2)',
    },
    timeScale: {
      borderColor: 'rgba(148, 163, 184, 0.2)',
      timeVisible: false,
    },
  };

  // 1) Gráfico de Candles OHLC + Sinais BUY/SELL
  const candlesWidth = cEl.clientWidth || eEl.clientWidth || 720;
  state.candlesChart = LightweightCharts.createChart(cEl, {
    ...commonOptions,
    width: candlesWidth,
    height: cEl.clientHeight || 410,
  });

  state.candlesSeries = state.candlesChart.addCandlestickSeries({
    upColor: '#22C55E',
    downColor: '#EF4444',
    borderVisible: false,
    wickUpColor: '#22C55E',
    wickDownColor: '#EF4444',
  });

  const ohlcData = candles.map((c) => ({
    time: c.date,
    open: Number(c.open),
    high: Number(c.high),
    low: Number(c.low),
    close: Number(c.close),
  }));
  state.candlesSeries.setData(ohlcData);

  const markerList = (bt.markers || [])
    .slice()
    .sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0))
    .map((m) => ({
      time: m.time,
      position: m.type === 'BUY' ? 'belowBar' : 'aboveBar',
      color: m.type === 'BUY' ? '#22C55E' : '#EF4444',
      shape: m.type === 'BUY' ? 'arrowUp' : 'arrowDown',
      text: m.type === 'BUY' ? 'BUY' : m.reason === 'STOP_LOSS' ? 'STOP' : 'SELL',
    }));
  state.candlesSeries.setMarkers(markerList);
  state.candlesChart.timeScale().fitContent();

  // 2) Gráfico de Patrimônio vs. Buy & Hold
  const equityWidth = eEl.clientWidth || candlesWidth;
  state.equityChart = LightweightCharts.createChart(eEl, {
    ...commonOptions,
    width: equityWidth,
    height: eEl.clientHeight || 410,
  });

  const isPositive = bt.roi_percent >= 0;
  const stratColor = isPositive ? '#22C55E' : '#EF4444';
  const stratTop = isPositive ? 'rgba(34, 197, 94, 0.28)' : 'rgba(239, 68, 68, 0.25)';

  state.equityStrategySeries = state.equityChart.addAreaSeries({
    lineColor: stratColor,
    topColor: stratTop,
    bottomColor: 'rgba(11, 15, 23, 0.0)',
    lineWidth: 2,
    title: 'Estratégia',
  });

  state.equityBhSeries = state.equityChart.addLineSeries({
    color: '#94A3B8',
    lineWidth: 2,
    lineStyle: LightweightCharts.LineStyle.Dashed,
    title: 'Buy & Hold',
  });

  const curve = bt.equity_curve || [];
  const curveByDate = new Map();
  const stratPoints = [];
  const bhPoints = [];

  for (const p of curve) {
    curveByDate.set(p.date, p);
    stratPoints.push({ time: p.date, value: Number(p.strategy) });
    bhPoints.push({ time: p.date, value: Number(p.buyHold) });
  }

  state.equityStrategySeries.setData(stratPoints);
  state.equityBhSeries.setData(bhPoints);
  state.equityChart.timeScale().fitContent();

  // Readout e sincronização de crosshair por data
  const ohlcByDate = new Map(ohlcData.map((d) => [d.time, d]));
  let syncingCrosshair = false;

  state.candlesChart.subscribeCrosshairMove((param) => {
    if (!param || !param.time) {
      cReadout.textContent = 'Passe o mouse sobre os candles ou use o scroll para dar zoom.';
      if (!syncingCrosshair && state.equityChart) {
        syncingCrosshair = true;
        state.equityChart.clearCrosshairPosition();
        syncingCrosshair = false;
      }
      return;
    }

    const bar = param.seriesData.get(state.candlesSeries);
    if (bar) {
      cReadout.innerHTML =
        `<span>${escapeHtml(param.time)}</span>` +
        `<span>O: ${formatMoney(bar.open)}</span>` +
        `<span class="pos">H: ${formatMoney(bar.high)}</span>` +
        `<span class="neg">L: ${formatMoney(bar.low)}</span>` +
        `<span>C: <strong>${formatMoney(bar.close)}</strong></span>`;
    }

    if (!syncingCrosshair && state.equityChart && curveByDate.has(param.time)) {
      syncingCrosshair = true;
      state.equityChart.setCrosshairPosition(
        curveByDate.get(param.time).strategy,
        param.time,
        state.equityStrategySeries
      );
      syncingCrosshair = false;
    }
  });

  state.equityChart.subscribeCrosshairMove((param) => {
    if (!param || !param.time) {
      eReadout.textContent = 'Comparativo diário entre a estratégia e Buy & Hold (linha cinza tracejada).';
      if (!syncingCrosshair && state.candlesChart) {
        syncingCrosshair = true;
        state.candlesChart.clearCrosshairPosition();
        syncingCrosshair = false;
      }
      return;
    }

    const stratVal = param.seriesData.get(state.equityStrategySeries);
    const bhVal = param.seriesData.get(state.equityBhSeries);
    if (stratVal && bhVal) {
      eReadout.innerHTML =
        `<span>${escapeHtml(param.time)}</span>` +
        `<span class="${isPositive ? 'pos' : 'neg'}">Estratégia: <strong>${formatMoney(stratVal.value)}</strong></span>` +
        `<span>Buy &amp; Hold: ${formatMoney(bhVal.value)}</span>`;
    }

    if (!syncingCrosshair && state.candlesChart && ohlcByDate.has(param.time)) {
      syncingCrosshair = true;
      state.candlesChart.setCrosshairPosition(
        ohlcByDate.get(param.time).close,
        param.time,
        state.candlesSeries
      );
      syncingCrosshair = false;
    }
  });

  // Responsividade automática
  state.resizeObserver = new ResizeObserver(() => resizeCharts(false));
  state.resizeObserver.observe(cEl.parentElement);
  state.resizeObserver.observe(eEl.parentElement);
}

function renderTradesTable(bt) {
  const tbody = document.getElementById('trades-tbody');
  if (!tbody) return;

  const trades = bt.trades || [];
  if (!trades.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="muted center">Nenhuma operação executada neste período.</td></tr>`;
    return;
  }

  tbody.innerHTML = trades
    .map((t) => {
      const cls = t.pnl >= 0 ? 'pos' : 'neg';
      const reasonText = REASON_LABELS[t.reason] || t.reason || 'Sinal';
      const badgeCls = t.reason === 'STOP_LOSS' ? 'badge-danger' : t.reason === 'OPEN' ? 'badge-yellow' : '';
      return `
      <tr>
        <td class="mono">${escapeHtml(t.entryDate)}</td>
        <td class="num">${formatMoney(t.entryPrice)}</td>
        <td class="mono">${escapeHtml(t.exitDate)}</td>
        <td class="num">${formatMoney(t.exitPrice)}</td>
        <td><span class="badge ${badgeCls} mono">${escapeHtml(reasonText)}</span></td>
        <td class="num ${cls}">${formatPercent(t.returnPct)}</td>
        <td class="num ${cls}">${formatMoney(t.pnl)}</td>
      </tr>`;
    })
    .join('');
}

function renderBacktestHistory() {
  const tbody = document.getElementById('backtests-tbody');
  const countEl = document.getElementById('history-count');
  if (!tbody) return;

  countEl.textContent = `${state.backtests.length} ${state.backtests.length === 1 ? 'registro' : 'registros'}`;

  if (!state.backtests.length) {
    tbody.innerHTML = `<tr><td colspan="9" class="muted center">Nenhuma simulação registrada ainda.</td></tr>`;
    return;
  }

  tbody.innerHTML = state.backtests
    .map((b) => {
      const selected = state.activeBacktest && state.activeBacktest.id === b.id ? 'selected-row' : '';
      return `
      <tr class="${selected}">
        <td><strong class="mono">${escapeHtml(b.asset_ticker)}</strong></td>
        <td>
          <span>${escapeHtml(b.strategy_name)}</span>
          <span class="badge mono">${escapeHtml(b.strategy_type)}</span>
        </td>
        <td class="mono small muted">${escapeHtml(b.start_date)} → ${escapeHtml(b.end_date)}</td>
        <td class="num">${formatMoney(b.final_balance)}</td>
        <td class="num ${b.roi_percent >= 0 ? 'pos' : 'neg'}">${formatPercent(b.roi_percent)}</td>
        <td class="num ${b.buy_hold_roi_percent >= 0 ? 'pos' : 'neg'}">${formatPercent(b.buy_hold_roi_percent)}</td>
        <td class="num neg">-${formatPercent(b.max_drawdown_percent, false)}</td>
        <td class="num">${b.total_trades}</td>
        <td class="actions-col">
          <div class="row-actions">
            <button type="button" class="btn btn-ghost btn-sm" data-view-bt="${b.id}">Abrir</button>
            <a class="btn btn-ghost btn-sm" href="/api/backtests/${b.id}/export?download=1">JSON</a>
            <button type="button" class="btn btn-danger btn-sm" data-del-bt="${b.id}">Excluir</button>
          </div>
        </td>
      </tr>`;
    })
    .join('');

  tbody.querySelectorAll('[data-view-bt]').forEach((btn) => {
    btn.addEventListener('click', () => loadBacktestDetail(Number(btn.dataset.viewBt)));
  });

  tbody.querySelectorAll('[data-del-bt]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.delBt);
      if (!confirm('Excluir este registro de backtest?')) return;

      const res = await api(`/api/backtests/${id}`, { method: 'DELETE' });
      if (!res.ok) {
        showAlert(res.error, 'error', res.status);
        return;
      }

      if (state.activeBacktest && state.activeBacktest.id === id) {
        state.activeBacktest = null;
      }
      showAlert('Backtest removido do histórico.', 'success', res.status);
      await loadBacktests();
      renderBacktestHistory();
    });
  });
}

// ============================================================================
// PÁGINA ADMIN (SYNC REAL + GESTÃO DE ATIVOS E CANDLES)
// ============================================================================

async function initAdminPage() {
  const gate = document.getElementById('admin-gate');
  const panel = document.getElementById('admin-panel');

  if (!state.user) {
    gate.classList.remove('hidden');
    document.getElementById('admin-gate-code').textContent = 'HTTP 401';
    document.getElementById('admin-gate-title').textContent = 'Autenticação obrigatória';
    document.getElementById('admin-gate-msg').textContent =
      'Você não está autenticado. Entre com uma conta ADMIN na página inicial para acessar este painel.';
    return;
  }

  if (state.user.role !== 'ADMIN') {
    gate.classList.remove('hidden');
    document.getElementById('admin-gate-code').textContent = 'HTTP 403';
    document.getElementById('admin-gate-title').textContent = 'Acesso restrito a administradores';
    document.getElementById('admin-gate-msg').textContent =
      `Você está logado como ${state.user.email} (perfil USER). Apenas contas ADMIN podem gerenciar ativos e cotações.`;

    const testBtn = document.getElementById('btn-test-403');
    testBtn.classList.remove('hidden');
    testBtn.addEventListener('click', async () => {
      const res = await api('/api/assets', {
        method: 'POST',
        body: JSON.stringify({ ticker: 'TEST', name: 'Teste', market: 'CRYPTO' }),
      });
      showAlert(res.error, 'error', res.status);
    });
    return;
  }

  panel.classList.remove('hidden');
  setupAdminForms();
  await refreshAdminAssets();
}

async function refreshAdminAssets() {
  await loadAssets();
  renderAdminAssets();
}

function renderAdminAssets() {
  const tbody = document.getElementById('admin-assets-tbody');
  const countEl = document.getElementById('admin-assets-count');
  const candleSelect = document.getElementById('candle-asset');

  countEl.textContent = `${state.assets.length} ativos`;
  candleSelect.innerHTML = state.assets
    .map((a) => `<option value="${a.id}">${escapeHtml(a.ticker)} — ${escapeHtml(a.name)}</option>`)
    .join('');

  tbody.innerHTML = state.assets
    .map(
      (a) => `
      <tr>
        <td><strong class="mono">${escapeHtml(a.ticker)}</strong></td>
        <td>${escapeHtml(a.name)}</td>
        <td><span class="badge mono">${escapeHtml(a.market)}</span></td>
        <td class="num">${a.candle_count}</td>
        <td class="mono small">${a.last_date ? escapeHtml(a.last_date) : '<span class="muted">Sem histórico</span>'}</td>
        <td class="num">${a.last_close ? formatMoney(a.last_close) : '—'}</td>
        <td class="actions-col">
          <div class="row-actions">
            <button type="button" class="btn btn-ghost btn-sm" data-sync-asset="${a.id}" data-ticker="${escapeHtml(a.ticker)}">
              Sincronizar Histórico Real
            </button>
            <button type="button" class="btn btn-ghost btn-sm" data-candles-asset="${a.id}">Candles</button>
            <button type="button" class="btn btn-ghost btn-sm" data-edit-asset="${a.id}">Editar</button>
            <button type="button" class="btn btn-danger btn-sm" data-del-asset="${a.id}">Excluir</button>
          </div>
        </td>
      </tr>`
    )
    .join('');

  tbody.querySelectorAll('[data-sync-asset]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      clearAlert();
      const id = Number(btn.dataset.syncAsset);
      const ticker = btn.dataset.ticker;
      btn.disabled = true;
      btn.textContent = 'Sincronizando...';

      const res = await api(`/api/assets/${id}/sync`, { method: 'POST' });

      btn.disabled = false;
      btn.textContent = 'Sincronizar Histórico Real';

      if (!res.ok) {
        showAlert(res.error, 'error', res.status);
        return;
      }

      showAlert(
        `${ticker}: ${res.data.syncedCount} candles reais sincronizados (última data: ${res.data.latestDate}).`,
        'success',
        res.status
      );
      await refreshAdminAssets();
    });
  });

  tbody.querySelectorAll('[data-edit-asset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const asset = state.assets.find((a) => a.id === Number(btn.dataset.editAsset));
      if (!asset) return;
      document.getElementById('asset-id').value = asset.id;
      document.getElementById('asset-ticker').value = asset.ticker;
      document.getElementById('asset-name').value = asset.name;
      document.getElementById('asset-market').value = asset.market;
      document.getElementById('asset-currency').value = asset.currency;
      document.getElementById('asset-form-title').textContent = `Editando ${asset.ticker}`;
      document.getElementById('btn-reset-asset').classList.remove('hidden');
      document.getElementById('asset-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  });

  tbody.querySelectorAll('[data-del-asset]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.delAsset);
      if (!confirm('Excluir este ativo e todo o histórico de candles associado?')) return;

      const res = await api(`/api/assets/${id}`, { method: 'DELETE' });
      if (!res.ok) {
        showAlert(res.error, 'error', res.status);
        return;
      }
      showAlert('Ativo excluído com sucesso.', 'success', res.status);
      await refreshAdminAssets();
    });
  });

  tbody.querySelectorAll('[data-candles-asset]').forEach((btn) => {
    btn.addEventListener('click', () => loadAssetCandlesPreview(Number(btn.dataset.candlesAsset)));
  });
}

async function loadAssetCandlesPreview(assetId) {
  const res = await api(`/api/assets/${assetId}/candles`);
  if (!res.ok) {
    showAlert(res.error, 'error', res.status);
    return;
  }

  const { asset, candles } = res.data;
  const card = document.getElementById('candles-preview-card');
  const title = document.getElementById('candles-preview-title');
  const tbody = document.getElementById('candles-preview-tbody');

  title.textContent = `Últimos Candles — ${asset.ticker} (${asset.name})`;
  const recent = candles.slice(-15).reverse();

  tbody.innerHTML = recent.length
    ? recent
        .map(
          (c) => `
          <tr>
            <td class="mono">${escapeHtml(c.date)}</td>
            <td class="num">${formatMoney(c.open)}</td>
            <td class="num pos">${formatMoney(c.high)}</td>
            <td class="num neg">${formatMoney(c.low)}</td>
            <td class="num"><strong>${formatMoney(c.close)}</strong></td>
            <td class="num muted">${Number(c.volume).toLocaleString('en-US', { maximumFractionDigits: 0 })}</td>
          </tr>`
        )
        .join('')
    : `<tr><td colspan="6" class="muted center">Nenhum candle cadastrado para este ativo.</td></tr>`;

  card.classList.remove('hidden');
  card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function setupAdminForms() {
  const resetAssetForm = () => {
    document.getElementById('asset-form').reset();
    document.getElementById('asset-id').value = '';
    document.getElementById('asset-currency').value = 'USD';
    document.getElementById('asset-form-title').textContent = 'Cadastrar Novo Ativo';
    document.getElementById('btn-reset-asset').classList.add('hidden');
  };

  document.getElementById('btn-reset-asset').addEventListener('click', resetAssetForm);
  document.getElementById('btn-close-candles').addEventListener('click', () => {
    document.getElementById('candles-preview-card').classList.add('hidden');
  });

  document.getElementById('asset-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearAlert();

    const id = document.getElementById('asset-id').value;
    const payload = {
      ticker: document.getElementById('asset-ticker').value.trim().toUpperCase(),
      name: document.getElementById('asset-name').value.trim(),
      market: document.getElementById('asset-market').value,
      currency: document.getElementById('asset-currency').value.trim().toUpperCase(),
    };

    const res = await api(id ? `/api/assets/${id}` : '/api/assets', {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      showAlert(res.error, 'error', res.status);
      return;
    }

    resetAssetForm();
    showAlert(id ? 'Ativo atualizado com sucesso!' : 'Ativo cadastrado com sucesso!', 'success', res.status);
    await refreshAdminAssets();
  });

  document.getElementById('candle-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearAlert();

    const assetId = Number(document.getElementById('candle-asset').value);
    const payload = {
      date: document.getElementById('candle-date').value,
      open: Number(document.getElementById('candle-open').value),
      high: Number(document.getElementById('candle-high').value),
      low: Number(document.getElementById('candle-low').value),
      close: Number(document.getElementById('candle-close').value),
      volume: Number(document.getElementById('candle-volume').value),
    };

    const res = await api(`/api/assets/${assetId}/candles`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      showAlert(res.error, 'error', res.status);
      return;
    }

    showAlert('Candle salvo com sucesso!', 'success', res.status);
    await refreshAdminAssets();
    await loadAssetCandlesPreview(assetId);
  });
}

// ============================================================================
// INICIALIZAÇÃO
// ============================================================================

document.addEventListener('DOMContentLoaded', async () => {
  const page = document.body.dataset.page;

  await loadSession();

  if (page === 'dashboard') {
    await loadAssets();
    renderTickerStrip();
    setupAuthForms();
    setupStrategyEditor();
    setupResultTabs();
    setupBacktestRunner();

    if (state.user) {
      await enterDashboard();
    } else {
      document.getElementById('auth-section').classList.remove('hidden');
    }
  } else if (page === 'admin') {
    await initAdminPage();
  }
});
