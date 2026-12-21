// Pure math for the stock board: indicators, Black-Scholes, implied vol, max pain, gamma.
// No page or network code here, so it can be checked on its own.

export const last = (a) => a[a.length - 1];
const clean = (a) => a.filter((x) => Number.isFinite(x));

export function sma(vals, n) {
  const a = clean(vals);
  if (a.length < n) return null;
  let s = 0;
  for (let i = a.length - n; i < a.length; i++) s += a[i];
  return s / n;
}
export function emaSeries(vals, n) {
  const a = clean(vals), out = [];
  if (a.length < n) return out;
  const k = 2 / (n + 1);
  let e = a.slice(0, n).reduce((x, y) => x + y, 0) / n;
  out.push(e);
  for (let i = n; i < a.length; i++) { e = a[i] * k + e * (1 - k); out.push(e); }
  return out;
}
/** RSI with Wilder smoothing (the usual 14-day RSI on charting sites). */
export function rsi(vals, n = 14) {
  const a = clean(vals);
  if (a.length < n + 1) return null;
  let g = 0, l = 0;
  for (let i = 1; i <= n; i++) { const d = a[i] - a[i - 1]; if (d > 0) g += d; else l -= d; }
  g /= n; l /= n;
  for (let i = n + 1; i < a.length; i++) {
    const d = a[i] - a[i - 1];
    g = (g * (n - 1) + Math.max(d, 0)) / n;
    l = (l * (n - 1) + Math.max(-d, 0)) / n;
  }
  return l === 0 ? 100 : 100 - 100 / (1 + g / l);
}
export function macd(vals) {
  const e12 = emaSeries(vals, 12), e26 = emaSeries(vals, 26);
  if (e26.length < 10) return null;
  const off = e12.length - e26.length;
  const line = e26.map((v, i) => e12[i + off] - v);
  const sig = emaSeries(line, 9);
  if (!sig.length) return null;
  const m = last(line), s = last(sig);
  return { macd: m, signal: s, hist: m - s };
}
/** Historical volatility: yearly, from daily log returns of the last n days. */
export function hv(vals, n = 30) {
  const a = clean(vals);
  if (a.length < n + 1) return null;
  const r = [];
  for (let i = a.length - n; i < a.length; i++) r.push(Math.log(a[i] / a[i - 1]));
  const m = r.reduce((x, y) => x + y, 0) / r.length;
  const v = r.reduce((x, y) => x + (y - m) ** 2, 0) / (r.length - 1);
  return Math.sqrt(v * 252);
}
export function atr(high, low, close, n = 14) {
  const tr = [];
  for (let i = 1; i < close.length; i++) {
    if (![high[i], low[i], close[i - 1]].every(Number.isFinite)) continue;
    tr.push(Math.max(high[i] - low[i], Math.abs(high[i] - close[i - 1]), Math.abs(low[i] - close[i - 1])));
  }
  if (tr.length < n) return null;
  let a = tr.slice(0, n).reduce((x, y) => x + y, 0) / n;
  for (let i = n; i < tr.length; i++) a = (a * (n - 1) + tr[i]) / n;
  return a;
}
/** Bollinger %B: 0 = lower band, 1 = upper band. */
export function bollB(vals, n = 20, k = 2) {
  const a = clean(vals);
  if (a.length < n) return null;
  const w = a.slice(-n), m = w.reduce((x, y) => x + y, 0) / n;
  const sd = Math.sqrt(w.reduce((x, y) => x + (y - m) ** 2, 0) / n);
  return sd ? (last(a) - (m - k * sd)) / (2 * k * sd) : null;
}
/** Beta of stock vs index over the last n shared days (daily returns). Each input: Map day -> close. */
export function beta(stock, index, n = 252) {
  const days = [...stock.keys()].filter((d) => index.has(d)).sort();
  if (days.length < 40) return null;
  const use = days.slice(-(n + 1));
  const rs = [], ri = [];
  for (let i = 1; i < use.length; i++) {
    rs.push(stock.get(use[i]) / stock.get(use[i - 1]) - 1);
    ri.push(index.get(use[i]) / index.get(use[i - 1]) - 1);
  }
  const ms = rs.reduce((x, y) => x + y, 0) / rs.length, mi = ri.reduce((x, y) => x + y, 0) / ri.length;
  let c = 0, v = 0;
  for (let i = 0; i < rs.length; i++) { c += (rs[i] - ms) * (ri[i] - mi); v += (ri[i] - mi) ** 2; }
  return v ? c / v : null;
}

// --------------------------------------------------------- Black-Scholes --
function ncdf(x) {
  // Abramowitz-Stegun 7.1.26 through erf, good to ~1e-7
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x / 2);
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}
const npdf = (x) => Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI);

/** Price and greeks of a European option. T in years, r and iv yearly (0.04, 0.5). type "C" or "P". */
export function bs(S, K, T, r, iv, type) {
  if (!(S > 0 && K > 0)) return null;
  if (T <= 0 || iv <= 0) {
    const p = type === "C" ? Math.max(S - K, 0) : Math.max(K - S, 0);
    return { price: p, delta: type === "C" ? (S > K ? 1 : 0) : (S < K ? -1 : 0), gamma: 0, theta: 0, vega: 0 };
  }
  const sq = Math.sqrt(T);
  const d1 = (Math.log(S / K) + (r + iv * iv / 2) * T) / (iv * sq), d2 = d1 - iv * sq;
  const disc = Math.exp(-r * T);
  const price = type === "C" ? S * ncdf(d1) - K * disc * ncdf(d2) : K * disc * ncdf(-d2) - S * ncdf(-d1);
  const gamma = npdf(d1) / (S * iv * sq);
  const vega = S * npdf(d1) * sq / 100;                               // per 1 IV point
  const theta = (type === "C"
    ? -S * npdf(d1) * iv / (2 * sq) - r * K * disc * ncdf(d2)
    : -S * npdf(d1) * iv / (2 * sq) + r * K * disc * ncdf(-d2)) / 365; // per day
  return { price, delta: type === "C" ? ncdf(d1) : ncdf(d1) - 1, gamma, theta, vega };
}
/** Implied vol from a price, by bisection. null when the price is below what the option is worth for sure. */
export function impliedVol(price, S, K, T, r, type) {
  if (!(price > 0 && T > 0)) return null;
  const floor = type === "C" ? Math.max(S - K * Math.exp(-r * T), 0) : Math.max(K * Math.exp(-r * T) - S, 0);
  if (price <= floor + 1e-6) return null;
  let lo = 0.01, hi = 5;
  for (let i = 0; i < 80; i++) {
    const m = (lo + hi) / 2;
    if (bs(S, K, T, r, m, type).price > price) hi = m; else lo = m;
  }
  const v = (lo + hi) / 2;
  return v > 4.9 ? null : v;
}

/** Max pain: the strike where option holders as a whole lose the most. rows: {strike, callOI, putOI}. */
export function maxPain(rows) {
  const ks = rows.map((r) => r.strike);
  let best = null, bestPay = Infinity;
  for (const K of ks) {
    let pay = 0;
    for (const r of rows) pay += (r.callOI || 0) * Math.max(K - r.strike, 0) + (r.putOI || 0) * Math.max(r.strike - K, 0);
    if (pay < bestPay) { bestPay = pay; best = K; }
  }
  return best;
}

/** Dealer gamma in dollars per 1% stock move, the usual "calls long, puts short" guess. */
export function gex(S, legs) {
  let g = 0;
  for (const l of legs) if (l.gamma && l.oi) g += (l.type === "C" ? 1 : -1) * l.gamma * l.oi * 100 * S * S * 0.01;
  return g;
}

/**
 * What a position is worth if the stock goes to S1 after `days` days, with IV `ivExit`.
 * legs: [{type:"C"|"P", K, T (years now), side: +1 long / -1 short}]. cost: what it costs now (per share).
 */
export function project(legs, S1, days, ivExit, r = 0.04) {
  let v = 0;
  for (const l of legs) {
    const T = Math.max(l.T - days / 365, 0);
    v += l.side * bs(S1, l.K, T, r, l.iv ?? ivExit, l.type).price;
  }
  return v;
}
/** His "multiple": option % gain divided by stock % gain. */
export function multiple(optPct, stockPct) {
  if (!Number.isFinite(optPct) || !Number.isFinite(stockPct) || Math.abs(stockPct) < 1e-9) return null;
  return optPct / stockPct;
}
