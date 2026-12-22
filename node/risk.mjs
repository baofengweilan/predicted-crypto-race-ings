// Risk controls adapted from tradermonty/claude-trading-skills:
// - position-sizer: fixed-fractional risk budget -> position size via stop distance
// - drawdown-circuit-breaker: daily-loss halt / drawdown flatten rules
// - exposure-coach: a single net-exposure ceiling gates all new risk
// Thresholds are tightened for MPPM(gamma=10), which heavily penalizes variance.

export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/**
 * Fixed-fractional sizing (position-sizer): risk `riskPct` of equity if the
 * stop is hit; stop sits `atrMult` ATRs below entry. Returns target notional,
 * capped by `capFrac` of equity.
 */
export function sizedNotional({ equity, price, atrValue, riskPct = 0.005, atrMult = 2, capFrac = 0.2 }) {
  if (!(equity > 0) || !(price > 0)) return 0;
  const cap = equity * capFrac;
  if (!atrValue || atrValue <= 0) return cap;
  const stopDistance = atrMult * atrValue;
  const shares = (equity * riskPct) / stopDistance;
  return Math.min(cap, shares * price);
}

/**
 * Drawdown circuit breaker. Given start-of-race equity, peak equity and
 * current equity, returns the exposure multiplier allowed right now:
 *   dd > -haltDd            -> 1    (normal)
 *   -flattenDd < dd <= halt -> 0.5  (halve exposure, no new buys beyond that)
 *   dd <= -flattenDd        -> 0    (flatten to cash, stop trading)
 */
export function breakerMultiplier({ equity, peakEquity, haltDd = 0.02, flattenDd = 0.045 }) {
  if (!(peakEquity > 0)) return 1;
  const dd = equity / peakEquity - 1;
  if (dd <= -flattenDd) return 0;
  if (dd <= -haltDd) return 0.5;
  return 1;
}
