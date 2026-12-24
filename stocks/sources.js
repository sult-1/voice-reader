// Where the numbers come from. Every function takes get(url) -> {status, text} so the same
// code runs through the Tampermonkey bridge on the page, or through a plain fetch in a test.
// Fixed order of sources: Yahoo Finance (prices, history, option chains), Finviz (short
// interest, beta, earnings date and the rest of its snapshot), Google News and Yahoo RSS (news).

const Y = "https://query1.finance.yahoo.com";

async function json(get, url) {
  const r = await get(url);
  if (r.status !== 200) throw new Error(`${r.status} ${url.split("?")[0]}`);
  return JSON.parse(r.text);
}

/** Yahoo chart: candles plus the quote block (price, previous close, volume, times). */
export async function chart(get, sym, range = "2y", interval = "1d", prePost = false) {
  const o = await json(get, `${Y}/v8/finance/chart/${encodeURIComponent(sym)}?range=${range}&interval=${interval}&includePrePost=${prePost}&events=div%2Csplit`);
  const res = o.chart && o.chart.result && o.chart.result[0];
  if (!res) throw new Error("ياهو ما رجّع بيانات لـ " + sym);
  const q = (res.indicators && res.indicators.quote && res.indicators.quote[0]) || {};
  return { meta: res.meta, t: res.timestamp || [], o: q.open || [], h: q.high || [], l: q.low || [], c: q.close || [], v: q.volume || [] };
}

/** Every daily close Yahoo has (TSLA: from July 2010), split-adjusted, only day and close kept. */
export async function history(get, sym) {
  const o = await json(get, `${Y}/v8/finance/chart/${encodeURIComponent(sym)}?period1=0&period2=${Math.floor(Date.now() / 1000)}&interval=1d&events=split`);
  const res = o.chart && o.chart.result && o.chart.result[0];
  if (!res || !res.timestamp) throw new Error("ياهو ما رجّع التاريخ الكامل لـ " + sym);
  const c = res.indicators.quote[0].close, t = [], cl = [];
  res.timestamp.forEach((x, i) => { if (Number.isFinite(c[i])) { t.push(x); cl.push(Math.round(c[i] * 100) / 100); } });
  if (res.meta && res.meta.dataGranularity && res.meta.dataGranularity !== "1d") throw new Error("ياهو رجّع بيانات شهرية بدل اليومية");
  return { t, c: cl };
}

let crumb = null;
async function getCrumb(get, fresh = false) {
  if (crumb && !fresh) return crumb;
  let r = await get(`${Y}/v1/test/getcrumb`);
  if (r.status !== 200 || !r.text || r.text.length > 40 || /[<{]/.test(r.text)) {
    await get("https://fc.yahoo.com/").catch(() => {});            // sets Yahoo's cookie, then try again
    r = await get(`${Y}/v1/test/getcrumb`);
  }
  if (r.status !== 200 || !r.text || r.text.length > 40) throw new Error("ياهو ما أعطى مفتاح السلسلة (crumb)");
  return (crumb = r.text.trim());
}
async function optionsUrl(get, url) {
  for (let i = 0; i < 2; i++) {
    const c = await getCrumb(get, i > 0);
    const r = await get(url + (url.includes("?") ? "&" : "?") + "crumb=" + encodeURIComponent(c));
    if (r.status === 401) continue;
    if (r.status !== 200) throw new Error(`${r.status} options`);
    const res = JSON.parse(r.text).optionChain.result[0];
    if (!res) throw new Error("ياهو ما رجّع سلسلة");
    return res;
  }
  throw new Error("ياهو رفض مفتاح السلسلة");
}
/** List of expiry dates (unix seconds) and Yahoo's quote block (beta, averages, earnings...). */
export async function optionDates(get, sym) {
  const res = await optionsUrl(get, `${Y}/v7/finance/options/${encodeURIComponent(sym)}`);
  return { dates: res.expirationDates || [], quote: res.quote || {}, first: res.options && res.options[0] };
}
/** One expiry's calls and puts. */
export async function optionChain(get, sym, date) {
  const res = await optionsUrl(get, `${Y}/v7/finance/options/${encodeURIComponent(sym)}?date=${date}`);
  const o = (res.options && res.options[0]) || { calls: [], puts: [] };
  const slim = (x) => ({ K: x.strike, bid: x.bid ?? null, ask: x.ask ?? null, lastP: x.lastPrice ?? null, iv: x.impliedVolatility ?? null,
    oi: x.openInterest ?? 0, vol: x.volume ?? 0, lt: x.lastTradeDate ?? null });
  return { date, calls: (o.calls || []).map(slim), puts: (o.puts || []).map(slim), quote: res.quote || {} };
}

/** Finviz snapshot table as label -> text. */
export async function finviz(get, sym) {
  const r = await get(`https://finviz.com/quote.ashx?t=${encodeURIComponent(sym)}&p=d`);
  if (r.status !== 200) throw new Error(`${r.status} finviz`);
  const doc = new DOMParser().parseFromString(r.text, "text/html");
  let tds = [...doc.querySelectorAll("table.snapshot-table2 td")];
  if (!tds.length) tds = [...doc.querySelectorAll("td.snapshot-td2, td.snapshot-td2-cp")];
  const out = {};
  for (let i = 0; i + 1 < tds.length; i += 2) out[tds[i].textContent.trim()] = tds[i + 1].textContent.trim();
  if (!Object.keys(out).length) throw new Error("فينفيز غيّر شكل صفحته");
  // analyst rating changes and insider filings on the same page (kept apart from the label -> text pairs)
  const tables = [...doc.querySelectorAll("table")];
  const cells = (tr) => [...tr.cells].map((c) => c.textContent.replace(/\s+/g, " ").trim());
  const rt = tables.filter((t) => /^Date\s*Action/.test((t.rows[0] && t.rows[0].textContent.trim()) || "")).pop();
  if (rt) out._ratings = [...rt.rows].slice(1).map((tr) => {
    const c = cells(tr), who = tr.cells[2] && tr.cells[2].cloneNode(true);
    if (who) who.querySelectorAll("span,img").forEach((x) => x.remove());   // the logo letter in front of the name
    return { d: c[0], act: c[1], who: who ? who.textContent.trim() : c[2], rating: c[3], target: c[4] };
  }).filter((r) => r.d && Date.parse(r.d));
  const it = tables.filter((t) => /^Insider Trading/.test((t.rows[0] && t.rows[0].textContent.trim()) || "")).pop();
  if (it) out._insiders = [...it.rows].slice(1).map((tr) => {
    const c = cells(tr);
    return { who: c[0], rel: c[1], d: c[2], tx: c[3], cost: c[4], sh: c[5], val: c[6], filed: c[8] };
  }).filter((r) => r.who && r.tx);
  return out;
}

/** News from Google News and Yahoo RSS, newest first. */
export async function news(get, sym, words) {
  const urls = [
    `https://news.google.com/rss/search?q=${encodeURIComponent((words || sym) + " when:3d")}&hl=en-US&gl=US&ceid=US:en`,
    `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(sym)}&region=US&lang=en-US`,
  ];
  const items = [], errs = [];
  for (const u of urls) {
    try {
      const r = await get(u);
      if (r.status !== 200) throw new Error(r.status);
      const doc = new DOMParser().parseFromString(r.text, "text/xml");
      for (const it of doc.querySelectorAll("item")) {
        const g = (n) => (it.querySelector(n) || {}).textContent || "";
        const link = g("link").trim();
        if (!/^https:\/\//.test(link)) continue;
        items.push({ title: g("title").trim(), link, src: g("source").trim() || (u.includes("yahoo") ? "Yahoo" : ""), t: Date.parse(g("pubDate")) || 0 });
      }
    } catch (e) { errs.push(u.includes("google") ? "أخبار قوقل" : "أخبار ياهو"); }
  }
  const seen = new Set();
  const out = items.filter((x) => { const k = x.title.toLowerCase().slice(0, 70); if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => b.t - a.t).slice(0, 40);
  return { items: out, errs };
}

/** The title of any article page (for the articles list). */
export async function pageTitle(get, url) {
  const r = await get(url, { article: true });
  if (r.status !== 200) throw new Error(r.status);
  const doc = new DOMParser().parseFromString(r.text, "text/html");
  const m = (p) => (doc.querySelector(`meta[property="${p}"],meta[name="${p}"]`) || {}).content;
  return { title: (m("og:title") || doc.title || "").trim(), desc: (m("og:description") || m("description") || "").trim() };
}

/** A Polymarket event's buckets (e.g. deliveries 475k to 500k) with their odds, normalised to add up to 1. */
export async function polymarket(get, slug) {
  const r = await get(`https://gamma-api.polymarket.com/events?slug=${encodeURIComponent(slug)}`);
  if (r.status !== 200) throw new Error(`${r.status} polymarket`);
  const ev = JSON.parse(r.text)[0];
  if (!ev || !ev.markets) throw new Error("بولي ماركت ما رجّع السوق");
  const mid = (t) => {
    const n = (t.match(/\d+(\.\d+)?/g) || []).map(Number);
    if (/^</.test(t.trim())) return n[0] - 10;
    if (/\+\s*$/.test(t.trim())) return n[0] + 12.5;
    return n.length >= 2 ? (n[0] + n[1]) / 2 : n[0];
  };
  const buckets = ev.markets.map((m) => {
    let p = null;
    try { p = Number(JSON.parse(m.outcomePrices)[0]); } catch (e) { p = Number(m.lastTradePrice); }
    return { title: m.groupItemTitle || m.question, p, mid: mid(m.groupItemTitle || ""), vol: Number(m.volume) || 0, closed: !!m.closed };
  }).filter((b) => Number.isFinite(b.p) && Number.isFinite(b.mid)).sort((a, b) => a.mid - b.mid);
  const sum = buckets.reduce((s, b) => s + b.p, 0);
  if (!sum) throw new Error("بولي ماركت بدون أسعار");
  for (const b of buckets) b.p /= sum;
  const mean = buckets.reduce((s, b) => s + b.p * b.mid, 0);
  const top = buckets.reduce((a, b) => (b.p > a.p ? b : a));
  return { mean, top, buckets, vol: buckets.reduce((s, b) => s + b.vol, 0), title: ev.title, closed: !!ev.closed };
}
