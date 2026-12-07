const state = {
  user: null,
  assets: [],
  strategies: [],
  backtests: [],
  activeBacktest: null,
  chart: null,
};

// ============================================================================
// UTILITÁRIOS DE API E FORMATAÇÃO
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

function formatMoney(value, currency = 'USD') {
  const num = Number(value);
  if (!Number.isFinite(num)) return '—';
  const prefix = currency === 'BRL' ? 'R$ ' : '$';
  return prefix + num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatPercent(value, withSign = true) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '—';
  const sign = withSign && num > 0 ? '+' : '';
  return `${sign}${num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
}

function formatParamsSummary(type, params) {
  if (!params) return '';
  if (type === 'SMA') return `Curta ${params.shortPeriod}d / Longa ${params.longPeriod}d`;
  if (type === 'RSI') return `RSI(${params.period}) · Compra < ${params.oversold} · Venda > ${params.overbought}`;
  if (type === 'DCA') return `$${params.amountPerBuy} a cada ${params.intervalDays}d`;
  return JSON.stringify(params);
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
        <span class="mono">${a.last_close ? formatMoney(a.last_close, a.currency) : '—'}</span>
        <span class="muted mono small">(${a.candle_count}d)</span>
      </div>`
    )
    .join('');
}

// ============================================================================
// PÁGINA PRINCIPAL (DASHBOARD + SIMULADOR)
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

async function enterDashboard() {
  document.getElementById('auth-section').classList.add('hidden');
  document.getElementById('dashboard-section').classList.remove('hidden');

  await Promise.all([loadStrategies(), loadBacktests()]);
  renderAssetSelect();
  renderStrategyList();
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

function renderAssetSelect() {
  const select = document.getElementById('bt-asset');
  if (!select) return;

  select.innerHTML = state.assets
    .map(
      (a) =>
        `<option value="${a.id}">${escapeHtml(a.ticker)} — ${escapeHtml(a.name)} (${escapeHtml(a.market)})</option>`
    )
    .join('');
}

function renderStrategyList() {
  const select = document.getElementById('bt-strategy');
  const list = document.getElementById('strategy-list');
  if (!select || !list) return;

  if (!state.strategies.length) {
    select.innerHTML = `<option value="">Crie uma estratégia primeiro</option>`;
    list.innerHTML = `<li class="muted small">Você ainda não cadastrou nenhuma estratégia.</li>`;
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
          <button type="button" class="btn btn-ghost btn-sm" data-edit-strat="${s.id}">Editar</button>
          <button type="button" class="btn btn-danger btn-sm" data-del-strat="${s.id}">Excluir</button>
        </div>
      </li>`
    )
    .join('');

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
      renderBacktestHistory();
    });
  });
}

function toggleParamFields(type) {
  document.getElementById('params-sma').classList.toggle('hidden', type !== 'SMA');
  document.getElementById('params-rsi').classList.toggle('hidden', type !== 'RSI');
  document.getElementById('params-dca').classList.toggle('hidden', type !== 'DCA');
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
    toggleParamFields(strategy.type);

    if (strategy.type === 'SMA') {
      document.getElementById('param-short').value = strategy.params.shortPeriod;
      document.getElementById('param-long').value = strategy.params.longPeriod;
    } else if (strategy.type === 'RSI') {
      document.getElementById('param-period').value = strategy.params.period;
      document.getElementById('param-oversold').value = strategy.params.oversold;
      document.getElementById('param-overbought').value = strategy.params.overbought;
    } else if (strategy.type === 'DCA') {
      document.getElementById('param-interval').value = strategy.params.intervalDays;
      document.getElementById('param-amount').value = strategy.params.amountPerBuy;
    }
  } else {
    document.getElementById('strat-form-title').textContent = 'Nova Estratégia';
    document.getElementById('strat-id').value = '';
    document.getElementById('strat-name').value = '';
    document.getElementById('strat-type').value = 'SMA';
    document.getElementById('strat-desc').value = '';
    toggleParamFields('SMA');
  }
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

    let params = {};
    if (type === 'SMA') {
      params = {
        shortPeriod: Number(document.getElementById('param-short').value),
        longPeriod: Number(document.getElementById('param-long').value),
      };
    } else if (type === 'RSI') {
      params = {
        period: Number(document.getElementById('param-period').value),
        oversold: Number(document.getElementById('param-oversold').value),
        overbought: Number(document.getElementById('param-overbought').value),
      };
    } else if (type === 'DCA') {
      params = {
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
  });
}

function setupBacktestRunner() {
  document.querySelectorAll('[data-range]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const range = btn.dataset.range;
      const endInput = document.getElementById('bt-end');
      const startInput = document.getElementById('bt-start');
      endInput.value = '2025-12-31';
      if (range === '6m') startInput.value = '2025-07-01';
      else if (range === '1y') startInput.value = '2025-01-01';
      else startInput.value = '2024-01-01';
    });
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

    state.activeBacktest = res.data.backtest;
    renderActiveBacktest(state.activeBacktest);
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
  state.activeBacktest = res.data.backtest;
  renderActiveBacktest(state.activeBacktest);
  renderBacktestHistory();
}

function renderActiveBacktest(bt) {
  const roiEl = document.getElementById('kpi-roi');
  const vsBhEl = document.getElementById('kpi-vs-bh');
  const finalEl = document.getElementById('kpi-final');
  const initialEl = document.getElementById('kpi-initial');
  const ddEl = document.getElementById('kpi-drawdown');
  const tradesEl = document.getElementById('kpi-trades');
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

  tradesEl.textContent = String(bt.total_trades);
  bhRoiEl.textContent = `Buy & Hold: ${formatPercent(bt.buy_hold_roi_percent)} (${formatMoney(bt.buy_hold_final)})`;

  document.getElementById('chart-title').textContent = `${bt.asset_ticker} · ${bt.strategy_name}`;
  document.getElementById('chart-subtitle').textContent =
    `${bt.strategy_type} (${formatParamsSummary(bt.strategy_type, bt.strategy_params)}) · ${bt.start_date} até ${bt.end_date}`;

  document.getElementById('btn-export-json').disabled = false;
  document.getElementById('btn-copy-json').disabled = false;
  document.getElementById('chart-empty').classList.add('hidden');

  renderEquityChart(bt);
}

function renderEquityChart(bt) {
  const canvas = document.getElementById('equity-chart');
  if (!canvas || typeof Chart === 'undefined') return;

  if (state.chart) {
    state.chart.destroy();
  }

  const curve = bt.equity_curve || [];
  const labels = curve.map((p) => p.date);
  const strategyData = curve.map((p) => p.strategy);
  const buyHoldData = curve.map((p) => p.buyHold);

  const signalColors = curve.map((p) =>
    p.signal === 'BUY' ? '#22C55E' : p.signal === 'SELL' ? '#EF4444' : 'transparent'
  );
  const signalRadii = curve.map((p) => (p.signal ? 3.5 : 0));

  state.chart = new Chart(canvas, {
    type: 'line',
    data: {
      labels,
      datasets: [
        {
          label: `Estratégia (${bt.strategy_type})`,
          data: strategyData,
          borderColor: '#FACC15',
          backgroundColor: 'rgba(250, 204, 21, 0.08)',
          borderWidth: 2.4,
          fill: true,
          tension: 0.12,
          pointRadius: signalRadii,
          pointHoverRadius: 5,
          pointBackgroundColor: signalColors,
          pointBorderColor: signalColors,
        },
        {
          label: 'Buy & Hold',
          data: buyHoldData,
          borderColor: '#38BDF8',
          borderWidth: 1.8,
          borderDash: [6, 4],
          fill: false,
          tension: 0.12,
          pointRadius: 0,
          pointHoverRadius: 4,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          position: 'top',
          align: 'end',
          labels: { color: '#CBD5E1', boxWidth: 14, font: { family: 'Inter', size: 12 } },
        },
        tooltip: {
          backgroundColor: '#0F172A',
          borderColor: 'rgba(148,163,184,0.3)',
          borderWidth: 1,
          titleColor: '#F8FAFC',
          bodyColor: '#E2E8F0',
          padding: 12,
          callbacks: {
            afterTitle: (items) => {
              const point = curve[items[0].dataIndex];
              if (!point) return '';
              const sig = point.signal ? ` · Sinal: ${point.signal}` : '';
              return `Preço ${bt.asset_ticker}: ${formatMoney(point.price)}${sig}`;
            },
            label: (ctx) => ` ${ctx.dataset.label}: ${formatMoney(ctx.parsed.y)}`,
          },
        },
      },
      scales: {
        x: {
          grid: { color: 'rgba(148, 163, 184, 0.07)' },
          ticks: { color: '#94A3B8', maxTicksLimit: 9, font: { family: 'JetBrains Mono', size: 11 } },
        },
        y: {
          grid: { color: 'rgba(148, 163, 184, 0.08)' },
          ticks: {
            color: '#94A3B8',
            font: { family: 'JetBrains Mono', size: 11 },
            callback: (val) => '$' + Number(val).toLocaleString('pt-BR'),
          },
        },
      },
    },
  });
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
            <button type="button" class="btn btn-ghost btn-sm" data-view-bt="${b.id}">Gráfico</button>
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
// PÁGINA ADMIN (GESTÃO DE ATIVOS E CANDLES)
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
      `Você está logado como ${state.user.email} (perfil USER). Apenas contas ADMIN podem criar ou alterar ativos.`;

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
        <td class="mono small muted">${a.first_date ? `${a.first_date} → ${a.last_date}` : 'Sem histórico'}</td>
        <td class="num">${a.last_close ? formatMoney(a.last_close, a.currency) : '—'}</td>
        <td class="actions-col">
          <div class="row-actions">
            <button type="button" class="btn btn-ghost btn-sm" data-candles-asset="${a.id}">Candles</button>
            <button type="button" class="btn btn-ghost btn-sm" data-edit-asset="${a.id}">Editar</button>
            <button type="button" class="btn btn-danger btn-sm" data-del-asset="${a.id}">Excluir</button>
          </div>
        </td>
      </tr>`
    )
    .join('');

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
            <td class="num">${formatMoney(c.open, asset.currency)}</td>
            <td class="num pos">${formatMoney(c.high, asset.currency)}</td>
            <td class="num neg">${formatMoney(c.low, asset.currency)}</td>
            <td class="num"><strong>${formatMoney(c.close, asset.currency)}</strong></td>
            <td class="num muted">${Number(c.volume).toLocaleString('pt-BR')}</td>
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
    document.getElementById('asset-form-title').textContent = 'Novo Ativo';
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
