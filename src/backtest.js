function round2(value) {
  return Math.round(value * 100) / 100;
}

export function validateStrategyParams(type, rawParams) {
  if (!rawParams || typeof rawParams !== 'object' || Array.isArray(rawParams)) {
    return { valid: false, error: 'Parâmetros da estratégia devem ser um objeto JSON' };
  }

  if (type === 'SMA') {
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
    return { valid: true, params: { shortPeriod, longPeriod } };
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
    return { valid: true, params: { period, oversold, overbought } };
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
    return { valid: true, params: { intervalDays, amountPerBuy: round2(amountPerBuy) } };
  }

  return { valid: false, error: 'Tipo de estratégia inválido. Use SMA, RSI ou DCA' };
}

function calcSmaSeries(closes, period) {
  const sma = new Array(closes.length).fill(null);
  let sum = 0;

  for (let i = 0; i < closes.length; i++) {
    sum += closes[i];
    if (i >= period) {
      sum -= closes[i - period];
    }
    if (i >= period - 1) {
      sma[i] = sum / period;
    }
  }
  return sma;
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

export function runBacktest({ candles, type, params, initialCapital }) {
  const closes = candles.map((c) => Number(c.close));
  const firstClose = closes[0];
  const bhUnits = initialCapital / firstClose;

  let cash = initialCapital;
  let units = 0;
  let inPosition = false;
  let totalTrades = 0;

  let peakEquity = initialCapital;
  let maxDrawdownPercent = 0;

  const shortSma = type === 'SMA' ? calcSmaSeries(closes, params.shortPeriod) : null;
  const longSma = type === 'SMA' ? calcSmaSeries(closes, params.longPeriod) : null;
  const rsiSeries = type === 'RSI' ? calcRsiSeries(closes, params.period) : null;

  const equityCurve = [];

  for (let i = 0; i < candles.length; i++) {
    const price = closes[i];
    let signal = null;

    if (type === 'SMA' && shortSma[i] !== null && longSma[i] !== null) {
      if (!inPosition && shortSma[i] > longSma[i]) {
        units = cash / price;
        cash = 0;
        inPosition = true;
        totalTrades += 1;
        signal = 'BUY';
      } else if (inPosition && shortSma[i] < longSma[i]) {
        cash = units * price;
        units = 0;
        inPosition = false;
        totalTrades += 1;
        signal = 'SELL';
      }
    } else if (type === 'RSI' && rsiSeries[i] !== null) {
      if (!inPosition && rsiSeries[i] < params.oversold) {
        units = cash / price;
        cash = 0;
        inPosition = true;
        totalTrades += 1;
        signal = 'BUY';
      } else if (inPosition && rsiSeries[i] > params.overbought) {
        cash = units * price;
        units = 0;
        inPosition = false;
        totalTrades += 1;
        signal = 'SELL';
      }
    } else if (type === 'DCA') {
      if (i % params.intervalDays === 0 && cash > 0) {
        const invest = Math.min(cash, params.amountPerBuy);
        units += invest / price;
        cash -= invest;
        totalTrades += 1;
        signal = 'BUY';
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
      date: candles[i].date,
      price: round2(price),
      strategy: round2(strategyEquity),
      buyHold: round2(buyHoldEquity),
      signal,
    });
  }

  const lastPoint = equityCurve[equityCurve.length - 1];
  const finalBalance = lastPoint.strategy;
  const buyHoldFinal = lastPoint.buyHold;
  const roiPercent = round2(((finalBalance - initialCapital) / initialCapital) * 100);
  const buyHoldRoiPercent = round2(((buyHoldFinal - initialCapital) / initialCapital) * 100);

  return {
    initialCapital: round2(initialCapital),
    finalBalance,
    roiPercent,
    buyHoldFinal,
    buyHoldRoiPercent,
    maxDrawdownPercent: round2(maxDrawdownPercent),
    totalTrades,
    equityCurve,
  };
}
