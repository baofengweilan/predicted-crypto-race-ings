// Crypto regime score: 6-component model from crypto-regime-analyzer
// (tradermonty/claude-trading-skills), reimplemented keyless against
// Binance public klines/funding + CoinGecko global dominance.
// Weights: BTC trend 25 / alt breadth 20 / dominance 15 / funding 15 /
// drawdown-volatility 15 / momentum thrust 10. Score 0-100, 100 = risk-on.
// Zones: >=80 RISK_ON, 40-79 NEUTRAL, <40 RISK_OFF.

import { sma, mean } from './indicators.mjs';
import { clamp } from './risk.mjs';

const MAJORS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'LINKUSDT', 'AVAXUSDT'];

async function getJson(url) {
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.json();
}

export async function binanceKlines(symbol, interval, limit) {
  const rows = await getJson(
    `https://data-api.binance.vision/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`,
  );
  return rows.map((r) => ({
    openTime: r[0],
    open: Number(r[1]),
    high: Number(r[2]),
    low: Number(r[3]),
    close: Number(r[4]),
    volume: Number(r[5]),
  }));
}

const score100 = (x) => clamp(x, 0, 100);

export async function computeRegime() {
  const daily = {};
  for (const sym of MAJORS) {
    daily[sym] = await binanceKlines(sym, '1d', 365);
  }
  const btc = daily.BTCUSDT.map((k) => k.close);
  const btcPrice = btc[btc.length - 1];

  // 1) BTC trend structure (25): price vs 50/200DMA stack + 200DMA slope
  const ma50 = sma(btc, 50);
  const ma200 = sma(btc, 200);
  const ma200Prev = sma(btc.slice(0, -20), 200);
  let trend = 50;
  if (ma50 && ma200) {
    trend = 50
      + clamp(((btcPrice - ma50) / ma50) * 300, -25, 25)
      + clamp(((ma50 - ma200) / ma200) * 300, -20, 20)
      + (ma200Prev ? clamp(((ma200 - ma200Prev) / ma200Prev) * 800, -10, 10) : 0);
  }

  // 2) Alt breadth (20): % of majors above 50DMA, 200DMA confirmation
  let above50 = 0;
  let above200 = 0;
  let counted = 0;
  for (const sym of MAJORS.slice(1)) {
    const closes = daily[sym].map((k) => k.close);
    const m50 = sma(closes, 50);
    const m200 = sma(closes, 200);
    if (m50 && m200) {
      counted += 1;
      if (closes[closes.length - 1] > m50) above50 += 1;
      if (closes[closes.length - 1] > m200) above200 += 1;
    }
  }
  const breadth = counted
    ? 100 * (0.6 * (above50 / counted) + 0.4 * (above200 / counted))
    : 50;

  // 3) BTC dominance regime (15): interpreted jointly with BTC trend.
  // Rising dominance + uptrend = capital concentrating in BTC (mildly healthy);
  // very high dominance = alts starved (unhealthy breadth).
  let dominance = 50;
  let btcDominancePct = null;
  try {
    const global = await getJson('https://api.coingecko.com/api/v3/global');
    btcDominancePct = global?.data?.market_cap_percentage?.btc ?? null;
    if (btcDominancePct !== null) {
      // Sweet spot ~45-55%; penalize extremes.
      dominance = score100(100 - Math.abs(btcDominancePct - 50) * 4);
      if (trend < 40 && btcDominancePct > 55) dominance -= 15; // flight to BTC in downtrend
    }
  } catch { /* keep neutral */ }

  // 4) Perpetual funding regime (15): contrarian at extremes.
  let funding = 50;
  let avgFunding = null;
  try {
    const rates = [];
    for (const sym of MAJORS.slice(0, 5)) {
      const row = await getJson(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${sym}`);
      const f = Number(row.lastFundingRate);
      if (Number.isFinite(f)) rates.push(f);
    }
    if (rates.length) {
      avgFunding = mean(rates);
      // ~0.01% per 8h is neutral; >0.05% crowded long, <0% crowded short.
      funding = score100(65 - clamp((avgFunding - 0.0001) * 60000, -35, 55));
    }
  } catch { /* keep neutral */ }

  // 5) Drawdown & volatility position (15)
  const yearHigh = Math.max(...btc);
  const drawdown = btcPrice / yearHigh - 1;
  const rets = btc.slice(-31).map((c, i, a) => (i ? Math.log(c / a[i - 1]) : 0)).slice(1);
  const vol30 = Math.sqrt(mean(rets.map((r) => r * r))) * Math.sqrt(365);
  const ddVol = score100(75 + drawdown * 160 - clamp((vol30 - 0.6) * 40, 0, 35));

  // 6) Momentum thrust (10): % of majors positive over 30d
  let pos30 = 0;
  let n30 = 0;
  for (const sym of MAJORS) {
    const closes = daily[sym].map((k) => k.close);
    if (closes.length > 30) {
      n30 += 1;
      if (closes[closes.length - 1] > closes[closes.length - 31]) pos30 += 1;
    }
  }
  const momentum = n30 ? 100 * (pos30 / n30) : 50;

  const components = {
    btcTrend: score100(trend),
    altBreadth: score100(breadth),
    dominance: score100(dominance),
    funding: score100(funding),
    drawdownVol: ddVol,
    momentumThrust: score100(momentum),
  };
  const score = Math.round(
    0.25 * components.btcTrend
    + 0.2 * components.altBreadth
    + 0.15 * components.dominance
    + 0.15 * components.funding
    + 0.15 * components.drawdownVol
    + 0.1 * components.momentumThrust,
  );
  const zone = score >= 80 ? 'RISK_ON' : score >= 40 ? 'NEUTRAL' : 'RISK_OFF';
  // Exposure ceiling (exposure-coach style), kept modest for MPPM(gamma=10).
  const exposureCeiling = score >= 80 ? 0.6
    : score >= 65 ? 0.45
    : score >= 50 ? 0.35
    : score >= 40 ? 0.25
    : 0.12;
  return { score, zone, exposureCeiling, components, btcDominancePct, avgFunding, btcPrice, btcDrawdown: drawdown };
}
