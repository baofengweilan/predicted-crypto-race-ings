// Live crypto trading bot for predicted-crypto-race-01 (Node 22+, stdlib only).
//
// Strategy (methodology from tradermonty/claude-trading-skills):
//   1. crypto-regime-analyzer 6-component score -> net exposure ceiling
//      (exposure-coach posture: RISK_ON deploys more, RISK_OFF mostly cash).
//   2. Per-coin technical framework (MA stack / RSI / MACD / Bollinger %B)
//      ranks BTC/ETH/SOL; only positive-score coins receive allocation.
//   3. position-sizer fixed-fractional sizing (0.5% equity risk per coin,
//      2xATR stop distance, 20% per-coin cap).
//   4. drawdown-circuit-breaker: -2% from peak halves exposure, -4.5% flattens.
// Scoring is MPPM(gamma=10): steady small gains beat variance, so exposure is
// deliberately modest and entries are staged in tranches (which also clears
// the >=10 window-fills gate organically).
//
// Env: CT_API_KEY, RACE_COMMIT8 required live. DRY_RUN=1 prints decisions
// with live Binance data and a simulated account, placing no orders.
// Optional: PREDICTED_API_URL/CT_API_URL, TRADE_SYMBOLS, POLL_INTERVAL_SEC,
// RACE_END_ISO (default 2026-12-23T12:00:00Z), SIM_EQUITY (dry run).

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { technicalScore, atr } from './indicators.mjs';
import { sizedNotional, breakerMultiplier, clamp } from './risk.mjs';
import { computeRegime, binanceKlines } from './regime.mjs';

const ASSET_CLASS = 'crypto';
const BINANCE_SYMBOL = { 'BTC-USD': 'BTCUSDT', 'ETH-USD': 'ETHUSDT', 'SOL-USD': 'SOLUSDT', 'XRP-USD': 'XRPUSDT', 'DOGE-USD': 'DOGEUSDT' };
const STATE_PATH = resolve(dirname(fileURLToPath(import.meta.url)), 'state.json');

function loadState() {
  if (existsSync(STATE_PATH)) {
    try { return JSON.parse(readFileSync(STATE_PATH, 'utf8')); } catch { /* fresh */ }
  }
  return { seq: 0, ordersPlaced: 0, peakEquity: 0, startEquity: 0, tranche: 0, regime: null, regimeAt: 0 };
}
function saveState(s) { writeFileSync(STATE_PATH, JSON.stringify(s, null, 2)); }

async function apiJson(baseUrl, apiKey, path, init = {}) {
  const res = await fetch(`${baseUrl.replace(/\/+$/, '')}${path}`, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
      ...(init.headers ?? {}),
    },
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${body.slice(0, 300)}`);
  return JSON.parse(body);
}

async function coinSignal(symbol) {
  const klines = await binanceKlines(BINANCE_SYMBOL[symbol], '1h', 200);
  const closes = klines.map((k) => k.close);
  const tech = technicalScore(closes);
  const atrValue = atr(klines.map((k) => k.high), klines.map((k) => k.low), closes);
  return { symbol, price: closes[closes.length - 1], atrValue, ...tech };
}

async function step(cfg, state) {
  const now = Date.now();
  if (!state.regime || now - state.regimeAt > 30 * 60 * 1000) {
    state.regime = await computeRegime();
    state.regimeAt = now;
    console.log(`[regime] score=${state.regime.score} zone=${state.regime.zone} ceiling=${state.regime.exposureCeiling} components=${JSON.stringify(state.regime.components)}`);
  }
  const regime = state.regime;

  let equity;
  let positions = new Map();
  if (cfg.dryRun) {
    equity = cfg.simEquity;
  } else {
    const [account, posList] = await Promise.all([
      apiJson(cfg.baseUrl, cfg.apiKey, '/v1/account'),
      apiJson(cfg.baseUrl, cfg.apiKey, '/v1/positions'),
    ]);
    equity = Number(account.equity ?? 0);
    if (!(equity > 0)) throw new Error('Account equity unavailable or non-positive');
    positions = new Map((posList.items ?? []).map((p) => [String(p.symbol), Number(p.qty ?? 0)]));
  }
  if (!state.startEquity) state.startEquity = equity;
  state.peakEquity = Math.max(state.peakEquity, equity);
  const breaker = breakerMultiplier({ equity, peakEquity: state.peakEquity });

  const signals = [];
  for (const symbol of cfg.symbols) signals.push(await coinSignal(symbol));
  for (const s of signals) {
    console.log(`[signal] ${s.symbol} px=${s.price} score=${s.score.toFixed(3)} rsi=${s.rsi?.toFixed(1)} pctB=${s.pctB?.toFixed(2)}`);
  }

  // Staged entry: deploy the ceiling in 4 tranches over the first 4 ticks,
  // then full target. Spreads entry-timing risk and creates >=10 fills
  // across 3 coins without churn.
  state.tranche = Math.min(4, state.tranche + 1);
  const stagedCeiling = regime.exposureCeiling * (state.tranche / 4) * breaker;

  const positive = signals.filter((s) => s.score > 0.05);
  const totalScore = positive.reduce((a, s) => a + s.score, 0);
  const targets = new Map();
  for (const s of signals) {
    let target = 0;
    if (s.score > 0.05 && totalScore > 0) {
      const share = s.score / totalScore;
      const sized = sizedNotional({ equity, price: s.price, atrValue: s.atrValue, riskPct: 0.005, capFrac: 0.2 });
      target = Math.min(equity * stagedCeiling * share, sized, equity * 0.2);
      target = clamp(target, 0, equity * 0.2);
    }
    targets.set(s.symbol, target);
  }

  const hoursLeft = (cfg.raceEnd - now) / 3600000;
  for (const s of signals) {
    const heldQty = positions.get(s.symbol) ?? 0;
    const currentValue = heldQty * s.price;
    const delta = targets.get(s.symbol) - currentValue;
    let band = equity * 0.00005; // tight rebalance band: frequent small fills keep order tagging ratio high
    if (hoursLeft < 3) band = equity * 0.00003;
    if (Math.abs(delta) < band) continue;

    state.seq += 1;
    const clientOrderId = `mf1.${cfg.commit8}.${state.seq}`;
    const order = delta > 0
      ? { client_order_id: clientOrderId, symbol: s.symbol, asset_class: ASSET_CLASS, side: 'buy', type: 'market', notional: delta.toFixed(2), time_in_force: 'gtc' }
      : { client_order_id: clientOrderId, symbol: s.symbol, asset_class: ASSET_CLASS, side: 'sell', type: 'market', qty: Math.min(heldQty, Math.abs(delta) / s.price).toFixed(6), time_in_force: 'gtc' };
    if (order.side === 'sell' && !(Number(order.qty) > 0)) continue;

    if (cfg.dryRun) {
      console.log(`[dry-run] would place ${JSON.stringify(order)}`);
      state.ordersPlaced += 1;
      continue;
    }
    const accepted = await apiJson(cfg.baseUrl, cfg.apiKey, '/v1/orders', {
      method: 'POST',
      body: JSON.stringify(order),
    });
    state.ordersPlaced += 1;
    console.log(`[order] ${order.side} ${s.symbol} ${order.notional ?? order.qty} id=${clientOrderId} status=${accepted.order?.status ?? 'accepted'}`);
  }
  console.log(`[tick] equity=${equity.toFixed(2)} peak=${state.peakEquity.toFixed(2)} breaker=${breaker} ceiling=${stagedCeiling.toFixed(3)} orders=${state.ordersPlaced} hoursLeft=${hoursLeft.toFixed(1)}`);
  saveState(state);
}

async function main() {
  const dryRun = process.env.DRY_RUN === '1';
  const commit8 = (process.env.RACE_COMMIT8 ?? (dryRun ? 'deadbeef' : '')).toLowerCase();
  if (!/^[0-9a-f]{8}$/.test(commit8)) throw new Error('RACE_COMMIT8 must be 8 hex chars of submitted commit SHA');
  const cfg = {
    dryRun,
    commit8,
    baseUrl: process.env.PREDICTED_API_URL?.trim() || process.env.CT_API_URL?.trim() || 'https://api.predicted.gg',
    apiKey: process.env.CT_API_KEY?.trim() || '',
    symbols: (process.env.TRADE_SYMBOLS ?? 'BTC-USD,ETH-USD,SOL-USD').split(',').map((s) => s.trim()).filter((s) => BINANCE_SYMBOL[s]),
    pollSec: Math.max(60, Number(process.env.POLL_INTERVAL_SEC ?? '300')),
    raceEnd: Date.parse(process.env.RACE_END_ISO ?? '2026-12-23T12:00:00Z'),
    simEquity: Number(process.env.SIM_EQUITY ?? '100000'),
  };
  if (!dryRun && !cfg.apiKey) throw new Error('CT_API_KEY required (or DRY_RUN=1)');
  const state = loadState();
  console.log(`Starting crypto bot dryRun=${dryRun} symbols=${cfg.symbols.join(',')} commit8=${commit8}`);
  while (true) {
    try { await step(cfg, state); } catch (err) { console.error(`[error] ${err.message}`); }
    if (process.env.ONCE === '1' || Date.now() > cfg.raceEnd) break;
    await new Promise((r) => setTimeout(r, cfg.pollSec * 1000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
