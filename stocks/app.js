// لوحة الأسهم: a stock board in the browser, built like the book factory.
// Reads market data through the Tampermonkey bridge (bridge.user.js), works it out here
// (calc.js), and keeps his own things (stance, predictions, articles) plus one summary line
// per day in a folder he picks once. It only reads: it never places, changes or cancels an order.
import * as C from "./calc.js?v=6.8";
import * as S from "./sources.js?v=6.8";

const VERSION = "6.8", BRIDGE_V = "1.3", LOADER_V = "2.0";
const Q = new URLSearchParams(location.search);
const TEST = Q.has("test");
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null && k !== false)); return e; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const FILE = "لوحة الأسهم.json", DAYS_FILE = "ملخص يومي.json";
const MARKET = [["^GSPC", "S&P 500"], ["^IXIC", "ناسداك"], ["ES=F", "عقود S&P"], ["NQ=F", "عقود ناسداك"],
  ["^VIX", "VIX"], ["^TNX", "عائد 10 سنوات"], ["BZ=F", "برنت"], ["DX-Y.NYB", "الدولار"]];

// ------------------------------------------------------------ formatting --
const n2 = (x, d = 2) => (x == null || !Number.isFinite(x) ? "—" : x.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }));
const pct = (x, d = 2) => (x == null || !Number.isFinite(x) ? "—" : "\u2066" + (x > 0 ? "+" : "") + n2(x * 100, d) + "%\u2069");   // isolated so RTL text keeps the sign in front
const big = (x) => (x == null || !Number.isFinite(x) ? "—" : Math.abs(x) >= 1e9 ? n2(x / 1e9, 2) + "B" : Math.abs(x) >= 1e6 ? n2(x / 1e6, 2) + "M" : Math.abs(x) >= 1e3 ? n2(x / 1e3, 1) + "K" : n2(x, 0));
const tRiyadh = (ms) => (ms ? new Date(ms).toLocaleString("ar-SA-u-nu-latn", { timeZone: "Asia/Riyadh", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
const dRiyadh = (ms) => new Date(ms).toLocaleDateString("ar-SA-u-nu-latn", { timeZone: "Asia/Riyadh", year: "numeric", month: "short", day: "numeric" });
const ago = (ms) => { if (!ms) return "—"; const m = Math.round((Date.now() - ms) / MIN); return m < 1 ? "الحين" : m < 60 ? `قبل ${m} د` : m < 1440 ? `قبل ${Math.round(m / 60)} س` : `قبل ${Math.round(m / 1440)} يوم`; };
const nyDay = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const dateOf = (sec) => new Date(sec * 1000).toISOString().slice(0, 10);
const tone = (x) => (x > 0 ? "up" : x < 0 ? "down" : "");
// keep numbers and dates whole inside right-to-left text: each signed number or percent, and each date, in its own left-to-right island
const iso = (s) => String(s).replace(/[\u200e\u200f]?[+\-]?\d(?:[\d.,]*\d)?(?:-\d(?:[\d.,]*\d)?)?%?/g, (m) => "\u2066" + m.replace(/[\u200e\u200f]/g, "") + "\u2069");
const nbd = (s) => String(s).replace(/(\d{4})-(\d{2})-(\d{2})/g, "\u2066$1\u2011$2\u2011$3\u2069");

// --------------------------------------------------------------- storage --
let dbP = null;
function idb() {
  return dbP || (dbP = new Promise((res, rej) => {
    const r = indexedDB.open(TEST ? "stocks-test" : "stocks", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => res(r.result);
    r.onerror = () => { dbP = null; rej(r.error); };
  }));
}
async function kv(key, value) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction("kv", value === undefined ? "readonly" : "readwrite");
    const st = tx.objectStore("kv");
    const r = value === undefined ? st.get(key) : value === null ? st.delete(key) : st.put(value, key);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
// his things: one object, kept in the browser and in the folder
let mine = { v: 1, savedAt: 0, tickers: ["TSLA"], stance: {}, journal: [], articles: [], settings: { rate: 4 } };
let days = {};                      // sym -> [{d, ...one summary line per trading day}]
let root = null;                    // folder handle

async function folderStatus() {
  if (TEST || !window.showDirectoryPicker) return TEST ? "test" : "unsupported";
  const h = await kv("root").catch(() => null);
  if (!h) return "none";
  root = h;
  return (await h.queryPermission({ mode: "readwrite" })) === "granted" ? "ok" : "ask";
}
async function readFolderJson(name) {
  try { return JSON.parse(await (await (await root.getFileHandle(name)).getFile()).text()); } catch (e) { return null; }
}
async function writeFolder(name, obj) {
  const fh = await root.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(JSON.stringify(obj, null, 1));
  await w.close();
}
let saveT = null;
function saveMine() {
  mine.savedAt = Date.now();
  clearTimeout(saveT);
  saveT = setTimeout(async () => {
    await kv("mine", mine).catch(console.error);
    if ((await folderStatus()) === "ok") await writeFolder(FILE, mine).catch((e) => note("ما قدرت أحفظ في المجلد: " + e.message, true));
  }, 800);
}
let daysDirty = false, daysSavedAt = 0;
async function saveDays(force) {
  if (!daysDirty) return;
  await kv("days", days).catch(console.error);
  if (!force && Date.now() - daysSavedAt < 10 * MIN) return;   // the folder copy at most every 10 minutes
  if ((await folderStatus()) === "ok") { await writeFolder(DAYS_FILE, days).catch(console.error); daysSavedAt = Date.now(); daysDirty = false; }
}
async function loadAll() {
  const m = await kv("mine").catch(() => null);
  if (m) mine = Object.assign(mine, m);
  days = (await kv("days").catch(() => null)) || {};
  if ((await folderStatus()) === "ok") {
    const f = await readFolderJson(FILE);
    if (f && (f.savedAt || 0) > (mine.savedAt || 0)) mine = Object.assign(mine, f);
    const fd = await readFolderJson(DAYS_FILE);
    if (fd) for (const [s, rows] of Object.entries(fd)) if (!days[s] || rows.length > days[s].length) days[s] = rows;
  }
  if (!mine.tickers || !mine.tickers.length) mine.tickers = ["TSLA"];
}

// ---------------------------------------------------------------- bridge --
let bridgeV = null, loaderV = null, seq = 0;
const waiting = new Map();
window.addEventListener("message", (e) => {
  const d = e.data;
  if (e.origin !== location.origin || !d || typeof d !== "object") return;
  if (d.sbridge === "hello") { bridgeV = d.v; loaderV = d.loader || null; paintBridge(); }
  else if (d.sbridge === "res") { const w = waiting.get(d.id); if (w) { waiting.delete(d.id); w({ status: d.status, text: d.text || "" }); } }
});
let fake = null;
async function get(url, opt = {}) {
  if (TEST) { fake = fake || (await import("./fake.js?v=6.8")); return fake.get(url, opt); }
  return new Promise((res) => {
    const id = ++seq;
    const t = setTimeout(() => { waiting.delete(id); res({ status: 0, text: "timeout" }); }, 30000);
    waiting.set(id, (r) => { clearTimeout(t); res(r); });
    window.postMessage({ sbridge: "get", id, url, article: !!opt.article }, location.origin);
  });
}
const bridgeOk = () => TEST || (bridgeV && !older(bridgeV, "1.1"));   // 1.1 and up answer the page
const older = (a, b) => { const x = String(a).split(".").map(Number), y = String(b).split(".").map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0); } return false; };

// ------------------------------------------------------------------ data --
let sym = Q.get("s") || null;
const D = {};                       // sym -> raw data (memory only, except a small cache)
const mkt = { rows: {}, at: 0 };
const fails = {};                   // source -> message
const box = (s) => (D[s] = D[s] || { daily: null, intra: null, opt: null, fv: null, news: null });
let idx = null;                     // ^GSPC daily for beta

function sessionNow(meta) {
  const p = meta && meta.currentTradingPeriod, now = Date.now() / 1000;
  if (!p) return "closed";
  if (now >= p.regular.start && now < p.regular.end) return "regular";
  if (now >= p.pre.start && now < p.pre.start + 86400 && now < p.regular.start) return "pre";
  if (now >= p.regular.end && now < p.post.end) return "post";
  return "closed";
}
const live = () => { const b = D[sym]; return b && b.intra ? sessionNow(b.intra.meta) !== "closed" : true; };

const jobs = {
  intra: { every: () => (live() ? MIN : 15 * MIN), run: async (s) => { box(s).intra = Object.assign(await S.chart(get, s, "1d", "1m", true), { at: Date.now() }); } },
  daily: { every: () => 30 * MIN, run: async (s) => {
    box(s).daily = Object.assign(await S.chart(get, s, "2y", "1d"), { at: Date.now() });
    if (!idx || Date.now() - idx.at > 6 * HOUR) idx = Object.assign(await S.chart(get, "^GSPC", "2y", "1d"), { at: Date.now() });
  } },
  market: { every: () => (live() ? 2 * MIN : 30 * MIN), run: async () => {
    for (const [m] of MARKET) {
      try { const c = await S.chart(get, m, "1d", "15m"); const me = c.meta; mkt.rows[m] = { p: me.regularMarketPrice, prev: me.chartPreviousClose ?? me.previousClose, t: (me.regularMarketTime || 0) * 1000 }; }
      catch (e) { mkt.rows[m] = mkt.rows[m] || null; }
    }
    mkt.at = Date.now();
  } },
  options: { every: () => (live() ? 15 * MIN : 3 * HOUR), run: async (s) => {
    const head = await S.optionDates(get, s);
    const chains = {};
    for (const d of head.dates) { chains[d] = await S.optionChain(get, s, d); await sleep(250); }
    box(s).opt = { dates: head.dates, quote: head.quote, chains, at: Date.now() };
  } },
  hist: { every: () => 6 * HOUR, run: async (s) => { box(s).hist = Object.assign(await S.history(get, s), { at: Date.now() }); await kv("hist:" + s, box(s).hist).catch(() => {}); } },
  watch: { every: () => (live() ? 10 * MIN : HOUR), run: async () => {
    for (const t of WATCH) {
      try { const c = await S.chart(get, t, "1y", "1wk"); const cl = c.c.filter(Number.isFinite); wk[t] = { t: c.t, c: c.c, price: c.meta.regularMarketPrice ?? cl[cl.length - 1], hi: c.meta.fiftyTwoWeekHigh ?? Math.max(...cl), at: Date.now() }; }
      catch (e) { /* keep the last copy */ }
      await sleep(150);
    }
    await loadHeadwind();
    await loadMarket2();
    await loadChips();
  } },
  priced: { every: () => 30 * MIN, run: async () => { await loadPriced(true); await loadSmart(true); await loadFunds(true); await loadLab(true); } },   // research file from the site
  links: { every: () => (live() ? 30 * MIN : 6 * HOUR), run: async () => { await fetchLinks(); } },
  finviz: { every: () => HOUR, run: async (s) => { box(s).fv = { v: await S.finviz(get, s), at: Date.now() }; mergeSmart(s); } },
  news: { every: () => 15 * MIN, run: async (s) => {
    const words = { TSLA: "Tesla OR TSLA OR Musk" }[s] || s;
    const r = await S.news(get, s, words);
    box(s).news = { items: r.items, at: Date.now() };
    if (r.errs.length) throw new Error(r.errs.join("، ") + " ما ردّت");
  } },
};
const NAMES = { links: "البيانات المرتبطة (ياهو)", watch: "الصناديق والفرص (ياهو)", hist: "التاريخ الكامل (ياهو)", priced: "وش مسعّر السوق", intra: "السعر اللحظي (ياهو)", daily: "التاريخ اليومي (ياهو)", market: "السوق (ياهو)", options: "سلسلة الأوبشنز (ياهو)", finviz: "فينفيز", news: "الأخبار" };
const lastTry = {};
let busy = false;
async function tick(force) {
  if (busy || !bridgeOk() || !sym) return;
  busy = true;
  try {
    for (const [k, j] of Object.entries(jobs)) {
      const key = k + ":" + sym;
      if (!force && lastTry[key] && Date.now() - lastTry[key] < j.every()) continue;
      lastTry[key] = Date.now();
      $("status").textContent = "أجيب: " + NAMES[k] + "…";
      try { await j.run(sym); delete fails[k]; } catch (e) { fails[k] = e.message || String(e); console.error(k, e); }
      paint();
    }
    recordDay();
    await saveDays();
    await kv("cache:" + sym, slimCache()).catch(() => {});
  } finally { busy = false; $("status").textContent = "آخر تحديث: " + tRiyadh(Date.now()); }
}
// a small copy so the page opens with numbers before the first fetch (no option chains: too big)
function slimCache() { const b = D[sym]; return { daily: b.daily, intra: b.intra, fv: b.fv, news: b.news, mkt, idx, opt: b.opt && { at: b.opt.at, dates: b.opt.dates, quote: b.opt.quote, sum: b.sum } }; }

// ---- saved prices for a page without the bridge (Dec 28): stocks/snapshot.json, market data only ----
// Built on the PC page while live (window.__boardSnap), read by a board session in his Chrome and committed.
// It is only as fresh as its date: the page labels it «آخر أسعار محفوظة» and never shows it as live.
let SNAP = null;
const snapNow = () => !!(box(sym).daily && box(sym).daily.snap);
function snapshotOf() {
  const d = box(sym).daily; if (!d || !d.c || d.snap) return null;
  const n = d.c.length, k = Math.max(0, n - 260), a = analyze(), S_ = ownSplit();
  const t = d.t.slice(k), c = d.c.slice(k).map(r2), v = d.v.slice(Math.max(0, n - 60)).map((x) => (x ? Math.round(x / 1000) : 0));
  const mk = {}; for (const [s] of MARKET) { const r = mkt.rows[s]; if (r && Number.isFinite(r.p)) mk[s] = [r2(r.p), r2(r.prev), Math.round((r.t || 0) / 1000)]; }
  const o27 = odds27Live();
  return { v: 1, sym, at: Math.round(Date.now() / 1000), od: o27 ? { d: dateOf(t[t.length - 1]), od: o27.od } : null, t0: t[0], dt: t.slice(1).map((x, i) => Math.round((x - t[i]) / 86400)), c, vol: v, mk,
    sp: S_ ? { line: S_.line && +S_.line.toFixed(2), rows: S_.rows.slice(-10).map((r) => [r.date, +r.stock.toFixed(2), +r.market.toFixed(2), +r.own.toFixed(2), r.z == null ? null : +r.z.toFixed(2)]) } : null };
}
window.__boardSnap = () => { try { return JSON.stringify(snapshotOf()); } catch (e) { return "ERR " + e.message; } };
async function loadSnap() { try { const r = await fetch("snapshot.json?t=" + Date.now(), { cache: "no-store" }); if (r.ok) SNAP = await r.json(); } catch (e) { /* none */ } }
function useSnap() {
  if (!SNAP || SNAP.sym !== sym || box(sym).daily) return false;
  const t = [SNAP.t0]; SNAP.dt.forEach((x) => t.push(t[t.length - 1] + x * 86400));
  const c = SNAP.c, v = new Array(Math.max(0, c.length - SNAP.vol.length)).fill(null).concat(SNAP.vol.map((x) => x * 1000));
  box(sym).daily = { t, c, o: c, h: c, l: c, v, meta: {}, at: SNAP.at * 1000, snap: true };
  for (const [s, r] of Object.entries(SNAP.mk || {})) if (!mkt.rows[s]) mkt.rows[s] = { p: r[0], prev: r[1], t: r[2] * 1000 };
  return true;
}
const snapDay = () => (SNAP ? nyDay(SNAP.at * 1000) : "");
const snapClose = () => { const d = box(sym).daily; return d && d.t.length ? dateOf(d.t[d.t.length - 1]) : ""; };
const yw = (m) => (bridgeOk() ? m : "يحتاج أسعار ياهو الحية، وهذي تجي على الكمبيوتر مع الجسر.");

// --------------------------------------------------------------- metrics --
function analyze() {
  const b = D[sym]; if (!b) return null;
  const out = { sym };
  const d = b.daily, im = b.intra && b.intra.meta;
  if (d) {
    const c = d.c.slice(), v = d.v.slice();
    const lastDay = d.t.length ? nyDay(d.t[d.t.length - 1] * 1000) : null;
    // daily candles include today while the session runs; keep "completed days" apart for averages
    const today = nyDay(Date.now());
    const done = lastDay === today && live() ? d.t.length - 1 : d.t.length;
    out.price = im ? im.regularMarketPrice : C.last(c);
    out.prev = im ? (im.chartPreviousClose ?? im.previousClose) : c[done - 2];
    out.chg = out.prev ? out.price / out.prev - 1 : null;
    out.priceT = im ? im.regularMarketTime * 1000 : d.t[d.t.length - 1] * 1000;
    out.session = im ? sessionNow(im) : "closed";
    // extended hours: last minute bar outside the regular session
    if (b.intra) {
      const t = b.intra.t, cc = b.intra.c, p = im.currentTradingPeriod;
      for (let i = t.length - 1; i >= 0; i--) if (Number.isFinite(cc[i])) {
        if (t[i] < p.regular.start || t[i] >= p.regular.end) { out.ext = cc[i]; out.extT = t[i] * 1000; out.extChg = cc[i] / out.price - 1; }
        break;
      }
    }
    out.vol = im ? im.regularMarketVolume : v[v.length - 1];
    const vDone = v.slice(0, done).filter(Number.isFinite);
    out.avgVol50 = C.sma(vDone, 50); out.avgVol10 = C.sma(vDone, 10);
    out.relVol = out.avgVol50 ? out.vol / out.avgVol50 : null;
    if (im && out.session === "regular") {
      const p = im.currentTradingPeriod.regular, f = Math.min(Math.max((Date.now() / 1000 - p.start) / (p.end - p.start), 0.02), 1);
      out.relVolPace = out.avgVol50 ? out.vol / (out.avgVol50 * f) : null;   // compared with the same share of a normal day
    }
    const cl = c.slice(0, d.t.length); cl[cl.length - 1] = out.price;           // today's bar at the live price
    out.sma20 = C.sma(cl, 20); out.sma50 = C.sma(cl, 50); out.sma200 = C.sma(cl, 200);
    out.rsi = C.rsi(cl, 14); out.macd = C.macd(cl); out.hv20 = C.hv(cl, 20); out.hv30 = C.hv(cl, 30);
    out.atr = C.atr(d.h, d.l, cl, 14); out.bb = C.bollB(cl, 20);
    const yr = cl.slice(-252).filter(Number.isFinite), hi = d.h.slice(-252).filter(Number.isFinite), lo = d.l.slice(-252).filter(Number.isFinite);
    out.hi52 = Math.max(...hi, out.price); out.lo52 = Math.min(...lo, out.price);
    out.perf = { w: cl.length > 5 ? out.price / cl[cl.length - 6] - 1 : null, m: cl.length > 21 ? out.price / cl[cl.length - 22] - 1 : null,
      q: cl.length > 63 ? out.price / cl[cl.length - 64] - 1 : null, y: yr.length > 250 ? out.price / yr[0] - 1 : null };
    if (idx) {
      const m1 = new Map(), m2 = new Map();
      d.t.forEach((t, i) => Number.isFinite(d.c[i]) && m1.set(nyDay(t * 1000), d.c[i]));
      idx.t.forEach((t, i) => Number.isFinite(idx.c[i]) && m2.set(nyDay(t * 1000), idx.c[i]));
      out.beta1y = C.beta(m1, m2, 252); out.beta6m = C.beta(m1, m2, 126);
    }
    out.series = { t: d.t.slice(-260), c: cl.slice(-260), s50: rolling(cl, 50).slice(-260), s200: rolling(cl, 200).slice(-260) };
    out.dailyAt = d.at;
  }
  if (b.fv) {
    const f = b.fv.v, num = (s) => { const m = /-?[\d.,]+/.exec(s || ""); return m ? parseFloat(m[0].replace(/,/g, "")) : null; };
    out.fv = { shortFloat: f["Short Float"], shortRatio: f["Short Ratio"], shortInt: f["Short Interest"], beta: num(f["Beta"]), earnings: f["Earnings"],
      target: f["Target Price"], recom: f["Recom"], pe: f["P/E"], fpe: f["Forward P/E"], cap: f["Market Cap"], inst: f["Inst Own"], insider: f["Insider Own"],
      rsi: num(f["RSI (14)"]), at: b.fv.at };
  }
  if (b.opt && b.opt.quote && b.opt.quote.regularMarketTime) optRefT = b.opt.quote.regularMarketTime * 1000;
  if (b.opt && b.opt.chains) b.sum = optionsSummary(b.opt, out.price || (b.opt.quote && b.opt.quote.regularMarketPrice));
  out.opt = b.sum || null;
  if (b.opt && b.opt.quote) out.yBeta = b.opt.quote.beta ?? null;
  return out;
}
function rolling(a, n) { const out = []; let s = 0; for (let i = 0; i < a.length; i++) { s += a[i] || 0; if (i >= n) s -= a[i - n] || 0; out.push(i >= n - 1 ? s / n : null); } return out; }

const rate = () => (Number(mine.settings.rate) || 4) / 100;
// time to expiry counts from when the option prices were set (the last close when the market is shut), not from now:
// counting from now on a weekend or holiday shortens the time while the prices stay put, which lifts IV (same as the lab's DoltHub rows)
let optRefT = null;
const yearsTo = (dateSec) => Math.max((dateSec * 1000 + 21 * HOUR - Math.min(optRefT || Date.now(), Date.now())) / (365 * DAY), 0);   // expiry close ~4 PM NY
function legRows(ch, S0, type) {
  const T = yearsTo(ch.date), r = rate();
  return (type === "C" ? ch.calls : ch.puts).map((x) => {
    const mid = x.bid > 0 && x.ask > 0 ? (x.bid + x.ask) / 2 : x.lastP;
    const iv = (mid && C.impliedVol(mid, S0, x.K, T, r, type)) || (x.iv > 0.02 ? x.iv : null);
    const g = iv ? C.bs(S0, x.K, T, r, iv, type) : null;
    return { ...x, type, T, mid, ivc: iv, delta: g && g.delta, gamma: g && g.gamma, theta: g && g.theta, vega: g && g.vega };
  });
}
function optionsSummary(opt, S0) {
  if (!S0) return null;
  const per = [];
  let cv = 0, pv = 0, co = 0, po = 0, cvN = 0, pvN = 0, g = 0;
  const walls = { call: null, put: null };
  for (const d of opt.dates) {
    const ch = opt.chains[d]; if (!ch) continue;
    const calls = legRows(ch, S0, "C"), puts = legRows(ch, S0, "P");
    const days_ = Math.round(yearsTo(d) * 365);
    const sv = (a, k) => a.reduce((x, y) => x + (y[k] || 0), 0);
    const e = { date: d, days: days_, callVol: sv(calls, "vol"), putVol: sv(puts, "vol"), callOI: sv(calls, "oi"), putOI: sv(puts, "oi") };
    const ks = new Map();
    for (const c of calls) ks.set(c.K, { strike: c.K, callOI: c.oi, putOI: 0 });
    for (const p of puts) (ks.get(p.K) || ks.set(p.K, { strike: p.K, callOI: 0, putOI: 0 }).get(p.K)).putOI = p.oi;
    e.maxPain = C.maxPain([...ks.values()]);
    // ATM IV: the strike closest to the price, call and put averaged
    const near = (a) => a.filter((x) => x.ivc).sort((x, y) => Math.abs(x.K - S0) - Math.abs(y.K - S0))[0];
    const nc = near(calls), np = near(puts);
    e.atmIV = nc && np ? (nc.ivc + np.ivc) / 2 : (nc || np || {}).ivc || null;
    e.gex = C.gex(S0, [...calls, ...puts].map((x) => ({ type: x.type, gamma: x.gamma, oi: x.oi })));
    per.push(e);
    cv += e.callVol; pv += e.putVol; co += e.callOI; po += e.putOI; g += e.gex;
    if (days_ <= 45) { cvN += e.callVol; pvN += e.putVol; }
    // walls: the biggest open interest near the price (far-off strikes collect lottery tickets, not levels)
    const nearK = (x) => x.K >= S0 * 0.8 && x.K <= S0 * 1.2;
    if (days_ <= 60) for (const x of calls) if (nearK(x) && x.K >= S0 && (!walls.call || x.oi > walls.call.oi)) walls.call = { K: x.K, oi: x.oi, date: d };
    if (days_ <= 60) for (const x of puts) if (nearK(x) && x.K <= S0 && (!walls.put || x.oi > walls.put.oi)) walls.put = { K: x.K, oi: x.oi, date: d };
  }
  // IV30: total variance between the two expiries around 30 days
  let iv30 = null;
  const ok = per.filter((e) => e.atmIV && e.days > 2);
  const a = ok.filter((e) => e.days <= 30).pop(), b2 = ok.find((e) => e.days >= 30);
  if (a && b2 && a !== b2) { const w = (30 - a.days) / (b2.days - a.days); iv30 = Math.sqrt(((1 - w) * a.atmIV ** 2 * a.days + w * b2.atmIV ** 2 * b2.days) / 30); }
  else if (a || b2) iv30 = (a || b2).atmIV;
  const leaps = ok.filter((e) => e.days >= 365);
  return { at: opt.at, per, cv, pv, co, po, pcVol: cv ? pv / cv : null, pcOI: co ? po / co : null, pcNear: cvN ? pvN / cvN : null, gex: g, walls, iv30,
    leapsIV: leaps.length ? leaps[leaps.length - 1].atmIV : null, leapsDate: leaps.length ? leaps[leaps.length - 1].date : null, S0 };
}

// one line per trading day (New York date), kept lean: ~25 numbers
function recordDay() {
  if (snapNow()) return;   // saved prices are not a new day
  const a = analyze(); if (!a || !a.price) return;
  const day = nyDay(a.priceT || Date.now());
  const rows = (days[sym] = days[sym] || []);
  const o = a.opt || {}, m = (s) => mkt.rows[s] && mkt.rows[s].p;
  const row = { d: day, close: r2(a.price), chg: r4(a.chg), vol: a.vol, avg50: Math.round(a.avgVol50 || 0) || null, rsi: r2(a.rsi), sma50: r2(a.sma50), sma200: r2(a.sma200),
    beta: r2(a.beta1y), hv30: r4(a.hv30), iv30: r4(o.iv30), ivL: r4(o.leapsIV), pcV: r2(o.pcVol), pcOI: r2(o.pcOI), mp: o.per && o.per.find((e) => e.days >= 1)?.maxPain || null,
    gex: o.gex ? Math.round(o.gex / 1e6) : null, cOI: o.co || null, pOI: o.po || null, cV: o.cv || null, pV: o.pv || null, sf: a.fv ? a.fv.shortFloat : null, vix: r2(m("^VIX")), spx: r2(m("^GSPC")), ndx: r2(m("^IXIC")), tnx: r2(m("^TNX")), brent: r2(m("BZ=F")), ...(() => { const t = trialNow(o.iv30); return t ? { ov: r4(t.ov), tv: r4(t.v) } : { ov: null, tv: null }; })(), dxy: r2(m("DX-Y.NYB")) };
  const i = rows.findIndex((x) => x.d === day);
  if (i >= 0) { for (const k in row) if (row[k] == null && rows[i][k] != null) row[k] = rows[i][k]; rows[i] = row; } else rows.push(row);
  rows.sort((x, y) => (x.d < y.d ? -1 : 1));
  if (rows.length > 800) rows.splice(0, rows.length - 800);          // ~3 years, then the oldest go
  daysDirty = true;
}
const r2 = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : null);
const r4 = (x) => (Number.isFinite(x) ? Math.round(x * 10000) / 10000 : null);
function ivRank(cur) {
  const rows = (days[sym] || []).filter((r) => Number.isFinite(r.iv30)).slice(-252);
  if (!Number.isFinite(cur) || rows.length < 10) return { n: rows.length };
  const v = rows.map((r) => r.iv30), lo = Math.min(...v, cur), hi = Math.max(...v, cur);
  return { n: rows.length, rank: hi > lo ? (cur - lo) / (hi - lo) : null, pctl: v.filter((x) => x < cur).length / v.length };
}

// ------------------------------------------------------------------ paint --
function note(t, bad) { const n = $("note"); n.textContent = t; n.className = bad ? "bad" : "muted"; }
const STALE = { price: 5 * MIN, options: 45 * MIN, daily: 2 * HOUR, finviz: 6 * HOUR, market: 10 * MIN };
const isStale = (kind, at) => at && live() && Date.now() - at > STALE[kind];
function card(label, value, sub, opts = {}) {
  return el("div", { className: "card" + (opts.stale ? " stale" : "") + (opts.cls ? " " + opts.cls : ""), title: opts.title || "" },
    el("div", { className: "lab", textContent: label }), el("div", { className: "val " + (opts.tone || ""), textContent: value }), sub ? el("div", { className: "sub", textContent: sub }) : null);
}
function paint() {
  const a = analyze();
  paintHead(a); paintPlan(a); paintBoard(a); paintMarket(); paintOptions(a); paintFails(); paintNews();
  if ($("tab-priced").classList.contains("on")) paintPriced(a);
  if ($("tab-smart").classList.contains("on")) paintSmart(a);
  if ($("tab-falls").classList.contains("on")) paintFalls(a);
  if ($("tab-funds").classList.contains("on")) paintFunds(a);
  if ($("tab-links").classList.contains("on")) paintLinks(a);
  if ($("tab-signals").classList.contains("on")) paintSignals(a);
  if ($("tab-calc").classList.contains("on")) paintCalcChoices(a, true);
}
const SES = { regular: "السوق مفتوح", pre: "قبل الافتتاح", post: "بعد الإغلاق", closed: "السوق مقفل" };
function paintHead(a) {
  const h = $("head"); h.replaceChildren();
  if (!a || !a.price) { h.append(el("div", { className: "muted", textContent: bridgeOk() ? "أجيب البيانات…" : "" })); return; }
  h.append(el("div", { className: "big" }, el("span", { textContent: sym + " " }), el("b", { textContent: n2(a.price) }), " ",
    el("span", { className: tone(a.chg), textContent: pct(a.chg) })),
    snapNow() ? el("div", { className: "muted bad" }, `آخر أسعار محفوظة: إغلاق ${dateOf(box(sym).daily.t[box(sym).daily.t.length - 1])}، انحفظت ${snapDay()}. مو أسعار حية: الأسعار الحية تجي بس على الكمبيوتر مع الجسر.`)
      : el("div", { className: "muted" + (isStale("price", a.priceT) ? " bad" : "") }, `${SES[a.session] || ""} · سعر ياهو ${tRiyadh(a.priceT)} بتوقيت الرياض`),
    a.ext ? el("div", { className: "muted" }, `${a.extT && new Date(a.extT).getUTCHours() < 14 ? "قبل الافتتاح" : "بعد الإغلاق"}: `, el("b", { textContent: n2(a.ext) }), " ", el("span", { className: tone(a.extChg), textContent: pct(a.extChg) })) : "");
  const nx = nextDriver();
  if (nx) h.append(el("div", { className: "next" }, `الحدث الجاي: ${nx.name} بعد ${daysTo(nx.date)} يوم · الإجماع ${fmtU(nx.consensus && nx.consensus.value, nx.unit)}` +
    (nx.priced && nx.priced.center != null ? ` · المسعّر تقديراً ${fmtU(nx.priced.center, nx.unit)} (${fmtU(nx.priced.low, nx.unit)} إلى ${fmtU(nx.priced.high, nx.unit)})` : "") + " · التفاصيل في «وش مسعّر السوق»"));
  const st = mine.stance[sym];
  if (st && st.text) h.append(el("div", { className: "stance " + (st.bias || "") }, el("b", { textContent: "توجهي: " + (BIAS[st.bias] || "") + " " }), st.text, el("span", { className: "muted", textContent: " · " + dRiyadh(st.t) })));
}
const BIAS = { bull: "صعودي", bear: "هبوطي", side: "متذبذب", "": "" };
// Short interest from several platforms (Jan 1 2027, his ask): the same official FINRA count twice a month, each
// platform divides it by its own float, so the % differs. History, peers and the lab's verdict beside it; facts only.
let SHORT = null, shortTried = false;
async function loadShort() { if (shortTried) return SHORT; shortTried = true; try { const r = await fetch("short.json?t=" + Date.now(), { cache: "no-store" }); if (r.ok) SHORT = await r.json(); } catch (e) { /* keep */ } return SHORT; }
function shortPanel(a) {
  const Q = SHORT; if (!Q) { if (!shortTried) loadShort().then((x) => x && paintShort(a)); return null; }
  const O = Q.official, m = (x) => n2(x / 1e6, 2) + " مليون", ch = O.shares / O.prev_shares - 1;
  const live = a && a.fv && a.fv.shortFloat ? `فينفيز الحين ${a.fv.shortFloat}، أيام التغطية ${a.fv.shortRatio || "—"}.` : "";
  const pt = el("table", { className: "tbl" }, el("tr", {}, ...["المنصة", "العد", "من الأسهم المتاحة", "الأسهم المتاحة", "أيام التغطية", "شفته"].map((h) => el("th", { textContent: h }))));
  for (const p of Q.platforms) pt.append(el("tr", {}, el("td", { textContent: p.name, style: "text-align:right" }), el("td", { textContent: m(p.shares) + " (" + p.settle + ")" }), el("td", { textContent: p.float_pct + "%" }), el("td", { textContent: p.float_b ? p.float_b + " مليار" : "—" }), el("td", { textContent: p.dtc, title: p.note || "" }), el("td", { textContent: p.seen })));
  const ht = el("table", { className: "tbl" }, el("tr", {}, ...["العد", "أسهم", "أيام التغطية"].map((h) => el("th", { textContent: h }))));
  for (const [d, s, t] of Q.history_2026) ht.append(el("tr", {}, el("td", { textContent: d }), el("td", { textContent: m(s) }), el("td", { textContent: t })));
  const yt = el("table", { className: "tbl" }, el("tr", {}, ...Object.keys(Q.years_median_m).map((y) => el("th", { textContent: y }))), el("tr", {}, ...Object.values(Q.years_median_m).map((v) => el("td", { textContent: v }))));
  const fp = Q.platforms.map((p) => p.float_pct), lo = Math.min(...fp), hi = Math.max(...fp);
  return el("div", { style: "margin-top:8px" },
    el("h3", { textContent: "الشورت (البيع على المكشوف) من أكثر من منصة" }),
    el("div", { className: "verdict", textContent: iso(`آخر عد رسمي ${nbd(O.settle)} (نزل ${nbd(O.published)}): ${m(O.shares)} سهم، ${ch < 0 ? "أقل" : "أكثر"} بـ${Math.abs(ch * 100).toFixed(1)}% من عد ${nbd(O.prev_settle)}. كل المنصات عندها نفس العد، والنسبة بينها من ${lo}% إلى ${hi}% لأن كل منصة تقسم على عدد أسهم متاحة مختلف. ${live}`) }),
    el("div", { textContent: iso(`هل هو كبير؟ لا. هذا أقل عدد من 2018 بعد تعديل التقسيم (أقل قبله ${Q.low_before.shares_m} مليون في ${nbd(Q.low_before.date)})، ووسط 2018 كان ${Q.years_median_m["2018"]} مليون. وبالنسبة: ${Q.peers.map((p) => p[0] + " " + p[1] + "%").join("، ")}. أيام التغطية حوالي 1.6: لو رجعوا كلهم يشترون يكفيهم تقريباً يوم ونص من تداول عادي.`) }),
    el("div", { className: "muted", textContent: iso(`وش يعني: أسهم انباعت وهي مستلفة وما رجعت، يعني ناس يراهنون على النزول. بالمختبر الأول ${Q.lab.tests} اختبار على الشورت (${Q.lab.src.replace("المختبر الأول: ", "")}): ${Q.lab.failed} فشلت وواحد ضعيف، يعني ما سبق اتجاه تسلا.`) }),
    fold("التفاصيل: كل منصة، والعدود، ونسبة البيع اليومي", false,
      el("div", { className: "scroll" }, pt),
      el("div", { className: "muted", textContent: `العدود من ${Q.history_src}:` }), el("div", { className: "scroll" }, ht),
      el("div", { className: "muted", textContent: Q.years_src + ":" }), el("div", { className: "scroll" }, yt),
      el("div", { className: "muted", textContent: iso(`نسبة البيع على المكشوف اليومية مو نفس الشورت: هي نسبة صفقات اليوم اللي انسجلت بيع مكشوف خارج البورصة، وأغلبها صناع سوق يقفلونها بسرعة، فعادي تكون 30 إلى 50%. آخرها ${Q.short_volume.rows.map((r) => nbd(r[0]) + " " + r[1] + "%").join("، ")} (${Q.short_volume.src}).`) }),
      el("div", { className: "muted", textContent: `الأقران: ${Q.peers_src}. ${Q.not_checked}. محدّث ${Q.asof}.` })));
}
function paintShort(a) { const b = $("shortBox"); if (!b) return; const p = shortPanel(a); b.replaceChildren(...(p ? [p] : [])); }
function paintBoard(a) {
  const g = $("grid"); g.replaceChildren();
  if (!a || !a.price) return;
  paintShort(a);
  const st = isStale("daily", a.dailyAt);
  const vsMA = (ma) => (ma ? `السعر ${a.price >= ma ? "فوقه" : "تحته"} ${pct(Math.abs(a.price / ma - 1)).replace("+", "")}` : "");
  g.append(
    card("الحجم اليوم", big(a.vol), `متوسط 50 يوم ${big(a.avgVol50)} · 10 أيام ${big(a.avgVol10)}`),
    card("الحجم النسبي", a.relVolPace != null ? n2(a.relVolPace) + "x" : n2(a.relVol) + "x", a.relVolPace != null ? `بنفس وقت اليوم العادي · لليوم كامل ${n2(a.relVol)}x` : "مقابل متوسط 50 يوم", { tone: (a.relVolPace ?? a.relVol) > 1.3 ? "up" : "" }),
    card("بيتا", n2(a.beta1y), `سنة مقابل S&P (حسابي) · 6 شهور ${n2(a.beta6m)} · فينفيز ${n2(a.fv && a.fv.beta)}${a.yBeta ? " · ياهو " + n2(a.yBeta) : ""}`, { stale: st }),
    card("متوسط 50 يوم", n2(a.sma50), vsMA(a.sma50), { tone: tone(a.price - a.sma50), stale: st }),
    card("متوسط 200 يوم", n2(a.sma200), vsMA(a.sma200), { tone: tone(a.price - a.sma200), stale: st }),
    card("متوسط 20 يوم", n2(a.sma20), vsMA(a.sma20), { tone: tone(a.price - a.sma20), stale: st }),
    card("RSI 14", n2(a.rsi, 1), (a.rsi > 70 ? "تشبع شراء" : a.rsi < 30 ? "تشبع بيع" : "محايد") + (a.fv && a.fv.rsi ? ` · فينفيز ${n2(a.fv.rsi, 1)} (إغلاق أمس)` : ""), { tone: a.rsi > 70 ? "down" : a.rsi < 30 ? "up" : "", stale: st }),
    card("MACD", a.macd ? n2(a.macd.macd) : "—", a.macd ? `الإشارة ${n2(a.macd.signal)} · الفرق ${n2(a.macd.hist)}` : "", { tone: a.macd ? tone(a.macd.hist) : "", stale: st }),
    card("بولنجر %B", n2(a.bb), "0 = الحد السفلي · 1 = العلوي", { stale: st }),
    card("ATR 14", n2(a.atr), a.atr ? `${pct(a.atr / a.price)} حركة يومية معتادة` : "", { stale: st }),
    card("التذبذب التاريخي", pct(a.hv30, 1).replace("+", ""), `30 يوم · 20 يوم ${pct(a.hv20, 1).replace("+", "")}`, { stale: st }),
    card("أعلى/أدنى 52 أسبوع", `${n2(a.hi52)} / ${n2(a.lo52)}`, `من الأعلى ${pct(a.price / a.hi52 - 1)} · من الأدنى ${pct(a.price / a.lo52 - 1)}`),
    card("الأداء", `أسبوع ${pct(a.perf.w, 1)}`, `شهر ${pct(a.perf.m, 1)} · 3 شهور ${pct(a.perf.q, 1)} · سنة ${pct(a.perf.y, 1)}`),
  );
  if (a.fv) g.append(
    card("الشورت (فينفيز)", a.fv.shortFloat || "—", `${a.fv.shortInt || ""} سهم · أيام التغطية ${a.fv.shortRatio || "—"} · باقي المنصات تحت`, { stale: isStale("finviz", a.fv.at), title: "فينفيز، تتحدث مرتين بالشهر" }),
    card("الأرباح القادمة/الأخيرة", a.fv.earnings || "—", "من فينفيز"),
    card("هدف المحللين", a.fv.target || "—", `التوصية ${a.fv.recom || "—"} (1 شراء قوي، 5 بيع)`),
    card("التقييم", `P/E ${a.fv.pe || "—"}`, `المستقبلي ${a.fv.fpe || "—"} · القيمة ${a.fv.cap || "—"}`),
    card("الملكية", `مؤسسات ${a.fv.inst || "—"}`, `ملاك داخليين ${a.fv.insider || "—"}`),
  );
  const o = a.opt;
  if (o) {
    const ir = ivRank(o.iv30), so = isStale("options", o.at);
    g.append(
      card("IV 30 يوم", pct(o.iv30, 1).replace("+", ""), `مقابل التذبذب التاريخي ${pct(a.hv30, 1).replace("+", "")}`, { stale: so }),
      card("IV rank", ir.rank != null ? n2(ir.rank * 100, 0) + "%" : "—", ir.rank != null ? `بالنسبة ${n2(ir.pctl * 100, 0)}% · على ${ir.n} يوم من سجلك` : `يبدأ بعد 10 أيام من السجل (عندك ${ir.n})`, { stale: so }),
      card("IV عقود LEAPS", pct(o.leapsIV, 1).replace("+", ""), o.leapsDate ? "عند السعر، " + dateOf(o.leapsDate) : "", { stale: so }),
      card("بوت/كول", `${n2(o.pcVol)} حجم`, `${n2(o.pcOI)} عقود مفتوحة · قريبة (45 يوم) ${n2(o.pcNear)}`, { stale: so }),
      card("الماكس بين", n2((o.per.find((e) => e.days >= 1) || {}).maxPain, 0), `أقرب تاريخ ${dateOf((o.per.find((e) => e.days >= 1) || {}).date || 0)} · التفاصيل في الأوبشنز`, { stale: so }),
      card("غاما الصناع (GEX)", (o.gex >= 0 ? "+" : "") + big(o.gex), o.gex >= 0 ? "موجبة: الحركة غالباً تهدأ" : "سالبة: الحركة غالباً تتسارع", { stale: so, title: "تقدير لكل 1% حركة، على فرض الصناع بايعين كول ومشترين بوت" }),
      card("جدران العقود", `كول ${n2(o.walls.call && o.walls.call.K, 0)}`, `بوت ${n2(o.walls.put && o.walls.put.K, 0)} · أكبر عقود مفتوحة فوق وتحت السعر (±20%، خلال 60 يوم)`, { stale: so }),
    );
  }
  drawChart(a);
}
function drawChart(a) {
  const s = a.series, w = 900, h = 220, p = 30;
  const svg = $("chart");
  if (!s || s.c.length < 20) { svg.innerHTML = ""; return; }
  const all = [...s.c, ...s.s50, ...s.s200].filter(Number.isFinite), lo = Math.min(...all), hi = Math.max(...all);
  const x = (i) => p + (i / (s.c.length - 1)) * (w - 2 * p), y = (v) => h - p - ((v - lo) / (hi - lo || 1)) * (h - 2 * p);
  const path = (arr) => arr.map((v, i) => (Number.isFinite(v) ? `${i && Number.isFinite(arr[i - 1]) ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}` : "")).join("");
  const ticks = [lo, (lo + hi) / 2, hi].map((v) => `<text x="${w - 2}" y="${y(v) + 4}" class="tk">${n2(v, 0)}</text>`).join("");
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  svg.innerHTML = `<path d="${path(s.s200)}" class="l200"/><path d="${path(s.s50)}" class="l50"/><path d="${path(s.c)}" class="lc"/>${ticks}`;
}
function paintMarket() {
  const m = $("market"); m.replaceChildren();
  for (const [s, name] of MARKET) {
    const r = mkt.rows[s];
    const ch = r && r.prev ? r.p / r.prev - 1 : null;
    m.append(el("div", { className: "mk" + (r && !snapNow() && isStale("market", r.t) ? " stale" : "") }, el("div", { className: "lab", textContent: name }),
      el("b", { textContent: r ? n2(r.p) + (s === "^TNX" ? "%" : "") : "—" }), " ", el("span", { className: tone(s === "^VIX" || s === "^TNX" || s === "DX-Y.NYB" ? -ch : ch), textContent: pct(ch) })));
  }
  $("marketAt").textContent = snapNow() ? (() => { const ts = Object.values(mkt.rows).map((r) => r.t || 0).filter(Boolean), d1 = nyDay(Math.min(...ts)), d2 = nyDay(Math.max(...ts)); return `آخر أسعار محفوظة (${d1 === d2 ? d1 : d1 + " إلى " + d2}، كل رقم بوقته)`; })() : mkt.at ? "جبتها " + ago(mkt.at) : "";
}
function paintFails() {
  const f = $("fails"); f.replaceChildren();
  const k = Object.keys(fails);
  if (!k.length) return;
  f.append(el("b", { textContent: "ما قدرت أجيبه: " }), k.map((x) => `${NAMES[x]} (${fails[x]})`).join(" · "));
}

// ---------------------------------------------------------------- options --
function paintOptions(a) {
  const o = a && a.opt, box_ = $("optSum");
  box_.replaceChildren();
  if (!o) { box_.append(el("div", { className: "muted", textContent: "السلسلة لسه ما وصلت." })); return; }
  box_.append(el("div", { className: "muted" + (isStale("options", o.at) ? " bad" : ""), textContent: `من ياهو (متأخرة حتى 15 دقيقة) · جبتها ${ago(o.at)} · IV والدلتا محسوبة هنا من منتصف العرض والطلب` }));
  const t = el("table", { className: "tbl" });
  t.append(el("tr", {}, ...["التاريخ", "أيام", "IV عند السعر", "الماكس بين", "بوت/كول حجم", "بوت/كول مفتوحة", "حجم كول", "حجم بوت"].map((x) => el("th", { textContent: x }))));
  for (const e of o.per) t.append(el("tr", {}, el("td", { textContent: dateOf(e.date) }), el("td", { textContent: e.days }), el("td", { textContent: pct(e.atmIV, 1).replace("+", "") }),
    el("td", { textContent: n2(e.maxPain, 0) }), el("td", { textContent: e.callVol ? n2(e.putVol / e.callVol) : "—" }), el("td", { textContent: e.callOI ? n2(e.putOI / e.callOI) : "—" }),
    el("td", { textContent: big(e.callVol) }), el("td", { textContent: big(e.putVol) })));
  box_.append(el("div", { className: "scroll" }, t));
  paintChain(a);
}
function paintChain(a) {
  const b = D[sym], o = b && b.opt, sel = $("chainDate");
  if (!o) return;
  const prev = sel.value;
  if (sel.options.length !== o.dates.length) {
    sel.replaceChildren(...o.dates.map((d) => el("option", { value: d, textContent: `${dateOf(d)} (${Math.round(yearsTo(d) * 365)} يوم)` })));
    const firstLeap = o.dates.find((d) => yearsTo(d) >= 2) || o.dates[o.dates.length - 1];
    sel.value = prev && o.dates.includes(+prev) ? prev : firstLeap;
  }
  const ch = o.chains[sel.value]; const wrap = $("chain"); wrap.replaceChildren();
  if (!ch) return;
  const S0 = a.price, type = $("chainType").value, onlyItm = $("chainItm").checked;
  let rows = legRows(ch, S0, type).filter((r) => r.mid > 0);
  if (onlyItm) rows = rows.filter((r) => (type === "C" ? r.K <= S0 * 1.05 && r.K >= S0 * 0.6 : r.K >= S0 * 0.95 && r.K <= S0 * 1.4));
  const t = el("table", { className: "tbl" });
  t.append(el("tr", {}, ...["السترايك", "عرض/طلب", "المنتصف", "IV", "دلتا", "ثيتا/يوم", "قيمة زمنية", "التعادل", "مفتوحة", "حجم", ""].map((x) => el("th", { textContent: x }))));
  for (const r of rows) {
    const intr = type === "C" ? Math.max(S0 - r.K, 0) : Math.max(r.K - S0, 0);
    const itm = intr > 0;
    t.append(el("tr", { className: itm ? "itm" : "" }, el("td", { textContent: n2(r.K, r.K % 1 ? 1 : 0) }), el("td", { textContent: `${n2(r.bid)} / ${n2(r.ask)}` }), el("td", { textContent: n2(r.mid) }),
      el("td", { textContent: pct(r.ivc, 1).replace("+", "") }), el("td", { textContent: n2(r.delta) }), el("td", { textContent: n2(r.theta) }),
      el("td", { textContent: `${n2(r.mid - intr)} (${n2(((r.mid - intr) / r.mid) * 100, 0)}%)` }), el("td", { textContent: n2(type === "C" ? r.K + r.mid : r.K - r.mid) }),
      el("td", { textContent: big(r.oi) }), el("td", { textContent: big(r.vol) }),
      el("td", {}, el("button", { className: "mini", textContent: "احسب", onclick: () => toCalc(type, r.K, ch.date) }))));
  }
  wrap.append(el("div", { className: "scroll" }, t));
}
$("chainDate").onchange = $("chainType").onchange = $("chainItm").onchange = () => paintChain(analyze());


// ------------------------------------------------------- what's priced in --
// Research lives in priced.json on the site (updated by talking in the channel), so a refresh
// brings the newest consensus and estimates. His own numbers live in his file (mine.priced).
let research = null, researchAt = 0;
async function loadPriced(force) {
  if (research && !force && Date.now() - researchAt < 30 * MIN) return research;
  try { const r = await fetch("priced.json?t=" + Date.now(), { cache: "no-store" }); if (r.ok) { research = await r.json(); researchAt = Date.now(); } } catch (e) { /* keep the last copy */ }
  return research;
}
const drivers = () => (research && research.drivers) || [];
const daysTo = (iso) => Math.max(Math.ceil((Date.parse(iso + "T21:00:00Z") - Date.now()) / DAY), 0);
function nextDriver() { return drivers().filter((d) => d.sym === sym && d.actual == null && d.consensus && Date.parse(d.date) > Date.now() - DAY).sort((a, b) => a.date < b.date ? -1 : 1)[0]; }
function fmtU(v, u) {
  if (v == null || !Number.isFinite(+v)) return "—";
  v = +v;
  if (u === "k") return n2(v, v % 1 ? 1 : 0) + " ألف";
  if (u === "B$") return n2(v, 1) + " مليار";
  if (u === "$") return n2(v, 2) + "$";
  if (u === "%") return n2(v, v % 1 ? 1 : 0) + "%";
  return n2(v, 1) + (u ? " " + u : "");
}
/** Options straddle on the first expiry on or after the event: the move the options price in, both ways. */
function impliedMove(eventIso, S0) {
  const o = D[sym] && D[sym].opt; if (!o || !S0) return null;
  const t = Date.parse(eventIso + "T00:00:00Z") / 1000;
  const d = o.dates.find((x) => x >= t); if (!d || !o.chains[d]) return null;
  const ch = o.chains[d], K = ch.calls.map((c) => c.K).reduce((b, k) => (Math.abs(k - S0) < Math.abs(b - S0) ? k : b), Infinity);
  const mid = (x) => (x && x.bid > 0 && x.ask > 0 ? (x.bid + x.ask) / 2 : x && x.lastP);
  const c = mid(ch.calls.find((x) => x.K === K)), p = mid(ch.puts.find((x) => x.K === K));
  if (!c || !p) return null;
  return { date: d, K, straddle: c + p, pct: (c + p) / S0, days: Math.round(yearsTo(d) * 365) };
}
/** The move priced for the event alone: straddle after the event minus the ordinary days in it,
    scaled from the straddle of the last expiry before the event (variance adds up over time). */
function eventMove(eventIso, S0) {
  const after = impliedMove(eventIso, S0); if (!after) return null;
  const o = D[sym].opt, t = Date.parse(eventIso + "T00:00:00Z") / 1000;
  const prev = o.dates.filter((x) => x < t && yearsTo(x) > 1 / 365).pop();
  if (prev && o.chains[prev]) {
    const ch = o.chains[prev], K = after.K;
    const mid = (x) => (x && x.bid > 0 && x.ask > 0 ? (x.bid + x.ask) / 2 : x && x.lastP);
    const c = mid(ch.calls.find((x) => x.K === K)), p = mid(ch.puts.find((x) => x.K === K));
    if (c && p) {
      const mb = (c + p) / S0, tb = yearsTo(prev), ta = yearsTo(after.date);
      const ev = after.pct ** 2 - mb ** 2 * (ta / tb);
      if (ev > 0) return { pct: Math.sqrt(ev), all: after.pct, before: dateOf(prev), date: after.date, method: "event" };
    }
  }
  return { pct: after.pct, all: after.pct, date: after.date, method: "straddle" };
}
function verdict(d, actual, my) {
  if (actual == null || d.better == null) return null;
  const up = d.better === "high";
  const cmp = (ref) => (ref == null ? null : actual === ref ? 0 : (actual > ref) === up ? 1 : -1);
  const word = (x) => (x === 1 ? "أفضل من" : x === -1 ? "أسوأ من" : "مطابق لـ");
  const vc = cmp(d.consensus && d.consensus.value), vp = cmp(d.priced && d.priced.center), vm = cmp(my);
  const parts = [];
  if (vc != null) parts.push(`${word(vc)} الإجماع`);
  if (vp != null) parts.push(`${word(vp)} المسعّر تقديراً`);
  if (vm != null) parts.push(`${word(vm)} اللي تشوفه مسعّر`);
  const ref = vm ?? vp;
  const read = ref == null ? "" : ref === 1 ? " · الأقرب: ردة فعل إيجابية" : ref === -1 ? (vc === 1 ? " · هزم الإجماع بس تحت المسعّر: الأقرب نزول" : " · الأقرب: نزول") : " · الأقرب: حركة محدودة";
  return parts.join("، ") + read;
}
function paintPriced(a) {
  const vb = $("valueBox"); if (vb) { const vp = valuePanel(); vb.replaceChildren(...(vp ? [vp] : [])); if (!L6) loadLab6().then((x) => x && paintPriced(analyze())); }
  const box_ = $("drivers"); if (!box_) return;
  if (!research) { loadPriced().then(() => research && paintPriced(analyze())); $("pricedAt").textContent = "أجيب البحث…"; return; }
  $("pricedAt").textContent = `آخر تحديث للبحث: ${research.updated}. الأرقام المنشورة معها مصدرها وتاريخها.`;
  box_.replaceChildren();
  const price = a && a.price;
  for (const d of drivers().filter((x) => x.sym === sym)) {
    const my = (mine.priced && mine.priced[d.id]) || {};
    const cards = [];
    const c = d.consensus || {};
    cards.push(card("الإجماع المنشور", fmtU(c.value, d.unit), `${c.src || ""} · ${c.date || ""}`));
    if (d.priced) cards.push(card("المسعّر تقديراً (تقديرنا)", d.priced.center != null ? fmtU(d.priced.center, d.unit) : "نوعي",
      (d.priced.low != null ? `المدى ${fmtU(d.priced.low, d.unit)} إلى ${fmtU(d.priced.high, d.unit)} · ` : "") + `الثقة ${d.priced.conf} · ${d.priced.date}`, { cls: "est" }));
    if (d.estimates && d.estimates.length) {
      const vals = d.estimates.map((e) => e.value).filter(Number.isFinite);
      if (vals.length === 1) cards.push(card("تقدير البنوك", fmtU(vals[0], d.unit), `${d.estimates[0].who} · ${d.estimates[0].date}`));
      else cards.push(card("آخر تقديرات البنوك", `${fmtU(Math.min(...vals), d.unit)} إلى ${fmtU(Math.max(...vals), d.unit)}`, `متوسطها ${fmtU(vals.reduce((x, y) => x + y, 0) / vals.length, d.unit)} · ${vals.length} بنوك`));
    }
    for (const sn of d.snap || []) cards.push(card(sn.title + " (لقطة " + sn.date + ")", fmtU(sn.value, d.unit), sn.sub || ""));
    if (d.actual == null && price) {
      const im = impliedMove(d.reaction || d.date, price);
      if (im) cards.push(card("الحركة اللي مسعّرتها العقود", `±${n2(im.pct * 100, 1)}%`, `سترادل ${n2(im.K, 0)} لعقود ${dateOf(im.date)} = ${n2(im.straddle)}$ (لين ${im.days} يوم، يشمل الأيام العادية)`));
      if (d.live && d.live.runFrom) cards.push(card("حركة السهم قبل الحدث", pct(price / d.live.runFrom.price - 1, 1), `من إغلاق ${d.live.runFrom.date} (${n2(d.live.runFrom.price)}) للحين`, { tone: tone(price - d.live.runFrom.price) }));
    }
    if (d.actual != null) cards.push(card("الفعلي", fmtU(d.actual.value ?? d.actual, d.unit), d.actual.date || ""));
    const actual = d.actual != null ? +(d.actual.value ?? d.actual) : (my.actual != null && my.actual !== "" ? +my.actual : null);
    const inp = (key, ph) => el("input", { type: "number", step: "any", value: my[key] ?? "", placeholder: ph, style: "width:120px", onchange: (e) => {
      mine.priced = mine.priced || {}; mine.priced[d.id] = Object.assign(mine.priced[d.id] || {}, { [key]: e.target.value === "" ? null : +e.target.value, t: Date.now() });
      saveMine(); paintPriced(analyze()); } });
    const v = verdict(d, actual, my.priced != null && my.priced !== "" ? +my.priced : null);
    box_.append(el("div", { className: "panel drv" },
      el("h2", {}, d.name, el("span", { className: "muted", textContent: ` · ${d.event} · ${d.date}${d.actual == null ? ` (بعد ${daysTo(d.date)} يوم)` : ""}` })),
      el("div", { className: "row3" }, ...cards),
      v ? el("div", { className: "verdict", textContent: "الحكم: " + v }) : null,
      el("div", { className: "row" }, el("label", { className: "f" }, "توقعك", inp("mine", "")), el("label", { className: "f" }, "اللي تشوفه مسعّر", inp("priced", "")),
        d.actual == null ? el("label", { className: "f" }, "الفعلي (لو طلع قبل ما أحدّثه)", inp("actual", "")) : null,
        el("span", { className: "muted", textContent: d.unit === "k" ? "بالألف" : d.unit === "B$" ? "بالمليار" : "" })),
      d.priced && d.priced.method ? el("details", {}, el("summary", { textContent: "ليش هالتقدير؟" }), el("ul", {}, ...d.priced.method.map((m) => el("li", { textContent: m })))) : null,
      d.estimates && d.estimates.length ? el("details", {}, el("summary", { textContent: "تقديرات البنوك" }), el("ul", {}, ...d.estimates.map((e) => el("li", { textContent: `${e.who}: ${fmtU(e.value, d.unit)} · ${e.date}${e.note ? " · " + e.note : ""}` })),
        ...((c.alt || []).map((x) => el("li", { textContent: `${x.who}: ${fmtU(x.value, d.unit)} · ${x.date}${x.note ? " · " + x.note : ""}` }))))) : null,
      d.context && d.context.length ? el("details", {}, el("summary", { textContent: "خلفية" }), el("ul", {}, ...d.context.map((x) => el("li", { textContent: x })))) : null));
  }
}


// ------------------------------------------------------------- entry plan --
// His plan in his own numbers (entry level, how deep in the money, target, how long), and what his
// kind of contract (2 years or longer, in the money) would cost there. Prices away from today's are
// Black-Scholes estimates on today's IV for that strike. It advises only: nothing is bought here.
const PLAN_DEFAULT = { TSLA: { entry: 370, itm: 5, note: "نص الحساب بالكثير، ربع عند الخط وربع بالدفعة الثانية" } };
function planOf() { mine.plan = mine.plan || {}; return mine.plan[sym] || PLAN_DEFAULT[sym] || { entry: null, itm: 10, target: null, hold: 180, note: "" }; }
function leapsChain() {
  const o = D[sym] && D[sym].opt; if (!o) return null;
  const d = o.dates.find((x) => yearsTo(x) >= 2) || o.dates[o.dates.length - 1];
  return o.chains[d] ? { d, ch: o.chains[d] } : null;
}
// The plan as the idea lab settled it (tesla/lab/results/FINAL.md, Dec 25): a line 24% under the
// 2-year high close, bought on the first CLOSE at or under it; a second buy 10% under the first or
// at the March orders (12% and 20% under the Feb 26 close); everything sold at +25% on the average
// price or after 126 sessions; half the account at most; no stop.
const PLAN_EVENTS = [
  { d: "2027-01-04", name: "أول جلسة بعد التسليمات (متوقع)", jump: true },
  { d: "2027-01-28", name: "أول جلسة بعد النتائج (27 يناير متوقع، ما تأكد)", jump: true },
  { d: "2027-02-26", name: "إغلاق المرجع لأوامر مارس" },
  { d: "2027-03-01", name: "تبدأ نافذة أوامر مارس-أبريل (لين 30 أبريل)" },
];
function planLevels(price) {
  const h = box(sym).hist, p = planOf();
  if (!h || !h.c || h.c.length < 300) return null;
  const d = histDays(h), from = nyDay(Date.now() - 730 * DAY);
  let hi = 0, hiD = null; for (let i = 0; i < h.c.length; i++) if (d[i] >= from && h.c[i] > hi) { hi = h.c[i]; hiD = d[i]; }
  const line = hi * 0.76, lastC = h.c[h.c.length - 1], lastD = d[d.length - 1];
  const feb = d.findLastIndex ? d.findLastIndex((x) => x <= "2027-02-26") : -1, febKnown = lastD >= "2027-02-26" && feb >= 0;
  const ref = febKnown ? h.c[feb] : price;
  const buy1 = p.buy1 || null, buy2 = p.buy2 || null, avg = buy1 ? (buy2 ? (buy1 + buy2) / 2 : buy1) : null;
  let left = null; if (buy1 && p.buy1Date) left = 126 - d.filter((x) => x > p.buy1Date).length;
  return { hi, hiD, line, lastC, lastD, closedUnder: lastC <= line, second: (buy1 || Math.min(p.entry || line, line)) * 0.9, m12: ref * 0.88, m20: ref * 0.8, febKnown, avg, sell: avg ? avg * 1.25 : null, left, buy1, buy2 };
}
// macro headwind (context only): dollar index AND the Fed rate both higher than 63 sessions ago
let headwind = null;
async function loadHeadwind() {
  try {
    const dx = await S.chart(get, "DX-Y.NYB", "6mo", "1d"), zq = await S.chart(get, "ZQ=F", "6mo", "1d");
    const last = (c, back) => { const v = c.c.filter(Number.isFinite); return v.length > back ? [v[v.length - 1], v[v.length - 1 - back]] : null; };
    const a1 = last(dx, 63), a2 = last(zq, 63); if (!a1 || !a2) return;
    const dxChg = a1[0] / a1[1] - 1, rateChg = (100 - a2[0]) - (100 - a2[1]);
    headwind = { on: dxChg > 0 && rateChg > 0, dxChg, rateChg, at: Date.now() };
  } catch (e) { /* context only */ }
}
// Whole account (FINAL.md section 8, Dec 26): half the Tesla plan, half (and all Tesla money while it
// waits) in the S&P fund while SPY closes above its 200-day average, short Treasury bills under it.
// Market lights: SPY 10% under its 1-year high close, and the S&P's 2-year high 90 sessions old or less.
let mk2 = null;
async function loadMarket2() {
  try {
    const s = await S.chart(get, "SPY", "2y", "1d"), n = await S.chart(get, "NVDA", "1y", "1d");
    const sc = s.c.filter(Number.isFinite), nc = n.c.filter(Number.isFinite);
    const last = sc[sc.length - 1], sma200 = sc.slice(-200).reduce((a, b) => a + b, 0) / Math.min(200, sc.length);
    const hi1 = Math.max(...sc.slice(-252)); let hi2 = 0, hi2i = 0; sc.forEach((v, i) => { if (v >= hi2) { hi2 = v; hi2i = i; } });
    const nvLast = nc[nc.length - 1], nvHi = Math.max(...nc);
    mk2 = { spy: last, sma200, hi1, fallLine: hi1 * 0.9, fall: last / hi1 - 1, age: sc.length - 1 - hi2i, nv: nvLast, nvHi, nvLine: nvHi * 0.5, at: Date.now() };
  } catch (e) { /* keep the last copy */ }
}
function accountPanel() {
  const m = mk2; if (!m) return el("div", { className: "muted", textContent: "أضواء السوق: " + yw("أجيب بيانات S&P وإنفيديا…") });
  const idle = m.spy > m.sma200, fallOn = m.spy <= m.fallLine, fresh = m.age <= 90, nvOn = fallOn && fresh && m.nv <= m.nvLine;
  const wrap = el("div", { style: "margin-top:4px" },
    el("div", { className: "verdict", textContent: "نص الحساب لخطة تسلا، ونص لصندوق S&P أو أذونات الخزينة (وفلوس تسلا وهي تنتظر نفس الشي). المتوقع حوالي 12% بالسنة بالحالة الوسط، وحوالي صفر لو تسلا كسبت 10%. خطط لنزول 45%." }),
    el("div", { className: "row3 grid", style: "margin-top:8px" },
      card("الفلوس الفاضية", idle ? "صندوق S&P" : "أذونات الخزينة", `SPY ${n2(m.spy)} مقابل متوسط 200 يوم ${n2(m.sma200)} (${pct(m.spy / m.sma200 - 1, 1)}) · تُباع لما تحتاجها تسلا`, { tone: idle ? "up" : "" }),
      card("نزول السوق", fallOn ? "شغّال" : "طافي", `SPY ${pct(m.fall, 1)} عن أعلى إغلاق بسنة ${n2(m.hi1)} · الخط عند -10%: ${n2(m.fallLine, 1)} · اختياري: كول S&P سنتين، سدس الحساب بالكثير، لما يضوي هو والنزلة الجديدة`, { tone: fallOn ? "down" : "" }),
      card("نزلة جديدة؟", fresh ? "نعم" : "لا", `${m.age} جلسة من أعلى إغلاق للـS&P بسنتين · شغّال لين 90 جلسة. يمنع الشراء المتأخر داخل سوق هابط قديم، بس ما يحمي لو الانهيار بدأ الحين`, { tone: fresh ? "up" : "" }),
      card("خط إنفيديا", nvOn ? "مضوي" : "طافي", `${n2(m.nvLine, 1)} = نص أعلى إغلاق بسنة (${n2(m.nvHi)}) · السعر ${n2(m.nv)} · يضوي بس لما ضوئين السوق شغّالين. مو أفضل من أي يوم لإنفيديا، ربع الحساب بالكثير، وخسرت 93% في 2002 و2008`, { tone: nvOn ? "up" : "" }), brakeCard()),
    el("div", { className: "muted", textContent: "السهم الثاني ما صمد بالاختبار: نزول السوق هو اللي يسوي الربح، مو اختيار السهم النازل. لو تبي مركز ثاني: كول سنتين على صندوق ناسداك، ربع الحساب بالكثير، لما نزول السوق شغّال والنزلة جديدة." }));
  return wrap;
}

// Lab 2 (FINAL2.md section 8, Dec 26): chip brake light, event card, AI-debt and Musk-sale context.
const HOLI = new Set(["2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05"]);
const isSess = (d) => { const w = new Date(d + "T12:00:00Z").getUTCDay(); return w > 0 && w < 6 && !HOLI.has(d); };
const addDay = (d, n) => new Date(Date.parse(d + "T12:00:00Z") + n * DAY).toISOString().slice(0, 10);
function nextSess(d, k = 1) { let x = d; while (k > 0) { x = addDay(x, 1); if (isSess(x)) k--; } return x; }
// the two events of the quarter; reaction = first session after the news
const EVENTS2 = [
  { id: "deliv-q4-26", name: "تسليمات الربع الرابع", news: "2027-01-02", react: "2027-01-04", unit: "ألف", conf: false, when: "السبت 2 يناير متوقع، أول جلسة الاثنين 4 يناير" },
  { id: "eps-q4-26", name: "نتائج الربع الرابع (الربح المعدّل للسهم)", news: "2027-01-27", react: "2027-01-28", unit: "$", conf: false, when: "الأربعاء 27 يناير بعد الإغلاق متوقع (TipRanks تقول 3 فبراير)، ردة الفعل الخميس 28" },
];
function eventCard() {
  const h = box(sym).hist, today = nyDay(Date.now());
  const ev = EVENTS2.find((e) => nextSess(e.react, 9) >= today); if (!ev) return null;
  const drv = drivers().find((x) => x.id === ev.id) || {};
  const c = drv.consensus || {}, tes = (c.alt || []).find((x) => /تسلا/.test(x.who) && x.value != null);
  const cons = tes ? { v: tes.value, src: tes.who, d: tes.date } : { v: c.value, src: c.src, d: c.date };
  const my = (mine.priced && mine.priced[ev.id]) || {}; const act = drv.actual != null ? +(drv.actual.value ?? drv.actual) : (my.actual != null && my.actual !== "" ? +my.actual : null);
  const beat = act == null || cons.v == null ? null : act > cons.v;
  let up = null; if (h && h.c) { const d = histDays(h), i = d.indexOf(ev.react); if (i > 0) up = h.c[i] > h.c[i - 1]; }
  const buy = nextSess(ev.react), sell = nextSess(buy, 9), yes = (v) => (v == null ? "ينتظر" : v ? "نعم" : "لا");
  const go = beat && up, ws = { buy: `${buy} 5:45-6:15 مساء`, sell: `${sell} 7:30-11 مساء` };
  return el("div", { style: "margin-top:10px" }, el("h3", { textContent: "صفقة الحدث: " + ev.name }),
    el("div", { className: "muted", textContent: ev.id.startsWith("deliv") ? "كالشي يتوقع حوالي 500 ألف (26 ديسمبر): سياق بس، ما يقرر. لو الرقم طلع بين الإجماع وكالشي وقفل السهم طالع، الصفقة قائمة." : "الإجماع يقرر، والإغلاق هو الفلتر: رقم يشوفه السوق ضعيف يقفل نازل وما فيه صفقة." }),
    el("div", { className: "row3 grid" },
      card("الموعد", ev.react, ev.when + (ev.conf ? "" : " · تسلا ما أكدت")),
      card("الإجماع اللي نقيس عليه", cons.v != null ? (ev.unit === "$" ? n2(cons.v) : n2(cons.v, cons.v % 1 ? 1 : 0) + " " + ev.unit) : "—", `${cons.src || ""} · ${cons.d || ""}${tes ? "" : (ev.id.startsWith("deliv") ? " · إجماع تسلا الرسمي ينزل 28-31 ديسمبر ويحل محله" : " · إجماع تسلا ينزل قبل النتائج بحوالي 3 أيام")}`),
      card("فاق الإجماع؟", yes(beat), act != null ? `الفعلي ${ev.unit === "$" ? n2(act) : n2(act, 0)}` : "ينعرف يوم الخبر", { tone: beat ? "up" : beat === false ? "down" : "" }),
      card("قفل طالع يوم ردة الفعل؟", yes(up), `إغلاق ${ev.react} مقابل اليوم اللي قبله`, { tone: up ? "up" : up === false ? "down" : "" }),
      card("الشراء والبيع", nbd(`${buy} · ${sell}`), `شراء ${nbd(buy)} من 5:45 لين 6:15 مساء الرياض، بيع ${nbd(sell)} من 7:30 لين 11 مساء الرياض (الجلسة العاشرة) · بس لو الاثنين نعم`, { tone: go ? "up" : "" })),
    el("div", { className: "muted", textContent: `كول 350 (لو تسلا بين 380 و405، وإلا 10% تحت السعر)، شراء ${ws.buy}، بيع ${ws.sell} مهما كان السعر. 27 من 32 على تسلا ومو على الأسهم الثانية، فالمتوقع 2-4 نقاط بالسنة. طلع بدون ما يفوق: ولا شي. نزل: ولا شي إلا لو قفل تحت الخط. لو عندك عقد الخطة لا تبيعه يوم الحدث.` }),
    ev.id.startsWith("deliv") ? (delivWeight() || "") : "",
    eventCases({ react: ev.react, beat }) || "");
}
let chips = null;
async function loadChips() {
  try { const s = await S.chart(get, "SMH", "1y", "1d"), c = s.c.filter(Number.isFinite); const hi = Math.max(...c), last = c[c.length - 1]; chips = { last, hi, line: hi * 0.8, on: last <= hi * 0.8, at: Date.now() }; } catch (e) { /* keep */ }
}
function brakeCard() {
  const b = chips; if (!b) return card("فرملة الشرائح", "—", yw("أجيب SMH…"));
  return card("فرملة الشرائح (SMH)", b.on ? "شغّالة" : "طافية", `SMH ${n2(b.last)} مقابل 80% من أعلى إغلاق بسنة: ${n2(b.line, 1)} (القمة ${n2(b.hi)}) · وهي شغّالة الاختبار كان أأمن بعقد واحد بالكل (صفقة الحدث ضمنه). عدد العقود تقرره وقتها`, { tone: b.on ? "down" : "" });
}
function contextLines2() {
  const out = ["ديون الذكاء الاصطناعي (سياق بس): إنفاق الشركات الخمس الكبيرة 116% من تدفقها التشغيلي (الربع الثالث 2026، كان 63% قبل سنة) · فرق سندات Baa ‏1.6 والإنذار عند 2.0 · أسهم معدات الشرائح متأخرة عن الشرائح 8% في 63 جلسة: شغّال (أرقام المختبر 26 ديسمبر)."];
  const m = (mine.smart && mine.smart[sym]) || { i: [] }, since = nyDay(Date.now() - 183 * DAY);
  const num = (s) => parseFloat(String(s || "").replace(/[^\d.]/g, "")) || 0;
  const ms = (m.i || []).filter((r) => /musk elon/i.test(r.who) && /sale/i.test(r.tx) && r.day >= since && num(r.val) >= 1e8);
  if (ms.length) out.push(`إيلون باع ${n2(num(ms[0].val) / 1e6, 0)} مليون$ في ${ms[0].day}: بعدها بـ6 شهور كان السهم أقل 5 من 5 مرات، 4 منها في 2021-22. سياق بس.`);
  return out;
}

// Lab 3 (FINAL3.md section 6, Dec 27): the contract at 370 is the 350 call (Dec 2028 or Jan 2029,
// the narrower quote), bought with a limit from the middle from 5:45 PM Riyadh; one line for the
// whole account at 30k; the odds of 130k with the ladder shown as his choice, with its price.
function buyCard(a) {
  const o = D[sym] && D[sym].opt; if (!o) return card("عقد الشراء عند 370", "كول 350", yw("أجيب الأسعار…"));
  const q = [];
  for (const d of o.dates) { const ds = dateOf(d); if (!/^2028-12|^2029-01/.test(ds) || !o.chains[d]) continue;
    const x = (o.chains[d].calls || []).find((c) => c.K === 350); if (!x || !(x.bid > 0 && x.ask > 0)) continue;
    const mid = (x.bid + x.ask) / 2; q.push({ ds, d, mid, gap: (x.ask - x.bid) / mid, x }); }
  q.sort((u, v) => u.gap - v.gap);
  const b = q[0];
  let at370 = null; if (b) { const iv = C.impliedVol(b.mid, a.price, 350, yearsTo(b.d), rate(), "C"); if (iv) at370 = C.bs(370, 350, yearsTo(b.d), rate(), iv, "C").price; }
  const sub = b ? `أضيق سعر: ${b.ds} · الحين ${n2(b.x.bid)} / ${n2(b.x.ask)} (الفرق ${pct(b.gap, 1).replace("+", "")}${b.gap > 0.03 ? "، فوق 3%: لا تشتري" : ""})${at370 ? ` · عند 370 حوالي ${n2(at370, 0)} (${n2(at370 * 100, 0)}$)` : ""}` : "ما لقيت سعر 350 لديسمبر 2028 أو يناير 2029";
  return card("عقد الشراء عند 370", "كول 350", sub + " · أمر حد من النص، من 5:45 مساء الرياض (مو بأول 15 دقيقة)، تزيده 0.50 كل 10 دقايق، ولو ما تنفذ لين 6:30 تدفع سعر الطلب · تنبيه بيع عند 455", { tone: "" });
}
function goalPanel() {
  const rows = [["بدون ادخار، 18 شهر", "1-2% / 6-7%", "20-25%"], ["+1,000 بالشهر، 18 شهر", "6-9% / 17-24%", "32-44%"], ["+2,000 بالشهر، 18 شهر", "21-31% / 34-46%", "47-58%"],
    ["بدون ادخار، 36 شهر", "14-21% / 22-34%", "30-47%"], ["+1,000 بالشهر، 36 شهر", "43-64% / 53-71%", "48-66%"], ["+2,000 بالشهر، 36 شهر", "82-92% / 81-91%", "66-78%"]];
  const t = el("table", { className: "tbl" }, el("tr", {}, ...["", "الخطة: عقد / عقدين", "السلّم (خيارك)"].map((x) => el("th", { textContent: x }))));
  for (const r of rows) t.append(el("tr", {}, ...r.map((v, k) => el("td", { textContent: v, style: k ? "" : "text-align:right" }))));
  return el("div", { style: "margin-top:4px" }, el("div", { className: "scroll" }, t),
    el("div", { className: "muted", textContent: "السلّم خيارك، مو الخطة: عقدين بالبداية، 3 فوق 58 ألف، 4 فوق 72 ألف، وتبيع الكل عند 35 ألف أو 130 ألف. سعره: فرصة 130 ألف حوالي 1 من 5 بدل 1 من 15، بس فرصة تخلص 30% تحت حوالي 1 من 3 بدل 1 من 7 (عوائد 2021-26)، ونفس متوسط الفلوس. لين 58 ألف هو الخطة نفسها، فما تحتاج تختار قبلها. الادخار والوقت يسوون أكثر من أي عقد." }));
}

// His own plan (Dec 27, his words): buy the lowest area in April 2027 at 370 or 350 with the whole
// account, sell in December 2027 on rate-cut news, Optimus priced at 20%, 15 US states fully covered.
// Shown first, as his plan; beside it facts only (lab3/results/Q-april-december.md), no pick of ours.
const foldOpen = {};   // keeps each section open or closed across repaints
const fold = (title, open, ...kids) => { const d = el("details", { className: "fold", open: foldOpen[title] ?? open }, el("summary", { textContent: title }), ...kids); d.addEventListener("toggle", () => { foldOpen[title] = d.open; }); return d; };
function hisPlanPanel(a) {
  const price = a && a.price;
  const dist = (lv) => (price ? `${pct(lv / price - 1, 1)} من السعر` : "—");
  const t = el("table", { className: "tbl" }, el("tr", {}, ...["سعر السهم في ديسمبر", "لو شريت على 350 (كول 330)", "لو شريت على 370 (كول 350)"].map((x) => el("th", { textContent: x }))));
  for (const r of [["500", "حوالي 90 ألف", "حوالي 82 ألف"], ["400", "حوالي 57 ألف", "حوالي 50 ألف"], ["350", "حوالي 42 ألف", "حوالي 41 ألف"], ["300", "حوالي 29 ألف", "حوالي 24 ألف"]])
    t.append(el("tr", {}, ...r.map((v) => el("td", { textContent: iso(v) }))));
  const h = el("table", { className: "tbl" }, el("tr", {}, ...["نفس الصفقة بالماضي (كول سنتين، شراء بنزلة مارس-أبريل، بيع ديسمبر)", "النتيجة"].map((x) => el("th", { textContent: x }))));
  for (const r of [["2019-2026، أمر 12% تحت إغلاق فبراير", "ربحت 6 من 8، الوسط +81%"], ["الخسارتين", "2022 ‏-68%، و2026 ‏-23%"], ["أكبر ربح", "2020 ‏+962%"], ["شراء بأي يوم بأبريل، 2019-2026", "6 من 8، الوسط +58%"], ["شراء بأي يوم بأبريل، 2011-2026", "9 من 16، الوسط +20% (2022 ‏-85%، 2016 ‏-66%)"], ["قبل 2019", "أمر 12% تنفذ بس في 2014 و2018"]])
    h.append(el("tr", {}, el("td", { textContent: iso(r[0]), style: "text-align:right;white-space:normal" }), el("td", { textContent: iso(r[1]) })));
  return el("div", {},
    el("div", { className: "verdict", textContent: "تشتري أقل منطقة في أبريل 2027 بكل المحفظة على 370 أو 350، وتبيع في ديسمبر 2027 لما تجي أخبار نزول الفايدة، وأوبتموس يتسعّر 20%، وأمريكا تقفل 15 ولاية مغطية بالكامل." }),
    changedPanel(a),
    fold("طريق خطتك: كل سبب وين هو، والمطلوب، والسرعة الفعلية", false, roadBlock()),
    fold("وش مسعّر السوق لديسمبر 2027", false, oddsPanel()),
    fold("قيمة الحساب في ديسمبر (50 ألف = 4 عقود)", false, el("div", { className: "scroll" }, t),
    el("div", { className: "muted", textContent: "4 عقود هي اللي تشتريها 50 ألف، مو توصية. تقدير بلاك شولز على IV ‏46% بعد 8 شهور." })),
    fold("نفس الصفقة بالماضي", false, el("div", { className: "scroll" }, h),
    el("div", { className: "muted", textContent: "أسعار العقود قبل سبتمبر 2024 محسوبة بنموذج، مو أسعار سوق. البيع أول جلسة من 10 ديسمبر." })));
}

// ------------------------------------------------ البيانات المرتبطة (Dec 27) --
// Every parameter in params.json, live through the bridge: value, moves, its own year, its link with
// Tesla and with the S&P now (63 sessions) against the usual (two years), how that link moved over
// the year, its swings now against its year, and a table of how the main ones connect to each other.
// Facts only: no pick. Verdicts from the statistics lab come from stocks/drivers.json when it exists.
let openLink = null, params = null, paramsAt = 0, labDrivers = null, linksBad = [];
const LK = {};                       // id -> { d: [NY days], c: [closes], at }
async function loadParams(force) {
  if (params && !force && Date.now() - paramsAt < 30 * MIN) return params;
  try { const r = await fetch("params.json?t=" + Date.now(), { cache: "no-store" }); if (r.ok) { params = await r.json(); paramsAt = Date.now(); } } catch (e) { /* keep */ }
  await loadLab4(force); addLabParams(); loadLab5(force);
  return params;
}
async function fetchLinks() {
  const P = await loadParams(true); if (!P) throw new Error("ملف المعاملات ما وصل");
  const bad = [];
  for (const p of P.params) {
    try {
      const c = await S.chart(get, p.sym, "2y", "1d"), d = [], cl = [];
      c.t.forEach((t, i) => { if (Number.isFinite(c.c[i])) { const day = nyDay(t * 1000); if (d.length && d[d.length - 1] === day) cl[cl.length - 1] = c.c[i]; else { d.push(day); cl.push(c.c[i]); } } });
      if (Number.isFinite(c.meta && c.meta.regularMarketPrice) && cl.length) cl[cl.length - 1] = c.meta.regularMarketPrice;
      LK[p.id] = { d, c: cl, at: Date.now() };
    } catch (e) { bad.push(p.name); }
    await sleep(120);
  }
  linksBad = bad;
}
// closes of a series on Tesla's trading days (last close on or before each day)
function onDays(s, days) {
  const out = new Array(days.length).fill(null); let j = 0, last = null;
  for (let i = 0; i < days.length; i++) { while (j < s.d.length && s.d[j] <= days[i]) { last = s.c[j]; j++; } out[i] = last; }
  return out;
}
const rets = (c, kind) => c.map((v, i) => (i && v != null && c[i - 1] != null && (kind === "level" || (v > 0 && c[i - 1] > 0)) ? (kind === "level" ? v - c[i - 1] : Math.log(v / c[i - 1])) : null));
function corrOf(x, y, from, to) {
  let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (let i = Math.max(from, 0); i < to; i++) { const a = x[i], b = y[i]; if (a == null || b == null) continue; n++; sx += a; sy += b; sxx += a * a; syy += b * b; sxy += a * b; }
  if (n < 15) return null;
  const cv = sxy - sx * sy / n, vx = sxx - sx * sx / n, vy = syy - sy * sy / n;
  return vx > 0 && vy > 0 ? { r: cv / Math.sqrt(vx * vy), beta: cv / vy, n } : null;
}
const sd = (x) => { const v = x.filter((a) => a != null); if (v.length < 5) return null; const m = v.reduce((s, a) => s + a, 0) / v.length; return Math.sqrt(v.reduce((s, a) => s + (a - m) ** 2, 0) / (v.length - 1)); };
const median = (x) => { const v = x.filter(Number.isFinite).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; };
function linkStats() {
  const t = box(sym).daily; if (!t || !params) return null;
  const days = [], tc = [];
  t.t.forEach((x, i) => { if (Number.isFinite(t.c[i])) { const day = nyDay(x * 1000); if (days.length && days[days.length - 1] === day) tc[tc.length - 1] = t.c[i]; else { days.push(day); tc.push(t.c[i]); } } });
  const n = days.length; if (n < 120) return null;
  const tr = rets(tc, "price"), spy = LK.spy ? rets(onDays(LK.spy, days), "price") : null;
  const rows = {};
  for (const p of params.params) {
    const s = LK[p.id]; if (!s || s.c.length < 30) continue;
    const c = onDays(s, days), r = rets(c, p.kind), last = s.c[s.c.length - 1], k = p.kind === "level";
    const ch = (back) => { const i = n - 1 - back; return i >= 0 && c[i] != null ? (k ? last - c[i] : last / c[i] - 1) : null; };
    const prevOwn = s.c.length > 1 ? s.c[s.c.length - 2] : null;
    const cT = corrOf(tr, r, n - 63, n), cTa = corrOf(tr, r, 1, n), cS = spy ? corrOf(spy, r, n - 63, n) : null, cSa = spy ? corrOf(spy, r, 1, n) : null;
    const roll = []; for (let e = Math.max(70, n - 252); e <= n; e += 5) { const x = corrOf(tr, r, e - 63, e); roll.push(x ? x.r : null); }
    const vol = (a, b) => { const v = sd(r.slice(a, b)); return v == null ? null : v * Math.sqrt(252); };
    const v20 = vol(n - 20, n), vols = []; for (let e = n - 252; e <= n; e += 5) if (e > 21) vols.push(vol(e - 20, e));
    rows[p.id] = { p, c, last, d1: prevOwn != null ? (k ? last - prevOwn : last / prevOwn - 1) : null, m1: ch(21), y1: ch(252), cT, cTa, cS, cSa, roll, v20, vMed: median(vols), spark: c.slice(-252), r };
  }
  return { days, tc, tr, rows, at: Math.max(0, ...Object.values(LK).map((x) => x.at)) };
}
function sparkSvg(v, w = 110, h = 26, zero = false) {
  const x = v.map((a, i) => [i, a]).filter((a) => a[1] != null); if (x.length < 3) return "";
  let lo = Math.min(...x.map((a) => a[1])), hi = Math.max(...x.map((a) => a[1]));
  if (zero) { lo = Math.min(lo, -0.1); hi = Math.max(hi, 0.1); } if (hi === lo) hi = lo + 1;
  const X = (i) => (i / (v.length - 1)) * w, Y = (a) => h - 2 - ((a - lo) / (hi - lo)) * (h - 4);
  const d = x.map((a, j) => (j ? "L" : "M") + X(a[0]).toFixed(1) + " " + Y(a[1]).toFixed(1)).join("");
  const z = zero ? `<line x1="0" x2="${w}" y1="${Y(0).toFixed(1)}" y2="${Y(0).toFixed(1)}" class="sz"/>` : "";
  return `<svg class="spk" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${z}<path d="${d}"/></svg>`;
}
const rTxt = (x) => (x ? n2(x.r, 2) : "—");
function linkWord(now, usual) {
  if (!now || !usual) return "";
  const d = now.r - usual.r;
  return Math.abs(d) < 0.15 ? "مثل المعتاد" : d > 0 ? "أقوى من المعتاد" : "أضعف من المعتاد";
}
function verdictOf(id) {
  const x = labDrivers && (Array.isArray(labDrivers.params) ? labDrivers.params.find((q) => q.id === id) : labDrivers[id]);
  return x || null;
}
function paintLinks(a) {
  const root = $("linksBox"); if (!root) return;
  root.replaceChildren();
  if (!params) { root.append(el("div", { className: "muted", textContent: "أجيب ملف المعاملات…" })); return; }
  const L = linkStats();
  $("linksAt").textContent = L && L.at ? `آخر تحديث للبيانات: ${tRiyadh(L.at)} · ${Object.keys(LK).length} من ${params.params.length} معامل وصل${linksBad.length ? ` · ما وصل: ${linksBad.join("، ")}` : ""}` : "أجيب البيانات من ياهو عبر الجسر… (حوالي دقيقة أول مرة)";
  // Tesla itself
  if (a && a.price) {
    const o = a.opt || {};
    root.append(el("div", { className: "panel" }, el("h2", { textContent: "تسلا نفسها" }), el("div", { className: "row3 grid" },
      card("السعر", n2(a.price), `اليوم ${pct(a.chg)}`, { tone: tone(a.chg) }),
      card("الحجم مقابل المتوسط", a.relVolPace != null ? n2(a.relVolPace) + "x" : n2(a.relVol) + "x", `متوسط 50 يوم ${big(a.avgVol50)}`),
      card("بيتا مقابل S&P", n2(a.beta1y), `سنة · 6 شهور ${n2(a.beta6m)}`),
      card("التذبذب التاريخي 30 يوم", pct(a.hv30, 1).replace("+", ""), `20 يوم ${pct(a.hv20, 1).replace("+", "")}`),
      card("IV الأوبشنز", o.iv30 ? pct(o.iv30, 1).replace("+", "") : "—", `30 يوم · عقود السنتين ${o.leapsIV ? pct(o.leapsIV, 1).replace("+", "") : "—"}`),
      card("بوت/كول (حجم)", n2(o.pcVol), `مراكز مفتوحة ${n2(o.pcOI)}`),
      card("RSI 14", n2(a.rsi, 1), ""),
      card("الفائدة القصيرة", (a.fv && a.fv.shortFloat) || "—", "فينفيز"))));
  }
  root.append(...lab4Blocks(a, L));
  if (!L) { root.append(el("div", { className: "muted", textContent: "أنتظر بيانات تسلا اليومية…" })); return; }
  // how they connect: correlation table of the main ones (63 sessions)
  const M = params.params.filter((p) => p.matrix && L.rows[p.id]);
  if (M.length > 2) {
    const ser = [["تسلا", L.tr], ...M.map((p) => [p.name.replace(/ \(.*\)$/, ""), L.rows[p.id].r])], n = L.days.length;
    const t = el("table", { className: "tbl heat" }, el("tr", {}, el("th"), ...ser.map(([nm]) => el("th", { textContent: nm }))));
    for (const [nm, x] of ser) t.append(el("tr", {}, el("th", { textContent: nm }), ...ser.map(([, y]) => { const c = corrOf(x, y, n - 63, n), v = c ? c.r : null;
      return el("td", { textContent: v == null ? "—" : n2(v, 2), style: v == null ? "" : `background:${v >= 0 ? `rgba(20,160,90,${Math.min(Math.abs(v), 1) * 0.55})` : `rgba(210,60,60,${Math.min(Math.abs(v), 1) * 0.55})`}` }); })));
    root.append(el("div", { className: "panel" }, el("h2", { textContent: "كيف يرتبطون ببعض (آخر 63 جلسة)" }),
      el("div", { className: "muted", textContent: "الرقم من -1 لـ+1: قرب +1 يتحركون مع بعض، قرب -1 عكس بعض، قرب 0 ما فيه علاقة. الأخضر مع، والأحمر عكس. يومي، على أيام تداول تسلا." }),
      el("div", { className: "scroll" }, t)));
  }
  // every parameter, by group
  const head = ["المعامل", "اختبار فرض العدم", "القيمة", "اليوم", "شهر", "سنة", "مع تسلا: الحين / المعتاد", "مع S&P: الحين / المعتاد", "بيتا تسلا له", "تذبذبه: الحين / وسيط السنة", "سنته"];
  for (const g of params.groups) {
    const ps = params.params.filter((p) => p.group === g.id); if (!ps.length) continue;
    const t = el("table", { className: "tbl links" }, el("tr", {}, ...head.map((h) => el("th", { textContent: h }))));
    for (const p of ps) {
      const x = L.rows[p.id];
      if (!x) { t.append(el("tr", {}, el("td", { textContent: p.name, style: "text-align:right" }), el("td", { colSpan: head.length - 1, className: "muted", textContent: LK[p.id] ? "بيانات قليلة" : "ما وصل بعد" }))); continue; }
      const k = p.kind === "level", fmtC = (v) => (v == null ? "—" : k ? (v > 0 ? "+" : "") + n2(v, 2) : pct(v, 1));
      const lc = labCell(p), lab = labOf(p), short = lab && lab.tsla ? lab.tsla.verdict_ar + (lab.tsla.now && lab.tsla.now.unusual ? " · غير معتاد الحين" : "") : "ما انختبر بعد";
      const sp = el("td"); sp.innerHTML = sparkSvg(x.spark);
      const tr = el("tr", { className: "click", title: "اضغط للرسم" },
        el("td", { textContent: "▸ " + p.name, style: "text-align:right;white-space:normal" }),
        el("td", { textContent: short, title: lc.t, className: lc.c }),
        el("td", { textContent: n2(x.last, x.last >= 1000 ? 0 : 2) }),
        el("td", { textContent: fmtC(x.d1), className: tone(x.d1) }), el("td", { textContent: fmtC(x.m1), className: tone(x.m1) }), el("td", { textContent: fmtC(x.y1), className: tone(x.y1) }),
        el("td", { textContent: `${rTxt(x.cT)} / ${rTxt(x.cTa)}`, title: linkWord(x.cT, x.cTa) }),
        el("td", { textContent: `${rTxt(x.cS)} / ${rTxt(x.cSa)}`, title: linkWord(x.cS, x.cSa) }),
        el("td", { textContent: x.cT && !k ? n2(x.cT.beta, 2) : "—" }),
        el("td", { textContent: x.v20 == null ? "—" : k ? `${n2(x.v20, 2)} / ${n2(x.vMed, 2)}` : `${pct(x.v20, 0).replace("+", "")} / ${pct(x.vMed, 0).replace("+", "")}`, className: x.v20 && x.vMed && x.v20 > x.vMed * 1.3 ? "down" : "" }),
        sp);
      const open = openLink === p.id;
      const dr = el("tr", { style: open ? "" : "display:none" }, el("td", { colSpan: head.length, style: "white-space:normal;text-align:right" }));
      if (open) dr.firstChild.append(linkDetail(p, x, L));
      tr.onclick = () => { const on = dr.style.display === "none"; openLink = on ? p.id : null; dr.style.display = on ? "" : "none"; if (on && !dr.firstChild.firstChild) dr.firstChild.append(linkDetail(p, x, L)); tr.firstChild.textContent = (on ? "▾ " : "▸ ") + p.name; };
      if (open) tr.firstChild.textContent = "▾ " + p.name;
      t.append(tr, dr);
    }
    root.append(el("div", { className: "panel" }, el("h2", { textContent: g.name }), el("div", { className: "scroll" }, t)));
  }
  root.append(el("div", { className: "muted", textContent: "الحين = آخر 63 جلسة، المعتاد = سنتين، على تغيرات يومية (الفايدة بالنقاط). الارتباط يقيس الحركة مع بعض بنفس اليوم، مو مين يسبق مين، ومو سبب. «بيتا تسلا له» = كم تتحرك تسلا لكل 1% منه بآخر 63 جلسة. اضغط على أي معامل يطلع رسم سعره مقابل تسلا وارتباطه بالسنين وبالأيام الهادية والمتوترة. لإضافة معامل: سطر جديد في params.json." }));
}

// ---------------------------------------- lab 4 statistics on the links page (Dec 27) --
// Files copied from tesla/lab4/board into stocks/lab4 (see that folder's SCHEMA.md). Facts only.
let L4 = null;   // { drivers, model, history }
async function loadLab4(force) {
  if (L4 && !force) return L4;
  try {
    const f = (n) => fetch(`lab4/${n}.json?t=` + Date.now(), { cache: "no-store" }).then((r) => (r.ok ? r.json() : null));
    const [d, m, h] = await Promise.all([f("drivers"), f("model"), f("history")]);
    if (d && m) L4 = { drivers: d, model: m, history: h };
  } catch (e) { /* keep */ }
  return L4;
}
const L4_REDO = new Set(["DXY", "EUR", "JPY", "CNY", "WTI", "BRENT", "GASO", "NATGAS", "GOLD", "COPPER", "ALUM", "FF_FUT"]);
function labOf(p) {
  if (!L4) return null;
  const ds = L4.drivers.drivers;
  return p.labId ? ds.find((x) => x.id === p.labId) : ds.find((x) => x.ticker === p.sym);
}
const VERD_TONE = { held: "up", new: "up", weak: "", faded: "", "not shown": "down", "no useful effect": "down", contaminated: "down" };
function labCell(p) {
  const x = labOf(p); if (!x || !x.tsla) return { t: "ما انختبر بعد", c: "muted" };
  const s = x.tsla, bits = [s.verdict_ar, `p بعد التصحيح ${s.p.check_adj < 0.001 ? "أقل من 0.001" : n2(s.p.check_adj, 3)}`, `${s.n.days} يوم`];
  if (s.now && s.now.unusual) bits.push("العلاقة الحين غير معتادة");
  if (x.has_tesla) bits.push("فيه تسلا");
  return { t: bits.join(" · "), c: VERD_TONE[s.verdict] || "" };
}
// lab drivers we don't fetch yet come in as live parameters (plain Yahoo tickers only)
function addLabParams() {
  if (!L4 || !params || params._lab) return;
  const have = new Set(params.params.map((p) => p.sym)), gs = new Set(params.groups.map((g) => g.id));
  for (const x of L4.drivers.drivers) {
    if (!x.live || !x.ticker || /[/,]|^-$|\s/.test(x.ticker) || have.has(x.ticker)) continue;
    const gid = "lab:" + x.group; if (!gs.has(gid)) { params.groups.push({ id: gid, name: x.group + " (من المختبر)" }); gs.add(gid); }
    params.params.push({ id: "lab_" + x.id, sym: x.ticker, name: x.ar, group: gid, kind: x.kind === "نسبة" ? "price" : "level", labId: x.id });
    have.add(x.ticker);
  }
  params._lab = true;
}
function attribution(L) {
  const A = L4 && L4.model.attribution; if (!A) return null; if (!L) return { stored: A.last_days, A };
  const bySym = {}; for (const p of params.params) if (L.rows[p.id]) bySym[p.sym] = L.rows[p.id].r;
  const need = ["QQQ", "SPY", "IWM", "RSP", "SMH", "NIO", "XPEV", "LI", "LCID", "PLTR", "COIN"];
  if (need.some((s) => !bySym[s])) return { stored: A.last_days, A };
  const out = [], n = L.days.length;
  for (let i = Math.max(1, n - 10); i < n; i++) {
    const t = L.tr[i], g = (s) => bySym[s][i]; if (t == null || need.some((s) => g(s) == null)) continue;
    const ndx = (g("QQQ") - 0.0389 * t) / (1 - 0.0389), mc = (g("SPY") - 0.016 * t) / (1 - 0.016);
    const x = { NDX_exT: ndx, SMH: g("SMH"), IWM: g("IWM"), RSP_rel: g("RSP") - mc, CNEV: (g("NIO") + g("XPEV") + g("LI")) / 3, LCID: g("LCID"), PLTR: g("PLTR"), COIN: g("COIN") };
    const parts = {}; let fit = A.const;
    for (const [k, b] of Object.entries(A.coef)) { const v = b * x[k], gr = A.groups_ar[k]; parts[gr] = (parts[gr] || 0) + v * 100; fit += v; }
    out.push({ date: L.days[i], tesla: (Math.exp(t) - 1) * 100, parts, own: (t - fit) * 100 });
  }
  return { live: out, A };
}
function trialBlock(a) {
  const T = L4 && L4.model.size.tesla_month_with_options; if (!T) return null;
  const iv = a && a.opt && a.opt.iv30, t = trialNow(iv), rec = trialRecord(), n = Math.min(rec.done.length, 60);
  const r50 = t ? (t.r50 * 100).toFixed(1) : T.range_pct["50"], r90 = t ? (t.r90 * 100).toFixed(1) : T.range_pct["90"];
  return el("div", { style: "margin-top:8px;padding:8px;border:1px dashed var(--line);border-radius:8px" },
    el("div", { style: "font-weight:700", textContent: `حجم شهر تسلا مع تذبذب العقود (تحت التجربة): بنص الشهور ضمن ±${r50}%، و9 من 10 ضمن ±${r90}%${t ? "" : " (أرقام المختبر، ما وصل IV حي)"}.` }),
    el("div", { textContent: `${T.line_ar} على بيانات ما شافها رفع التفسير من ${T.r2_oos.in_use}% إلى ${T.r2_oos.with_options}%، وكان بدونه نص الشهور ضمن ±10.4%.` }),
    el("div", { className: "muted", textContent: `حدّه: تاريخه من ${T.since} بس، والفرق في 2026 صغير. IV30 الحين ${iv ? pct(iv, 1).replace("+", "") : "—"}${t ? ` · نموذج السهم لحاله ${pct(t.ov, 1).replace("+", "")}` : ""}.` }),
    el("div", { textContent: `التجربة الحية: ${n} من ${T.trial_sessions} جلسة انحسبت (انسجل ${rec.logged} يوم، وكل يوم ينحسب بعد 21 جلسة). ما فيه حكم قبل ${T.trial_sessions}.${rec.done.length >= T.trial_sessions ? ` النتيجة: ${rec.done.filter((x) => x.inside).length} من ${rec.done.length} شهر طلع داخل نص المدى (المفروض حوالي النص).` : ""}` }),
    el("div", { className: "muted", textContent: "اليوم اللي ما تنفتح فيه اللوحة ما ينحسب، لأن تذبذب العقود اليومي ما نقدر نجيبه من ياهو بأثر رجعي بدون ما نشوف المستقبل." }));
}
function lab4Blocks(a, L) {
  const M = L4 && L4.model; if (!M) return [el("div", { className: "muted", textContent: "نتائج المختبر ما وصلت." })];
  const blocks = [];
  const top = (t) => el("div", { className: "verdict", textContent: t });
  blocks.push(el("div", { className: "panel" }, el("h2", { textContent: "وش طلع من اختبار فرض العدم" }),
    ...M.headlines_ar.map((h) => el("div", { textContent: "• " + h })),
    el("div", { className: "muted", textContent: `المختبر حسبها على بيانات لين ${M.asof}. البحث 2010-2018 والتأكيد 2019-2026، وكل قيمة p مصححة لكثرة التجارب. ارتباط بنفس اليوم، مو سبب ومو توقع.` })));
  // 1. today's split moved to the main tab (lab5 rule, one split only)
  blocks.push(el("div", { className: "panel" }, el("h2", { textContent: "وش فسّر حركة تسلا" }),
    el("div", { className: "muted", textContent: "تقسيم حركة اليوم (السوق + تسلا نفسها) وأسباب الأيام الكبيرة صار في «اللوحة» تحت خطتك، بقاعدة المختبر الخامس. رقم 32% كان للنموذج الأقدم على بيانات ما شافها، وما عاد يُستعمل للتقسيم." })));
  // 2. size of the coming moves + event clock
  const S5 = (tg, s) => M.size.models.find((m) => m.target === tg && m.sessions === s);
  const tw = S5("TSLA", 5), mw = S5("MKT", 5);
  if (tw && mw) {
    const t = el("table", { className: "tbl" }, el("tr", {}, ...["", "نص المرات ضمن", "8 من 10 ضمن", "9 من 10 ضمن", "صدق بالتأكيد (9 من 10)"].map((h) => el("th", { textContent: h }))));
    for (const m of M.size.models) t.append(el("tr", {}, el("td", { textContent: `${m.target === "TSLA" ? "تسلا" : "السوق"}، ${m.sessions === 5 ? "أسبوع" : "شهر"}`, style: "text-align:right" }), el("td", { textContent: "±" + m.range_pct["50"] + "%" }), el("td", { textContent: "±" + m.range_pct["80"] + "%" }), el("td", { textContent: "±" + m.range_pct["90"] + "%" }), el("td", { textContent: m.coverage_check["90"] + "%" })));
    const ec = el("table", { className: "tbl" }, el("tr", {}, ...["اليوم", "عدد الأيام", "الحركة الوسط", "من 2019", "فوق 5%"].map((h) => el("th", { textContent: h }))));
    for (const d of M.event_clock.days) ec.append(el("tr", {}, el("td", { textContent: d.ar, style: "text-align:right" }), el("td", { textContent: d.n }), el("td", { textContent: d.median_move + "%" }), el("td", { textContent: d.since2019 + "%" }), el("td", { textContent: d.over5 + "%" })));
    blocks.push(el("div", { className: "panel" }, el("h2", { textContent: "حجم الحركة المتوقع" }),
      top(`الأسبوع الجاي: بنص الأسابيع تكون حركة تسلا ضمن ±${tw.range_pct["50"]}% والسوق ضمن ±${mw.range_pct["50"]}%. الحجم بس، مو الاتجاه. الأحداث الجاية: ${M.event_clock.next.map((e) => `${e.date} ${e.ar} (${e.status})`).join("، ")}.`),
      fold("التفاصيل وساعة الأحداث", false, el("div", { className: "scroll" }, t),
        el("div", { className: "muted", textContent: `محسوب على ${M.asof}. أسبوع فيه التسليمات تذبذبه حوالي ${Math.round(M.size.tesla_week_with_deliveries_vol * 100)}% بالسنة، وأسبوع فيه النتائج ${Math.round(M.size.tesla_week_with_results_vol * 100)}%. حدود تسلا كانت أضيق من الواقع شوي بالتأكيد (9 من 10 طلعت 86%).` }),
        el("h3", { textContent: "ساعة الأحداث: حركة تسلا بيوم الحدث" }), el("div", { className: "scroll" }, ec)),
      trialBlock(a)));
  }
  // 3. fear table
  const vixNow = LK.vix ? LK.vix.c[LK.vix.c.length - 1] : null;
  const vt = el("table", { className: "tbl" }, el("tr", {}, ...["VIX", "عدد الأيام", "السوق طلع 5% خلال شهر", "نزل 5%", "متوسط الشهر"].map((h) => el("th", { textContent: h }))));
  let vRow = null;
  for (const r of M.odds.market_by_fear) { const [lo, hi] = r.vix.split("-").map(Number), on = vixNow != null && vixNow >= lo && vixNow < hi; if (on) vRow = r;
    vt.append(el("tr", { style: on ? "font-weight:700;background:var(--accbg)" : "" }, el("td", { textContent: r.vix === "30-99" ? "فوق 30" : r.vix }), el("td", { textContent: r.days }), el("td", { textContent: r.up5 + "%" }), el("td", { textContent: r.down5 + "%" }), el("td", { textContent: pct(r.mean21 / 100, 1) }))); }
  blocks.push(el("div", { className: "panel" }, el("h2", { textContent: "الخوف والسوق بعده" }),
    top(vRow ? `VIX الحين ${n2(vixNow, 1)}: بأيام مثله طلع السوق 5% خلال شهر في ${vRow.up5}% منها ونزل 5% في ${vRow.down5}%.` : "أنتظر قيمة VIX."),
    fold("الجدول", false, el("div", { className: "scroll" }, vt), el("div", { className: "muted", textContent: "الأيام متداخلة، فهي مو حالات مستقلة. سطر فوق 30 جا من حوالي 16 موجة خوف بس. من 2010." }))));
  // 4. his levels, as measurements
  const H = M.odds.his_levels;
  if (H) {
    const t = el("table", { className: "tbl" }, el("tr", {}, ...["المستوى", "المسافة", "لمسه قبل 30 أبريل", "قفل تحته في أبريل", "بأيام نازلة 12-28% عن القمة: لمسه / قفل بأبريل"].map((h) => el("th", { textContent: h }))));
    for (const lv of ["370", "350", "330", "300"]) { const r = H[lv], ln = H.like_now_12_28_under_high[lv]; t.append(el("tr", {}, el("td", { textContent: lv }), el("td", { textContent: a && a.price ? pct(+lv / a.price - 1, 1) : r.drop + "%" }), el("td", { textContent: `${r.touch_by_apr30.all}%` }), el("td", { textContent: `${r.close_at_or_under_in_april.all}%` }), el("td", { textContent: `${ln.by_apr30.pct}% / ${ln.april.pct}%` }))); }
    blocks.push(el("div", { className: "panel" }, el("h2", { textContent: "مستوياتك بالتاريخ (قياس، مو توقع)" }),
      top(`بكل أيام تسلا من 2010، من سعر مثل الحين: لمست 370 قبل 30 أبريل في ${H["370"].touch_by_apr30.all}% منها، و350 في ${H["350"].touch_by_apr30.all}%.`),
      fold("الجدول", false, el("div", { className: "scroll" }, t), el("div", { className: "muted", textContent: `من ${M.asof} (393.52، تحت قمة السنتين ${Math.abs(H.now_dd)}%). أدنى أبريل مقابل اليوم بالتاريخ (10، 25، 50، 75، 90%): ${H.april_low_vs_today_pct.all.join("، ")}%. ولا معامل حسّن هالنسب للنزلات.` }))));
  }
  // 5. every lab parameter: proven apart from chance
  const ds = L4.drivers.drivers.filter((x) => x.tsla), hist = L4.history;
  const mk = (list) => { const t = el("table", { className: "tbl links" }, el("tr", {}, ...["المعامل", "المجموعة", "النتيجة", "الارتباط (90%)", "الأثر على تسلا", "p بعد التصحيح", "الأيام", "الحين", "خلال السنين"].map((h) => el("th", { textContent: h }))));
    for (const x of list.sort((u, v) => Math.abs(v.tsla.corr.all) - Math.abs(u.tsla.corr.all))) { const s = x.tsla, sp = el("td");
      if (hist && hist.tsla[x.id]) sp.innerHTML = sparkSvg(hist.tsla[x.id].map((v) => (v == null ? null : v / 100)), 110, 26, true);
      t.append(el("tr", {}, el("td", { textContent: x.ar + (x.has_tesla ? " (فيه تسلا)" : "") + (L4_REDO.has(x.id) ? "" : ""), style: "text-align:right;white-space:normal" }), el("td", { textContent: x.group, className: "muted" }),
        el("td", { textContent: s.verdict_ar, className: VERD_TONE[s.verdict] || "" }), el("td", { textContent: `${n2(s.corr.all, 2)} (${n2(s.corr.lo, 2)} لـ${n2(s.corr.hi, 2)})` }),
        el("td", { textContent: s.move ? `${n2(s.move.per_unit_all, 2)}% ${x.unit}` : "—", style: "white-space:normal" }), el("td", { textContent: s.p.check_adj < 0.001 ? "<0.001" : n2(s.p.check_adj, 3) }), el("td", { textContent: s.n.days }),
        el("td", { textContent: s.now ? `${n2(s.now.corr126, 2)}${s.now.unusual ? " غير معتاد" : ""}` : "—", className: s.now && s.now.unusual ? "down" : "" }), sp)); }
    return el("div", { className: "scroll" }, t); };
  const proven = ds.filter((x) => ["held", "new"].includes(x.tsla.verdict)), rest = ds.filter((x) => !["held", "new"].includes(x.tsla.verdict));
  blocks.push(el("div", { className: "panel" }, el("h2", { textContent: "كل معامل: مثبت أو صدفة" }),
    top(`${proven.length} من ${ds.length} معامل ثبت ارتباطها مع تسلا بنفس اليوم (ثابت أو جديد من 2019)، والباقي ضعيف أو راح أو صدفة. ولا واحد يسبق اتجاه تسلا.`),
    el("div", { className: "muted", textContent: `فوق مكتوب ${L4.drivers.counts.TSLA.held} من ${ds.length - (L4.drivers.counts.TSLA.contaminated || 0)}: هذي الثابتة بس، بدون ${L4.drivers.counts.TSLA.contaminated || 0} صناديق فيها تسلا نفسها. هنا ${proven.length} = الثابتة و${L4.drivers.counts.TSLA.new || 0} جديدة من 2019، من كل الـ${ds.length}.` }),
    fold(`المثبت (${proven.length})`, false, mk(proven)), fold(`ضعيف أو راح أو صدفة (${rest.length})`, false, mk(rest)),
    el("div", { className: "muted", textContent: "ثابت = نجح بالبحث وبالتأكيد. جديد = ما كان قبل 2019 وصار بعدها. راح = كان وراح. «فيه تسلا» = الصندوق نفسه فيه تسلا فما يفسرها. الأثر = كم تتحرك تسلا بالمتوسط لكل خطوة منه بكل السنين. «خلال السنين» = ارتباط 126 جلسة آخر كل شهر من 2011." })));
  // 6. how many parameters help
  const K = M.k_curves, kr = el("table", { className: "tbl" }, el("tr", {}, ...["السؤال", "انختبر", "أفضل عدد", "النتيجة عنده", "لو حطينا الكل", "اللي دخل أول"].map((h) => el("th", { textContent: h }))));
  for (const k of Object.values(K).filter((x) => x && Array.isArray(x.score))) { let bi = 0; k.score.forEach((v, i) => { if (v > k.score[bi]) bi = i; }); kr.append(el("tr", {}, el("td", { textContent: k.ar, style: "text-align:right" }), el("td", { textContent: k.tested }), el("td", { textContent: k.k[bi] }), el("td", { textContent: n2(k.score[bi], 1) }), el("td", { textContent: n2(k.all, 1) }), el("td", { textContent: (k.top || []).slice(0, 4).join("، "), className: "muted" }))); }
  blocks.push(el("div", { className: "panel" }, el("h2", { textContent: "كم معامل ينفع" }),
    top("من 1 لـ5 معاملات تساعد، وبعد 5 إلى 8 الزيادة ترفع الخطأ. لاتجاه تسلا: معامل واحد بالكثير، وبعده كل زيادة تضر."),
    fold("الجدول", false, el("div", { className: "scroll" }, kr), el("div", { className: "muted", textContent: "النتيجة = كم نقطة تحسّن على بيانات ما شافها النموذج (أعلى أحسن، والسالب أسوأ من بدون معاملات). القياس بالترتيب على بيانات التدريب بس، وجنبه نفس المنحنى بمعاملات مخلوطة بالوقت للمقارنة." }))));
  // 7. the ledger
  const LG = M.ledger, li = (arr, f) => el("div", {}, ...arr.map((x) => el("div", { textContent: "• " + f(x) })));
  const nx = el("table", { className: "tbl" }, el("tr", {}, ...["", "المعامل", "المصدر", "التكلفة", "شرط دخوله"].map((h) => el("th", { textContent: h }))));
  for (const x of LG.next) nx.append(el("tr", {}, el("td", { textContent: x.n }), el("td", { textContent: x.ar, style: "text-align:right;white-space:normal" }), el("td", { textContent: x.source, style: "white-space:normal" }), el("td", { textContent: x.cost }), el("td", { textContent: x.proof, style: "white-space:normal" })));
  blocks.push(el("div", { className: "panel" }, el("h2", { textContent: "سجل المعاملات: المستعمل، تحت المراقبة، الجاي" }),
    top(`${LG.in_use.length} معامل مستعمل الحين، ${(LG.trial || []).length} تحت التجربة، ${LG.watch.length} تحت المراقبة، ${LG.out.length} طلعت، و${LG.next.length} باقية مرشحة للإضافة بشروط.`),
    fold("الإضافات الجاية وشروط الدخول والخروج", false, el("div", { className: "scroll" }, nx), el("h3", { textContent: "شروط الدخول" }), li(LG.rules_ar.enter, (x) => x), el("h3", { textContent: "شروط الخروج" }), li(LG.rules_ar.drop, (x) => x), el("div", { className: "muted", textContent: LG.rules_ar.cap })),
    fold("المستعمل وتحت المراقبة واللي طلع", false, el("h3", { textContent: "المستعمل" }), li(LG.in_use, (x) => `${x.ar}: ${x.use}`), ...(LG.trial && LG.trial.length ? [el("h3", { textContent: "تحت التجربة" }), li(LG.trial, (x) => `${x.ar}: ${x.use}. ${x.why}`)] : []), el("h3", { textContent: "تحت المراقبة" }), li(LG.watch, (x) => `${x.ar}: ${x.why}`), el("h3", { textContent: "طلع" }), li(LG.out, (x) => `${x.ar}: ${x.why}`))));
  return blocks;
}

// a plain line chart for the detail row: series [{ v, label, color }], first/last x labels
function lineChart(series, x0, x1, opts = {}) {
  const w = 640, h = 190, pl = 44, pr = 10, pt = 10, pb = 22;
  const all = series.flatMap((s) => s.v.filter((a) => a != null && Number.isFinite(a)));
  if (all.length < 3) return "";
  let lo = Math.min(...all), hi = Math.max(...all);
  if (opts.zero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
  if (hi === lo) hi = lo + 1;
  const n = Math.max(...series.map((s) => s.v.length));
  const X = (i) => pl + (i / Math.max(n - 1, 1)) * (w - pl - pr), Y = (a) => pt + (1 - (a - lo) / (hi - lo)) * (h - pt - pb);
  const fmt = opts.fmt || ((a) => n2(a, 2));
  let g = `<line x1="${pl}" x2="${w - pr}" y1="${Y(hi)}" y2="${Y(hi)}" class="gl"/><line x1="${pl}" x2="${w - pr}" y1="${Y(lo)}" y2="${Y(lo)}" class="gl"/>`;
  if (opts.zero) g += `<line x1="${pl}" x2="${w - pr}" y1="${Y(0)}" y2="${Y(0)}" class="sz"/>`;
  g += `<text x="${pl - 4}" y="${Y(hi) + 4}" text-anchor="end">${fmt(hi)}</text><text x="${pl - 4}" y="${Y(lo) + 4}" text-anchor="end">${fmt(lo)}</text>`;
  g += `<text x="${pl}" y="${h - 4}">${x0}</text><text x="${w - pr}" y="${h - 4}" text-anchor="end">${x1}</text>`;
  for (const s of series) {
    let d = "", pen = false;
    s.v.forEach((a, i) => { if (a == null || !Number.isFinite(a)) { pen = false; return; } d += (pen ? "L" : "M") + X(i).toFixed(1) + " " + Y(a).toFixed(1); pen = true; });
    g += `<path d="${d}" style="fill:none;stroke:${s.color};stroke-width:1.6"/>`;
  }
  const leg = series.map((s) => `<span style="display:inline-block;width:10px;height:3px;background:${s.color};margin:0 4px 2px"></span>${s.label}`).join(" &nbsp; ");
  return `<div class="muted" style="margin:4px 0">${leg}</div><svg class="lc" viewBox="0 0 ${w} ${h}" style="width:100%;max-width:${w}px;direction:ltr">${g}</svg>`;
}
function linkDetail(p, x, L) {
  const box = el("div", { className: "detail" });
  const base = (arr) => { const f = arr.find((a) => a != null && a > 0); return arr.map((a) => (a != null && f ? (a / f) * 100 : null)); };
  const k = p.kind === "level";
  const h1 = lineChart(k ? [{ v: x.c, label: p.name, color: "#e08a00" }] : [{ v: base(L.tc), label: "تسلا", color: "var(--acc)" }, { v: base(x.c), label: p.name, color: "#e08a00" }], L.days[0], L.days[L.days.length - 1], { fmt: (a) => n2(a, k ? 2 : 0) });
  box.append(el("h3", { textContent: k ? "مستواه آخر سنتين" : "سعره مقابل تسلا، آخر سنتين (100 = البداية)" }));
  const c1 = el("div"); c1.innerHTML = h1; box.append(c1);
  const lab = labOf(p), H = L4 && L4.history;
  if (lab && H && (H.tsla[lab.id] || H.mkt[lab.id])) {
    const tv = (H.tsla[lab.id] || []).map((v) => (v == null ? null : v / 100)), mv = (H.mkt[lab.id] || []).map((v) => (v == null ? null : v / 100));
    const ser = [{ v: tv, label: "مع تسلا", color: "var(--acc)" }]; if (mv.some((a) => a != null)) ser.push({ v: mv, label: "مع السوق", color: "#8a59d6" });
    box.append(el("h3", { textContent: "ارتباطه بالسنين (126 جلسة، آخر كل شهر)" }));
    const c2 = el("div"); c2.innerHTML = lineChart(ser, H.dates[0], H.dates[H.dates.length - 1], { zero: true }); box.append(c2);
  } else {
    box.append(el("h3", { textContent: "ارتباطه مع تسلا خلال السنة (63 جلسة)" }));
    const c2 = el("div"); c2.innerHTML = lineChart([{ v: x.roll, label: "مع تسلا", color: "var(--acc)" }], "قبل سنة", "الحين", { zero: true }); box.append(c2);
  }
  if (lab && lab.tsla) {
    const s = lab.tsla, rg = s.regime || {}, ch = s.change || {};
    box.append(el("div", { className: "row3 grid" },
      card("بأيام هادية / متوترة", `${n2(rg.calm, 2)} / ${n2(rg.tense, 2)}`, "ارتباطه مع تسلا · الهادي والمتوتر حسب VIX مقابل وسط سنته، معروف من اليوم اللي قبل"),
      card("تسلا قرب قمتها / نازلة 20%+", `${n2(rg.near_high, 2)} / ${n2(rg.fallen20, 2)}`, "ارتباطه مع تسلا"),
      card("الحين مقابل المعتاد", s.now ? n2(s.now.corr126, 2) : "—", s.now ? `المعتاد ${n2(s.now.usual_lo, 2)} لـ${n2(s.now.usual_hi, 2)}${s.now.unusual ? " · غير معتاد" : ""}` : ""),
      card("تغيرت قوة العلاقة؟", ch.changed ? "نعم" : "لا", ch.changed ? `حوالي ${ch.around}: من ${n2(ch.before, 2)}% لـ${n2(ch.after, 2)}% ${lab.unit}` : "")),
      el("div", { textContent: s.line || "", style: "margin-top:6px" }),
      el("div", { className: "muted", textContent: `${s.verdict_ar} · ارتباط بكل السنين ${n2(s.corr.all, 2)} (90%: ${n2(s.corr.lo, 2)} لـ${n2(s.corr.hi, 2)}) · p بعد التصحيح ${s.p.check_adj < 0.001 ? "أقل من 0.001" : n2(s.p.check_adj, 3)} · ${s.n.days} يوم. ما يسبق اتجاه تسلا.` }));
  } else box.append(el("div", { className: "muted", textContent: "هالمعامل ما انختبر بعد في مختبر الإحصاء." }));
  return box;
}

// Trial (lab 4, round 2): Tesla's month size from its own-volatility model and the options' IV30.
// The own model needs daily open/high/low/close; it is logged once a day in the summary row (ov, tv).
function ownVol21() {
  const M = L4 && L4.model && L4.model.size && L4.model.size.models.find((m) => m.target === "TSLA" && m.sessions === 21), d = box(sym).daily;
  if (!M || !d || !d.c || d.c.length < 70) return null;
  const gk = [];
  for (let i = 1; i < d.c.length; i++) { const o = d.o[i], h = d.h[i], l = d.l[i], c = d.c[i], p = d.c[i - 1];
    if (![o, h, l, c, p].every((x) => Number.isFinite(x) && x > 0)) continue;
    gk.push(Math.log(o / p) ** 2 + Math.log(h / c) * Math.log(h / o) + Math.log(l / c) * Math.log(l / o)); }
  const own = (n) => { const s = gk.slice(-n); if (s.length < n) return null; const m = s.reduce((a, b) => a + b, 0) / n; return m > 0 ? 0.5 * Math.log(252 * m) : null; };
  const x = [1, own(1), own(5), own(21), own(63)]; if (x.some((v) => v == null)) return null;
  return Math.exp(M.b.reduce((s, b, i) => s + b * x[i], 0));
}
function trialNow(iv30) {
  const T = L4 && L4.model.size.tesla_month_with_options, ov = ownVol21();
  if (!T || !ov || !Number.isFinite(iv30) || iv30 <= 0) return null;
  const v = Math.sqrt(ov * iv30), f = Math.sqrt(21 / 252);
  return { ov, v, r50: T.multipliers["50"] * v * f, r80: T.multipliers["80"] * v * f, r90: T.multipliers["90"] * v * f };
}
function trialRecord() {
  const rows = (days[sym] || []).filter((r) => Number.isFinite(r.tv)), h = box(sym).hist, T = L4 && L4.model.size.tesla_month_with_options;
  if (!h || !T) return { logged: rows.length, done: [] };
  const dd = histDays(h), done = [];
  for (const r of rows) { const i = dd.indexOf(r.d); if (i < 0 || i + 21 >= dd.length) continue;
    const move = Math.abs(h.c[i + 21] / h.c[i] - 1), r50 = T.multipliers["50"] * r.tv * Math.sqrt(21 / 252);
    done.push({ d: r.d, move, r50, inside: move <= r50 }); }
  return { logged: rows.length, done };
}

// ------------------------------------------------ Lab 5 (Dec 28): what moves Tesla itself --
// Today's move = the market's part + Tesla's own part, with the lab5 rule (lab5/own_days.json):
// log change of Tesla minus betas x [Nasdaq without Tesla, IWM, SMH, RSP minus the market without Tesla];
// betas from the previous 252 sessions, refit every day, ridge 1e-5 x n, Tesla returns clipped at the
// 1st/99th percentile of the window, intercept fitted but not subtracted. A big day: |own| >= 2 x the
// standard deviation of own over the 63 sessions up to yesterday. One split on the page (the old lab4
// one is gone). Causes come from lab5 (to Dec 24) and causes.json (a row a day, read by a session).
let L5 = null, L5at = 0, L5busy = false;
async function loadLab5(force) {
  if (L5busy || (L5 && !force && Date.now() - L5at < 30 * MIN)) return L5;
  L5busy = true;
  try {
    const f = (n) => fetch(`${n}.json?t=` + Date.now(), { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const [o, e, r, c] = await Promise.all([f("lab5/own_days"), f("lab5/events"), f("lab5/reasons"), f("causes")]);
    if (o || e || r) { L5 = { own: o, ev: e, rs: r, causes: c }; L5at = Date.now(); }
  } finally { L5busy = false; }
  return L5;
}
function causeOf(day) {
  const c = L5 && L5.causes && (L5.causes.rows || []).filter((x) => x.date === day).pop();
  if (c) return { why: c.why, kind_ar: kindAr(c.kind), source: c.src, confidence: c.conf };
  const o = L5 && L5.own && L5.own.days.find((x) => x.date === day);
  return o ? { why: o.why, kind_ar: o.kind_ar, source: o.source, confidence: o.confidence } : null;
}
function kindAr(k) { const all = (L5 && L5.own && L5.own.causes && L5.own.causes.all) || []; const x = all.find((y) => y.kind === k); return x ? x.ar : k || ""; }
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch (e) { return ""; } };
function solve(A, b) {   // small Gaussian elimination with partial pivoting
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]]; if (Math.abs(M[c][c]) < 1e-18) return null;
    for (let r = c + 1; r < n; r++) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) { let s = M[r][n]; for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k]; x[r] = s / M[r][r]; }
  return x;
}
let SPLIT = null, splitKey = "";
function ownSplit() {
  const t = box(sym).daily, ids = ["qqq", "spy", "iwm", "rsp", "smh"];
  if (!t || !t.t || ids.some((k) => !LK[k] || LK[k].c.length < 300)) {
    if (SNAP && SNAP.sp && SNAP.sym === sym && !bridgeOk()) { const rows = SNAP.sp.rows.map((r) => ({ date: r[0], stock: r[1], market: r[2], own: r[3], z: r[4] })); return { rows, last: rows[rows.length - 1], line: SNAP.sp.line, saved: true }; }
    return null;
  }
  const key = (t.at || 0) + "|" + t.c[t.c.length - 1] + "|" + ids.map((k) => LK[k].at).join(",");
  if (SPLIT && splitKey === key) return SPLIT;
  const days = [], tc = [];
  t.t.forEach((x, i) => { if (Number.isFinite(t.c[i])) { const day = nyDay(x * 1000); if (days.length && days[days.length - 1] === day) tc[tc.length - 1] = t.c[i]; else { days.push(day); tc.push(t.c[i]); } } });
  const n = days.length, g = {}, R = {}; if (n < 320) return null;
  for (const k of ids) { g[k] = onDays(LK[k], days); R[k] = rets(g[k], "price"); }
  const rT = rets(tc, "price"), X = [], Y = [];
  for (let i = 0; i < n; i++) {
    const y = rT[i];
    if (i < 1 || y == null || ids.some((k) => R[k][i] == null || g[k][i - 1] == null)) { X.push(null); Y.push(null); continue; }
    const lp = tc[i - 1], cl = (v, hi) => Math.min(Math.max(v, 0), hi);
    const wQ = cl((2.74 * lp) / (g.qqq[i - 1] * 41), 0.055), wS = cl((0.3 * lp) / (g.spy[i - 1] / 0.0996), 0.03);   // Tesla's weight in QQQ and the S&P (lab4 base.py)
    const q = (R.qqq[i] - wQ * y) / (1 - wQ), s = (R.spy[i] - wS * y) / (1 - wS);
    X.push([1, q, R.iwm[i], R.smh[i], R.rsp[i] - s]); Y.push(y);
  }
  const ok = []; for (let i = 0; i < n; i++) if (X[i]) ok.push(i);
  const own = new Array(n).fill(null), mk = new Array(n).fill(null);
  const from = Math.max(126, ok.length - 90);
  for (let j = from; j < ok.length; j++) {
    const w = ok.slice(Math.max(0, j - 252), j), i = ok[j], m = w.length;
    const ys = w.map((q) => Y[q]), lo = quant(ys, 0.01), hi = quant(ys, 0.99);
    const A = [0, 1, 2, 3, 4].map(() => new Array(5).fill(0)), b = new Array(5).fill(0);
    w.forEach((q, z) => { const x = X[q], yy = Math.min(Math.max(ys[z], lo), hi); for (let r = 0; r < 5; r++) { b[r] += x[r] * yy; for (let c = 0; c < 5; c++) A[r][c] += x[r] * x[c]; } });
    for (let r = 1; r < 5; r++) A[r][r] += 1e-5 * m;
    const beta = solve(A, b); if (!beta) continue;
    const f = X[i].slice(1).reduce((s, v, r) => s + v * beta[r + 1], 0);
    mk[i] = f; own[i] = Y[i] - f;
  }
  const rows = [];
  for (let j = from; j < ok.length; j++) {
    const i = ok[j]; if (own[i] == null) continue;
    const prev = []; for (let k = j - 63; k < j; k++) if (k >= 0 && own[ok[k]] != null) prev.push(own[ok[k]]);
    const s = prev.length >= 40 ? sd(prev) : null;
    rows.push({ date: days[i], stock: Y[i] * 100, market: mk[i] * 100, own: own[i] * 100, sd: s ? s * 100 : null, z: s ? own[i] / s : null });
  }
  const last = rows[rows.length - 1];
  SPLIT = { rows, last, line: last && last.sd ? 2 * last.sd : null }; splitKey = key;
  return SPLIT;
}
const sg = (v, d = 1) => (v == null ? "—" : (v > 0 ? "+" : v < 0 ? "‎-" : "") + Math.abs(v).toFixed(d) + "%");
function causeCell(day, big) {
  const c = causeOf(day);
  if (!c) return el("td", { textContent: big ? "ما انكتب سببه بعد" : "—", className: big ? "muted" : "", style: "text-align:right;white-space:normal" });
  const h = c.source ? hostOf(c.source) : "";
  return el("td", { style: "text-align:right;white-space:normal" }, `${c.kind_ar ? c.kind_ar + ": " : ""}${c.why || ""} `,
    h ? el("a", { href: c.source, target: "_blank", rel: "noopener", textContent: `(${h}${c.confidence ? " · " + c.confidence : ""})`, className: "muted" }) : "");
}
function splitPanel() {
  const O = L5 && L5.own, S_ = ownSplit();
  const kids = [];
  if (S_ && S_.last) {
    const x = S_.last, big = x.z != null && Math.abs(x.z) >= 2;
    kids.push(el("div", { className: "row3 grid" },
      card(`تسلا (${x.date})`, sg(x.stock), "حركة السهم كاملة"),
      card("جزء السوق", sg(x.market), "ناسداك بدون تسلا، الصغيرة، الرقائق، والسهم المتوسط"),
      card("تسلا نفسها", sg(x.own), `خط اليوم الكبير ±${S_.line ? S_.line.toFixed(1) : "—"}%${big ? " · فوق الخط: يوم كبير" : ""}`, { tone: big ? (x.own > 0 ? "up" : "down") : "" })));
    const t = el("table", { className: "tbl" }, el("tr", {}, ...["اليوم", "تسلا", "السوق", "تسلا نفسها", "السبب اللي ذكرته المصادر"].map((h) => el("th", { textContent: h }))));
    for (const r of S_.rows.slice(-10).reverse()) {
      const b = r.z != null && Math.abs(r.z) >= 2;
      t.append(el("tr", {}, el("td", { textContent: r.date + (b ? " ●" : "") }), el("td", { textContent: sg(r.stock), className: tone(r.stock) }), el("td", { textContent: sg(r.market) }),
        el("td", { textContent: sg(r.own), className: tone(r.own), style: b ? "font-weight:700" : "" }), causeCell(r.date, b)));
    }
    kids.push(el("div", { className: "scroll", style: "margin-top:6px" }, t),
      S_.saved ? el("div", { className: "muted bad", textContent: `آخر أرقام محفوظة لين ${S_.rows[S_.rows.length - 1].date}، مو حية.` }) : "",
      el("div", { className: "muted", textContent: `● يوم كبير: حركة تسلا نفسها فوق ضعف تذبذبها في آخر 63 جلسة. السبب ينكتب بعد الحركة من قراءة الأخبار، فهو وصف ومو إثبات إن الخبر هو السبب. ${S_.saved ? "محسوب" : "محسوب حي"} من أسعار ياهو بمعاملات آخر 252 جلسة، وأرقامه لوغاريتمية فتنجمع.` }));
  } else if (O && O.days && O.days.length) {
    kids.push(el("div", { className: "muted", textContent: `${bridgeOk() ? "أجيب أسعار السوق من ياهو للحساب الحي…" : "التقسيم الحي ينحسب على الكمبيوتر مع الجسر."} آخر يوم كبير عند المختبر ${O.now.last_big}، وخط اليوم الكبير ±${O.now.big_day_line}% (${O.asof}).` }));
  } else kids.push(el("div", { className: "muted", textContent: "أجيب البيانات…" }));
  if (O) {
    const C = O.causes, ct = el("table", { className: "tbl" }, el("tr", {}, ...["السبب", "أيام", "حصته من حركة الأيام الكبيرة", "من 2019"].map((h) => el("th", { textContent: h }))));
    for (const c of C.all) { const s19 = (C.since2019 || []).find((y) => y.kind === c.kind); ct.append(el("tr", {}, el("td", { textContent: c.ar, style: "text-align:right" }), el("td", { textContent: c.days }), el("td", { textContent: c.share + "%" }), el("td", { textContent: s19 ? `${s19.days} يوم · ${s19.share}%` : "—" }))); }
    const all = el("table", { className: "tbl" }, el("tr", {}, ...["اليوم", "تسلا", "السوق", "تسلا نفسها", "السبب اللي ذكرته المصادر"].map((h) => el("th", { textContent: h }))));
    for (const d of O.days) all.append(el("tr", {}, el("td", { textContent: d.date + (d.scheduled ? " ⏱" : "") }), el("td", { textContent: sg(d.stock), className: tone(d.stock) }), el("td", { textContent: sg(d.market) }), el("td", { textContent: sg(d.own), className: tone(d.own) }), causeCell(d.date, true)));
    const B = O.blind;
    kids.push(fold(`الأيام الكبيرة من 2011 وأسبابها (${O.concentration.big_days} يوم)`, false,
      ...O.lines_ar.map((l) => el("div", { textContent: "• " + l })),
      el("div", { className: "scroll", style: "margin-top:6px" }, ct),
      el("div", { className: "muted", textContent: `${O.concentration.pct_of_days}% من الأيام تحمل ${O.concentration.pct_of_own_variance}% من حركة تسلا الخاصة. اختبار «هل كان يبان قبلها؟»: ${B.headlines.toLocaleString("en")} عنوان بدون السعر فسرت ${B.explains_pct}% بس من اتجاه اليوم، و${B.big_days_with_unremarkable_news_pct}% من الأيام الكبيرة أخبارها كانت تبان عادية. الخبر اللي يبان قوي صار يوم كبير ${B.loud_news_becomes_big_day_pct}% من المرات، وأي يوم ${B.any_day_big_pct}%. ⏱ موعد معروف قبلها بأسبوع أو أكثر.` }),
      fold("القائمة كاملة", false, el("div", { className: "scroll" }, all))));
  }
  return el("div", {}, ...kids);
}
// the four cases of results and deliveries (lab5 events.json), joined to the event card
function eventCases(ev) {
  const E = L5 && L5.ev; if (!E) return null;
  const A = E.agree, Dg = E.disagree, order = ["beat_up", "miss_down", "beat_down", "miss_up", "no_label"];
  const t = el("table", { className: "tbl" }, el("tr", {}, ...["الحالة (بحركة تسلا نفسها يوم رد الفعل)", "مرات", "تسلا نفسها كملت بنفس الاتجاه", "السهم أعلى بعد 21 جلسة", "متوسط السهم", "من 10 إلى 90%"].map((h) => el("th", { textContent: h }))));
  for (const k of order) { const c = E.cells.find((x) => x.cell === k); if (!c) continue; const s = c.stock_after;
    t.append(el("tr", {}, el("td", { textContent: c.ar, style: "text-align:right" }), el("td", { textContent: c.days }), el("td", { textContent: c.own_same_way_pct + "%" }), el("td", { textContent: s.up_pct + "%" }), el("td", { textContent: sg(s.mean) }), el("td", { textContent: `${sg(s.p10, 0)} إلى ${sg(s.p90, 0)}` }))); }
  t.append(el("tr", {}, el("td", { textContent: "أي يوم", style: "text-align:right" }), el("td", { textContent: "" }), el("td", { textContent: "" }), el("td", { textContent: E.any_day.up_pct + "%" }), el("td", { textContent: sg(E.any_day.mean) }), el("td", { textContent: "" })));
  // this time: the cell by the OWN part of the reaction session
  let now = null;
  if (ev && ev.beat != null) { const S_ = ownSplit(), r = S_ && S_.rows.find((x) => x.date === ev.react); if (r) { const c = E.cells.find((x) => x.cell === (ev.beat ? "beat" : "miss") + "_" + (r.own > 0 ? "up" : "down")); if (c) now = `هالمرة: ${c.ar} (تسلا نفسها ${sg(r.own)} يوم ${ev.react}). تاريخها: ${c.own_same_way_pct}% كملت بنفس الاتجاه من ${c.days} مرة.`; } }
  const H = el("table", { className: "tbl" }, el("tr", {}, ...["اليوم", "الحدث", "الرقم", "تسلا نفسها يومها", "بعدها: نفسها / السهم"].map((h) => el("th", { textContent: h }))));
  for (const h of E.history.slice(0, 16)) H.append(el("tr", {}, el("td", { textContent: h.date }), el("td", { textContent: h.kind === "results" ? "أرباح" : "تسليمات" }), el("td", { textContent: h.label === "beat" ? "أعلى" : h.label === "miss" ? "أقل" : "—" }), el("td", { textContent: sg(h.own), className: tone(h.own) }), el("td", { textContent: `${sg(h.own_after)} / ${sg(h.stock_after)}` })));
  return el("div", { style: "margin-top:8px" },
    el("h3", { textContent: "الأرباح والتسليمات: الحالات الأربع" }),
    el("div", { className: "verdict", textContent: `${A.ar}: تسلا نفسها كملت بنفس الاتجاه ${A.same_way_pct}% من ${A.days} مرة خلال 21 جلسة (مؤشر تاريخي، غير مثبت). ${Dg.ar}: ${Dg.same_way_pct}% من ${Dg.days} مرة.` }),
    fourSplitLine(A, Dg),
    now ? el("div", { style: "font-weight:700;margin-top:4px", textContent: now }) : el("div", { className: "muted", textContent: "الحالة هالمرة تنعرف بعد الرقم ويوم رد الفعل." }),
    el("div", { className: "muted", textContent: "المواعيد الجاية: " + E.next.map((x) => `${nbd(x.date)} ${x.ar} (${x.status})`).join(" · ") }),
    fold("التفاصيل وحدوده", false, el("div", { className: "scroll" }, t),
      el("div", { className: "muted", textContent: `ثبت في الثلاث فترات (${A.by_period["2011-18"]}% و${A.by_period["2019-22"]}% و${A.by_period["2023-26"]}%)، ومراجع مستقل طلع ${E.review.own_code.replace(" against ", " مقابل ").replace(", gap p", "، p")}. حدوده: انكتب بعد ما شفنا البيانات (مع تصحيح كل الاختبارات p حوالي 0.14)، ولو شلنا ميل تسلا الصاعد نفسه p ‏${E.review.minus_intercept_p}، وبدون 2013 و2020 p ‏${E.review.without_2013_2020_p}. ${E.live.note_ar}.` }),
      fourSplitTable(A, Dg),
      fold("آخر 16 حدث", false, el("div", { className: "scroll" }, H))));
}
// his reasons, as dated readings (lab5 reasons.json): target kept apart from what happened, no verdict
const SER_AR = { dot_end_2027: "توقع أعضاء الفيد لنهاية 2027 (%)", fed_mid: "وسط فايدة الفيد (%)", line_status: "مرحلة خط أوبتيموس", states_no_monitor: "ولايات فيها سيارات بدون مراقب", metros_no_monitor: "مدن بدون مراقب", active: "FSD النشط (مليون)", cars: "تسليمات السيارات", storage: "التخزين (GWh)" };
const VAL_AR = { "in R&D, not used in factories in a material way": "بحث وتطوير، ما ينستخدم بالمصانع بشكل يذكر", construction: "بناء", "early ramp": "بداية الإنتاج", "installation and commissioning complete": "التركيب والتشغيل خلص" };
const ST_AR = { confirmed: "مؤكد", claimed: "تسلا تقول" };
function reasonCardBody(c) {
  const done = c.now.filter((x) => x.status !== "هدف"), goal = c.now.filter((x) => x.status === "هدف");
  const hist = Object.entries(c.series || {}).map(([k, rows]) => {
    const t = el("table", { className: "tbl" }, el("tr", {}, ...["التاريخ", SER_AR[k] || k, "الحالة"].map((h) => el("th", { textContent: h }))));
    for (const r of rows.slice().reverse()) t.append(el("tr", {}, el("td", { textContent: nbd(r[0]) }), el("td", { textContent: VAL_AR[r[1]] || (k === "cars" ? (+r[1]).toLocaleString("en") : r[1]), style: "white-space:normal" }), el("td", { textContent: ST_AR[r[2]] || r[2] })));
    return el("div", { className: "scroll" }, t);
  });
  return el("div", {},
    ...done.map((x) => el("div", { textContent: `${x.ar}: ${iso(x.value)}`, title: x.status }, el("span", { className: "muted", textContent: ` (${nbd(x.date)} · ${x.status})` }))),
    ...goal.map((x) => el("div", { className: "muted", textContent: `الهدف، مو اللي صار: ${x.ar} ${x.value} (${nbd(x.date)})` })),
    c.note ? el("div", { className: "muted", textContent: c.note }) : "",
    c.next && c.next.length ? el("div", { className: "muted", textContent: "الجاي: " + c.next.map((x) => `${x.date ? nbd(x.date) : "بدون تاريخ"} ${x.ar} (${x.status})`).join(" · ") }) : "",
    hist.length ? fold("التاريخ", false, ...hist) : "");
}
// Dec 2027 odds from Tesla calls (lab6 odds.json method): IV as a cubic in log(K/S) weighted by open interest,
// calls priced on the forward with one rate, odds above K = -exp(rT) dC/dK.
const ncdf = (x) => { const s = x < 0 ? -1 : 1, z = Math.abs(x) / Math.SQRT2, t = 1 / (1 + 0.3275911 * z);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z); return 0.5 * (1 + s * y); };
function oddsFrom(chain, S0, r, t, levels) {
  const pts = chain.filter((c) => c[0] > 0 && c[2] > 0 && c[3] > 0); if (pts.length < 8) return null;
  const A = [0, 1, 2, 3].map(() => [0, 0, 0, 0]), b = [0, 0, 0, 0];
  for (const [K, , iv, oi] of pts) { const k = Math.log(K / S0), x = [1, k, k * k, k * k * k], y = iv / 100;
    for (let i = 0; i < 4; i++) { b[i] += oi * x[i] * y; for (let j = 0; j < 4; j++) A[i][j] += oi * x[i] * x[j]; } }
  const w = solve(A, b); if (!w) return null;
  const sm = (K) => { const k = Math.log(K / S0); return w[0] + w[1] * k + w[2] * k * k + w[3] * k * k * k; };
  const F = S0 * Math.exp(r * t), bs = (K, s) => { const d1 = (Math.log(F / K) + 0.5 * s * s * t) / (s * Math.sqrt(t)); return Math.exp(-r * t) * (F * ncdf(d1) - K * ncdf(d1 - s * Math.sqrt(t))); };
  const above = (K) => -Math.exp(r * t) * (bs(K + 0.5, sm(K + 0.5)) - bs(K - 0.5, sm(K - 0.5)));
  const out = {}; for (const L of levels) out[L] = Math.round(100 * above(L)); return out;
}

// ------------------------------------------------ Lab 6 (Dec 28): the road of his plan --
// road.json: each reason, now / needed pace / real pace / next date (merged with lab5 readings, one place per reason);
// odds.json: what Dec 17 2027 calls price, live from the board's chain or saved with its date; lows.json: how
// bottoms formed and counters from Mar 1 2027 (no bottom score); value.json: analysts' split and what 20% Optimus adds.
let L6 = null, L6busy = false;
async function loadLab6() {
  if (L6 || L6busy) return L6; L6busy = true;
  try { const f = (n) => fetch(`lab6/${n}.json?t=` + Date.now(), { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const [road, odds, lows, value, deliv] = await Promise.all([f("road"), f("odds"), f("lows"), f("value"), f("deliveries")]); if (road || odds) L6 = { road, odds, lows, value, deliv }; } finally { L6busy = false; }
  return L6;
}
const LV27 = [350, 370, 400, 440, 484, 500];
function odds27Live() {
  const o = D[sym] && D[sym].opt, a = analyze(); if (!o || !o.chains || !a || !a.price) return null;
  const d = o.dates.find((x) => dateOf(x) === "2027-12-17"); if (!d || !o.chains[d]) return null;
  const rows = legRows(o.chains[d], a.price, "C").filter((x) => x.ivc && x.oi > 0 && x.K >= a.price * 0.45 && x.K <= a.price * 2.2);
  const od = oddsFrom(rows.map((x) => [x.K, x.mid, x.ivc * 100, x.oi]), a.price, (L6 && L6.odds && L6.odds.rate) || 0.046, yearsTo(d), LV27);
  return od ? { od, at: optRefT || Date.now(), n: rows.length } : null;
}
function oddsPanel() {
  const O = L6 && L6.odds; if (!O) return el("div", { className: "muted", textContent: "أجيب ملف المختبر…" });
  const live = !snapNow() && bridgeOk() ? odds27Live() : null, sv = SNAP && SNAP.od && !live ? SNAP.od : null;
  const cur = live ? live.od : sv ? sv.od : O.implied_above;
  const src = live ? `حي من سلسلة ياهو (${live.n} سعر، ${tRiyadh(live.at)})` : sv ? `آخر أرقام محفوظة: إغلاق ${sv.d}` : `أرقام المختبر: إغلاق ${O.asof}`;
  const H = O.history_165, hi = (k) => H[k].above;
  const t = el("table", { className: "tbl" }, el("tr", {}, ...["السهم فوق", "عقود 17 ديسمبر 2027"].map((h) => el("th", { textContent: h }))));
  for (const L of LV27) t.append(el("tr", {}, el("td", { textContent: String(L) }), el("td", { textContent: cur[L] != null ? cur[L] + "%" : "—", style: "font-weight:700" })));
  const ht = el("table", { className: "tbl" }, el("tr", {}, ...["بعد 165 جلسة أعلى بـ", `من أول إغلاق أدنى جديد في هبوط (${H.first_new_low_day.n})`, `أي يوم من 2019 (${H.all_starts_2019.n})`, `أي يوم من 2021 (${H.all_starts_2021.n})`].map((h) => el("th", { textContent: h }))));
  H.gains.forEach((g, j) => ht.append(el("tr", {}, el("td", { textContent: `+${Math.round(g * 100)}%` }), el("td", { textContent: hi("first_new_low_day")[j] + "%" }), el("td", { textContent: hi("all_starts_2019")[j] + "%" }), el("td", { textContent: hi("all_starts_2021")[j] + "%" }))));
  return el("div", {}, el("div", { className: live ? "muted" : "muted bad", textContent: src + ". " + O.note_ar + "." }), el("div", { className: "scroll" }, t),
    el("h3", { textContent: "وللمقارنة من تاريخ تسلا (مو مخلوط مع العقود)" }), el("div", { className: "scroll" }, ht),
    el("div", { className: "muted", textContent: `نسبة فترات 165 جلسة (تقريباً من أبريل لين ديسمبر) اللي خلصت أعلى من بدايتها بالنسبة المكتوبة. الفترات متداخلة (حوالي 11 منفصلة من 2019). ${O.band_check.ar}.` }));
}
const ROAD_R5 = { states: "states", rates: "rates", optimus: "optimus", fsd: "fsd_subs" };
function roadBlock() {
  const R = L6 && L6.road, R5 = L5 && L5.rs; if (!R && !R5) return el("div", { className: "muted", textContent: "أجيب القراءات…" });
  const cards = [];
  for (const c of (R ? R.cards : [])) {
    const kids = [el("div", { style: "font-weight:700", textContent: c.ar }), el("div", { textContent: `الحين: ${c.now}`, title: c.date }, el("span", { className: "muted", textContent: ` (${nbd(c.date)})` }))];
    if (c.needed_per_month != null) kids.push(el("div", { textContent: `المطلوب لين 10 ديسمبر 2027: ${c.needed_per_month} بالشهر · الفعلي: ${c.real_per_month} بالشهر (${c.real_note})` }), el("div", { className: "muted", textContent: `${c.best_reference.ar}، يعني ${c.best_reference.per_month} بالشهر. خط «المطلوب» حساب مستقيم للمقارنة، مو توقع.` }));
    if (c.if_last_hike) { const last = c.if_last_hike.filter((x) => x.date <= nyDay(Date.now())).pop() || c.if_last_hike[0];
      kids.push(el("div", { textContent: `لو كانت رفعة ${nbd(last.date)} آخر رفعة: ${last.cycles_with_cut_by_nov17} دورات من ${last.of} جا فيها أول تخفيض قبل 17 نوفمبر.` }),
        el("div", { className: "muted", textContent: `من آخر رفعة لأول تخفيض: ${c.last_hike_to_cut_months.join("، ")} شهر (الوسط ${c.median_months}). ${c.dots_record.ar}. ${c.two_year.ar} ${c.two_year.value}% (${nbd(c.two_year.date)}).` }),
        fold("لو آخر رفعة في…", false, ...c.if_last_hike.map((x) => el("div", { textContent: `${nbd(x.date)}: ${x.cycles_with_cut_by_nov17} من ${x.of}` })))); }
    if (c.target) kids.push(el("div", { className: "muted", textContent: `هدف، مو اللي صار: ${c.target}` }), el("div", { className: "muted", textContent: c.reference }));
    if (c.path) kids.push(el("div", { className: "muted", textContent: `${c.path.ar}: ${c.path.low} إلى ${c.path.high} مليون` }));
    for (const f of c.facts || []) kids.push(el("div", { className: "muted", textContent: "• " + f }));
    if (c.next && c.next.length) kids.push(el("div", { className: "muted", textContent: "الجاي: " + c.next.map((x) => `${x.date ? nbd(x.date) : "بدون تاريخ"} ${x.ar}`).join(" · ") }));
    if (c.id === "optimus") kids.push(fold("كم يضيف أوبتيموس 20% للسعر", false, valueReadings()));
    const r5 = R5 && R5.cards.find((x) => x.id === ROAD_R5[c.id]); if (r5) kids.push(fold("القراءات بتواريخها", false, reasonCardBody(r5)));
    cards.push(el("div", { className: "card" }, ...kids));
  }
  if (R5) for (const c of R5.cards) if (!Object.values(ROAD_R5).includes(c.id)) cards.push(el("div", { className: "card" }, el("div", { style: "font-weight:700", textContent: c.ar }), reasonCardBody(c)));
  return el("div", {}, el("div", { className: "row3 grid" }, ...cards),
    el("div", { className: "muted", textContent: `${R ? R.rule_ar + ". " : ""}قراءات لين ${R ? R.asof : R5.asof}، بدون حكم على خطتك.` }));
}
function valueReadings() {
  const V = L6 && L6.value; if (!V) return el("div", { className: "muted", textContent: "—" });
  const t = el("table", { className: "tbl" }, el("tr", {}, ...["المسعّر له الحين", "يضيف للسعر"].map((h) => el("th", { textContent: h }))));
  for (const r of V.readings) t.append(el("tr", {}, el("td", { textContent: `${r.share}%: ${r.ar}`, style: "text-align:right;white-space:normal" }), el("td", { textContent: iso(sg(r.change)) })));
  return el("div", {}, el("div", { className: "muted bad", textContent: "بشرط إن باقي أجزاء الشركة ما يتحرك. حساب، مو توقع." }), el("div", { className: "scroll" }, t),
    el("div", { className: "muted", textContent: "ستيفل 32% من مصدرين صغار ممكن أصلهم واحد. والحصة ممكن توصل 20% بدون ما يطلع السهم، إذا نزلت قيمة الباقي." }));
}
const PART_AR = { auto: "السيارات", energy: "الطاقة", fsd: "FSD والخدمات", robotaxi: "الروبوتاكسي", optimus: "أوبتيموس", other: "الباقي" };
function valuePanel() {
  const V = L6 && L6.value; if (!V) return null;
  const keys = ["auto", "energy", "fsd", "robotaxi", "optimus", "other"];
  const t = el("table", { className: "tbl" }, el("tr", {}, ...["التاريخ", "البنك", "الهدف", ...keys.map((k) => PART_AR[k])].map((h) => el("th", { textContent: h }))));
  for (const b of V.banks) { const old = b.date < nyDay(Date.now() - 300 * DAY);
    t.append(el("tr", { style: old ? "opacity:.6" : "" }, el("td", { textContent: nbd(b.date) + (old ? " (قديم)" : "") }), el("td", { textContent: b.firm }), el("td", { textContent: b.target ?? "—" }),
      ...keys.map((k) => { const p = b.parts[k]; return el("td", { textContent: p && p.pct != null ? `${p.pct}%${p.status === "single" ? "" : p.status === "computed" ? " (محسوب)" : " ²"}` : "—", title: p ? p.status : "" }); }))); }
  const ms = el("table", { className: "tbl" }, el("tr", {}, ...["مورغان ستانلي", "قبل سنة", "الحين"].map((h) => el("th", { textContent: h }))));
  for (const [n, a, b] of V.ms_year.parts) ms.append(el("tr", {}, el("td", { textContent: n, style: "text-align:right" }), el("td", { textContent: "$" + a }), el("td", { textContent: "$" + b })));
  return el("div", { className: "panel" }, el("h2", { textContent: "كم يسوى كل سبب عند المحللين" }),
    el("div", { className: "muted", textContent: V.note_ar + "." }),
    fold("أوبتيموس 20%: كم يضيف", false, valueReadings()),
    fold(V.ms_year.ar, false, el("div", { className: "scroll" }, ms)),
    fold("تقسيم البنوك بتواريخه", false, el("div", { className: "scroll" }, t),
      el("div", { className: "muted", textContent: "² من مصدرين. اللي عمره أكثر من 10 شهور باهت ومكتوب عليه قديم، مثل RBC ‏36% (أكتوبر 2025). ستيفل ديسمبر 2026 من مواقع صغيرة ممكن أصلها واحد." })));
}
// Lab 6 (Dec 28, his factor): how much deliveries weigh. Three lines kept apart because they disagree: banks' car share
// (each bank on its own), the size of the day's move (not smaller), and the link with the size of the surprise (gone since
// 2024, 12 reports, not proven). No move per 1% of surprise is shown, and no other number on the board is scaled by it.
const FIRM_AR = { "Morgan Stanley": "مورغان ستانلي", Stifel: "ستيفل", BofA: "بنك أوف أمريكا", "Wells Fargo": "ويلز فارقو", Wedbush: "ودبوش" };
const frac = (x) => String(x).replace("/", " من ");
function fourSplitLine(A, Dg) {
  const F = L6 && L6.deliv && L6.deliv.four_cases; if (!F) return "";
  const s = F.since_2024;
  return el("div", { className: "muted", textContent: iso(`من 2024 كل وحدة لحالها: التسليمات ${frac(s.deliveries.agree)} بالحالتين المتفقة و${frac(s.deliveries.differ)} بالمختلفة، والنتائج ${frac(s.results.agree)} و${frac(s.results.differ)}. ${F.caution_ar}.`) });
}
function fourSplitTable(A, Dg) {
  const F = L6 && L6.deliv && L6.deliv.four_cases; if (!F) return "";
  const t = el("table", { className: "tbl" }, el("tr", {}, ...["", A.ar, Dg.ar].map((h) => el("th", { textContent: h }))));
  for (const [k, ar] of [["deliveries", "التسليمات"], ["results", "النتائج"]]) for (const [p, par] of [["to_2023", "لين 2023"], ["since_2024", "من 2024"]])
    t.append(el("tr", {}, el("td", { textContent: `${ar} ${par}`, style: "text-align:right" }), el("td", { textContent: frac(F[p][k].agree) }), el("td", { textContent: frac(F[p][k].differ) })));
  return fold("التسليمات والنتائج كل وحدة لحالها", false, el("div", { className: "muted", textContent: `المدة: ${F.horizon_ar}. بعد التسليمات المدة توقف قبل النتائج (11 إلى 19 جلسة).` }), el("div", { className: "scroll" }, t));
}
function delivWeight() {
  const V = L6 && L6.deliv; if (!V) return null;
  const SL = V.surprise_link, w = SL.without_oct2025_jul2026, nx = V.next, VS = V.value_share;
  const lk = (x) => (Math.abs(x) < 0.1 ? "حوالي 0" : n2(x, 2));
  const banks = VS.latest_2026.slice().sort((a, b) => a.pct - b.pct).map((b) => `${FIRM_AR[b.firm] || b.firm} ${b.pct}% (${nbd(b.date)})`).join("، ");
  const pt = el("table", { className: "tbl" }, el("tr", {}, ...["الفترة", "تقارير", "الارتباط مع حجم المفاجأة", "حركة تسلا نفسها يومها", "مقابل اليوم العادي"].map((h) => el("th", { textContent: h }))));
  for (const p of SL.periods) { const r = V.reaction.find((x) => x.period === p.period) || {};
    pt.append(el("tr", {}, el("td", { textContent: nbd(p.period.replace("-", "‑")) }), el("td", { textContent: p.n }), el("td", { textContent: lk(p.rank_link) }), el("td", { textContent: r.own_move_pct != null ? r.own_move_pct + "%" : "—" }), el("td", { textContent: r.vs_normal_day != null ? "×" + r.vs_normal_day : "—" }))); }
  const ser = (rows) => rows.map((x) => `${x.pct}% (${nbd(x.date)})`).join("، ");
  const RL = V.results_link;
  return el("div", { style: "margin-top:8px" },
    el("h3", { textContent: "وزن التسليمات في سعر تسلا" }),
    el("div", { className: "verdict", textContent: iso(`من 2024 حركة تسلا نفسها يوم التسليمات ما عادت تمشي مع حجم المفاجأة: الارتباط ${SL.periods.map((p) => `${lk(p.rank_link)} (${p.period.replace("-", " إلى ")})`).join(" ثم ")}. ${SL.periods[2].n} تقرير بس، وبدون أكتوبر 2025 ويوليو 2026 يصير ${n2(w.rank_link, 2)} من ${w.n}: مؤشر، ما ثبت.`) }),
    el("div", { textContent: iso(`الحركة المعتادة يوم التسليمات: ${nx.usual_move_pct}% بأي اتجاه (تسلا نفسها، 2024 إلى 2026)، مو توقع. حجمها ما صغر: ${V.reaction.map((r) => r.own_move_pct + "%").join(" ثم ")}.`) }),
    el("div", { className: "muted", textContent: iso(`نصيب السيارات من التقييم، كل بنك لحاله: ${banks}.`) }),
    fold("تفاصيل وزن التسليمات", false, el("div", { className: "scroll" }, pt),
      el("div", { className: "muted", textContent: iso(`مورغان ستانلي: ${ser(VS.morgan_stanley)}.`) }),
      el("div", { className: "muted", textContent: iso(`ستيفل: ${ser(VS.stifel)}. ${VS.note_ar}.`) }),
      el("div", { className: "muted", textContent: iso(`من 2024 الحركة كانت بنفس اتجاه المفاجأة ${frac(SL.same_direction_2024_2026)}. ${SL.note_ar}.`) }),
      el("div", { className: "muted", textContent: iso(`النتائج: ارتباط ربحية السهم مع الحركة ${RL.eps_rank.map((x) => n2(x, 2)).join(" ثم ")}. ${RL.verdict_ar}.`) }),
      el("div", { className: "muted", textContent: iso(`${V.weight_test.verdict_ar} (${V.weight_test.n} حدث)، فما نخفف به أي رقم ثاني في اللوحة. محسوب على ${V.asof}.`) })));
}
// Lab 6 part 2 and 3 (Dec 28, his idea): market conditions. A strip for today (rates, market fall, shock) and the
// split tables beside the unsplit numbers. Length didn't differ by conditions; depth after hikes showed on Tesla only.
const RG_AR = { all: "الكل", any_condition: "فيه ظرف واحد أو أكثر", normal: "سنين عادية", rates: "وقت الفايدة", no_rates: "بدون فايدة", market_fall: "وقت نزول السوق", no_market_fall: "بدون نزول سوق", shock: "وقت صدمة" };
const yn = (v) => (v ? "نعم" : "لا");
function regimeNow(G) {
  const T = G.today, today = nyDay(Date.now()), s = LK.spy, v = LK.vix;
  let at = T.date, live = false, mk, sh;
  if (s && s.c.length > 252 && v && v.c.length > 21 && !snapNow()) {
    const c = s.c, n = c.length, hi = Math.max(...c.slice(n - 252)), vm = Math.max(...v.c.slice(-21));
    mk = { on: c[n - 1] <= hi * 0.9, last: c[n - 1], need: hi * 0.9 }; sh = { on: vm >= 30, max: vm, last: v.c[v.c.length - 1] }; at = s.d[n - 1]; live = true;
  } else { mk = { on: !!T.market_fall, last: T.spy, need: T.market_fall_needs_spy_at_or_under }; sh = { on: !!T.shock, max: T.vix_max_21, last: T.vix }; }
  return { rates: today < T.hike_label_ends ? !!T.rates : null, mk, sh, at, live };
}
function regimesBlock(W) {
  const G = W.regimes; if (!G) return "";
  const N = regimeNow(G), T = G.today, St = G.stretches, any = N.rates || N.mk.on || N.sh.on;
  const strip = el("div", { className: "row3 grid" },
    card("فايدة", N.rates == null ? "تأكد" : yn(N.rates), N.rates == null ? `انتهى ${nbd(T.hike_label_ends)} لو الفيد ما سوى شي` : `لين ${nbd(T.hike_label_ends)}. ${T.hike_note_ar}`),
    card("نزول سوق", yn(N.mk.on), iso(`يشتغل لو SPY قفل ${n2(N.mk.need)} أو أقل (10% تحت أعلى إغلاق بسنة). الحين ${n2(N.mk.last)}`)),
    card("صدمة", yn(N.sh.on), iso(`لو VIX قفل 30 أو فوق خلال 21 جلسة. أعلى إغلاق فيها ${n2(N.sh.max, 1)}`)));
  const grp = any ? St.any_condition : St.normal;
  const st = el("table", { className: "tbl" }, el("tr", {}, ...["المجموعة", "فترات تحت الخط", "نوبات", "أكثر من شهر", "وسط الطول (جلسات)"].map((h) => el("th", { textContent: h }))));
  for (const k of ["all", "any_condition", "normal", "rates", "no_rates", "market_fall", "no_market_fall", "shock"]) { const x = St[k]; if (!x) continue;
    st.append(el("tr", {}, el("td", { textContent: RG_AR[k], style: "text-align:right" + (k === "all" ? ";font-weight:700" : "") }), el("td", { textContent: x.n }), el("td", { textContent: x.episodes }), el("td", { textContent: x.over_month }), el("td", { textContent: x.median }))); }
  const O = G.others_market, Fh = G.falls, Sp = G.springs, Y = G.story, Ts = Y.tesla, Os = Y.others;
  const ft = el("table", { className: "tbl" }, el("tr", {}, ...["بدأ الهبوط", "عدد", "من أول يوم إلى القاع", "نزل زيادة", "طال أكثر من شهر"].map((h) => el("th", { textContent: h }))));
  for (const [k, ar] of [["hike", "خلال 6 شهور من رفع الفيد"], ["no_hike", "غير كذا"]]) { const x = Fh[k];
    ft.append(el("tr", {}, el("td", { textContent: ar, style: "text-align:right" }), el("td", { textContent: x.n }), el("td", { textContent: x.median_sessions_to_bottom + " جلسة" }), el("td", { textContent: iso(sg(x.median_further, 0)) }), el("td", { textContent: x.over_month }))); }
  const yt = el("table", { className: "tbl" }, el("tr", {}, ...["الفترة تحت الخط", "تسلا: أكثر من شهر", "وسط الطول", `${Os.companies} شركة: أكثر من شهر`].map((h) => el("th", { textContent: h }))));
  for (const [k, ar] of [["on_news", "بدأت مع نتائج أو تسليمات"], ["not_news", "غير كذا"], ["missed", "بدأت مع نتائج مخيبة"], ["not_missed", "غير كذا"]]) { const a = Ts[k], b = Os[k];
    yt.append(el("tr", {}, el("td", { textContent: ar, style: "text-align:right" }), el("td", { textContent: `${a.over_month} من ${a.n}` }), el("td", { textContent: a.median }), el("td", { textContent: `${b.over_month_pct}% من ${b.n.toLocaleString("en")}` }))); }
  const lt = el("table", { className: "tbl" }, el("tr", {}, ...["بدأت", "جلسات", "أعمق تحت الخط", "فايدة", "نزول سوق", "صدمة", "S&P خلالها", "حصة السوق", "مع نتائج", "السبب المعروف بعدين"].map((h) => el("th", { textContent: h }))));
  for (const x of G.long.slice().reverse()) lt.append(el("tr", {}, el("td", { textContent: nbd(x.start) }), el("td", { textContent: x.sessions }), el("td", { textContent: iso(x.deepest_under_line + "%") }), el("td", { textContent: yn(x.rates) }), el("td", { textContent: yn(x.market_fall) }), el("td", { textContent: yn(x.shock) }), el("td", { textContent: iso(sg(x.spx_change, 0)) }), el("td", { textContent: x.market_part_pct > 0 ? x.market_part_pct + "%" : "ما فيه" }), el("td", { textContent: yn(x.on_results) }), el("td", { textContent: x.known_later_ar || "ما عندنا سبب موثق", style: "white-space:normal;text-align:right" })));
  const LS = G.long_summary;
  return el("div", { style: "margin-top:8px" },
    el("h3", { textContent: "ظروف السوق: فايدة، نزول سوق، صدمة" }),
    el("div", { className: "muted", textContent: N.live ? `الحالة من أسعار ${nbd(N.at)}.` : `آخر أرقام محفوظة: ${nbd(N.at)}.` }), strip,
    el("div", { className: "verdict", textContent: iso(`${G.status_ar}. الحالة اليوم في مجموعة «${any ? RG_AR.any_condition : RG_AR.normal}»: ${grp.over_month} من ${grp.n} فترة طالت أكثر من شهر، والكل ${St.all.over_month} من ${St.all.n}.`) }),
    fold("الفترات تحت الخط حسب ظروف السوق", false, el("div", { className: "scroll" }, st),
      el("div", { className: "muted", textContent: iso(`نفس التقسيم على ${O.companies} شركة: أكثر من شهر وقت الفايدة ${O.hike.over_month_pct}% مقابل ${O.no_hike.over_month_pct}% بدونها، ووقت نزول السوق ${O.market_fall.over_month_pct}% مقابل ${O.no_market_fall.over_month_pct}%، ووقت الصدمة ${O.shock_since_2010.over_month_pct}% مقابل ${O.no_shock_since_2010.over_month_pct}% (من 2010). القواعد: ${G.rules_ar.rates}؛ ${G.rules_ar.market}؛ ${G.rules_ar.shock}.`) })),
    fold("عمق الهبوط وقت رفع الفايدة", false, el("div", { className: "scroll" }, ft),
      el("div", { className: "muted", textContent: iso(`طلع على تسلا بس: على الشركات الثانية اللي بدأ بعد رفع الفيد نزل ${Math.abs(O.falls_hike_further)}% زيادة، والباقي ${Math.abs(O.falls_no_hike_further)}%. ${Fh.note_ar}. قيعان مارس وأبريل: بسنين الفايدة انكسر القاع قبل 10 ديسمبر ${Sp.rates.broke} من ${Sp.rates.of}، وبالباقي ${Sp.other.broke} من ${Sp.other.of}.`) })),
    fold("الفترات اللي بدأت مع نتائج تسلا أو تسليماتها", false, el("div", { className: "muted", textContent: `${Y.rule_ar}. ${Y.status_ar}.` }), el("div", { className: "scroll" }, yt),
      el("div", { className: "muted", textContent: `${Os.caution_ar}.` }),
      el("div", { className: "muted", textContent: "داخل أبريل 2027: " + Y.next.map((x) => `${x.what_ar} حوالي ${nbd(x.about.replace("..", " إلى "))}${x.confirmed ? "" : " (ما أُعلن)"}`).join(" · ") })),
    fold(`الفترات الـ${G.long.length} اللي طالت أكثر من شهر`, false, el("div", { className: "scroll" }, lt),
      el("div", { className: "muted", textContent: iso(`S&P طلع خلال ${LS.spx_rose} من ${LS.of}. السوق يفسر 40% أو أكثر من نزول تسلا في ${LS.market_40pct_or_more}، وأقل من 20% في ${LS.market_under_20pct}. حصة السوق = كم من نزول تسلا يفسره السوق، من قمة 3 شهور قبلها إلى أعمق إغلاق. وصف بعد ما صارت.`) })));
}
function lowsPanel(a) {
  const W = L6 && L6.lows; if (!W) return null;
  const d = box(sym).daily, today = nyDay(Date.now()), live = [];
  if (d && d.c && d.c.length > 252) {
    const days = d.t.map((x) => nyDay(x * 1000)), c = d.c, n = c.length, hi = Math.max(...c.slice(n - 252).filter(Number.isFinite)), dd = c[n - 1] / hi - 1;
    live.push(`الحين ${pct(dd, 1)} من أعلى إغلاق بسنة (${n2(hi)})${dd <= -0.2 ? ": داخل هبوط 20%" : ": مو داخل هبوط 20%"}${snapNow() ? " · من آخر أسعار محفوظة" : ""}.`);
    const i0 = days.findIndex((x) => x >= "2027-03-01");
    if (i0 < 0 || today < "2027-03-01") live.push("عدّادات القاع تبدأ من 1 مارس 2027: كم إغلاق أدنى جديد، وكم جلسة داخل 5% من أقل إغلاق.");
    else { let lo = Infinity, nl = 0; for (let i = i0; i < n; i++) if (c[i] < lo) { lo = c[i]; nl++; }
      const in5 = c.slice(i0).filter((x) => x <= lo * 1.05).length;
      live.push(`من 1 مارس: أقل إغلاق ${n2(lo)}، و${nl} إغلاق أدنى جديد، و${in5} جلسة داخل 5% منه. القاع والارتداد ينعرفون بعد ما ينعرف القاع.`); }
  }
  const t = el("table", { className: "tbl" }, el("tr", {}, ...["السنة", "قاع مارس-أبريل", "تحت إغلاق فبراير", "أيام داخل 5%", "نزل تحته قبل 10 ديسمبر"].map((h) => el("th", { textContent: h }))));
  for (const s of W.spring.slice().reverse()) t.append(el("tr", {}, el("td", { textContent: s.year }), el("td", { textContent: nbd(s.day) }), el("td", { textContent: iso(sg(s.vsFeb)) }), el("td", { textContent: s.in5 }), el("td", { textContent: s.later_low ? iso(sg(s.later_low)) : "لا" })));
  const f = el("table", { className: "tbl" }, el("tr", {}, ...["بداية الهبوط", "القاع", "إغلاقات أدنى جديدة", "جلسات داخل 5%", "بعد القاع بـ10 جلسات"].map((h) => el("th", { textContent: h }))));
  for (const x of W.falls.slice().reverse()) f.append(el("tr", {}, el("td", { textContent: nbd(x.start) }), el("td", { textContent: nbd(x.bottom) }), el("td", { textContent: x.new_low_days }), el("td", { textContent: x.within5 }), el("td", { textContent: iso(sg(x.plus10)) })));
  return el("div", { className: "panel" }, el("h2", { textContent: "القاع: كيف تكوّنت القيعان" }),
    ...live.map((l) => el("div", { className: "verdict", style: "margin-bottom:6px", textContent: l })),
    el("div", { textContent: `${W.falls.length} هبوط 20% أو أكثر من 2010، كلها انتهت. ${W.new_low_days} يوم سجّل إغلاق أدنى جديد، ${W.were_bottom} منها كان القاع. بعدها نزل بالوسط ${Math.abs(W.median_further_fall)}%. السعر بقى داخل 5% من القاع ${W.median_within["5"]} جلسات بالوسط.` }),
    el("div", { className: "muted", textContent: `${W.line.ar}. ${W.line.stretches} فترة تحته، نصها ${W.line.median} جلسة أو أقل، و${W.line.upto_month} خلصت خلال شهر تداول. ${W.score_verdict_ar}.` }),
    fold("قيعان مارس وأبريل بالسنين", false, el("div", { className: "scroll" }, t)),
    fold(`الهبوطات الـ${W.falls.length}`, false, el("div", { className: "scroll" }, f)),
    regimesBlock(W));
}


// What changed since the previous session (Dec 28): one compact card beside his plan that gathers what the
// page already has: distance to 370/350, market vs Tesla's own move and its cause, new dated readings for
// his reasons, the next dated events, the month's usual move, and the board's own options log (count shown).
let l4Tried = false;
function changedPanel(a) {
  const S_ = ownSplit(), rows = S_ ? S_.rows : [], x = rows[rows.length - 1];
  const dd = box(sym).daily, dl = dd && dd.t ? [...new Set(dd.t.filter((q, i) => Number.isFinite(dd.c[i])).map((q) => nyDay(q * 1000)))] : [];
  const prev = dl.length > 1 ? dl[dl.length - 2] : null;
  const today = nyDay(Date.now()), L = [];
  const li = (label, text, extra) => el("div", { style: "margin:3px 0" }, el("b", { textContent: label + ": " }), text, extra || "");
  if (a && a.price) L.push(li(snapNow() ? `آخر سعر محفوظ (إغلاق ${nbd(snapClose())})` : "السعر", `${n2(a.price)} (${pct(a.chg, 1)} من الإغلاق اللي قبل). المسافة لـ370 ${pct(370 / a.price - 1, 1)}، ولـ350 ${pct(350 / a.price - 1, 1)}.`));
  if (x) {
    const big = x.z != null && Math.abs(x.z) >= 2, c = causeOf(x.date);
    L.push(li(`آخر جلسة ${nbd(x.date)}${S_.saved ? " (محفوظة)" : ""}`, `السوق ${iso(sg(x.market))} وتسلا نفسها ${iso(sg(x.own))}${big ? "، يوم كبير" : `، تحت خط اليوم الكبير ±${S_.line ? S_.line.toFixed(1) : "—"}%`}.${c ? ` السبب اللي ذكرته المصادر: ${c.why}` : big ? " ما انكتب سببه بعد." : ""}`));
  } else L.push(li("آخر جلسة", bridgeOk() ? "أجيب أسعار السوق للتقسيم…" : "التقسيم ينحسب على الكمبيوتر مع الجسر."));
  const R = L5 && L5.rs;
  if (R) {
    const since = prev || today, news = [];
    for (const c of R.cards) {
      const ds = [...c.now.filter((n) => n.status !== "غير معروف").map((n) => n.date), ...Object.values(c.series || {}).flat().map((r) => r[0])].filter((d) => d && d > since);
      if (ds.length) news.push(`${c.ar} (${nbd(ds.sort().pop())})`);
    }
    L.push(li("أسباب خطتك", news.length ? "قراءة جديدة: " + news.join("، ") + "." : `ما فيه قراءة جديدة من ${nbd(since)}. آخر تحديث للقراءات ${nbd(R.asof)}.`));
  }
  const nx = [];
  for (const e of EVENTS2) if (e.react >= today) nx.push({ d: e.news, t: e.name + (e.conf ? "" : " (متوقع)") });
  if (R) for (const c of R.cards) for (const n of c.next || []) if (n.date && n.date >= today) nx.push({ d: n.date, t: `${n.ar} (${n.status})` });
  const seen = new Set(), nx2 = nx.sort((p, q) => (p.d < q.d ? -1 : 1)).filter((n) => !seen.has(n.d) && seen.add(n.d)).slice(0, 3);
  if (nx2.length) L.push(li("الجاي", nx2.map((n) => `${nbd(n.d)} ${n.t}`).join(" · ")));
  const t = trialNow(a && a.opt && a.opt.iv30), T = L4 && L4.model.size.tesla_month_with_options;
  if (t) L.push(li("حركة الشهر المعتادة", `بنص الشهور ضمن ±${(t.r50 * 100).toFixed(1)}% (تحت التجربة، مع تذبذب العقود)`));
  else if (T) L.push(li("حركة الشهر المعتادة", `بنص الشهور ضمن ±${T.range_pct["50"]}% (أرقام المختبر)`));
  const lg = (days[sym] || []).filter((r) => Number.isFinite(r.iv30) || Number.isFinite(r.pcV)), last = lg[lg.length - 1];
  if (last) L.push(li("سجل العقود في اللوحة", `IV30 ${last.iv30 != null ? pct(last.iv30, 1).replace("+", "") : "—"} · بوت/كول حجماً ${last.pcV ?? "—"} ومراكز ${last.pcOI ?? "—"} (${nbd(last.d)}). عندنا ${lg.length} يوم بس، فما فيه حكم من التاريخ قبل 60 يوم.`));
  return el("div", { className: "card", style: "margin-top:8px" }, el("div", { style: "font-weight:700;margin-bottom:4px", textContent: "وش تغيّر من الجلسة اللي قبل" }), ...L,
    el("div", { className: "muted", textContent: "أرقام وأخبار بس. التفاصيل تحت: تقسيم الحركة، وقراءات الأسباب، وبطاقة الحدث." }));
}

function paintPlan(a) {
  const box_ = $("plan"); if (!box_) return;
  const p = planOf();
  box_.replaceChildren();
  const hp = $("hisPlan"); if (hp) hp.replaceChildren(hisPlanPanel(a));
  const sp = $("split"); if (sp) sp.replaceChildren(splitPanel());
  if (!L5 && !L5busy) loadLab5().then((x) => { if (x) paint(); });
  if (!L6 && !L6busy) loadLab6().then((x) => { if (x) paint(); });
  if (!L4 && !l4Tried) { l4Tried = true; loadLab4().then((x) => { if (x) paint(); }); }
  const inp = (key, label, w = 90, type = "number") => el("label", { className: "f" }, label, el("input", { type, step: "any", value: p[key] ?? "", style: `width:${w}px`,
    onchange: (e) => { const v = type !== "number" ? e.target.value || null : (e.target.value === "" ? null : +e.target.value); mine.plan = mine.plan || {}; mine.plan[sym] = Object.assign({}, planOf(), { [key]: v, t: Date.now() }); saveMine(); paintPlan(analyze()); } }));
  box_.append(el("div", { className: "row" }, inp("entry", "مستواك"), inp("buy1", "سعر السهم عند أول شراء"), inp("buy1Date", "تاريخه", 140, "date"), inp("buy2", "سعر الشراء الثاني"), inp("note", "ملاحظة", 180, "text")));
  if (!a || !a.price) return;
  const L = planLevels(a.price), lc = leapsChain(), o = a.opt;
  const cards = [];
  if (L) {
    cards.push(card("الخط: 24% تحت أعلى إغلاق بسنتين", n2(L.line, 0), `مستواك ${n2(p.entry, 0)} · أعلى إغلاق ${n2(L.hi)} في ${L.hiD} · السعر ${pct(a.price / L.line - 1, 1)} فوقه`, { tone: a.price <= L.line ? "up" : "" }));
    cards.push(card("قفل تحت الخط؟", L.closedUnder ? "نعم" : "لا", `آخر إغلاق ${n2(L.lastC)} (${L.lastD}) · الشراء على أول إغلاق تحته، عند افتتاح اليوم اللي بعده`, { tone: L.closedUnder ? "up" : "" }));
    cards.push(card("الدفعة الثانية", n2(L.second, 0), `10% تحت ${L.buy1 ? "أول شراء" : "الخط"} · أو أول أمر مارس يتنفذ قبلها`));
    cards.push(card(L.febKnown ? "أوامر مارس-أبريل" : "أوامر مارس-أبريل (تقدير بسعر اليوم)", `${n2(L.m12, 0)} · ${n2(L.m20, 0)}`, L.febKnown ? "12% و20% تحت إغلاق 26 فبراير · للفلوس الفاضية" : "تنحسب من إغلاق 26 فبراير: 12% و20% تحته · للفلوس الفاضية"));
    cards.push(card("خط البيع", L.sell ? n2(L.sell, 0) : n2(L.line * 1.25, 0), L.sell ? `+25% على متوسطك ${n2(L.avg)} · الكل يتباع` : `+25% لو اشتريت عند الخط · مع الدفعتين حوالي ${n2((L.line + L.second) / 2 * 1.25, 0)}`, { tone: L.sell && a.price >= L.sell ? "up" : "" }));
    cards.push(buyCard(a));
    cards.push(card("خط الطوارئ للحساب", "30 ألف", "الحساب كله عند 30 ألف (60% من فلوسك): بع تسلا، وقف، وراجع قبل ما تبدأ من جديد. يشتغل مرة وحدة على الحساب، مو ستوب على صفقة", { tone: "" }));
    cards.push(card("الجلسات الباقية من 126", L.left != null ? String(Math.max(L.left, 0)) : "—", L.left != null ? (L.left <= 0 ? "خلصت المدة: يتباع" : "بعدها يتباع لو ما وصل خط البيع") : "تبدأ مع أول شراء (حط سعره وتاريخه فوق)", { tone: L.left != null && L.left <= 10 ? "down" : "" }));
  } else cards.push(card("الخط", "—", yw("أجيب التاريخ الكامل من ياهو…")));
  const ne = nasdaqToEntry(a.price, L ? L.line : p.entry);
  if (ne && L && a.price > L.line) cards.push(card(`نزول ناسداك اللي يوصل ${n2(L.line, 0)} (تقدير)`, pct(ne.ndx, 1), `حساسية تسلا لناسداك آخر ${ne.n} أسبوع ${n2(ne.beta, 2)} · لو ما فيه خبر خاص بتسلا`));
  box_.append(el("div", { className: "row3 grid", style: "margin-top:8px" }, ...cards));
  box_.append(el("div", { className: "verdict", style: "margin-top:8px", textContent: "المتوقع حوالي 12% بالسنة بالحالة الوسط، وحوالي صفر لو تسلا كسبت 10% بالسنة. خطط لنزول 45%. ما فيه ستوب على الصفقة، فيه خط واحد للحساب كله: 30 ألف." }));
  box_.append(fold("الحساب كامل وأضواء السوق", true, accountPanel()));
  const evc = eventCard(); if (evc) box_.append(fold("صفقة الحدث القادمة", true, evc));
  box_.append(fold("فرص توصل 130 ألف", false, goalPanel()));
  const more = fold("العقود لكل مستوى والتفاصيل", false); box_.append(more);
  // small context: headwind, next dated events, AI debt, Musk sales (the event card replaced the 5% jump flag)
  const ctx = [];
  if (headwind) ctx.push(`الرياح الكلية (الدولار والفايدة فوق قبل 63 جلسة): ${headwind.on ? "شغّالة" : "طافية"} · الدولار ${pct(headwind.dxChg, 1)} والفايدة ${headwind.rateChg > 0 ? "+" : ""}${n2(headwind.rateChg, 2)} نقطة. سياق بس، مو فلتر. انعاد حسابه 27 ديسمبر بعد تصحيح التواريخ: نفس النتيجة، ضعيف، شغّالة من 25 سبتمبر. تسلا وهي شغّالة من 2019 ‏-39% بالسنة، وهي طافية +96%.`);
  const today = nyDay(Date.now()), nextEv = PLAN_EVENTS.filter((e) => e.d >= today).slice(0, 3);
  if (nextEv.length) ctx.push("الجاي: " + nextEv.map((e) => `${e.d} ${e.name}`).join(" · "));
  ctx.push(...contextLines2());
  if (ctx.length) more.append(el("div", { className: "muted", style: "margin-top:6px" }, ...ctx.flatMap((t, k) => [k ? el("br") : null, t])));
  if (o && o.leapsIV) more.append(el("div", { className: "muted", textContent: `IV عقود السنتين الحين ${pct(o.leapsIV, 1).replace("+", "")}. انخفاض IV مو إشارة شراء (اختبار المختبر)، والفرق بنقطة IV حوالي 1.4% من السعر.` }));
  if (!lc) { more.append(el("div", { className: "muted", textContent: "سلسلة الأوبشنز لسه ما وصلت." })); return; }
  const rows = legRows(lc.ch, a.price, "C").filter((r) => r.ivc);
  const strikeFor = (lv, itm = 5) => rows.reduce((b, r) => (Math.abs(r.K - lv * (1 - itm / 100)) < Math.abs(b.K - lv * (1 - itm / 100)) ? r : b), rows[0]);
  const T = yearsTo(lc.d);
  const levels = L ? [[p.entry, "مستواك", 5], [L.line, "الخط", 5], [L.second, "الدفعة الثانية", 10], [L.m12, "مارس 12%", 10], [L.m20, "مارس 20%", 10]] : [[p.entry, "مستواك", 5]];
  const t = el("table", { className: "tbl" });
  t.append(el("tr", {}, ...["لو اشتريت عند", "السترايك", "سعر العقد (تقدير)", "للعقد", "دلتا", "عند +25% بعد 3 شهور", "عند +25% بعد 6 شهور", "لو نزل 20% بعد 6 شهور"].map((x) => el("th", { textContent: x }))));
  for (const [lv, name, itm] of levels) {
    if (!lv) continue;
    const r = strikeFor(lv, itm); if (!r) continue;
    const now = C.bs(lv, r.K, T, rate(), r.ivc, "C"), at = (s, dd) => C.bs(lv * (1 + s), r.K, Math.max(T - dd / 365, 0), rate(), r.ivc, "C").price / now.price - 1;
    const g3 = at(0.25, 91), g6 = at(0.25, 182), b6 = at(-0.2, 182);
    t.append(el("tr", {}, el("td", { textContent: `${n2(lv, 0)} (${name})` }), el("td", { textContent: n2(r.K, 0) }), el("td", { textContent: n2(now.price) }), el("td", { textContent: n2(now.price * 100, 0) + "$" }),
      el("td", { textContent: n2(now.delta) }), el("td", { className: "up", textContent: `${pct(g3, 0)} (${n2(C.multiple(g3, 0.25), 1)}x)` }), el("td", { className: "up", textContent: `${pct(g6, 0)} (${n2(C.multiple(g6, 0.25), 1)}x)` }),
      el("td", { className: "down", textContent: pct(b6, 0) })));
  }
  const nowS = strikeFor(a.price);
  more.append(el("div", { className: "muted", style: "margin-top:8px", textContent: `عقود ${dateOf(lc.d)} (${Math.round(T * 365)} يوم)، السترايك 5% تحت أول شراء (350 عند 370) و10% للدفعة الثانية وأوامر مارس. تقدير بلاك شولز على IV كل سترايك اليوم. للمقارنة: سترايك ${n2(nowS.K, 0)} الحين بالسوق ${n2(nowS.mid)} (عرض/طلب ${n2(nowS.bid)} / ${n2(nowS.ask)}). لو العقد عند 370 أغلى من حوالي 130، أو الفرق بين العرض والطلب فوق 3%: خذ الانتهاء الثاني (ديسمبر 2028 أو يناير 2029).` }),
    el("div", { className: "scroll" }, t),
    el("div", { className: "muted", textContent: "يلغي أو يحرك الخطة: إغلاق جديد فوق أعلى إغلاق بسنتين (الخط يتحرك معه لحاله) · الحساب كله عند 30 ألف: بع تسلا ووقف وراجع قبل ما تبدأ من جديد. اللوحة تنصح بس، ما تشتري شي." }));
  paintScenarios(a, p, lc, rows, strikeFor);
}

// After each event: where the stock lands in each outcome (size from the options' own straddle,
// direction is our assumption), whether that brings it under his entry level and what his
// contract would cost then, and what it does to the same contract if already held.
function paintScenarios(a, p, lc, rows, strikeFor) {
  const ev = research && research.events; if (!ev || !lc || !rows.length) return;
  const wrap = el("div", { style: "margin-top:6px" });
  const setP = (key, v) => { mine.plan = mine.plan || {}; mine.plan[sym] = Object.assign({}, planOf(), { [key]: v, t: Date.now() }); saveMine(); paintPlan(analyze()); };
  const earnDate = p.earnDate && ev.earnings.dates.includes(p.earnDate) ? p.earnDate : ev.earnings.dates[0];
  const dateSel = el("select", { onchange: (e) => setP("earnDate", e.target.value) }, ...ev.earnings.dates.map((d) => el("option", { value: d, textContent: d, selected: d === earnDate })));
  const ivIn = (key, def) => el("input", { type: "number", step: "0.5", value: p[key] ?? def, style: "width:70px", onchange: (e) => setP(key, e.target.value === "" ? null : +e.target.value) });
  wrap.append(el("div", { className: "row" },
    el("label", { className: "f" }, "موعد النتائج (تسلا ما أكدته)", dateSel),
    el("label", { className: "f" }, "IV الليبس بعد التسليمات (نقاط)", ivIn("ivDeliv", -1)),
    el("label", { className: "f" }, "IV الليبس بعد النتائج (نقاط)", ivIn("ivEarn", -2))));
  wrap.append(el("div", { className: "muted", textContent: "افتراضات ظاهرة: حجم الحركة هو اللي مسعّرته العقود للحدث لحاله (سترادل أول تاريخ بعده، ناقص حركة الأيام العادية محسوبة من سترادل آخر تاريخ قبله). الاتجاه لكل نتيجة افتراضنا، مو توقع. السهم يبقى على سعره الحين لين الحدث. IV الليبس ينزل شوي بعد الحدث (العقود القصيرة تنزل أكثر بكثير)، وتقدر تغيّر الرقم." }));
  const heldK = strikeFor(p.entry);                                   // the contract his plan would buy at his entry level
  const T0 = yearsTo(lc.d), r = rate();
  const events = [
    { key: "deliveries", label: ev.deliveries.label, date: ev.deliveries.date, scen: ev.deliveries.scen, shift: (p.ivDeliv ?? -1) / 100, hist: research.reactions && research.reactions.deliveries },
    { key: "earnings", label: `${ev.earnings.label} (${earnDate})`, date: earnDate, scen: ev.earnings.scen, shift: (p.ivEarn ?? -2) / 100, hist: research.reactions && research.reactions.earnings },
  ];
  for (const e of events) {
    const im = eventMove(e.date, a.price);
    const days = Math.max((Date.parse(e.date + "T21:00:00Z") - Date.now()) / DAY, 0);
    const hm = e.hist ? e.hist.moves.map((m) => Math.abs(m[1])) : [];
    const histAvg = hm.length ? hm.reduce((x, y) => x + y, 0) / hm.length / 100 : null;
    const M = im ? im.pct : histAvg;
    const head = el("div", { className: "row" }, el("b", { textContent: e.label }),
      el("span", { className: "muted", textContent: ` · بعد ${Math.ceil(days)} يوم · حجم الحركة ±${n2((M || 0) * 100, 1)}% ${im ? (im.method === "event" ? `(حركة الحدث لحاله: سترادل ${dateOf(im.date)} ±${n2(im.all * 100, 1)}% ناقص الأيام العادية من سترادل ${im.before})` : `(سترادل عقود ${dateOf(im.date)})`) : "(متوسط تاريخي)"}${histAvg ? ` · المتوسط التاريخي ±${n2(histAvg * 100, 1)}%` : ""}` }));
    const t = el("table", { className: "tbl" });
    t.append(el("tr", {}, ...["النتيجة (افتراضنا)", "السهم بعدها", `تحت ${n2(p.entry, 0)}؟`, "لو تشتري وقتها: السترايك وسعر العقد", `لو ماسك ${n2(heldK.K, 0)}: تغيّر العقد`, "المضاعف"].map((x) => el("th", { textContent: x }))));
    for (const sc of e.scen) {
      const move = sc.k * (M || 0), S1 = a.price * (1 + move);
      const T1 = Math.max(T0 - days / 365, 0);
      const buyK = strikeFor(S1);
      const buy = C.bs(S1, buyK.K, T1, r, Math.max(buyK.ivc + e.shift, 0.05), "C").price;
      const heldNow = C.bs(a.price, heldK.K, T0, r, heldK.ivc, "C").price;
      const heldAfter = C.bs(S1, heldK.K, T1, r, Math.max(heldK.ivc + e.shift, 0.05), "C").price;
      const ch = heldAfter / heldNow - 1, m = C.multiple(ch, move);
      t.append(el("tr", {}, el("td", { style: "text-align:right;direction:rtl", textContent: sc.t }), el("td", { className: tone(move), textContent: `${n2(S1, 0)} (${pct(move, 1)})` }),
        el("td", { className: S1 <= p.entry ? "up" : "", textContent: S1 <= p.entry ? "إيه" : "لا" }),
        el("td", { textContent: `${n2(buyK.K, 0)} بحوالي ${n2(buy, 0)} (${n2(buy * 100, 0)}$)` }),
        el("td", { className: tone(ch), textContent: pct(ch, 1) }),
        // on a small move the contract's change is mostly time and the IV drop, so a multiple would mislead
        el("td", { title: Math.abs(move) < 0.03 ? "الحركة صغيرة: تغيّر العقد أغلبه وقت ونزول IV" : "", textContent: m == null || Math.abs(move) < 0.03 ? "—" : n2(m, 2) + "x" })));
    }
    const hist = e.hist ? el("div", { className: "muted", textContent: `${e.hist.title}: ${e.hist.moves.map((m) => `${m[0]} ${m[1] > 0 ? "+" : ""}${m[1]}%`).join("، ")} (${e.hist.src}). ${e.hist.note || ""}` }) : null;
    wrap.append(el("div", { className: "panel", style: "background:var(--bg);margin-top:8px" }, head, el("div", { className: "scroll" }, t), hist));
  }
  wrap.append(el("div", { className: "muted", textContent: "كل أسعار العقود هنا تقدير بلاك شولز، مو أسعار سوق. المضاعف ما يظهر لحركة أقل من 3%، لأن تغيّر العقد وقتها أغلبه مرور الوقت ونزول IV." }));
  $("plan").append(fold("سيناريوهات بعد الحدثين", false, wrap));
}

// ------------------------------------------------------------- calculator --
function toCalc(type, K, date) {
  showTab("calc");
  $("cType").value = type === "C" ? "C" : "P";
  paintCalcChoices(analyze());
  $("cDate").value = date; fillStrikes(); $("cK").value = K;
  calc();
}
function paintCalcChoices(a, keep) {
  const o = D[sym] && D[sym].opt; const sel = $("cDate");
  if (!o) return;
  if (keep && sel.options.length) return;
  sel.replaceChildren(...o.dates.map((d) => el("option", { value: d, textContent: `${dateOf(d)} (${Math.round(yearsTo(d) * 365)} يوم)` })));
  sel.value = o.dates.find((d) => yearsTo(d) >= 2) || o.dates[o.dates.length - 1];
  fillStrikes();
  if (a && a.price && !$("cTarget").value) $("cTarget").value = Math.round(a.price * 1.2);
}
function fillStrikes() {
  const o = D[sym] && D[sym].opt; if (!o) return;
  const ch = o.chains[$("cDate").value]; if (!ch) return;
  const ks = [...new Set([...ch.calls, ...ch.puts].map((x) => x.K))].sort((x, y) => x - y);
  for (const id of ["cK", "cK2"]) {
    const s = $(id), prev = +s.value;
    s.replaceChildren(...ks.map((k) => el("option", { value: k, textContent: n2(k, k % 1 ? 1 : 0) })));
    const S0 = analyze().price;
    s.value = ks.includes(prev) ? prev : ks.reduce((b, k) => (Math.abs(k - (id === "cK" ? S0 * 0.9 : S0 * 0.82)) < Math.abs(b - (id === "cK" ? S0 * 0.9 : S0 * 0.82)) ? k : b), ks[0]);
  }
}
$("cDate").onchange = () => { fillStrikes(); calc(); };
for (const id of ["cType", "cK", "cK2", "cTarget", "cDays", "cIV"]) $(id).oninput = calc;
function calc() {
  const a = analyze(), o = D[sym] && D[sym].opt, out = $("cOut");
  out.replaceChildren();
  if (!a || !o) { out.textContent = "تحتاج السلسلة أول."; return; }
  const ch = o.chains[$("cDate").value]; if (!ch) return;
  const kind = $("cType").value, S0 = a.price, K = +$("cK").value, K2 = +$("cK2").value;
  const spread = kind === "CS" || kind === "PS", type = kind[0];
  $("k2wrap").classList.toggle("hide", !spread);
  const rows = legRows(ch, S0, type), find = (k) => rows.find((r) => r.K === k);
  const l1 = find(K), l2 = spread ? find(K2) : null;
  if (!l1 || !l1.mid || (spread && (!l2 || !l2.mid))) { out.textContent = "ما فيه سعر لهالعقد."; return; }
  const legs = [{ type, K, T: l1.T, side: 1, iv: null, iv0: l1.ivc }];
  if (spread) legs.push({ type, K: K2, T: l2.T, side: -1, iv0: l2.ivc });
  const cost = l1.mid - (spread ? l2.mid : 0);
  const ivShift = Number($("cIV").value || 0) / 100;      // IV points change at exit
  const val = (S1, dd) => legs.reduce((v, l) => v + l.side * C.bs(S1, l.K, Math.max(l.T - dd / 365, 0), rate(), Math.max((l.iv0 || 0.5) + ivShift, 0.05), type).price, 0);
  const S1 = +$("cTarget").value, dd = +$("cDays").value || 0;
  if (!(S1 > 0)) return;
  if (dd / 365 > l1.T) { out.textContent = "المدة أطول من عمر العقد."; return; }
  const v1 = val(S1, dd), optPct = v1 / cost - 1, stPct = S1 / S0 - 1, mult = C.multiple(optPct, stPct);
  out.append(
    el("div", { className: "res" },
      card("تكلفة العقد الحين", n2(cost), `${n2(cost * 100, 0)}$ للعقد · IV ${pct(l1.ivc, 1).replace("+", "")}${spread ? " / " + pct(l2.ivc, 1).replace("+", "") : ""}`),
      card("قيمته عند الهدف", n2(v1), `بعد ${dd} يوم وسعر ${n2(S1)}`),
      card("ربح العقد", pct(optPct, 1), `السهم ${pct(stPct, 1)}`, { tone: tone(optPct) }),
      card("المضاعف", mult == null ? "—" : n2(mult, 2) + "x", "ربح العقد ÷ حركة السهم", { tone: mult >= 3 ? "up" : "" })));
  // grid: stock move × days held
  const moves = [-0.2, -0.1, 0.1, 0.2, 0.3, 0.5], holds = [0, 90, 180, 365].filter((h) => h / 365 < l1.T);
  const t = el("table", { className: "tbl" });
  t.append(el("tr", {}, el("th", { textContent: "حركة السهم / مدة الاحتفاظ" }), ...holds.map((h) => el("th", { textContent: h ? `${h} يوم` : "الحين" }))));
  for (const mv of moves) {
    const S2 = S0 * (1 + mv);
    t.append(el("tr", {}, el("td", { textContent: `${pct(mv, 0)} (${n2(S2, 0)})` }), ...holds.map((h) => {
      const p = val(S2, h) / cost - 1, m = C.multiple(p, mv);
      return el("td", { className: tone(p), textContent: `${pct(p, 0)} · ${m == null ? "—" : n2(m, 1) + "x"}` });
    })));
  }
  out.append(el("div", { className: "muted", textContent: "الجدول: ربح العقد · المضاعف. على نفس IV الحالية (أو التغيير اللي حطيته)، فائدة " + n2(rate() * 100, 1) + "%. تقدير بلاك شولز، مو سعر سوق." }), el("div", { className: "scroll" }, t));
}

// ------------------------------------------------------- stance & journal --
function paintMine() {
  for (const e of document.querySelectorAll(".symName")) e.textContent = sym;
  const st = mine.stance[sym] || {};
  $("sBias").value = st.bias || ""; $("sText").value = st.text || "";
  $("sAt").textContent = st.t ? "آخر تعديل " + dRiyadh(st.t) : "";
  const list = $("jList"); list.replaceChildren();
  const a = analyze(), now = a && a.price;
  const items = mine.journal.filter((j) => j.sym === sym).sort((x, y) => y.t - x.t);
  if (!items.length) list.append(el("div", { className: "muted", textContent: "ما فيه توقعات مسجلة." }));
  for (const j of items) {
    list.append(el("div", { className: "item" },
      el("div", {}, el("b", { textContent: (BIAS[j.dir] || "") + (j.target ? ` · هدف ${n2(+j.target)}` : "") + (j.by ? ` · قبل ${j.by}` : "") + (j.conf ? ` · ثقة ${j.conf}%` : "") })),
      el("div", { className: "txt", textContent: j.text || "" }),
      el("div", { className: "muted" }, `${dRiyadh(j.t)} · السعر وقتها ${n2(j.priceAt)}` + (now && j.priceAt ? ` · الحين ${n2(now)} (${pct(now / j.priceAt - 1, 1)})` : ""), " ",
        el("button", { className: "mini", textContent: "احذف", onclick: () => { if (confirm("أحذف هالتوقع؟")) { mine.journal = mine.journal.filter((x) => x.id !== j.id); saveMine(); paintMine(); } } }))));
  }
}
$("sSave").onclick = () => {
  mine.stance[sym] = { bias: $("sBias").value, text: $("sText").value.trim(), t: Date.now() };
  saveMine(); paintMine(); paint(); note("انحفظ توجهك.");
};
$("jAdd").onclick = () => {
  const text = $("jText").value.trim();
  if (!text && !$("jTarget").value) return note("اكتب توقعك أول.", true);
  const a = analyze();
  mine.journal.push({ id: Date.now().toString(36), t: Date.now(), sym, dir: $("jDir").value, target: $("jTarget").value || null, by: $("jBy").value || null, conf: $("jConf").value || null, text, priceAt: a && a.price ? r2(a.price) : null });
  for (const id of ["jText", "jTarget", "jBy", "jConf"]) $(id).value = "";
  saveMine(); paintMine(); note("انحفظ التوقع.");
};

// --------------------------------------------------------- articles, news --
function paintArticles() {
  const q = $("aSearch").value.trim().toLowerCase(), list = $("aList");
  list.replaceChildren();
  const items = mine.articles.filter((x) => x.sym === sym && (!q || (x.title + " " + x.text + " " + x.note).toLowerCase().includes(q))).sort((a, b) => b.t - a.t);
  if (!items.length) list.append(el("div", { className: "muted", textContent: "ما فيه مقالات." }));
  for (const x of items) {
    list.append(el("details", { className: "item" },
      el("summary", {}, el("b", { textContent: x.title || x.url || "مقال" }), el("span", { className: "muted", textContent: ` · ${dRiyadh(x.t)}${x.bias ? " · " + BIAS[x.bias] : ""}` })),
      x.url ? el("a", { href: x.url, target: "_blank", rel: "noopener noreferrer", textContent: "افتح المقال" }) : null,
      x.note ? el("div", { className: "txt" }, el("b", { textContent: "ملاحظتي: " }), x.note) : null,
      x.text ? el("div", { className: "txt small", textContent: x.text }) : null,
      el("button", { className: "mini", textContent: "احذف", onclick: () => { if (confirm("أحذف المقال؟")) { mine.articles = mine.articles.filter((y) => y.id !== x.id); saveMine(); paintArticles(); } } })));
  }
}
$("aSearch").oninput = paintArticles;
$("aFetch").onclick = async () => {
  const u = $("aUrl").value.trim();
  if (!/^https:\/\//.test(u)) return note("حط رابط يبدأ بـ https", true);
  note("أجيب عنوان المقال…");
  try { const r = await S.pageTitle(get, u); if (r.title) $("aTitle").value = r.title; if (r.desc && !$("aText").value) $("aText").value = r.desc; note("جبت العنوان."); }
  catch (e) { note("ما قدرت أفتح الرابط (" + e.message + "). اكتب العنوان بنفسك.", true); }
};
$("aAdd").onclick = () => {
  const x = { id: Date.now().toString(36), t: Date.now(), sym, url: $("aUrl").value.trim(), title: $("aTitle").value.trim(), text: $("aText").value.trim().slice(0, 30000), note: $("aNote").value.trim(), bias: $("aBias").value };
  if (!x.url && !x.title && !x.text) return note("حط رابط أو عنوان أو نص.", true);
  mine.articles.push(x);
  for (const id of ["aUrl", "aTitle", "aText", "aNote"]) $(id).value = "";
  saveMine(); paintArticles(); note("انحفظ المقال.");
};
function paintNews() {
  const b = D[sym], list = $("news");
  list.replaceChildren();
  if (!b || !b.news) return;
  $("newsAt").textContent = "جبتها " + ago(b.news.at);
  for (const n of b.news.items.slice(0, 30)) {
    list.append(el("div", { className: "news" }, el("a", { href: n.link, target: "_blank", rel: "noopener noreferrer", textContent: n.title }),
      el("span", { className: "muted", textContent: ` · ${n.src || ""} · ${ago(n.t)} ` }),
      el("button", { className: "mini", textContent: "احفظه", onclick: () => { mine.articles.push({ id: Date.now().toString(36), t: Date.now(), sym, url: n.link, title: n.title, text: "", note: "", bias: "" }); saveMine(); paintArticles(); note("انحفظ في المقالات. تقدر تضيف ملاحظتك عليه."); } })));
  }
}

// ---------------------------------------------------------------- folder --
async function paintFolder() {
  const s = await folderStatus(), t = $("folderState");
  for (const b of ["pickFolder", "allowFolder"]) $(b).classList.add("hide");
  if (s === "test") t.textContent = "وضع التجربة: البيانات وهمية وتنحفظ في المتصفح بس.";
  else if (s === "unsupported") t.textContent = "هالمتصفح ما يحفظ في مجلد. افتحها في Chrome على الكمبيوتر. (توجهك وتوقعاتك تنحفظ في المتصفح على أي حال.)";
  else if (s === "none") { t.textContent = "اختر مجلد للوحة (مثلاً سوّ مجلد «لوحة الأسهم» في المستندات، أو داخل Google Drive عشان يوصل جوالك). فيه ملفين بس: سجلك، وملخص يومي سطر لكل يوم."; $("pickFolder").classList.remove("hide"); }
  else if (s === "ask") { t.textContent = `المتصفح يبي إذنك مرة ثانية للمجلد «${root.name}».`; $("allowFolder").classList.remove("hide"); }
  else { t.textContent = `المجلد: «${root.name}» ✓ · «${FILE}» و«${DAYS_FILE}»`; $("pickFolder").classList.remove("hide"); $("pickFolder").textContent = "غيّر المجلد"; }
  return s;
}
$("pickFolder").onclick = async () => {
  try { const h = await window.showDirectoryPicker({ id: "stocks", mode: "readwrite", startIn: "documents" }); await kv("root", h); }
  catch (e) { if (e.name !== "AbortError") note("ما قدرت أفتح المجلد: " + e.message, true); return; }
  if ((await paintFolder()) === "ok") { await loadAll(); saveMine(); daysDirty = true; await saveDays(true); paintAll(); }
};
$("allowFolder").onclick = async () => { await root.requestPermission({ mode: "readwrite" }); if ((await paintFolder()) === "ok") { await loadAll(); paintAll(); } };

// ---------------------------------------------------------------- bridge --
// the loader file is cached by the browser for minutes, so always ask for the exact version
$("bridgeLink").href = "bridge.user.js?v=" + LOADER_V;
$("bridgeCopy").onclick = async () => {
  try {
    const t = await (await fetch("bridge.user.js?v=" + LOADER_V + "&t=" + Date.now(), { cache: "no-store" })).text();
    await navigator.clipboard.writeText(t);
    note("نسخت كود الجسر. في Tampermonkey افتح «لوحة الأسهم - جسر البيانات»، امسح الكود كله والصق هذا، واحفظ (Ctrl+S)، وارجع حدّث هالصفحة. هذي آخر مرة: من الحين الجسر يتحدث لحاله.");
  } catch (e) { note("ما قدرت أنسخ: " + e.message, true); }
};
function paintBridge() {
  const s = $("bridgeState"), inst = $("bridgeInstall");
  if (TEST) { s.textContent = "وضع التجربة: بيانات وهمية، بدون الجسر."; inst.classList.add("hide"); return; }
  const paste = "اضغط «انسخ كود الجسر»، وفي Tampermonkey الصقه مكان الكود القديم في «لوحة الأسهم - جسر البيانات» واحفظ، وحدّث هالصفحة. هذي آخر مرة تلصقه: بعدها الجسر يتحدث لحاله.";
  const phone = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || (matchMedia("(pointer:coarse)").matches && innerWidth < 900);
  $("bridgePanel").classList.remove("hide"); $("bridgeMini").textContent = "";
  if (!bridgeV && phone) { s.className = "muted"; s.textContent = "على الجوال الأسعار الحية ما توصل، لأن الجسر يشتغل في كروم الكمبيوتر. اللي تشوفه هنا: خطتك وقراءات أسبابها ونتائج المختبر، وآخر أرقام انحفظت بهالجهاز."; inst.classList.add("hide"); }
  else if (!bridgeV) { s.className = "bad"; s.textContent = "اللوحة ما تشوف الجسر. " + paste; inst.classList.remove("hide"); }
  else if (!loaderV || older(loaderV, LOADER_V)) {
    s.className = bridgeOk() ? "muted" : "bad";
    s.textContent = (bridgeOk() ? `الجسر شغّال (نسخة ${bridgeV})، بس ما يتحدث لحاله. ` : `الجسر عندك نسخة ${bridgeV} وما يرد على اللوحة. `) + paste;
    inst.classList.remove("hide");
    if (bridgeOk()) tick();
  }
  else { $("bridgePanel").classList.add("hide"); $("bridgeMini").textContent = `الجسر شغّال ✓ نسخة ${bridgeV}`; inst.classList.add("hide"); tick(); }
}

// ------------------------------------------------------------- tickers --
function paintTickers() {
  const s = $("ticker");
  s.replaceChildren(...mine.tickers.map((t) => el("option", { value: t, textContent: t })));
  s.value = sym;
  $("tickList").textContent = mine.tickers.join("، ");
}
$("ticker").onchange = async () => { sym = $("ticker").value; await loadCache(); useSnap(); paintAll(); tick(); };
$("tAdd").onclick = () => {
  const t = $("tNew").value.trim().toUpperCase();
  if (!/^[A-Z0-9.^=-]{1,12}$/.test(t)) return note("اكتب رمز السهم بالإنجليزي، مثل NVDA.", true);
  if (!mine.tickers.includes(t)) mine.tickers.push(t);
  $("tNew").value = ""; saveMine(); paintTickers();
};
$("tDel").onclick = () => {
  if (mine.tickers.length < 2) return note("لازم يبقى سهم واحد على الأقل.", true);
  if (!confirm(`أشيل ${sym} من القائمة؟ توقعاتك ومقالاته تبقى محفوظة.`)) return;
  mine.tickers = mine.tickers.filter((t) => t !== sym); sym = mine.tickers[0]; saveMine(); paintTickers(); loadCache().then(paintAll);
};
$("rate").onchange = () => { mine.settings.rate = +$("rate").value || 4; saveMine(); paint(); };

// ---------------------------------------------------------------- signals --
// «الإشارات المختبرة»: dip and top signals tested on every daily close. Each signal counts once
// (first day it turns on, then 21 sessions apart). Found on 2010-2018, checked on 2019 to now; a
// signal that does not beat an ordinary day by 5 points in the later years is listed as failed.
const SIGS = [
  { id: "dd20", side: 1, name: "إغلاق 20% تحت أعلى 3 شهور", f: (x, i) => x.c[i] <= x.hi63[i] * 0.8 },
  { id: "u50", side: 1, name: "15% أو أكثر تحت متوسط 50", f: (x, i) => x.s50[i] && x.c[i] <= x.s50[i] * 0.85 },
  { id: "u200", side: 1, name: "20% أو أكثر تحت متوسط 200", f: (x, i) => x.s200[i] && x.c[i] <= x.s200[i] * 0.8 },
  { id: "d3", side: 1, name: "نزل 12% أو أكثر في 3 أيام", f: (x, i) => i > 3 && x.c[i] / x.c[i - 3] - 1 <= -0.12 },
  { id: "rsi25", side: 1, name: "RSI تحت 25", f: (x, i) => x.rsi[i] != null && x.rsi[i] < 25 },
  { id: "rsi30", side: 1, name: "RSI تحت 30", f: (x, i) => x.rsi[i] != null && x.rsi[i] < 30 },
  { id: "a200", side: -1, name: "50% أو أكثر فوق متوسط 200", f: (x, i) => x.s200[i] && x.c[i] >= x.s200[i] * 1.5 },
  { id: "a50", side: -1, name: "25% أو أكثر فوق متوسط 50", f: (x, i) => x.s50[i] && x.c[i] >= x.s50[i] * 1.25 },
  { id: "rsi75", side: -1, name: "RSI فوق 75", f: (x, i) => x.rsi[i] != null && x.rsi[i] > 75 },
  { id: "rsi80", side: -1, name: "RSI فوق 80", f: (x, i) => x.rsi[i] != null && x.rsi[i] > 80 },
  { id: "r20", side: -1, name: "صعد 30% أو أكثر في 20 جلسة", f: (x, i) => i > 20 && x.c[i] / x.c[i - 20] - 1 >= 0.3 },
  { id: "up40", side: -1, name: "عند أعلى 3 شهور وفوق قاعها بـ40%", f: (x, i) => x.c[i] >= x.lo63[i] * 1.4 && x.c[i] >= x.hi63[i] * 0.999 },
];
let sigCache = null;
function sigSeries(h) {
  if (sigCache && sigCache.n === h.c.length && sigCache.last === h.c[h.c.length - 1]) return sigCache.x;
  const c = h.c, n = c.length, sma = (k) => { const o = new Array(n).fill(null); let s = 0; for (let i = 0; i < n; i++) { s += c[i]; if (i >= k) s -= c[i - k]; if (i >= k - 1) o[i] = s / k; } return o; };
  const rsi = new Array(n).fill(null);
  if (n > 15) { let g = 0, l = 0; for (let i = 1; i <= 14; i++) { const ch = c[i] - c[i - 1]; if (ch > 0) g += ch; else l -= ch; } g /= 14; l /= 14; rsi[14] = 100 - 100 / (1 + g / (l || 1e-9));
    for (let i = 15; i < n; i++) { const ch = c[i] - c[i - 1]; g = (g * 13 + Math.max(ch, 0)) / 14; l = (l * 13 + Math.max(-ch, 0)) / 14; rsi[i] = 100 - 100 / (1 + g / (l || 1e-9)); } }
  const hi63 = new Array(n), lo63 = new Array(n);
  for (let i = 0; i < n; i++) { let a = 0, b = Infinity; for (let j = Math.max(0, i - 62); j <= i; j++) { a = Math.max(a, c[j]); b = Math.min(b, c[j]); } hi63[i] = a; lo63[i] = b; }
  const x = { c, d: histDays(h), s50: sma(50), s200: sma(200), rsi, hi63, lo63 };
  sigCache = { n, last: c[n - 1], x }; return x;
}
function sigEvents(x, s, from, to) {
  const ev = []; let last = -99;
  for (let i = 200; i < x.c.length; i++) { if (x.d[i] < from || x.d[i] >= to) continue; if (s.f(x, i) && !s.f(x, i - 1) && i - last >= 21) { ev.push(i); last = i; } }
  return ev;
}
function sigStat(x, ev, side) {
  const c = x.c, n = c.length, r21 = [], r63 = [], big = [];
  for (const i of ev) {
    if (i + 21 < n) r21.push(c[i + 21] / c[i] - 1);
    if (i + 63 < n) { r63.push(c[i + 63] / c[i] - 1); let m = side > 0 ? 0 : Infinity; for (let k = i + 1; k <= i + 63; k++) m = side > 0 ? Math.max(m, c[k]) : Math.min(m, c[k]); big.push(side > 0 ? m / c[i] - 1 >= 0.15 : m / c[i] - 1 <= -0.1); }
  }
  const share = (a, f) => (a.length ? a.filter(f).length / a.length : null);
  return { n: ev.length, hit: side > 0 ? share(r21, (v) => v > 0) : share(r21, (v) => v < 0), m21: quant(r21, 0.5), m63: quant(r63, 0.5), big: share(big, (v) => v) };
}
function sigBase(x, from, to, side) { const ev = []; for (let i = 200; i < x.c.length; i++) if (x.d[i] >= from && x.d[i] < to) ev.push(i); return sigStat(x, ev, side); }
// lows inside each two-month window against the last close before it, and the rise after that low
function calendar(h) {
  const x = sigSeries(h), c = x.c, d = x.d, n = c.length, out = [];
  const lastY = +d[n - 1].slice(0, 4);
  for (let m = 1; m <= 12; m++) {
    const rows = [];
    for (let y = 2011; y <= lastY; y++) {
      const m2 = m === 12 ? 1 : m + 1, y2 = m === 12 ? y + 1 : y, s = `${y}-${String(m).padStart(2, "0")}-01`, e = `${y2}-${String(m2).padStart(2, "0")}-31`;
      const i0 = d.findIndex((v) => v >= s); if (i0 < 1) continue;
      let i1 = i0; while (i1 < n && d[i1] <= e) i1++; if (i1 >= n) continue;
      let lo = i0; for (let k = i0; k < i1; k++) if (c[k] < c[lo]) lo = k;
      let mx = 0; for (let k = lo + 1; k <= Math.min(n - 1, lo + 63); k++) mx = Math.max(mx, c[k]);
      rows.push({ y, dd: c[lo] / c[i0 - 1] - 1, rise: lo + 63 < n ? mx / c[lo] - 1 : null });
    }
    const part = (r) => ({ n: r.length, med: quant(r.map((v) => v.dd), 0.5), d12: r.filter((v) => v.dd <= -0.1195).length, d17: r.filter((v) => v.dd <= -0.1695).length, d20: r.filter((v) => v.dd <= -0.1995).length, r30: r.filter((v) => v.rise != null && v.rise >= 0.2995).length, rn: r.filter((v) => v.rise != null).length });
    out.push({ m, late: part(rows.filter((r) => r.y >= 2019)), early: part(rows.filter((r) => r.y < 2019)) });
  }
  return out;
}
const MONTHS = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];

// «الأفكار المختبرة»: the idea lab's ranked list, how sure the plan is, what broke; then the
// rebound after a break and the two-month windows, computed live from the full history.
let lab = null;
async function loadLab(force) { if (lab && !force) return lab; try { const r = await fetch("lab.json?t=" + Date.now(), { cache: "no-store" }); if (r.ok) lab = await r.json(); } catch (e) { /* keep */ } return lab; }
function paintSignals(a) {
  const root = $("signals"); if (!root) return;
  if (!lab) { $("signalsAt").textContent = "أجيب نتيجة المختبر…"; loadLab().then(() => lab && paintSignals(analyze())); return; }
  const h = box(sym).hist;
  $("signalsAt").textContent = `نتيجة مختبر الأفكار ${lab.updated}، من اختباراتنا على أسعار ياهو لين إغلاق 24 ديسمبر. العقود قبل سبتمبر 2024 محسوبة بنموذج.`;
  root.replaceChildren();
  const VT = { "نفع، بحد": "up",  "نفع": "up", "أفضل توازن": "up", "واعد، صغير": "up", "فشل": "down", "حظ": "down", "ضعيف": "down" };
  const t = el("table", { className: "tbl" }, el("tr", {}, ...["#", "الفكرة", "النتيجة", ""].map((v) => el("th", { textContent: v }))));
  for (const x of lab.ideas) t.append(el("tr", {}, el("td", { textContent: String(x.rank) }), el("td", { textContent: x.name, style: "text-align:right;white-space:normal" }), el("td", { textContent: x.v, className: VT[x.v] || "" }), el("td", { textContent: x.note, className: "muted", style: "white-space:normal" })));
  const s = lab.sure, st = el("table", { className: "tbl" }, el("tr", {}, ...s.head.map((v) => el("th", { textContent: v }))));
  for (const r of s.rows) st.append(el("tr", {}, ...r.map((v, k) => el("td", { textContent: v, style: k ? "" : "text-align:right" }))));
  root.append(
    el("div", { className: "panel drv" }, el("h2", { textContent: "كل الأفكار مرتبة: وش نفع ووش فشل" }), el("div", { style: "overflow:auto" }, t)),
    el("div", { className: "panel drv" }, el("h2", { textContent: "كم نثق بالخطة" }),
      el("div", { className: "verdict", textContent: "المتوقع 10-15% بالسنة بنص الحجم · الاختبار على الماضي 27%" }),
      el("div", { style: "overflow:auto" }, st), el("div", { className: "muted", textContent: s.campaigns }), el("div", { textContent: s.expect }), el("div", { className: "muted", textContent: s.goal }),
      el("h3", { textContent: "وش انكسر ووش صمد" }), el("ul", {}, ...lab.broke.map((b) => el("li", { textContent: b })))));
  if (!h || !h.c || h.c.length < 500) return;
  const x = sigSeries(h), n = x.c.length;
  // after buying a break: how far the rebound goes and how much it shakes first
  const dd = SIGS.find((v) => v.id === "dd20"), ev = sigEvents(x, dd, "2019", "2100").filter((k) => k + 126 < n);
  if (ev.length) {
    let up = 0, down = 0; const mx = [], dm = [];
    for (const k of ev) { let f = 0; for (let j = k + 1; j <= k + 126; j++) { if (!f && x.c[j] >= x.c[k] * 1.25) f = 1; if (!f && x.c[j] <= x.c[k] * 0.85) f = -1; } if (f > 0) up++; else if (f < 0) down++;
      let m = 0, mk = k; for (let j = k + 1; j <= k + 126; j++) if (x.c[j] > m) { m = x.c[j]; mk = j; } mx.push(m / x.c[k] - 1); dm.push(mk - k); }
    root.append(el("div", { className: "panel drv" }, el("h2", { textContent: "بعد الشراء على كسر: وش تتوقع" }),
      el("div", { className: "row3" },
        card("أعلى صعود خلال 6 شهور (وسيط)", pct(quant(mx, 0.5), 0), `من سعر الكسر، بعد ${Math.round(quant(dm, 0.5))} جلسة تقريباً · ${ev.length} كسر من 2019 (إغلاق 20% تحت أعلى 3 شهور)`, { tone: "up" }),
        card("وصل +25% قبل ما ينزل 15%", `${up} من ${ev.length}`, `ونزل 15% أول ${down} مرة. عشان كذا الدفعة الثانية تحت والخطة بدون ستوب`))));
  }
  const cal = calendar(h), cp = el("div", { className: "panel drv" }, el("h2", { textContent: "كل شهرين بالسنة: كم نزل تحت إغلاق الشهر اللي قبله" }));
  const ct = el("table", { className: "tbl" }, el("tr", {}, ...["الفترة", "2019 للحين: وسيط النزول", "نزل 12%+", "نزل 20%+", "صعد 30%+ خلال 3 شهور من القاع", "2011-2018: وسيط", "نزل 12%+"].map((v) => el("th", { textContent: v }))));
  for (const r of cal) ct.append(el("tr", { className: r.m === 3 ? "itm" : "" }, el("td", { textContent: `${MONTHS[r.m - 1]}-${MONTHS[r.m % 12]}` }), el("td", { textContent: pct(r.late.med, 0), className: "down" }),
    el("td", { textContent: `${r.late.d12} من ${r.late.n}` }), el("td", { textContent: `${r.late.d20} من ${r.late.n}` }), el("td", { textContent: `${r.late.r30} من ${r.late.rn}` }),
    el("td", { textContent: pct(r.early.med, 0) }), el("td", { textContent: `${r.early.d12} من ${r.early.n}` })));
  const ma = cal[2];
  cp.append(el("div", { className: "verdict", textContent: `مارس-أبريل من 2019: وسيط النزول ${pct(ma.late.med, 0)} تحت إغلاق فبراير، ووصل أمر 12% ${ma.late.d12} من ${ma.late.n}، وأمر 20% ${ma.late.d20} من ${ma.late.n}. قبل 2019 وصل أمر 12% ${ma.early.d12} من ${ma.early.n}.` }),
    el("div", { style: "overflow:auto" }, ct), el("div", { className: "muted", textContent: "القاع = أقل إغلاق داخل الشهرين، مقارنة بآخر إغلاق قبلها." }));
  root.append(cp);
}

// ------------------------------------------------------- funds and macro --
// «الصناديق والفرص»: funds that made money in 2022-2026 with how each figure is verified, the
// watched names around data centres with live prices and what would prove each wrong, and the
// macro drivers with their measured effect on Tesla plus this week's live move. Research in funds.json.
let funds = null, fundsAt = 0;
async function loadFunds(force) {
  if (funds && !force && Date.now() - fundsAt < 30 * MIN) return funds;
  try { const r = await fetch("funds.json?t=" + Date.now(), { cache: "no-store" }); if (r.ok) { funds = await r.json(); fundsAt = Date.now(); } } catch (e) { /* keep the last copy */ }
  return funds;
}
const WATCH = ["TSLA", "QQQ", "HYG", "DX-Y.NYB", "NVDA", "AVGO", "VRT", "^TNX", "CL=F"];
const wk = {};   // weekly bars for a year, per ticker
function wkMove(t) { const w = wk[t]; if (!w || w.c.length < 2) return null; const c = w.c.filter(Number.isFinite); const last = w.price ?? c[c.length - 1], prev = c[c.length - 2]; return t === "^TNX" ? last - prev : last / prev - 1; }
// Tesla's weekly sensitivity to the Nasdaq 100 over the last 52 weeks
function nasdaqBeta() {
  const a = wk.TSLA, b = wk.QQQ; if (!a || !b) return null;
  const mb = new Map(b.t.map((x, i) => [x, b.c[i]])), ra = [], rb = [];
  for (let i = 1; i < a.t.length; i++) { const q0 = mb.get(a.t[i - 1]), q1 = mb.get(a.t[i]); if (Number.isFinite(a.c[i]) && Number.isFinite(a.c[i - 1]) && q0 && q1) { ra.push(a.c[i] / a.c[i - 1] - 1); rb.push(q1 / q0 - 1); } }
  const n = Math.min(ra.length, 52); if (n < 20) return null;
  const x = rb.slice(-n), y = ra.slice(-n), mx = x.reduce((s, v) => s + v, 0) / n, my = y.reduce((s, v) => s + v, 0) / n;
  let cov = 0, vx = 0, vy = 0; for (let i = 0; i < n; i++) { cov += (x[i] - mx) * (y[i] - my); vx += (x[i] - mx) ** 2; vy += (y[i] - my) ** 2; }
  return { beta: cov / vx, r2: cov * cov / (vx * vy), n };
}
function nasdaqToEntry(price, L) { const b = nasdaqBeta(); if (!b || !price || !L) return null; const need = L / price - 1; return { need, ndx: need / b.beta, beta: b.beta, n: b.n }; }

function paintFunds(a) {
  const root = $("fundsBox"); if (!root) return;
  if (!funds) { $("fundsAt").textContent = "أجيب البحث…"; loadFunds().then(() => funds && paintFunds(analyze())); return; }
  $("fundsAt").textContent = `آخر تحديث للبحث: ${funds.updated}. الأسعار والحركة الأسبوعية حية من ياهو. العوائد المكتوب جنبها «صحافة» منقولة ومو مدققة.`;
  root.replaceChildren();
  const price = a && a.price, p = planOf();

  // ---- macro
  const m = el("div", { className: "panel drv" }, el("h2", { textContent: "العوامل الكلية: وش يحرك تسلا فعلاً" }));
  const ne = nasdaqToEntry(price, p.entry);
  if (ne) m.append(el("div", { className: "verdict", textContent: `عشان توصل ${n2(p.entry, 0)} تحتاج تسلا ${pct(ne.need, 1)}، يعني نزول ناسداك حوالي ${pct(ne.ndx, 1)} (تقدير بحساسية آخر ${ne.n} أسبوع ${n2(ne.beta, 2)}، لو ما فيه خبر خاص بتسلا).` }));
  const t = el("table", { className: "tbl" }, el("tr", {}, ...["العامل", "هالأسبوع", "حد الإنذار", "لما يوصله: تسلا بالمتوسط", "نزلت كم مرة", "حساسية 5 سنين", "يفسر", "الحكم"].map((x) => el("th", { textContent: x }))));
  for (const x of funds.macro) {
    const mv = wkMove(x.t), hit = x.alert != null && mv != null && (x.dir < 0 ? mv * 100 <= x.alert : mv * 100 >= x.alert);
    t.append(el("tr", { className: hit ? "itm" : "" }, el("td", { textContent: x.name }),
      el("td", { textContent: mv == null ? "—" : x.t === "^TNX" ? `${mv > 0 ? "+" : ""}${n2(mv * 100, 0)} نقطة` : pct(mv, 1), className: tone(x.t === "DX-Y.NYB" ? -mv : mv) }),
      el("td", { textContent: x.alert != null ? `أسبوع ${x.alert > 0 ? "+" : ""}${x.alert}%` : "—" }),
      el("td", { textContent: x.avg != null ? `${pct(x.avg / 100, 1)} (${x.n} مرة)` : (x.alertTxt || "—"), className: x.avg != null ? "down" : "" }),
      el("td", { textContent: x.down != null ? x.down + "%" : "—" }), el("td", { textContent: x.beta5 != null ? n2(x.beta5, 2) : "صفر" }),
      el("td", { textContent: pct(x.r2, 0).replace("+", "") }), el("td", { textContent: hit ? "وصل حد الإنذار هالأسبوع · " + x.verdict : x.verdict })));
  }
  m.append(el("div", { style: "overflow:auto" }, t), el("div", { className: "muted", textContent: funds.macroNote + " «يفسر» = كم من حركة تسلا الأسبوعية يشرحها العامل لحاله. الصف الملون وصل حده هالأسبوع." }));

  // ---- watched names
  const w = el("div", { className: "panel drv" }, el("h2", { textContent: "الفرص المراقبة (التركيز يبقى على تسلا)" }));
  const cards = funds.watch.map((x) => {
    const q = wk[x.t], pr = q && q.price, hi = q && q.hi;
    const alertTxt = x.alerts.length && pr ? x.alerts.map((v) => `${n2(v, 0)} (${pct(v / pr - 1, 0)})`).join(" · ") : "";
    return card(`${x.name} ${x.t}`, pr ? n2(pr) : "—", `${hi && pr ? `${pct(pr / hi - 1, 0)} عن أعلى سنة · ` : ""}${alertTxt ? "التنبيه " + alertTxt + " · " : ""}${x.why}. يبطل لو: ${x.wrongIf}. لتسلا: ${x.tsla}`);
  });
  w.append(el("div", { className: "row3" }, ...cards));
  if (funds.nvda54) {
    const tt = el("table", { className: "tbl" }, el("tr", {}, ...["إنفيديا نزلت 54% من قمتها في", "أعلى ارتداد خلال 4 شهور", "أسوأ نزول خلال 4 شهور", "بعد 4 شهور", "بعد سنة"].map((x) => el("th", { textContent: x }))));
    for (const x of funds.nvda54) tt.append(el("tr", {}, el("td", { textContent: x.d }), ...[x.best, x.worst, x.m4, x.y1].map((v) => el("td", { textContent: pct(v / 100, 0), className: tone(v) }))));
    w.append(el("h3", { textContent: "إنفيديا بعد نزول 54% تحت القمة تاريخياً (الخط الحين عند نص القمة، بكرت خطتك)" }), el("div", { style: "overflow:auto" }, tt),
      el("div", { className: "muted", textContent: (funds.nvda54note || "") + " واللي ما باع في الارتداد كان خسران 3 من 5 بعد 4 شهور." }));
  }

  // ---- funds
  const f = el("div", { className: "panel drv" }, el("h2", { textContent: "صناديق ربحت آخر سنين (عائد كل سنة %)" }));
  const ft = el("table", { className: "tbl" }, el("tr", {}, ...["الصندوق", ...funds.years, "التوثيق", "تقدر تدخله؟", "في تسلا"].map((x) => el("th", { textContent: x }))));
  const row = (x, cls) => el("tr", { className: cls || "" }, el("td", { textContent: x.name }), ...x.r.map((v, i) => el("td", { textContent: v == null ? "—" : (v > 0 ? "+" : "") + n2(v, 1) + (i === x.r.length - 1 && x.to ? ` (${x.to})` : ""), className: tone(v) })),
    el("td", { textContent: x.ver || "سعر بورصة" }), el("td", { textContent: x.open || "" }), el("td", { textContent: x.tsla || "", className: x.side ? tone(x.side) : "" }));
  for (const x of funds.funds) ft.append(row(x));
  for (const x of funds.bench) ft.append(row(x, "itm"));
  f.append(el("div", { style: "overflow:auto" }, ft), el("div", { className: "muted", textContent: `${funds.since2022} ${funds.lesson} الإفصاح الجاي ${funds.next13F}.` }));
  root.append(m, w, f);
}

// ------------------------------------------------------------------ falls --
// «تاريخ النزلات»: his claim tested on every daily close Yahoo has. When the stock breaks a level
// or falls hard, how long it stays under, how much deeper it goes first, and how much it rises
// after. Each break counts once: from the first close under the line to the first close back above.
// Board wording rule (his): a point against his view shows only with computed numbers behind it,
// and where the numbers back him the board says so plainly.
const FWD = [21, 42, 63, 126, 252], FWDW = ["شهر", "شهرين", "3 شهور", "6 شهور", "سنة"];
const QUICK = 17;   // calendar days: about two and a half weeks
const histDays = (h) => h.t.map((x) => nyDay(x * 1000));
const calDays = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const fwd = (c, i) => FWD.map((n) => (i + n < c.length ? c[i + n] / c[i] - 1 : null));
const quant = (a, q) => { a = a.filter((x) => x != null && Number.isFinite(x)).sort((x, y) => x - y); if (!a.length) return null; const k = (a.length - 1) * q, f = Math.floor(k); return a[f] + (a[Math.min(f + 1, a.length - 1)] - a[f]) * (k - f); };
// every break of a fixed price line
function levelBreaks(h, L) {
  const c = h.c, d = histDays(h), out = [];
  for (let i = 1; i < c.length; i++) {
    if (!(c[i] < L && c[i - 1] >= L)) continue;
    let j = i, lo = i; while (j < c.length && c[j] < L) { if (c[j] < c[lo]) lo = j; j++; }
    out.push({ d: d[i], p: c[i], back: j < c.length ? d[j] : null, cal: j < c.length ? calDays(d[i], d[j]) : calDays(d[i], d[c.length - 1]), open: j >= c.length,
      lo: c[lo], loD: d[lo], loPct: c[lo] / L - 1, f: fwd(c, i) });
    i = j;
  }
  return out;
}
// every break of a falling line: a close at least D under the high of the last W sessions, the same idea in any year
function swingBreaks(h, D = 0.2, W = 63) {
  const c = h.c, d = histDays(h), out = [];
  for (let i = W; i < c.length; i++) {
    let pk = 0; for (let k = i - W; k < i; k++) pk = Math.max(pk, c[k]);
    if (!(c[i] <= pk * (1 - D) && c[i - 1] > pk * (1 - D))) continue;
    const L = c[i]; let j = i + 1, lo = i; while (j < c.length && c[j] < L) { if (c[j] < c[lo]) lo = j; j++; }
    out.push({ d: d[i], p: L, back: j < c.length ? d[j] : null, cal: calDays(d[i], d[Math.min(j, c.length - 1)]), open: j >= c.length, loPct: c[lo] / L - 1, f: fwd(c, i) });
    i = j;
  }
  return out;
}
// falls from the all-time high: first close D under it, then the low before the high comes back
function deepFalls(h, D) {
  const c = h.c, d = histDays(h), out = [];
  let peak = c[0], pk = 0, done = false;
  for (let i = 1; i < c.length; i++) {
    if (c[i] > peak) { peak = c[i]; pk = i; done = false; continue; }
    if (done || c[i] > peak * (1 - D)) continue;
    done = true; const lvl = c[i];
    let j = i + 1; while (j < c.length && c[j] <= lvl) j++;
    let k = i, lo = i; while (k < c.length && c[k] < peak) { if (c[k] < c[lo]) lo = k; k++; }
    out.push({ pkD: d[pk], pk: peak, d: d[i], p: c[i], under: j < c.length ? j - i : null, lo: c[lo], loD: d[lo], deeper: c[lo] / c[i] - 1, toLow: lo - i,
      rec: k < c.length ? calDays(d[i], d[k]) : null, fx: fwd(c, i), fl: fwd(c, lo) });
  }
  return out;
}
const pc0 = (x) => pct(x, 0);

function paintFalls(a) {
  const lwb = $("lowsBox"); if (lwb) { const lp = lowsPanel(a); lwb.replaceChildren(...(lp ? [lp] : [])); if (!L6) loadLab6().then((x) => x && paintFalls(analyze())); }
  const root = $("falls"); if (!root) return;
  const h = box(sym).hist;
  if (!h || !h.c || h.c.length < 300) { $("fallsAt").textContent = yw("أجيب التاريخ الكامل من ياهو…"); root.replaceChildren(); return; }
  const d = histDays(h), price = (a && a.price) || h.c[h.c.length - 1], p = planOf();
  $("fallsAt").textContent = `${h.c.length.toLocaleString("en-US")} إغلاق يومي من ياهو (معدّل للتجزئة) من ${d[0]} إلى ${d[d.length - 1]}. الحساب على إغلاقات اليوم، مو أدنى سعر خلال اليوم.`;
  root.replaceChildren();
  const PL = planLevels(price);
  const L1 = p.entry || 370, L2 = Math.round(PL ? PL.second : L1 * 0.9), L3 = Math.round(PL ? PL.m12 : price * 0.88), L4 = Math.round(PL ? PL.m20 : price * 0.8);   // the plan's second buy and March orders

  // ---- 1. his entry line
  const lb = levelBreaks(h, L1), closed = lb.filter((x) => !x.open);
  const quick = closed.filter((x) => x.cal <= QUICK), slow = closed.filter((x) => x.cal > QUICK);
  const quickLow = quick.length ? Math.min(...quick.map((x) => x.lo)) : null, slowHi = slow.length ? Math.max(...slow.map((x) => x.lo)) : null;
  const atOr2 = closed.filter((x) => x.lo <= L2);
  const p1 = el("div", { className: "panel drv" }, el("h2", { textContent: `كل مرة كسر ${n2(L1, 0)} ورجع` }));
  if (lb.length) {
    p1.append(el("div", { className: "verdict", textContent: `من ${closed.length} كسر لـ${n2(L1, 0)}، رجع فوقه خلال ${QUICK} يوم أو أقل ${quick.length} مرة (${pc0(quick.length / closed.length).replace("+", "")}).`
      + (quick.length >= closed.length / 2 ? " البيانات معك: الكسر غالباً ما يطول." : "") }),
    el("div", { className: "row3" },
      card("أقل إغلاق في الرجعات السريعة", quickLow ? n2(quickLow) : "—", quickLow ? `${pct(quickLow / L1 - 1, 1)} تحت ${n2(L1, 0)}` : ""),
      card("الكسرات اللي طولت", String(slow.length), slow.length ? `كلها قفلت عند ${n2(slowHi)} أو تحت قبل ما ترجع (${pct(slowHi / L1 - 1, 1)} تحت الخط)` : "ما فيه", { tone: slow.length ? "down" : "" }),
      card(`وصلت ${n2(L2, 0)} أو تحت قبل الرجعة`, `${atOr2.length} من ${closed.length}`, `منها ${atOr2.filter((x) => x.cal <= QUICK).length} من الرجعات السريعة`)));
    const t = el("table", { className: "tbl" }, el("tr", {}, ...["كسر في", "إغلاقه", "رجع فوقه", "أيام", "أقل إغلاق", "تحت الخط", "بعد شهرين من الكسر"].map((x) => el("th", { textContent: x }))));
    for (const x of [...lb].reverse()) t.append(el("tr", { className: x.cal > QUICK ? "itm" : "" }, el("td", { textContent: x.d }), el("td", { textContent: n2(x.p) }), el("td", { textContent: x.back || "لسه" }),
      el("td", { textContent: x.cal + (x.open ? "+" : "") }), el("td", { textContent: n2(x.lo) }), el("td", { textContent: pct(x.loPct, 1), className: x.loPct < -0.09 ? "down" : "" }),
      el("td", { textContent: x.f[1] == null ? "—" : pct(x.f[1], 1), className: tone(x.f[1]) })));
    p1.append(el("div", { style: "overflow:auto;max-height:360px" }, t), el("div", { className: "muted", textContent: `الصفوف الملونة طولت أكثر من ${QUICK} يوم. يتغير الخط مع خانة «أدخل تحت» في كرت خطتك.` }));
  } else p1.append(el("div", { className: "muted", textContent: `السهم ما كسر ${n2(L1, 0)} من فوق في هالتاريخ.` }));

  // ---- 2. the same idea in every year: a close 20% under the 3-month high
  const sb = swingBreaks(h, 0.2, 63).filter((x) => !x.open);
  const X = 0.1, shallow = sb.filter((x) => x.loPct > -X), deep = sb.filter((x) => x.loPct <= -X);
  const sq = shallow.filter((x) => x.cal <= QUICK).length, dl = deep.filter((x) => x.cal > QUICK).length;
  const since19 = sb.filter((x) => x.d >= "2019-01-01"), q19 = since19.filter((x) => x.cal <= QUICK).length;
  const p2 = el("div", { className: "panel drv" }, el("h2", { textContent: "نفس الفكرة على كل سنوات تسلا (2010 للحين)" }),
    el("div", { className: "muted", textContent: "الكسر هنا: إغلاق 20% أو أكثر تحت أعلى إغلاق بآخر 3 شهور. كذا نختبر القاعدة على كل سنة بنسبة، مو بسعر واحد." }),
    el("div", { className: "row3" },
      card(`رجع فوق سعر الكسر خلال ${QUICK} يوم`, `${sb.filter((x) => x.cal <= QUICK).length} من ${sb.length}`, `من 2019: ${q19} من ${since19.length}`, { tone: "up" }),
      card("إذا ما قفل 10% تحت سعر الكسر", `رجع بسرعة ${sq} من ${shallow.length}`, `${pc0(sq / (shallow.length || 1)).replace("+", "")} من المرات`, { tone: "up" }),
      card("إذا قفل 10% أو أكثر تحته", `طوّل ${dl} من ${deep.length}`, `هذا الخط اللي يفرق الرجعة السريعة عن النزلة الطويلة`, { tone: "down" })),
    el("div", { className: "verdict", textContent: `وصف للتاريخ، مو خط ستوب: الكسر رجع بسرعة لما ما قفل 10% تحت سعره (${n2(L1 * (1 - X), 0)} لكسر ${n2(L1, 0)}). الخطة بدون ستوب، والدفعة الثانية أصلاً عند 10% تحت أول شراء.` }));

  // ---- 3. deep falls from the all-time high
  const p3 = el("div", { className: "panel drv" }, el("h2", { textContent: "النزلات الكبيرة من القمة التاريخية" }));
  for (const D of [0.3, 0.5]) {
    const ep = deepFalls(h, D), done = ep.filter((x) => x.fl[1] != null);
    const hit = done.filter((x) => x.fl[1] >= 0.3).length;
    p3.append(el("h3", { textContent: `أول إغلاق ${pc0(D).replace("+", "")} تحت القمة (${ep.length} مرات)` }));
    if (D === 0.5 && done.length) p3.append(el("div", { className: "verdict", textContent: `من القاع، بعد شهرين: ${done.map((x) => pc0(x.fl[1])).join(" · ")}. صعد 30% أو أكثر في ${hit} من ${done.length}${hit === done.length ? "، يعني كلامك صحيح بكل الحالات." : "."}` }));
    const t = el("table", { className: "tbl" }, el("tr", {}, ...["القمة", "أول إغلاق تحتها", "رجع فوقه بعد (جلسة)", "نزل بعدها زيادة", "القاع", ...FWDW.map((w) => "من القاع بعد " + w), ...FWDW.slice(0, 3).map((w) => "من الكسر بعد " + w)].map((x) => el("th", { textContent: x }))));
    for (const x of [...ep].reverse()) t.append(el("tr", {}, el("td", { textContent: `${x.pkD} (${n2(x.pk)})` }), el("td", { textContent: `${x.d} (${n2(x.p)})` }), el("td", { textContent: x.under == null ? "لسه" : String(x.under) }),
      el("td", { textContent: pct(x.deeper, 0), className: x.deeper < -0.15 ? "down" : "" }), el("td", { textContent: `${x.loD} (${n2(x.lo)})` }),
      ...x.fl.map((v) => el("td", { textContent: v == null ? "—" : pc0(v), className: tone(v) })), ...x.fx.slice(0, 3).map((v) => el("td", { textContent: v == null ? "—" : pc0(v), className: tone(v) }))));
    p3.append(el("div", { style: "overflow:auto" }, t));
  }
  p3.append(el("div", { className: "muted", textContent: "«رجع فوقه بعد» = جلسات لين أول إغلاق فوق سعر أول كسر. «نزل بعدها زيادة» = أقل إغلاق قبل ما يرجع للقمة مقارنة بسعر أول كسر. الشهر هنا 21 جلسة." }));

  // ---- 4. where today stands, and his plan's option after the usual path from a break
  let ath = 0, athI = 0; h.c.forEach((x, i) => { if (x > ath) { ath = x; athI = i; } });
  let hi3 = 0; for (let k = Math.max(0, h.c.length - 63); k < h.c.length; k++) hi3 = Math.max(hi3, h.c[k]);
  const p4 = el("div", { className: "panel drv" }, el("h2", { textContent: "وين السهم الحين من هالتاريخ" }),
    el("div", { className: "row3" },
      card("عن القمة التاريخية", pct(price / ath - 1, 1), `${n2(ath)} في ${d[athI]}`, { tone: tone(price / ath - 1) }),
      card("عن أعلى إغلاق بآخر 3 شهور", pct(price / hi3 - 1, 1), `${n2(hi3)} · الكسر بالتعريف فوق عند ${n2(hi3 * 0.8, 0)}`),
      card(`المسافة لـ${n2(L1, 0)} و${n2(L2, 0)}`, `${pct(L1 / price - 1, 1)} · ${pct(L2 / price - 1, 1)}`, `${n2(L2, 0)} = الدفعة الثانية (10% تحت) · أوامر مارس ${n2(L3, 0)} و${n2(L4, 0)} ${PL && PL.febKnown ? "من إغلاق 26 فبراير" : "تقدير بسعر اليوم، تنحسب من إغلاق 26 فبراير"}`)));
  const lc = leapsChain(), o = a && a.opt;
  if (lc && o) {
    const rows = legRows(lc.ch, price, "C").filter((r) => r.ivc), T = yearsTo(lc.d);
    if (rows.length) {
      const strikeFor = (L) => { const itm = L === L1 ? 5 : 10; return rows.reduce((b, r) => (Math.abs(r.K - L * (1 - itm / 100)) < Math.abs(b.K - L * (1 - itm / 100)) ? r : b), rows[0]); };
      const groups = [["كل الكسرات", sb], ["لو رجعة سريعة (ما قفل 10% تحت)", shallow], ["لو قفل 10% تحت", deep]];
      const t = el("table", { className: "tbl" }, el("tr", {}, el("th", { textContent: "دخول عند" }), el("th", { textContent: "بعد" }),
        ...groups.flatMap(([g, list]) => [el("th", { textContent: `السهم: ${g} (${list.length})` }), el("th", { textContent: "العقد" })]), el("th", { textContent: "المضاعف (كل الكسرات)" })));
      for (const L of [L1, L2, L3, L4]) {
        const r = strikeFor(L), buy = C.bs(L, r.K, T, rate(), r.ivc, "C").price;
        const val = (sMove, n) => C.bs(L * (1 + sMove), r.K, Math.max(T - n / 252, 0), rate(), r.ivc, "C").price / buy - 1;
        FWD.slice(0, 4).forEach((n, k) => {
          const cells = [], meds = groups.map(([, list]) => quant(list.map((x) => x.f[k]), 0.5));
          meds.forEach((m) => { const g = m == null ? null : val(m, n); cells.push(el("td", { textContent: pct(m, 1), className: tone(m) }), el("td", { textContent: g == null ? "—" : pct(g, 0), className: tone(g) })); });
          const g0 = meds[0] == null ? null : val(meds[0], n), mult = C.multiple(g0, meds[0]);
          t.append(el("tr", {}, el("td", { textContent: k ? "" : `${n2(L, 0)}${L === L2 ? " الدفعة الثانية" : L === L3 ? " مارس 12%" : L === L4 ? " مارس 20%" : ""} (سترايك ${n2(r.K, 0)})` }), el("td", { textContent: FWDW[k] }), ...cells, el("td", { textContent: mult == null ? "—" : n2(mult, 2) + "x" })));
        });
        for (const sMove of [0.25, 0.5]) { const g = val(sMove, 126);
          t.append(el("tr", {}, el("td"), el("td", { textContent: "6 شهور" }), el("td", { textContent: pct(sMove, 0), className: "up" }), el("td", { textContent: pct(g, 0), className: "up" }), el("td"), el("td"), el("td"), el("td"), el("td", { textContent: n2(C.multiple(g, sMove), 2) + "x" }))); }
      }
      p4.append(el("h3", { textContent: "عقد خطتك لو مشى السهم مثل الكسرات السابقة" }), el("div", { style: "overflow:auto" }, t),
        el("div", { className: "muted", textContent: `وسيط الحركة من سعر الكسر (20% تحت أعلى 3 شهور، كل التاريخ). العقد: عقود ${dateOf(lc.d)} بلاك شولز على IV السترايك اليوم، مع مرور الوقت، بدون تغيّر IV. صفوف +25% و+50% للمقارنة.` }));
    }
  }
  p2.append(el("div", { className: "muted", textContent: "اختبرت 24 ديسمبر وش غير الـ10% يفرق الرجعة السريعة عن الطويلة، على 96 كسر: حال السوق (S&P قريب من قمته: رجع بسرعة 44 من 52، نازل 10% أو أكثر: 16 من 20)، حجم يوم الكسر (1.5 ضعف المعتاد أو أكثر: 24 من 27، أقل: 58 من 69)، وRSI تحت 30 (23 من 27، فوقها: 59 من 69). ولا واحد منها يفرق بشكل واضح، فما حطيتها كقاعدة." }));
  root.append(p1, p2, p3, p4);
}

// Lab 7 (Jan 2 2027, his ask «كمل مختبر مين يشتري ومين يبيع»): who bought and who sold Tesla, in dollars, with the reason,
// the lag and whether each figure is seen or estimated; leveraged-fund pressure before the close (live from today's move);
// what held and what failed in forecasting. Saved figures keep their own dates: the two daily sources need hosts the
// installed loader doesn't allow, so nothing new is installed. Facts only.
let L7 = null, L7busy = false;
async function loadLab7() {
  if (L7 || L7busy) return L7; L7busy = true;
  try { const f = (n) => fetch(`lab7/${n}?t=` + Date.now(), { cache: "no-store" }).then((r) => (r.ok ? (n.endsWith(".csv") ? r.text() : r.json()) : null)).catch(() => null);
    const [who, pressure, methods, hist] = await Promise.all([f("who.json"), f("pressure.json"), f("methods.json"), f("history.csv")]); if (who) L7 = { who, pressure, methods, hist }; } finally { L7busy = false; }
  return L7;
}
const usdM = (x) => (x == null ? "—" : (x > 0 ? "+" : x < 0 ? "‎-" : "") + Math.abs(x).toLocaleString("en-US") + " مليون$");
function lab7Panel(a) {
  if (!L7) { if (!L7busy) loadLab7().then((x) => x && paintSmart(analyze())); return el("div", { className: "panel drv" }, el("h2", { textContent: "مين اشترى ومين باع بالدولار" }), el("div", { className: "muted", textContent: "أجيب ملفات المختبر…" })); }
  const W = L7.who, P = L7.pressure, M = L7.methods;
  const one = (r) => { const v_ = r.usd_m != null || r.change_pct != null || r.shares_m != null; if (!v_) return r.ar; return `${r.ar}: ${r.usd_m != null ? usdM(r.usd_m) : r.change_pct != null ? (r.change_pct > 0 ? "+" : "") + r.change_pct + "%" : (Math.abs(r.shares_m) < 0.1 ? (r.shares_m < 0 ? "بيع " : "شراء ") + Math.round(Math.abs(r.shares_m) * 1e6).toLocaleString("en-US") + " سهم" : r.shares_m + " مليون سهم")}${r.level_ar ? " · " + r.level_ar : ""}`; };
  const rd = (g) => { if (g.options) { const o = g.options; return `${o.customer_contracts.toLocaleString("en-US")} عقد (${nbd(o.date)})، الكول ${o.call_share}%`; }
    const rs = g.readings || []; if (!rs.length) return "—"; return rs[0].n != null ? one(rs[0]) : rs.map(one).join(" · "); };
  const t = el("table", { className: "tbl" }, el("tr", {}, ...["المجموعة", "وش سوّت", "السبب", "آخر رقم", "مسجل ولا تقدير", "يتأخر", "المصدر"].map((h) => el("th", { textContent: h }))));
  for (const g of W.groups) t.append(el("tr", {}, el("td", { textContent: g.ar, style: "text-align:right;white-space:normal" }), el("td", { textContent: g.side_ar }), el("td", { textContent: g.why_ar, style: "white-space:normal;text-align:right" }), el("td", { textContent: iso(rd(g)), style: "white-space:normal" }), el("td", { textContent: g.kind_ar, style: "white-space:normal;text-align:right" }), el("td", { textContent: g.lag_ar }), el("td", { textContent: g.source })));
  const det = W.groups.filter((g) => g.id === "index" || g.id === "lev").map((g) => {
    const x = el("table", { className: "tbl" }, el("tr", {}, ...["المدة", "بالدولار", "من حجم التداول", "مقابل سنة (0 إلى 100)", "المستوى"].map((h) => el("th", { textContent: h }))));
    for (const r of g.readings) x.append(el("tr", {}, el("td", { textContent: r.ar }), el("td", { textContent: usdM(r.usd_m) }), el("td", { textContent: iso(sg(r.pct_of_volume, 2)) }), el("td", { textContent: r.rank_year }), el("td", { textContent: r.level_ar })));
    return el("div", {}, el("div", { style: "font-weight:700;margin-top:6px", textContent: g.ar }), el("div", { className: "scroll" }, x)); });
  const og = W.groups.find((g) => g.id === "options"), o = og && og.options;
  // history chart: running sum of index and leveraged-fund money over the file's 260 days
  let chart = "";
  if (L7.hist) { const rows = L7.hist.trim().split("\n").slice(1).map((l) => l.split(",")); let ci = 0, cl = 0; const I = [], Lv = [];
    for (const r of rows) { ci += +r[1] || 0; cl += +r[2] || 0; I.push(ci); Lv.push(cl); }
    chart = el("div", { className: "muted" }, el("span", { innerHTML: sparkSvg(I, 160, 34, true) }), ` صناديق المؤشرات ${usdM(Math.round(ci))} · `, el("span", { innerHTML: sparkSvg(Lv, 160, 34, true) }), ` صناديق الرافعة ${usdM(Math.round(cl))} (مجموع ${rows.length} جلسة لين ${nbd(rows[rows.length - 1][0])})`); }
  // pressure before the close, live from today's move
  const mv = a && Number.isFinite(a.chg) ? a.chg * 100 : null, usd = mv == null ? null : P.usd_m_per_1pct * mv, share = mv == null ? null : Math.abs(P.pct_of_volume_per_1pct * mv);
  const lvl = share == null ? "—" : share < P.levels.typical_pct ? "قليل" : share <= P.levels.high_pct ? "عادي" : "كبير";
  const mt = el("table", { className: "tbl" }, el("tr", {}, ...["الطريقة", "النتيجة", "الرقم"].map((h) => el("th", { textContent: h }))));
  for (const r of M.rows) mt.append(el("tr", {}, el("td", { textContent: r.ar, style: "text-align:right;white-space:normal" }), el("td", { textContent: r.verdict, className: /^صمد/.test(r.verdict) ? "up" : r.verdict === "فشل" ? "down" : "" }), el("td", { textContent: iso(r.detail), style: "white-space:normal;text-align:right" })));
  return el("div", { className: "panel drv" },
    el("h2", { textContent: "مين اشترى ومين باع بالدولار" }),
    el("div", { className: "verdict", textContent: W.note_ar }),
    el("div", { className: "muted", textContent: iso(`أرقام محفوظة: الفلوس لين ${nbd(W.asof)}، والعقود ${o ? nbd(o.date) : "—"}. كل سطر بتاريخه وتأخيره. مصدرا الفلوس والعقود اليومية يحتاجان تركيب جديد للجسر، فما تتحدث لحالها: تتحدث لما أحدّث الملفات.`) }),
    el("div", { className: "scroll" }, t), chart,
    fold("التفاصيل: صناديق المؤشرات والرافعة، والعقود، واللي ما ينعرف", false, ...det,
      o ? el("div", { className: "muted", textContent: iso(`عقود العملاء ${nbd(o.date)}: ${o.customer_contracts.toLocaleString("en-US")} (×${o.vs_60d} من متوسط 60 يوم، ترتيبه ${o.rank_year_volume} من 100 بالسنة)، الكول ${o.call_share}% مقابل ${o.call_share_60d}% (ترتيبه ${o.rank_year_call_share}). صناع السوق ${o.mm_contracts.toLocaleString("en-US")}، والشركات ${o.firm_contracts.toLocaleString("en-US")}. العدد حسب نوع الحساب، وما ينعرف منه مين اشترى ومين باع.`) }) : "",
      el("div", { className: "muted", textContent: "ما ينعرف: " + W.cannot_ar.join(" · ") + "." })),
    el("h3", { textContent: "ضغط صناديق الرافعة قبل الإغلاق" }),
    el("div", { className: "row3 grid" },
      card("حركة اليوم", mv == null ? "—" : iso(sg(mv, 2)), snapNow() ? "من آخر أسعار محفوظة" : "من ياهو"),
      card("لازم تشتري/تبيع قبل الإغلاق", usd == null ? "—" : usdM(Math.round(usd)), `${P.usd_m_per_1pct} مليون$ لكل 1% (${nbd(P.asof)})`),
      card("من حجم التداول", share == null ? "—" : share.toFixed(2) + "%", `${lvl} · عادي لين ${P.levels.typical_pct}%، كبير فوق ${P.levels.high_pct}%`)),
    el("div", { className: "muted", textContent: P.meaning_ar }),
    el("div", { className: "verdict", textContent: iso(P.not_ar) }),
    el("div", { className: "muted", textContent: P.missing_ar + "." }),
    el("h3", { textContent: "وش ينفع للتنبؤ" }),
    el("div", { className: "verdict", textContent: M.answer_ar }),
    el("div", { textContent: iso(M.explain_ar) }),
    fold(`الطرق المختبرة (${M.rows.length})`, false, el("div", { className: "scroll" }, mt),
      el("div", { className: "muted", textContent: iso(`${M.family_tests} اختبار، ومحاولتين تكرار، وفحصين متأخرين. محدّث ${M.asof}.`) })));
}

// -------------------------------------------------------------- who buys --
// «مين يشتري ومين يبيع»: buyers against sellers from what the sources really give. Yahoo shows
// volume, not who traded, so the buy/sell split is an estimate and says so: minute bars that
// closed up count as buying, down as selling; for options, each contract's day volume goes to the
// side its last trade printed on (near the ask = bought, near the bid = sold).
function flowPanel(a) {
  const b = box(sym), rowsOut = [];
  const p = el("div", { className: "panel drv" }, el("h2", { textContent: "مين يشتري ومين يبيع" }));
  const cards = [];
  // 1. today's shares, minute by minute
  const it = b.intra;
  if (it && it.t && it.t.length > 2) {
    // Yahoo drops a lump of volume into some minute bars (several million in one minute); those are left out
    const vs = it.v.filter((v) => v > 0).sort((x, y) => x - y), med = vs.length ? vs[Math.floor(vs.length / 2)] : 0;
    let up = 0, dn = 0, skipped = 0;
    for (let i = 1; i < it.t.length; i++) { const c0 = it.c[i - 1], c1 = it.c[i], v = it.v[i] || 0; if (!Number.isFinite(c0) || !Number.isFinite(c1)) continue; if (med && v > 8 * med) { skipped++; continue; } if (c1 > c0) up += v; else if (c1 < c0) dn += v; }
    const tot = up + dn, dayVol = a && a.vol;
    if (tot) cards.push(card("أسهم اليوم: شراء مقابل بيع (تقدير)", `${pc0(up / tot).replace("+", "")} شراء`, `حجم اليوم ${dayVol ? n2(dayVol / 1e6, 1) + " مليون" : "—"} · دقايق طالعة = شراء، نازلة = بيع${skipped ? ` · تركت ${skipped} دقايق ياهو حاط فيها حجم مجمّع` : ""}`, { tone: up > dn ? "up" : "down" }));
  }
  // 2. last 20 sessions: volume on up days against down days
  const d = b.daily;
  if (d && d.c && d.c.length > 22) {
    let up = 0, dn = 0, nu = 0; const n = d.c.length;
    for (let i = n - 20; i < n; i++) { if (!Number.isFinite(d.c[i]) || !Number.isFinite(d.c[i - 1])) continue; if (d.c[i] >= d.c[i - 1]) { up += d.v[i] || 0; nu++; } else dn += d.v[i] || 0; }
    cards.push(card("آخر 20 جلسة: حجم أيام الصعود ÷ أيام النزول", n2(dn ? up / dn : null, 2), `${nu} يوم صعود و${20 - nu} نزول · فوق 1 = الحجم أكبر وقت الصعود (تجميع) · تحت 1 = تصريف`, { tone: up > dn ? "up" : "down" }));
  }
  // 3. options today, all expiries
  const o = b.opt, S0 = a && a.price;
  if (o && o.chains && S0) {
    let cv = 0, pv = 0, cPrem = 0, pPrem = 0, cBuy = 0, cSell = 0, pBuy = 0, pSell = 0; const legs = [];
    for (const dt of o.dates) { const ch = o.chains[dt]; if (!ch || yearsTo(dt) * 365 < 5) continue;   // contracts ending this week are day-trading noise
      for (const [type, list] of [["C", ch.calls], ["P", ch.puts]]) for (const x of list) {
        if (!x.vol || x.K < S0 * 0.75 || x.K > S0 * 1.25) continue;   // deep in/out of the money prints are mostly spreads and swaps
        const prem = x.vol * (x.lastP || 0) * 100, sp = x.ask > 0 && x.bid > 0 ? x.ask - x.bid : null;
        const side = sp && x.lastP ? (x.lastP >= x.ask - sp / 4 ? 1 : x.lastP <= x.bid + sp / 4 ? -1 : 0) : 0;
        if (type === "C") { cv += x.vol; cPrem += prem; if (side > 0) cBuy += x.vol; if (side < 0) cSell += x.vol; }
        else { pv += x.vol; pPrem += prem; if (side > 0) pBuy += x.vol; if (side < 0) pSell += x.vol; }
        legs.push({ type, date: dt, K: x.K, vol: x.vol, oi: x.oi, prem, side, last: x.lastP });
      } }
    cards.push(card("عقود اليوم: كول مقابل بوت (±25% من السعر، بدون عقود هالأسبوع)", `${n2(cv, 0)} · ${n2(pv, 0)}`, `البوت ÷ الكول ${n2(cv ? pv / cv : null, 2)} · قيمة الكول ${n2(cPrem / 1e6, 0)} مليون$ والبوت ${n2(pPrem / 1e6, 0)} مليون$`, { tone: cPrem > pPrem ? "up" : "down" }));
    cards.push(card("الكول: انشرى أو انباع؟ (تقدير)", `${n2(cBuy, 0)} شراء · ${n2(cSell, 0)} بيع`, "حسب آخر صفقة لكل عقد: عند سعر الطلب = شراء، عند العرض = بيع", { tone: tone(cBuy - cSell) }));
    cards.push(card("البوت: انشرى أو انباع؟ (تقدير)", `${n2(pBuy, 0)} شراء · ${n2(pSell, 0)} بيع`, "شراء البوت = تحوط أو رهان نزول · بيع البوت = ناس مستعدة تشتري السهم أرخص", { tone: tone(pSell - pBuy) }));
    // open interest change against yesterday's row
    const rows = (days[sym] || []).filter((r) => r.cOI && r.pOI), today = nyDay(Date.now());
    const prev = [...rows].reverse().find((r) => r.d < today), cur = rows.find((r) => r.d === today);
    if (prev && cur) cards.push(card("تغير العقود المفتوحة عن أمس", `كول ${pct(cur.cOI / prev.cOI - 1, 1)} · بوت ${pct(cur.pOI / prev.pOI - 1, 1)}`, `مقارنة بـ${prev.d} · ياهو يحدّث العقود المفتوحة صباح كل يوم`));
    else cards.push(card("تغير العقود المفتوحة عن أمس", "—", "يبدأ يطلع من بكرة: اللوحة تحفظ المجموع كل يوم بملف الملخص"));
    // biggest strikes today
    const top = legs.sort((x, y) => y.vol - x.vol).slice(0, 8);
    if (top.length) {
      const t = el("table", { className: "tbl" }, el("tr", {}, ...["العقد", "الانتهاء", "حجم اليوم", "مفتوحة", "جديد؟", "آخر صفقة", "قيمة اليوم"].map((x) => el("th", { textContent: x }))));
      for (const x of top) t.append(el("tr", {}, el("td", { textContent: `${x.type === "C" ? "كول" : "بوت"} ${n2(x.K, 0)}`, className: x.type === "C" ? "up" : "down" }), el("td", { textContent: dateOf(x.date) }),
        el("td", { textContent: n2(x.vol, 0) }), el("td", { textContent: n2(x.oi, 0) }), el("td", { textContent: x.oi && x.vol > x.oi ? "غالباً مراكز جديدة" : "" }),
        el("td", { textContent: x.side > 0 ? "عند الطلب (شراء)" : x.side < 0 ? "عند العرض (بيع)" : "بالنص" }), el("td", { textContent: n2(x.prem / 1e6, 1) + " مليون$" })));
      rowsOut.push(el("h3", { textContent: "أكثر العقود تداولاً اليوم (±25% من السعر، بدون عقود تنتهي خلال 5 أيام)" }), el("div", { style: "overflow:auto" }, t));
    }
  }
  // 4. short sellers, funds, insiders, analysts: one line each, with their delay
  const fv = a && a.fv, m = (mine.smart && mine.smart[sym]) || { r: [], i: [] };
  if (fv) cards.push(card("البائعين على المكشوف", fv.shortFloat || "—", `${fv.shortInt || ""} سهم · أيام التغطية ${fv.shortRatio || "—"} · فينفيز، مرتين بالشهر ومتأخرة قرابة أسبوع`));
  const ago90 = nyDay(Date.now() - 90 * DAY), buys = m.i.filter((r) => /buy|purchase/i.test(r.tx) && r.day >= ago90).length;
  const sold = m.i.filter((r) => /^sale$/i.test(r.tx) && r.day >= ago90).reduce((x, r) => x + (parseFloat(String(r.val).replace(/[^\d.]/g, "")) || 0), 0);
  cards.push(card("إدارة تسلا آخر 90 يوم", `${buys} شراء من السوق`, `بيع ${n2(sold / 1e6, 1)} مليون$، أغلبه ضرايب وتحويل خيارات · Form 4 خلال يومين`));
  if (smart && smart.funds) { const f = smart.funds; cards.push(card(`الصناديق النشطة (ربع ${f.asOf})`, `${f.active.filter((x) => x.side > 0).length} زادوا · ${f.active.filter((x) => x.side < 0).length} خففوا`, `13F كل ربع ومتأخرة لين 45 يوم · الجاي ${f.next}`)); }
  const r60 = m.r.filter((r) => r.day >= nyDay(Date.now() - 60 * DAY)), net = r60.reduce((x, r) => x + rateDir(r), 0);
  cards.push(card("المحللين آخر 60 يوم", (net > 0 ? "+" : "") + net, `${r60.filter((r) => rateDir(r) > 0).length} رفع · ${r60.filter((r) => rateDir(r) < 0).length} خفض · نفس اليوم`, { tone: tone(net) }));
  p.append(el("div", { className: "row3" }, ...cards), ...rowsOut,
    el("div", { className: "muted", textContent: "ياهو ما يقول مين اشترى ومين باع، فالأرقام المكتوب جنبها «تقدير» محسوبة من اتجاه السعر وآخر صفقة. أرقام الإدارة والصناديق والمحللين تفاصيلها تحت." }));
  return p;
}

// ------------------------------------------------------------- smart money --
// «الفلوس الذكية»: what the evidence says about how funds and analysts try to beat the market,
// and what of it shows for this stock: analyst changes and insider filings live from Finviz
// (kept small in mine.smart so the record grows past the 20 rows Finviz shows), 13F changes and
// ARK trades from research in smart.json. Every move after an event is read from Yahoo's daily closes.
let smart = null, smartAt = 0;
async function loadSmart(force) {
  if (smart && !force && Date.now() - smartAt < 30 * MIN) return smart;
  try { const r = await fetch("smart.json?t=" + Date.now(), { cache: "no-store" }); if (r.ok) { smart = await r.json(); smartAt = Date.now(); } } catch (e) { /* keep the last copy */ }
  return smart;
}
const insDay = (s) => { const t = Date.parse(String(s || "").replace(/'(\d\d)\b/, "20$1")); return Number.isFinite(t) ? new Date(t + 12 * HOUR).toISOString().slice(0, 10) : null; };
const rateDay = (s) => { const t = Date.parse(s || ""); return Number.isFinite(t) ? new Date(t + 12 * HOUR).toISOString().slice(0, 10) : null; };
function mergeSmart(s) {
  const f = box(s).fv && box(s).fv.v; if (!f) return;
  mine.smart = mine.smart || {}; const m = (mine.smart[s] = mine.smart[s] || { r: [], i: [] });
  let changed = false;
  const add = (list, rows, key, cap) => {
    const have = new Set(list.map(key));
    for (const r of rows || []) if (!have.has(key(r))) { list.push(r); have.add(key(r)); changed = true; }
    list.sort((x, y) => (x.day < y.day ? 1 : -1)); if (list.length > cap) list.length = cap;
  };
  add(m.r, (f._ratings || []).map((r) => ({ day: rateDay(r.d), act: r.act, who: r.who, rating: r.rating, target: r.target })).filter((r) => r.day), (r) => [r.day, r.who, r.act, r.target].join("|"), 150);
  add(m.i, (f._insiders || []).map((r) => ({ day: insDay(r.d), who: r.who, rel: r.rel, tx: r.tx, cost: r.cost, sh: r.sh, val: r.val, filed: r.filed })).filter((r) => r.day), (r) => [r.day, r.who, r.tx, r.sh].join("|"), 100);
  if (changed) saveMine();
}
// daily closes by New York day, for the move after a dated event
function closes(s) {
  const d = box(s).daily; if (!d || !d.t) return null;
  const days = [], c = [];
  d.t.forEach((t, i) => { if (Number.isFinite(d.c[i])) { days.push(nyDay(t * 1000)); c.push(d.c[i]); } });
  return { days, c };
}
function idxCloses() {
  if (!idx || !idx.t) return null; const m = new Map();
  idx.t.forEach((t, i) => Number.isFinite(idx.c[i]) && m.set(nyDay(t * 1000), idx.c[i])); return m;
}
// close on the event day (or the next trading day), n trading days later, and now
function after(cs, day, n, im) {
  if (!cs || !day) return null;
  const i = cs.days.findIndex((x) => x >= day); if (i < 0) return null;
  const j = i + n < cs.c.length ? i + n : null, p0 = cs.c[i], last = cs.c[cs.c.length - 1];
  const rel = (k) => { if (!im) return null; const a = im.get(cs.days[i]), b = im.get(cs.days[k]); return a && b ? cs.c[k] / p0 - b / a : null; };
  return { p0, day0: cs.days[i], pn: j != null ? cs.c[j] : null, mv: j != null ? cs.c[j] / p0 - 1 : null, ex: j != null ? rel(j) : null, now: last / p0 - 1 };
}
const tgtNum = (t) => { const m = String(t || "").match(/\$?([\d.]+)\s*(?:→\s*\$?([\d.]+))?/); return m ? { from: m[2] ? +m[1] : null, to: +(m[2] || m[1]) } : null; };
function rateDir(r) {
  if (/^upgrade/i.test(r.act)) return 1;
  if (/^downgrade/i.test(r.act)) return -1;
  const t = tgtNum(r.target);
  if (/^initiated|^resumed/i.test(r.act)) return /buy|outperform|overweight|accumulate/i.test(r.rating) ? 1 : /sell|underperform|underweight|reduce/i.test(r.rating) ? -1 : 0;
  if (t && t.from != null && t.to !== t.from) return t.to > t.from ? 1 : -1;
  return 0;
}
const DIRW = { 1: "إيجابي", "-1": "سلبي", 0: "محايد" };
const ACTW = { Upgrade: "رفع التوصية", Downgrade: "خفض التوصية", Initiated: "بدأ التغطية", Reiterated: "أكد التوصية", Resumed: "رجع للتغطية" };
const EVT = { "قوي": "up", "ضعيف": "down", "خف": "down", "ما فيه دليل": "down" };

function paintSmart(a) {
  const root = $("smart"); if (!root) return;
  if (!smart) { $("smartAt").textContent = "أجيب البحث…"; loadSmart().then(() => smart && paintSmart(analyze())); return; }
  $("smartAt").textContent = `آخر تحديث للبحث: ${smart.updated}. التغييرات الحية من فينفيز، والحركة بعدها من إغلاقات ياهو.`;
  root.replaceChildren();
  const cs = closes(sym), im = idxCloses(), price = a && a.price, m = (mine.smart && mine.smart[sym]) || { r: [], i: [] };
  const today = nyDay(Date.now()), ago = (n) => nyDay(Date.now() - n * DAY);

  // ---- analysts
  const rs = m.r.map((r) => Object.assign({}, r, { dir: rateDir(r), aft: after(cs, r.day, 20, im) }));
  const r60 = rs.filter((r) => r.day >= ago(60));
  const net = r60.reduce((x, r) => x + r.dir, 0);
  const grp = (d) => { const g = rs.filter((r) => r.dir === d && r.aft && r.aft.mv != null); const av = (k) => g.length ? g.reduce((x, r) => x + r.aft[k], 0) / g.length : null; return { n: g.length, mv: av("mv"), ex: g.every((r) => r.aft.ex != null) ? av("ex") : null }; };
  const gu = grp(1), gd = grp(-1);
  const latest = new Map(); for (const r of rs.filter((r) => r.day >= ago(180))) { const t = tgtNum(r.target); if (t && !latest.has(r.who)) latest.set(r.who, t.to); }
  const tg = [...latest.values()].sort((x, y) => x - y), med = tg.length ? (tg.length % 2 ? tg[(tg.length - 1) / 2] : (tg[tg.length / 2 - 1] + tg[tg.length / 2]) / 2) : null;
  const an = el("div", { className: "panel drv" }, el("h2", { textContent: "المحللين: وش غيّروا وكيف تحرك السهم بعدها" }),
    el("div", { className: "row3" },
      card("صافي التغييرات آخر 60 يوم", (net > 0 ? "+" : "") + net, `${r60.filter((r) => r.dir > 0).length} إيجابي · ${r60.filter((r) => r.dir < 0).length} سلبي · ${r60.filter((r) => !r.dir).length} محايد`, { tone: tone(net) }),
      card("وسيط آخر هدف لكل بنك (6 شهور)", med ? n2(med, 0) + "$" : "—", med && price ? `${pct(med / price - 1, 1)} عن السعر · ${tg.length} بنك · الأهداف متفائلة بالعادة` : `${tg.length} بنك`),
      card("بعد التغيير الإيجابي بـ20 يوم تداول", gu.n ? pct(gu.mv, 1) : "—", gu.n ? `متوسط ${gu.n} تغيير${gu.ex != null ? ` · مقابل S&P ${pct(gu.ex, 1)}` : ""}` : "ما فيه تغيير مضى عليه 20 يوم", { tone: tone(gu.mv) }),
      card("بعد التغيير السلبي بـ20 يوم تداول", gd.n ? pct(gd.mv, 1) : "—", gd.n ? `متوسط ${gd.n} تغيير${gd.ex != null ? ` · مقابل S&P ${pct(gd.ex, 1)}` : ""}` : "ما فيه تغيير مضى عليه 20 يوم", { tone: tone(gd.mv) })),
    el("div", { className: "muted", textContent: `العينة صغيرة (${rs.length} تغيير من ${rs.length ? rs[rs.length - 1].day : "—"})، فهي نمط هالسهم مو قاعدة. السجل يكبر لحاله كل ما فينفيز ينزل تغييرات جديدة.` }));
  if (rs.length) {
    const t = el("table", { className: "tbl" }, el("tr", {}, ...["التاريخ", "البنك", "وش سوّى", "التوصية", "الهدف", "الاتجاه", "بعد 20 يوم", "من يومها للحين"].map((h) => el("th", { textContent: h }))));
    for (const r of rs.slice(0, 25)) t.append(el("tr", {},
      el("td", { textContent: r.day }), el("td", { textContent: r.who }), el("td", { textContent: ACTW[r.act] || r.act }), el("td", { textContent: r.rating, style: "direction:ltr" }),
      el("td", { textContent: r.target || "—", style: "direction:ltr" }), el("td", { textContent: DIRW[r.dir], className: tone(r.dir) }),
      el("td", { textContent: r.aft && r.aft.mv != null ? pct(r.aft.mv, 1) : "—", className: r.aft ? tone(r.aft.mv) : "" }),
      el("td", { textContent: r.aft ? pct(r.aft.now, 1) : "—", className: r.aft ? tone(r.aft.now) : "" })));
    an.append(el("div", { style: "overflow:auto;max-height:420px" }, t));
  } else an.append(el("div", { className: "muted", textContent: "ما وصلت بيانات فينفيز بعد." }));

  // ---- insiders
  const ins = m.i.map((r) => {
    const exer = m.i.some((x) => x.who.toLowerCase() === r.who.toLowerCase() && /exercise/i.test(x.tx) && x.day <= r.day && x.day >= nyDay(Date.parse(r.day) - 10 * DAY));
    const kind = /buy|purchase/i.test(r.tx) ? "buy" : /proposed/i.test(r.tx) ? "notice" : /sale/i.test(r.tx) ? (exer ? "sellx" : "sell") : /exercise/i.test(r.tx) ? "exer" : "other";
    return Object.assign({}, r, { kind });
  });
  const KW = { buy: "شراء من السوق", sell: "بيع", sellx: "بيع بعد تحويل خيارات", notice: "إشعار بيع مسبق (Form 144)", exer: "تحويل خيارات لأسهم", other: "" };
  const num = (s) => parseFloat(String(s || "").replace(/[^\d.]/g, "")) || 0;
  const i90 = ins.filter((r) => r.day >= ago(90));
  const sold = i90.filter((r) => /^sell/.test(r.kind)).reduce((x, r) => x + num(r.val), 0), buys = ins.filter((r) => r.kind === "buy");
  const hist = (smart.insiderHistory || [])[0], ha = hist && after(cs, hist.date, 20, im), ha60 = hist && after(cs, hist.date, 60, im);
  const ip = el("div", { className: "panel drv" }, el("h2", { textContent: "المطّلعين (مدراء تسلا وأعضاء مجلسها)" }),
    el("div", { className: "row3" },
      card("شراء من السوق بالقائمة", String(buys.length), buys.length ? `آخره ${buys[0].who} ${buys[0].day}` : "ما فيه، كله بيع وتحويل خيارات", { tone: buys.length ? "up" : "" }),
      card("بيع آخر 90 يوم", sold ? n2(sold / 1e6, 1) + " مليون$" : "0", "أغلبه ضرايب وتحويل خيارات، والدراسات تقول ما يتنبأ"),
      hist && ha ? card(`آخر شراء حقيقي: ${hist.who} ${hist.date}`, pct(ha.mv, 1) + " بعد 20 يوم", `${hist.what}. إغلاق يومها ${n2(ha.p0)} · بعد 60 يوم ${ha60 && ha60.mv != null ? pct(ha60.mv, 1) : "—"} · للحين ${pct(ha.now, 1)}`, { tone: tone(ha.mv) }) : null),
    el("div", { className: "muted", textContent: "Form 4 يطلع خلال يومين عمل من الصفقة، وفينفيز يعرضه بعد ساعات من نزوله. العمود الأخير وقت النزول." }));
  if (ins.length) {
    const t = el("table", { className: "tbl" }, el("tr", {}, ...["الصفقة", "مين", "المنصب", "النوع", "الأسهم", "السعر", "القيمة $", "نزل"].map((h) => el("th", { textContent: h }))));
    for (const r of ins.slice(0, 20)) t.append(el("tr", { className: r.kind === "buy" ? "itm" : "" },
      el("td", { textContent: r.day }), el("td", { textContent: r.who }), el("td", { textContent: r.rel }), el("td", { textContent: KW[r.kind] || r.tx, className: r.kind === "buy" ? "up" : r.kind === "notice" ? "muted" : "" }),
      el("td", { textContent: r.sh }), el("td", { textContent: r.cost }), el("td", { textContent: r.val }), el("td", { textContent: r.filed || "", className: "muted" })));
    ip.append(el("div", { style: "overflow:auto;max-height:360px" }, t));
  }

  // ---- funds (13F, quarterly) and ARK
  const f = smart.funds;
  const q = f && cs ? (() => { const i0 = cs.days.findIndex((x) => x >= f.qStart), i1 = cs.days.findIndex((x) => x > f.asOf); const seg = cs.c.slice(i0, i1 < 0 ? undefined : i1); return seg.length ? { lo: Math.min(...seg), hi: Math.max(...seg), end: seg[seg.length - 1] } : null; })() : null;
  const fp = el("div", { className: "panel drv" }, el("h2", { textContent: "الصناديق من تقارير 13F (كل ربع، متأخرة)" }));
  if (f) {
    fp.append(el("div", { className: "verdict", textContent: `هذي مراكزهم بـ${f.asOf}، ونزلت لين ${f.filedBy}. ما تبين متى اشتروا داخل الربع ولا وش سووا بعده. الربع الجاي: ${f.nextNote}.` }),
      el("div", { className: "row3" },
        q ? card("مدى السعر بالربع اللي اشتروا أو باعوا فيه", `${n2(q.lo, 0)} إلى ${n2(q.hi, 0)}`, `إغلاق نهاية الربع ${n2(q.end)} · السعر الحين ${pct(price / q.end - 1, 1)} عنه`) : null,
        card("زادوا", String(f.active.filter((x) => x.side > 0).length), f.active.filter((x) => x.side > 0).map((x) => x.who.split(" (")[0]).join(" · "), { tone: "up" }),
        card("خففوا", String(f.active.filter((x) => x.side < 0).length), f.active.filter((x) => x.side < 0).map((x) => x.who.split(" (")[0]).join(" · "), { tone: "down" })),
      el("ul", {}, ...f.active.map((x) => el("li", { textContent: `${x.who}: ${x.move}${x.shares ? " إلى " + x.shares + " سهم" : ""}` }))),
      el("div", { className: "muted" }, f.big + " ", el("a", { href: f.bigSrc.url, target: "_blank", rel: "noopener", textContent: f.bigSrc.t }), " · ", el("a", { href: f.activeSrc.url, target: "_blank", rel: "noopener", textContent: f.activeSrc.t + " " + f.activeSrc.date })));
  }
  const ark = smart.arkTrades || [];
  if (ark.length) fp.append(el("h3", { textContent: "صفقات ARK المنشورة" }), el("ul", {}, ...ark.map((x) => { const af = after(cs, x.date, 0); return el("li", { textContent: `${x.date} ${x.fund}: ${x.side > 0 ? "شراء" : "بيع"} ${n2(x.shares, 0)} سهم (${x.why})${af ? ` · إغلاق يومها ${n2(af.p0)} والسعر الحين ${pct(af.now, 1)} عنه` : ""}` }); })),
    el("div", { className: "muted", textContent: "ملف ARK اليومي ما يفتح من شبكتك، فهذي من الأخبار." }));

  // ---- evidence: each method, how strong, and what it says now
  const cl = cs ? cs.c : [], mom = cl.length > 253 ? cl[cl.length - 22] / cl[cl.length - 253] - 1 : null;
  const o = (a && a.opt) || {};
  const liveOf = {
    insider: () => `الحين: ${buys.length ? "فيه شراء من السوق" : "ما فيه شراء من السوق"} · بيع آخر 90 يوم ${n2(sold / 1e6, 1)} مليون$`,
    analyst: () => `الحين: صافي آخر 60 يوم ${net > 0 ? "+" : ""}${net}`,
    momentum: () => `الحين: عائد 12 شهر بدون آخر شهر ${pct(mom, 1)} · السعر ${a && a.sma200 ? pct(price / a.sma200 - 1, 1) : "—"} عن متوسط 200`,
    vrp: () => `الحين: IV العقود الطويلة ${pct(o.leapsIV, 1).replace("+", "")} و30 يوم ${pct(o.iv30, 1).replace("+", "")} مقابل التذبذب التاريخي 30 يوم ${pct(a && a.hv30, 1).replace("+", "")}${a && o.leapsIV && a.hv30 ? (o.leapsIV < a.hv30 ? " · الضمني أقل" : " · الضمني أعلى") : ""}`,
    short: () => `الحين: ${(a && a.fv && a.fv.shortFloat) || "—"} من الأسهم المتاحة`,
    "13f": () => f ? `آخر تقرير ${f.asOf}، الجاي ${f.next}` : "",
  };
  const ev = el("div", { className: "panel drv" }, el("h2", { textContent: "طرق الصناديق والمحللين: وش يثبت منها" }));
  for (const x of smart.methods || []) ev.append(el("div", { className: "item" },
    el("b", { textContent: x.name + " " }), el("span", { className: EVT[x.ev] || "", textContent: `· الدليل ${x.ev}` }), el("span", { className: "muted", textContent: ` · التأخير ${x.delay}` }),
    el("div", { textContent: x.what }), el("div", { className: "muted", textContent: x.nums }),
    el("div", { className: "next", textContent: "لخطتك: " + x.plan + (liveOf[x.id] ? " · " + liveOf[x.id]() : "") }),
    el("div", { className: "muted" }, ...(x.src || []).flatMap((s, k) => [k ? " · " : "", el("a", { href: s.url, target: "_blank", rel: "noopener", textContent: `${s.t} (${s.date})` })]))));
  root.append(flowPanel(a), lab7Panel(a), an, ip, fp, ev);
}

// ------------------------------------------------------------------ tabs --
const GROUPS = { board: [["board", "اللوحة"]], links: [["links", "البيانات المرتبطة"]], opts: [["options", "الأوبشنز"], ["calc", "حاسبة المضاعف"]],
  res: [["priced", "وش مسعّر السوق"], ["smart", "الفلوس الذكية"], ["signals", "الأفكار المختبرة"], ["falls", "تاريخ النزلات"], ["funds", "الصناديق والفرص"]],
  me: [["mine", "بصمتي"], ["reading", "المقالات والأخبار"], ["settings", "الإعدادات"]] };
const groupOf = (name) => Object.keys(GROUPS).find((g) => GROUPS[g].some((x) => x[0] === name)) || "board";
function showTab(name) {
  const g = groupOf(name), sub = $("tabsSub");
  for (const b of document.querySelectorAll("#tabsMain button")) b.classList.toggle("on", b.dataset.g === g);
  if (GROUPS[g].length > 1) {
    sub.replaceChildren(...GROUPS[g].map(([id, ar]) => el("button", { className: id === name ? "on" : "", textContent: ar, onclick: () => showTab(id) })));
    sub.classList.remove("hide");
  } else sub.classList.add("hide");
  lastSub[g] = name;
  for (const s of document.querySelectorAll(".tab")) s.classList.toggle("on", s.id === "tab-" + name);
  try { localStorage.setItem("stocksTab", name); } catch (e) { /* private mode */ }
  if (name === "calc") { paintCalcChoices(analyze(), true); calc(); }
  if (name === "mine") paintMine();
  if (name === "reading") paintArticles();
  if (name === "priced") paintPriced(analyze());
  if (name === "smart") paintSmart(analyze());
  if (name === "falls") paintFalls(analyze());
  if (name === "funds") paintFunds(analyze());
  if (name === "links") { paintLinks(analyze()); if (!params) loadParams().then(() => paintLinks(analyze())); }
  if (name === "signals") paintSignals(analyze());
}
const lastSub = {};
for (const b of document.querySelectorAll("#tabsMain button")) b.onclick = () => showTab(lastSub[b.dataset.g] || GROUPS[b.dataset.g][0][0]);
$("refresh").onclick = () => tick(true);

async function loadCache() {
  const c = await kv("cache:" + sym).catch(() => null);
  const hc = await kv("hist:" + sym).catch(() => null); if (hc && hc.c) box(sym).hist = hc;
  if (c) { const b = box(sym); Object.assign(b, { daily: c.daily && c.daily.snap ? null : c.daily, intra: c.intra, fv: c.fv, news: c.news }); if (c.mkt) Object.assign(mkt, c.mkt); if (c.idx) idx = c.idx; if (c.opt && c.opt.sum) b.sum = c.opt.sum; }
}
function paintAll() { paintTickers(); paint(); paintMine(); paintArticles(); $("rate").value = mine.settings.rate || 4; }

// ------------------------------------------------------------------ start --
(async function start() {
  if (TEST) $("testNote").classList.remove("hide");
  await loadAll();
  sym = mine.tickers.includes(sym) ? sym : mine.tickers[0];
  await loadCache();
  await loadSnap(); useSnap();
  await loadPriced();
  loadSmart(); loadFunds(); loadLab();
  mergeSmart(sym);
  await paintFolder();
  paintAll();
  if (innerWidth < 600) { if ($("indFold")) $("indFold").open = false; for (const k of ["الحساب كامل وأضواء السوق", "صفقة الحدث القادمة"]) foldOpen[k] ??= false; paint(); }
  try { const lt = localStorage.getItem("stocksTab"); if (lt && $("tab-" + lt)) showTab(lt); } catch (e) { /* private mode */ }
  paintBridge();
  window.postMessage({ sbridge: "ping" }, location.origin);
  setTimeout(() => { if (!bridgeV) paintBridge(); }, 2500);
  setInterval(() => tick(), 20000);
  setInterval(() => { if (!busy) paint(); }, MIN);           // keep "ago" labels and stale colours current
  window.addEventListener("pagehide", () => { saveDays(true); });
})();
