function round2(value) {
  return Math.round(value * 100) / 100;
}

function round4(value) {
  return Math.round(value * 10000) / 10000;
}

export const STRATEGY_TYPES = ['SMA_CROSS', 'EMA_CROSS', 'RSI', 'BOLLINGER', 'DONCHIAN', 'DCA'];

export function validateRiskParams(rawParams) {
  const feePercent = rawParams?.feePercent === undefined || rawParams?.feePercent === ''
    ? 0.1
    : Number(rawParams.feePercent);
  const stopLossPercent = rawParams?.stopLossPercent === undefined || rawParams?.stopLossPercent === ''
    ? 0
    : Number(rawParams.stopLossPercent);

  if (!Number.isFinite(feePercent) || feePercent < 0 || feePercent > 10) {
    return { valid: false, error: 'Taxa por operação (feePercent) deve estar entre 0% e 10%' };
  }
  if (!Number.isFinite(stopLossPercent) || stopLossPercent < 0 || stopLossPercent >= 100) {
    return { valid: false, error: 'Stop-loss (stopLossPercent) deve estar entre 0% e 99%' };
  }

  return {
    valid: true,
    feePercent: round4(feePercent),
    stopLossPercent: round2(stopLossPercent),
  };
}

export function validateStrategyParams(type, rawParams) {
  if (!rawParams || typeof rawParams !== 'object' || Array.isArray(rawParams)) {
    return { valid: false, error: 'Parâmetros da estratégia devem ser um objeto JSON' };
  }

  const risk = validateRiskParams(rawParams);
  if (!risk.valid) {
    return risk;
  }

  const baseRisk = { feePercent: risk.feePercent, stopLossPercent: risk.stopLossPercent };

  if (type === 'SMA_CROSS' || type === 'EMA_CROSS') {
    const shortPeriod = Number(rawParams.shortPeriod);
    const longPeriod = Number(rawParams.longPeriod);

    if (!Number.isInteger(shortPeriod) || shortPeriod < 2 || shortPeriod > 200) {
      return { valid: false, error: 'Média curta (shortPeriod) deve ser um inteiro entre 2 e 200' };
    }
    if (!Number.isInteger(longPeriod) || longPeriod < 3 || longPeriod > 365) {
      return { valid: false, error: 'Média longa (longPeriod) deve ser um inteiro entre 3 e 365' };
    }
    if (shortPeriod >= longPeriod) {
      return { valid: false, error: 'A média curta deve ser menor que a média longa' };
    }
    return { valid: true, params: { shortPeriod, longPeriod, ...baseRisk } };
  }

  if (type === 'RSI') {
    const period = rawParams.period === undefined ? 14 : Number(rawParams.period);
    const oversold = Number(rawParams.oversold);
    const overbought = Number(rawParams.overbought);

    if (!Number.isInteger(period) || period < 2 || period > 100) {
      return { valid: false, error: 'Período do RSI deve ser um inteiro entre 2 e 100' };
    }
    if (!Number.isFinite(oversold) || oversold <= 0 || oversold >= 100) {
      return { valid: false, error: 'Nível de sobrevenda (oversold) deve estar entre 1 e 99' };
    }
    if (!Number.isFinite(overbought) || overbought <= 0 || overbought >= 100) {
      return { valid: false, error: 'Nível de sobrecompra (overbought) deve estar entre 1 e 99' };
    }
    if (oversold >= overbought) {
      return { valid: false, error: 'O nível de sobrevenda deve ser menor que o de sobrecompra' };
    }
    return { valid: true, params: { period, oversold, overbought, ...baseRisk } };
  }

  if (type === 'BOLLINGER') {
    const period = rawParams.period === undefined ? 20 : Number(rawParams.period);
    const stdDev = rawParams.stdDev === undefined ? 2 : Number(rawParams.stdDev);

    if (!Number.isInteger(period) || period < 5 || period > 200) {
      return { valid: false, error: 'Período de Bollinger deve ser um inteiro entre 5 e 200' };
    }
    if (!Number.isFinite(stdDev) || stdDev < 0.5 || stdDev > 5) {
      return { valid: false, error: 'Desvio padrão (stdDev) deve estar entre 0.5 e 5' };
    }
    return { valid: true, params: { period, stdDev: round2(stdDev), ...baseRisk } };
  }

  if (type === 'DONCHIAN') {
    const entryPeriod = rawParams.entryPeriod === undefined ? 20 : Number(rawParams.entryPeriod);
    const exitPeriod = rawParams.exitPeriod === undefined ? 10 : Number(rawParams.exitPeriod);

    if (!Number.isInteger(entryPeriod) || entryPeriod < 2 || entryPeriod > 200) {
      return { valid: false, error: 'Período de entrada (entryPeriod) deve ser um inteiro entre 2 e 200' };
    }
    if (!Number.isInteger(exitPeriod) || exitPeriod < 2 || exitPeriod > 200) {
      return { valid: false, error: 'Período de saída (exitPeriod) deve ser um inteiro entre 2 e 200' };
    }
    return { valid: true, params: { entryPeriod, exitPeriod, ...baseRisk } };
  }

  if (type === 'DCA') {
    const intervalDays = Number(rawParams.intervalDays);
    const amountPerBuy = Number(rawParams.amountPerBuy);

    if (!Number.isInteger(intervalDays) || intervalDays < 1 || intervalDays > 365) {
      return { valid: false, error: 'Intervalo do DCA (intervalDays) deve ser um inteiro entre 1 e 365' };
    }
    if (!Number.isFinite(amountPerBuy) || amountPerBuy <= 0 || amountPerBuy > 10000000) {
      return { valid: false, error: 'Valor por aporte (amountPerBuy) deve ser maior que zero' };
    }
    return { valid: true, params: { intervalDays, amountPerBuy: round2(amountPerBuy), ...baseRisk } };
  }

  return {
    valid: false,
    error: `Tipo de estratégia inválido. Use ${STRATEGY_TYPES.join(', ')}`,
  };
}

export function getMinCandlesRequired(type, params) {
  if (type === 'SMA_CROSS' || type === 'EMA_CROSS') return Math.max(5, Number(params.longPeriod) + 1);
  if (type === 'RSI') return Math.max(5, Number(params.period) + 2);
  if (type === 'BOLLINGER') return Math.max(5, Number(params.period) + 1);
  if (type === 'DONCHIAN') return Math.max(5, Math.max(Number(params.entryPeriod), Number(params.exitPeriod)) + 2);
  return 5;
}

function calcSmaSeries(closes, period) {
  const sma = new Array(closes.length).fill(null);
  let sum = 0;

  for (let i = 0; i < closes.length; i++) {
    sum += closes[i];
    if (i >= period) sum -= closes[i - period];
    if (i >= period - 1) sma[i] = sum / period;
  }
  return sma;
}

function calcEmaSeries(closes, period) {
  const ema = new Array(closes.length).fill(null);
  if (closes.length < period) return ema;

  let sum = 0;
  for (let i = 0; i < period; i++) sum += closes[i];
  let prev = sum / period;
  ema[period - 1] = prev;

  const k = 2 / (period + 1);
  for (let i = period; i < closes.length; i++) {
    prev = closes[i] * k + prev * (1 - k);
    ema[i] = prev;
  }
  return ema;
}

function calcRsiSeries(closes, period) {
  const rsi = new Array(closes.length).fill(null);
  if (closes.length <= period) return rsi;

  let avgGain = 0;
  let avgLoss = 0;

  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) avgGain += diff;
    else avgLoss += Math.abs(diff);
  }

  avgGain /= period;
  avgLoss /= period;
  rsi[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;

    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    rsi[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }

  return rsi;
}

function calcBollingerSeries(closes, period, stdDev) {
  const upper = new Array(closes.length).fill(null);
  const lower = new Array(closes.length).fill(null);

  for (let i = period - 1; i < closes.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += closes[j];
    const mean = sum / period;

    let variance = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = closes[j] - mean;
      variance += diff * diff;
    }
    const sd = Math.sqrt(variance / period);
    upper[i] = mean + stdDev * sd;
    lower[i] = mean - stdDev * sd;
  }

  return { upper, lower };
}

function calcDonchianSeries(candles, entryPeriod, exitPeriod) {
  const entryHigh = new Array(candles.length).fill(null);
  const exitLow = new Array(candles.length).fill(null);

  for (let i = 0; i < candles.length; i++) {
    if (i >= entryPeriod) {
      let maxVal = -Infinity;
      for (let j = i - entryPeriod; j < i; j++) {
        const h = Number(candles[j].high ?? candles[j].close);
        if (h > maxVal) maxVal = h;
      }
      entryHigh[i] = maxVal;
    }
    if (i >= exitPeriod) {
      let minVal = Infinity;
      for (let j = i - exitPeriod; j < i; j++) {
        const l = Number(candles[j].low ?? candles[j].close);
        if (l < minVal) minVal = l;
      }
      exitLow[i] = minVal;
    }
  }

  return { entryHigh, exitLow };
}

export function runBacktest({ candles, type, params, initialCapital }) {
  const closes = candles.map((c) => Number(c.close));
  const firstClose = closes[0];
  const bhUnits = initialCapital / firstClose;

  const feeRate = Number(params.feePercent ?? 0.1) / 100;
  const stopLossPct = Number(params.stopLossPercent ?? 0);

  let cash = initialCapital;
  let units = 0;
  let inPosition = false;
  let openTrade = null;

  let peakEquity = initialCapital;
  let maxDrawdownPercent = 0;

  const shortMa =
    type === 'SMA_CROSS'
      ? calcSmaSeries(closes, params.shortPeriod)
      : type === 'EMA_CROSS'
        ? calcEmaSeries(closes, params.shortPeriod)
        : null;
  const longMa =
    type === 'SMA_CROSS'
      ? calcSmaSeries(closes, params.longPeriod)
      : type === 'EMA_CROSS'
        ? calcEmaSeries(closes, params.longPeriod)
        : null;
  const rsiSeries = type === 'RSI' ? calcRsiSeries(closes, params.period) : null;
  const bollinger = type === 'BOLLINGER' ? calcBollingerSeries(closes, params.period, params.stdDev) : null;
  const donchian = type === 'DONCHIAN' ? calcDonchianSeries(candles, params.entryPeriod, params.exitPeriod) : null;

  const equityCurve = [];
  const trades = [];
  const markers = [];
  const dcaLots = [];

  const enterPosition = (date, price, index) => {
    const entryCost = cash;
    const netCash = cash * (1 - feeRate);
    units = netCash / price;
    cash = 0;
    inPosition = true;
    openTrade = { entryDate: date, entryPrice: price, entryCost, entryIndex: index };
    markers.push({ time: date, type: 'BUY', price: round4(price), reason: 'SIGNAL' });
  };

  const exitPosition = (date, price, reason) => {
    const grossProceeds = units * price;
    const netProceeds = grossProceeds * (1 - feeRate);
    const pnl = netProceeds - openTrade.entryCost;
    const returnPct = openTrade.entryCost > 0 ? (pnl / openTrade.entryCost) * 100 : 0;

    trades.push({
      entryDate: openTrade.entryDate,
      entryPrice: round4(openTrade.entryPrice),
      exitDate: date,
      exitPrice: round4(price),
      pnl: round2(pnl),
      returnPct: round2(returnPct),
      reason,
    });

    cash = netProceeds;
    units = 0;
    inPosition = false;
    openTrade = null;
    markers.push({ time: date, type: 'SELL', price: round4(price), reason });
  };

  for (let i = 0; i < candles.length; i++) {
    const candle = candles[i];
    const date = candle.date;
    const open = Number(candle.open ?? candle.close);
    const low = Number(candle.low ?? candle.close);
    const price = closes[i];
    let signal = null;

    if (type !== 'DCA' && inPosition && stopLossPct > 0 && i > openTrade.entryIndex) {
      const stopTrigger = openTrade.entryPrice * (1 - stopLossPct / 100);
      if (low <= stopTrigger) {
        const stopPrice = Math.min(open, stopTrigger);
        exitPosition(date, stopPrice, 'STOP_LOSS');
        signal = 'SELL';
      }
    }

    if (signal === null) {
      if ((type === 'SMA_CROSS' || type === 'EMA_CROSS') && shortMa[i] !== null && longMa[i] !== null) {
        if (!inPosition && shortMa[i] > longMa[i]) {
          enterPosition(date, price, i);
          signal = 'BUY';
        } else if (inPosition && shortMa[i] < longMa[i]) {
          exitPosition(date, price, 'SIGNAL');
          signal = 'SELL';
        }
      } else if (type === 'RSI' && rsiSeries[i] !== null) {
        if (!inPosition && rsiSeries[i] < params.oversold) {
          enterPosition(date, price, i);
          signal = 'BUY';
        } else if (inPosition && rsiSeries[i] > params.overbought) {
          exitPosition(date, price, 'SIGNAL');
          signal = 'SELL';
        }
      } else if (type === 'BOLLINGER' && bollinger.lower[i] !== null && bollinger.upper[i] !== null) {
        if (!inPosition && price < bollinger.lower[i]) {
          enterPosition(date, price, i);
          signal = 'BUY';
        } else if (inPosition && price > bollinger.upper[i]) {
          exitPosition(date, price, 'SIGNAL');
          signal = 'SELL';
        }
      } else if (type === 'DONCHIAN' && donchian.entryHigh[i] !== null && donchian.exitLow[i] !== null) {
        if (!inPosition && price > donchian.entryHigh[i]) {
          enterPosition(date, price, i);
          signal = 'BUY';
        } else if (inPosition && price < donchian.exitLow[i]) {
          exitPosition(date, price, 'SIGNAL');
          signal = 'SELL';
        }
      } else if (type === 'DCA') {
        if (i % params.intervalDays === 0 && cash > 0) {
          const invest = Math.min(cash, params.amountPerBuy);
          const boughtUnits = (invest * (1 - feeRate)) / price;
          units += boughtUnits;
          cash -= invest;
          dcaLots.push({ entryDate: date, entryPrice: price, invested: invest, units: boughtUnits });
          markers.push({ time: date, type: 'BUY', price: round4(price), reason: 'DCA_BUY' });
          signal = 'BUY';
        }
      }
    }

    const strategyEquity = cash + units * price;
    const buyHoldEquity = bhUnits * price;

    if (strategyEquity > peakEquity) {
      peakEquity = strategyEquity;
    }
    const drawdown = peakEquity > 0 ? ((peakEquity - strategyEquity) / peakEquity) * 100 : 0;
    if (drawdown > maxDrawdownPercent) {
      maxDrawdownPercent = drawdown;
    }

    equityCurve.push({
      date,
      price: round4(price),
      strategy: round2(strategyEquity),
      buyHold: round2(buyHoldEquity),
      signal,
    });
  }

  const lastCandle = candles[candles.length - 1];
  const lastClose = closes[closes.length - 1];

  if (type !== 'DCA' && inPosition && openTrade) {
    const currentValue = units * lastClose;
    const pnl = currentValue - openTrade.entryCost;
    const returnPct = openTrade.entryCost > 0 ? (pnl / openTrade.entryCost) * 100 : 0;
    trades.push({
      entryDate: openTrade.entryDate,
      entryPrice: round4(openTrade.entryPrice),
      exitDate: lastCandle.date,
      exitPrice: round4(lastClose),
      pnl: round2(pnl),
      returnPct: round2(returnPct),
      reason: 'OPEN',
    });
  } else if (type === 'DCA') {
    for (const lot of dcaLots) {
      const currentValue = lot.units * lastClose;
      const pnl = currentValue - lot.invested;
      const returnPct = lot.invested > 0 ? (pnl / lot.invested) * 100 : 0;
      trades.push({
        entryDate: lot.entryDate,
        entryPrice: round4(lot.entryPrice),
        exitDate: lastCandle.date,
        exitPrice: round4(lastClose),
        pnl: round2(pnl),
        returnPct: round2(returnPct),
        reason: 'DCA_BUY',
      });
    }
  }

  const lastPoint = equityCurve[equityCurve.length - 1];
  const finalBalance = lastPoint.strategy;
  const buyHoldFinal = lastPoint.buyHold;
  const roiPercent = round2(((finalBalance - initialCapital) / initialCapital) * 100);
  const buyHoldRoiPercent = round2(((buyHoldFinal - initialCapital) / initialCapital) * 100);

  const winningTrades = trades.filter((t) => t.pnl > 0).length;
  const winRatePercent = trades.length > 0 ? round2((winningTrades / trades.length) * 100) : 0;

  return {
    initialCapital: round2(initialCapital),
    finalBalance,
    roiPercent,
    buyHoldFinal,
    buyHoldRoiPercent,
    maxDrawdownPercent: round2(maxDrawdownPercent),
    winRatePercent,
    totalTrades: trades.length,
    equityCurve,
    trades,
    markers,
  };
}
