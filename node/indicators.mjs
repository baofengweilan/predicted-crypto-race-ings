// Technical-indicator framework (MA / RSI / MACD / Bollinger), stdlib only.
// Follows the us-stock-analysis technical framework from the open-source
// tradermonty/claude-trading-skills repo, applied per-coin / per-stock.

export const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
export const sma = (xs, n) => (xs.length >= n ? mean(xs.slice(-n)) : null);

export function emaSeries(xs, n) {
  const k = 2 / (n + 1);
  const out = [];
  let prev = xs[0];
  for (const x of xs) {
    prev = x * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

export function rsi(closes, n = 14) {
  if (closes.length <= n) return null;
  let gain = 0;
  let loss = 0;
  for (let i = closes.length - n; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gain += d;
    else loss -= d;
  }
  if (loss === 0) return 100;
  const rs = gain / n / (loss / n);
  return 100 - 100 / (1 + rs);
}

export function macdHist(closes) {
  if (closes.length < 35) return null;
  const fast = emaSeries(closes, 12);
  const slow = emaSeries(closes, 26);
  const macd = closes.map((_, i) => fast[i] - slow[i]);
  const signal = emaSeries(macd, 9);
  return macd[macd.length - 1] - signal[signal.length - 1];
}

export function bollingerPctB(closes, n = 20, mult = 2) {
  if (closes.length < n) return null;
  const win = closes.slice(-n);
  const mid = mean(win);
  const sd = Math.sqrt(mean(win.map((x) => (x - mid) ** 2)));
  if (sd === 0) return 0.5;
  const upper = mid + mult * sd;
  const lower = mid - mult * sd;
  return (closes[closes.length - 1] - lower) / (upper - lower);
}

export function atr(highs, lows, closes, n = 14) {
  if (closes.length <= n) return null;
  const trs = [];
  for (let i = 1; i < closes.length; i++) {
    trs.push(
      Math.max(
        highs[i] - lows[i],
        Math.abs(highs[i] - closes[i - 1]),
        Math.abs(lows[i] - closes[i - 1]),
      ),
    );
  }
  return mean(trs.slice(-n));
}

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/**
 * Composite technical score in [-1, 1] from a close series (oldest first).
 * Trend (MA stack) 35% + MACD 25% + RSI zone 20% + Bollinger %B 20%.
 * Long-only race: negative scores mean "stay in cash", never short.
 */
export function technicalScore(closes) {
  const price = closes[closes.length - 1];
  const ma20 = sma(closes, 20);
  const ma50 = sma(closes, 50);
  let trend = 0;
  if (ma20 && ma50) {
    trend = clamp(((ma20 - ma50) / ma50) * 40, -1, 1) * 0.6
      + clamp(((price - ma20) / ma20) * 40, -1, 1) * 0.4;
  }
  const hist = macdHist(closes);
  const macd = hist === null ? 0 : clamp((hist / price) * 400, -1, 1);
  const r = rsi(closes);
  let rsiScore = 0;
  if (r !== null) {
    if (r >= 50 && r <= 70) rsiScore = 0.8;        // healthy momentum zone
    else if (r > 75) rsiScore = -0.6;              // overbought, chase risk
    else if (r >= 40 && r < 50) rsiScore = 0.1;
    else if (r < 30) rsiScore = 0.3;               // oversold bounce potential
    else rsiScore = -0.3;
  }
  const pctB = bollingerPctB(closes);
  let bbScore = 0;
  if (pctB !== null) {
    if (pctB >= 0.5 && pctB <= 0.9) bbScore = 0.7; // riding upper half, not stretched
    else if (pctB > 1) bbScore = -0.5;             // outside band, mean-reversion risk
    else if (pctB < 0.1) bbScore = 0.2;
    else if (pctB < 0.35) bbScore = -0.4;
  }
  const score = 0.35 * trend + 0.25 * macd + 0.2 * rsiScore + 0.2 * bbScore;
  return { score: clamp(score, -1, 1), trend, macd, rsi: r, pctB, price, ma20, ma50 };
}
