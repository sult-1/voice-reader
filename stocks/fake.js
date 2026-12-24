// Made-up market data for ?test=1, so the page can be tried without the bridge. Not real prices.
import { bs } from "./calc.js?v=3.0";
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const ok = (o) => ({ status: 200, text: typeof o === "string" ? o : JSON.stringify(o) });
const now = Math.floor(Date.now() / 1000), day0 = now - (now % 86400);
const period = { pre: { start: day0 + 9 * 3600, end: day0 + 14.5 * 3600 }, regular: { start: day0 + 14.5 * 3600, end: day0 + 21 * 3600 }, post: { start: day0 + 21 * 3600, end: day0 + 25 * 3600 } };
const base = { TSLA: 390, "^GSPC": 6800, "^IXIC": 23000, "ES=F": 6820, "NQ=F": 25500, "^VIX": 15.2, "^TNX": 4.15, "BZ=F": 71, "DX-Y.NYB": 98.4 };
function series(sym, n) {
  seed = [...sym].reduce((a, c) => a + c.charCodeAt(0), 11);
  const end = base[sym] || 100, c = [], vol = sym === "TSLA" ? 0.035 : 0.009;
  let p = end * 0.75;
  for (let i = 0; i < n; i++) { p *= 1 + (rnd() - 0.49) * vol * 2; c.push(p); }
  const k = end / c[n - 1];
  return c.map((x) => +(x * k).toFixed(2));
}
function chart(sym, range, interval) {
  const daily = interval === "1d", n = daily ? 504 : 390;
  const c = series(sym, n), t = c.map((_, i) => (daily ? day0 - (n - 1 - i) * 86400 + 14.5 * 3600 : period.pre.start + i * 60));
  return { chart: { result: [{ meta: { symbol: sym, regularMarketPrice: c[n - 1], chartPreviousClose: +(c[n - 1] / 1.012).toFixed(2), regularMarketTime: now - 60, regularMarketVolume: 21000000,
    currentTradingPeriod: period }, timestamp: t, indicators: { quote: [{ open: c, high: c.map((x) => x * 1.015), low: c.map((x) => x * 0.985), close: c, volume: c.map(() => Math.round(3e7 + rnd() * 2e7)) }] } }] } };
}
const dates = [7, 14, 30, 60, 90, 180, 365, 560, 760].map((d) => day0 + d * 86400);
function chain(date) {
  const S = base.TSLA, T = (date - now) / (365 * 86400), ks = [];
  for (let k = 200; k <= 600; k += 10) ks.push(k);
  const leg = (K, type) => { const p = bs(S, K, T, 0.04, 0.5 + (K < S ? 0.03 : 0), type).price; return { strike: K, bid: +(p * 0.98).toFixed(2), ask: +(p * 1.02).toFixed(2), lastPrice: p, impliedVolatility: 0.5, openInterest: Math.round(rnd() * 5000), volume: Math.round(rnd() * 900) }; };
  return { calls: ks.map((k) => leg(k, "C")), puts: ks.map((k) => leg(k, "P")) };
}
const fv = `<table class="snapshot-table2"><tr>${[["Short Float", "2.24%"], ["Short Ratio", "1.73"], ["Short Interest", "63.28M"], ["Beta", "1.76"], ["Earnings", "Jan 28 AMC"], ["Target Price", "415.50"], ["Recom", "2.38"], ["P/E", "432.83"], ["Forward P/E", "197.57"], ["Market Cap", "1555.34B"], ["Inst Own", "45.50%"], ["Insider Own", "28.55%"], ["RSI (14)", "55.37"]].map(([a, b]) => `<td>${a}</td><td>${b}</td>`).join("")}</tr></table>`
  + `<table><tr><td>Date</td><td>Action</td><td>Analyst</td><td>Rating Change</td><td>Price Target Change</td><td>Implied Upside</td></tr>`
  + [["Dec 11, 2026", "Initiated", "Wells Fargo", "Equal Weight", "$345"], ["Dec 07, 2026", "Downgrade", "Robert W. Baird", "Outperform → Neutral", "$475 → $375"], ["Nov 30, 2026", "Upgrade", "CLSA", "Hold → Outperform", "$400 → $520"], ["Oct 26, 2026", "Upgrade", "Barclays", "Equal Weight → Overweight", "$450"], ["Jul 23, 2026", "Reiterated", "UBS", "Neutral", "$442 → $385"]]
    .map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td><td><div><span><img><span>${r[2][0]}</span></span>${r[2]}</div></td><td>${r[3]}</td><td>${r[4]}</td><td></td></tr>`).join("") + `</table>`
  + `<table><tr><td>Insider Trading</td><td>Relationship</td><td>Date</td><td>Transaction</td><td>Cost</td><td>#Shares</td><td>Value ($)</td><td>#Shares Total</td><td>SEC Form 4</td></tr>`
  + [["Zhu Xiaotong", "SVP", "Dec 14 '26", "Sale", "363.70", "19,970", "7,263,109", "50,030", "Dec 16 07:00 PM"], ["Zhu Xiaotong", "SVP", "Dec 14 '26", "Option Exercise", "143.61", "50,000", "7,180,500", "70,000", "Dec 16 07:00 PM"], ["XIAOTONG ZHU", "Officer", "Dec 14 '26", "Proposed Sale", "363.70", "19,970", "7,263,103", "", "Dec 14 05:14 PM"]]
    .map((r) => `<tr>${r.map((x) => `<td>${x}</td>`).join("")}</tr>`).join("") + `</table>`;
const rss = (src) => `<?xml version="1.0"?><rss><channel>${[1, 2, 3].map((i) => `<item><title>خبر تجربة ${i} من ${src}</title><link>https://example.com/${src}/${i}</link><pubDate>${new Date(Date.now() - i * 3600e3).toUTCString()}</pubDate><source>${src}</source></item>`).join("")}</channel></rss>`;

export async function get(url) {
  await new Promise((r) => setTimeout(r, 30));
  const u = new URL(url);
  if (u.pathname.startsWith("/v8/finance/chart/")) return ok(chart(decodeURIComponent(u.pathname.split("/").pop()), u.searchParams.get("range"), u.searchParams.get("interval")));
  if (u.pathname.includes("getcrumb")) return ok("testcrumb");
  if (u.pathname.startsWith("/v7/finance/options/")) {
    const d = +u.searchParams.get("date") || dates[0];
    return ok({ optionChain: { result: [{ expirationDates: dates, quote: { beta: 1.74, regularMarketPrice: base.TSLA }, options: [chain(d)] }] } });
  }
  if (u.hostname === "finviz.com") return ok(fv);
  if (u.hostname === "gamma-api.polymarket.com") return ok([{ title: "تجربة", markets: [["<400k", 0.01], ["400k to 425k", 0.01], ["425k to 450k", 0.04], ["450k to 475k", 0.08], ["475k to 500k", 0.73], ["500k to 525k", 0.14], ["525k to 550k", 0.03], ["550k to 575k", 0.01], ["575k+", 0.004]].map(([t, p]) => ({ groupItemTitle: t, outcomePrices: JSON.stringify([String(p), String(1 - p)]), volume: "4000" })) }]);
  if (u.hostname.includes("google")) return ok(rss("Google"));
  if (u.hostname.includes("yahoo")) return ok(rss("Yahoo"));
  return ok("<html><head><title>مقال تجربة</title></head></html>");
}
