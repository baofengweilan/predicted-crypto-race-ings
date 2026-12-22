# Strategy — predicted-crypto-race-01

Methodology adapted from the open-source
[tradermonty/claude-trading-skills](https://github.com/tradermonty/claude-trading-skills)
repo; scoring is MPPM(gamma=10), so the design prizes steady risk-adjusted
return over variance.

1. **Regime posture** (`node/regime.mjs`) — crypto-regime-analyzer's
   6-component score (BTC trend 25 / alt breadth 20 / BTC dominance 15 /
   perpetual funding 15 / drawdown-volatility 15 / momentum thrust 10),
   computed keyless from Binance public klines + CoinGecko dominance.
   Score maps to an exposure-coach style net-exposure ceiling:
   RISK_ON (>=80) 60%, NEUTRAL 25-45%, RISK_OFF (<40) 12%.
2. **Coin selection** (`node/indicators.mjs`) — per-coin technical framework
   (MA20/50 stack, RSI-14 zone, MACD histogram, Bollinger %B) on 1h bars
   for BTC/ETH/SOL. Only positive-score coins get allocation, weighted by score.
3. **Position sizing** (`node/risk.mjs`) — position-sizer fixed-fractional:
   0.5% equity risk per coin, stop distance 2xATR(14), 20% per-coin cap.
4. **Circuit breaker** — drawdown-circuit-breaker rules tightened for the
   race: -2% from peak equity halves exposure, -4.5% flattens to cash.
5. **Cadence** — 5-minute ticks; entry staged in 4 tranches; every order
   tagged `mf1.<commit8>.<n>`; rebalance band shrinks near the deadline if
   fills are short of the >=10 gate.

Run: `CT_API_KEY=... RACE_COMMIT8=... node node/bot.mjs`
Dry run (live data, simulated account, no orders): `DRY_RUN=1 ONCE=1 node node/bot.mjs`
