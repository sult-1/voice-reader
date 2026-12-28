// Checking one book: is it on his list already, is there a free and complete copy that its author,
// a university or its publisher offers, and how new is it. Nothing here trusts what Gemini said:
// a book passes only on what its own page, its PDF and the open catalogues show.
export const DAY = () => new Date().getFullYear();
export const norm = (t) => String(t || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, " and ").replace(/['’`]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const SMALL = new Set("a an the of and in on to for with by from at as is its".split(" "));
export const mainTitle = (t) => { const s = String(t || "").replace(/\s*[(（].*?[)）]\s*/g, " "); const m = s.split(/\s*[:：]\s+|\s+[—–-]\s+/)[0]; return norm(m).split(" ").length >= 2 || m.length > 8 ? m : s; };
export const tokens = (t) => norm(t).split(" ").filter((w) => w && !SMALL.has(w));
const bare = (t) => norm(t).replace(/^(?:the|a|an) /, "");
export const surname = (a) => { const s = String(a || "").replace(/\b(jr|sr|ii|iii|iv|phd|md)\b\.?/gi, "").replace(/\s+V\.?$/, "").replace(/[\s,]+$/, "").trim(); const x = s.includes(",") ? s.split(",")[0] : s.split(/\s+/).pop(); return norm(x || ""); };

// ------------------------------------------------------------- his list --
/** Is this book on the list text already? The whole main title must be there; a short title also needs an author's name near it. */
export function onList(book, list) {
  const L = " " + norm(list) + " ", t = bare(mainTitle(book.t));
  if (!t) return false;
  const names = (book.a || []).map(surname).filter((s) => s.length > 2);
  const long = t.split(" ").length >= 4;
  for (let i = L.indexOf(" " + t + " "); i >= 0; i = L.indexOf(" " + t + " ", i + 1)) {
    if (long) return true;
    const near = L.slice(Math.max(0, i - 250), i + t.length + 250);
    if (names.some((n) => near.includes(" " + n + " "))) return true;
  }
  return false;
}
export function lastNumber(list) {
  let n = 0;
  for (const l of String(list || "").split("\n")) { const m = /^[^\p{L}\p{N}]{0,10}(\d{1,3})(?=[\s.*|✅)\-:،]|\p{L})/u.exec(l); if (m && +m[1] > n && +m[1] <= n + 40) n = +m[1]; }
  return n;
}

// ------------------------------------------------------------ addresses --
const PIRATE = /(?:^|\.)(?:oceanofpdf|libgen|library\.lol|z-?lib(?:rary)?|b-ok|1lib|pdfdrive|annas-archive|scribd|vdoc|dokumen|epdf|ebin|pdfcoffee|studocu|coursehero|docplayer|vdocuments?|dokodok|sci-hub|ebookee|avaxhome|freecomputerbooks|allitebooks|slideshare|academia|researchgate|kupdf|silo|idoc|doku|pdfroom|bookzz|booksc|ebook-?hunter|foxgreat|wowebook|issuu|yumpu|4shared|mediafire|mega|dropbox|telegram|t)\.(?:[a-z]{2,6})(?:\.[a-z]{2})?$/i;
const SHOP = /(?:^|\.)(?:amazon|barnesandnoble|ebay|abebooks|goodreads|walmart|bookshop|google|wikipedia|reddit|youtube|facebook|x|twitter)\.[a-z.]{2,6}$/i;
const ACADEMIC = /\.(?:edu|gov|mil)(?:\.[a-z]{2})?$|\.ac\.[a-z]{2}$|(?:^|\.)(?:uni-[a-z-]+|tu-[a-z-]+|ethz|epfl|unibe|uzh|unige|kth|chalmers|lth|liu|uio|ntnu|uu|tudelft|uva|rug|kuleuven|ugent|helsinki|aalto|polytechnique|ens|univ-[a-z-]+|mpg|cern|inria|cnrs|mit|sissa|unimi|unipd|polimi|ucm|upc|toronto|ubc|utoronto|mcgill|uwaterloo|ualberta|sfu)\.[a-z]{2,3}$/i;
const OPENPUB = /(?:^|\.)(?:openstax\.org|openbookpublishers\.com|oapen\.org|doabooks\.org|ubiquitypress\.com|press\.lse\.ac\.uk|uclpress\.co\.uk|discovery\.ucl\.ac\.uk|nap\.edu|nap\.nationalacademies\.org|ncbi\.nlm\.nih\.gov|libretexts\.org|pressbooks\.pub|pressbooks\.bccampus\.ca|opentextbc\.ca|ocw\.mit\.edu|openlearninglibrary\.mit\.edu|direct\.mit\.edu|arxiv\.org|frontiersin\.org|scholarworks\.[a-z.]+|vtechworks\.lib\.vt\.edu|milneopentextbooks\.org|open\.umn\.edu|bookdown\.org|fao\.org|who\.int|usgs\.gov|nist\.gov|nasa\.gov|ipcc\.ch|language-sciencepress\.org|langsci-press\.org|ecampusontario\.pressbooks\.pub|oercommons\.org|aimath\.org|worldscientific\.com|iopscience\.iop\.org)$/i;
export const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch (e) { return ""; } };
export const kind = (u) => { const h = host(u); return !h ? "bad" : PIRATE.test(h) ? "pirate" : SHOP.test(h) ? "shop" : OPENPUB.test(h) ? "open" : ACADEMIC.test(h) ? "academic" : "other"; };
const site = (u) => host(u).split(".").slice(/\.(?:ac|co|edu|gov|org)\.[a-z]{2}$/.test(host(u)) ? -3 : -2).join(".");
export function ownedBy(u, authors) {   // the author's own page: a surname in the site's name or a folder. A surname in the file's own name proves nothing, anyone can keep a copy
  let s = ""; try { const x = new URL(u); s = norm(decodeURIComponent(x.hostname + " " + x.pathname.replace(/\/[^/]*\.\w{2,5}$/, "/").split("/").slice(0, 4).join(" "))).replace(/ /g, ""); } catch (e) { return false; }
  return (authors || []).map(surname).some((n) => n.length >= 4 && s.includes(n.replace(/ /g, "").slice(0, 9)));
}

// ----------------------------------------------------------------- text --
const FREE = /creative commons|\bcc[- ]by\b|\bcc0\b|open access|open[- ]source (?:text)?book|freely (?:available|download|accessible)|free(?:ly)? (?:to )?(?:download|online|pdf|electronic|copy|version|textbook|book)|free of charge|without (?:any )?charge|available (?:for )?free|for (?:your )?(?:own )?personal use|(?:permission|agreement|courtesy|consent) (?:of|from|with) (?:the |our )?(?:publisher|press|cambridge|springer|princeton|mit press|oxford|cup|oup)|(?:cambridge|springer|princeton|mit press|oxford)[^.]{0,60}(?:kindly|agreed|allow|permi)|gnu free documentation|public domain/i;
const LICENCE = /creative commons|creativecommons\.org|\bcc[- ]by(?:[- ](?:nc|sa|nd))*\b|\bcc0\b|gnu free documentation|open access (?:book|publication|title)|this (?:book|work|title) is (?:published )?open access/i;
const SAMPLE = /\b(?:sample chapters?|excerpt from|this excerpt|preview only|table of contents only|look inside)\b/i;
/** Share of the main title's words that stand in this text. */
export function titleIn(title, text) { const T = " " + norm(text) + " ", w = tokens(mainTitle(title)); if (!w.length) return 0; return w.filter((x) => T.includes(" " + x + " ") || (x.length > 5 && T.replace(/ /g, "").includes(x))).length / w.length; }
export const authorIn = (authors, text) => { const T = norm(text).replace(/ /g, ""); return (authors || []).map(surname).some((n) => n.length > 2 && T.includes(n.replace(/ /g, ""))); };
/** Years the book itself prints: copyright lines, editions, versions and dates on its first pages. */
export function yearsIn(text) {
  const now = DAY(), out = [];
  const t = String(text || "").replace(/\s+/g, " ");
  const add = (y, w) => { y = +y; if (y >= 1950 && y <= now + 1) out.push({ y, w }); };
  for (const m of t.matchAll(/(?:©|\(c\)|copyright)[^.]{0,80}?((?:19|20)\d\d)(?:\s*[,–-]\s*((?:19|20)\d\d))*/gi)) for (const y of m[0].match(/(?:19|20)\d\d/g) || []) add(y, "حقوق النشر");
  for (const m of t.matchAll(/(?:first|second|third|fourth|fifth|sixth|\d+(?:st|nd|rd|th)|revised|corrected|online|electronic)[^.]{0,20}(?:edition|published|printing|version)[^.]{0,40}?((?:19|20)\d\d)/gi)) add(m[1], "الطبعة");
  for (const m of t.matchAll(/(?:version|draft|updated|revised|revision|edition|published|compiled|release)[^.]{0,40}?((?:19|20)\d\d)/gi)) add(m[1], "الإصدار");
  for (const m of t.slice(0, 5000).matchAll(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,? (?:\d{1,2}(?:st|nd|rd|th)?,? )?((?:19|20)\d\d)\b/gi)) add(m[1], "التاريخ");
  for (const m of t.slice(0, 5000).matchAll(/\b((?:19|20)\d\d)-\d\d-\d\d\b/g)) add(m[1], "التاريخ");
  return out;
}
/** Last page number the table of contents reaches (0 = no contents seen). */
export function contentsEnd(lines) {
  let run = [], best = [];
  for (const l of lines) {
    const m = /^(?=.*\p{L}{3}).*?[\s.·…]+(\d{1,4})\s*$/u.exec(l); if (!m) continue;
    const n = +m[1], last = run.length ? run[run.length - 1] : 0;
    if (n >= last && n <= last + 120) run.push(n); else if (n < last - 5 && n < 30) { if (run.length > best.length) best = run; run = [n]; }
  }
  if (run.length > best.length) best = run;
  return best.length >= 8 ? best[best.length - 1] : 0;
}
export function decode(buf, headers) {
  const m = /charset=["']?([\w-]+)/i.exec(headers || ""); const u8 = new Uint8Array(buf || new ArrayBuffer(0));
  try { return new TextDecoder(m ? m[1] : "utf-8").decode(u8); } catch (e) { return new TextDecoder().decode(u8); }
}
export const isPdf = (buf) => { if (!buf || buf.byteLength < 8) return false; const s = String.fromCharCode(...new Uint8Array(buf, 0, Math.min(1024, buf.byteLength))); return s.includes("%PDF-"); };
/** The PDF links of a book's page, the likeliest first. */
export function pdfLinks(html, base, title) {
  const doc = new DOMParser().parseFromString(html, "text/html"), out = new Map();
  const w = tokens(mainTitle(title));
  const add = (href, text, extra) => {
    let u; try { u = new URL(href, base); } catch (e) { return; }
    if (!/^https?:$/.test(u.protocol)) return; u.hash = "";
    const s = norm(decodeURIComponent(u.pathname.replace(/%(?![0-9a-f]{2})/gi, "%25")) + " " + text), p = u.pathname.toLowerCase();
    let v = extra || 0;
    if (/\.pdf$/.test(p)) v += 5; else if (/\/pdf\b|format=pdf|type=pdf|\bdownload\b|viewcontent|bitstream/i.test(u.href)) v += 3; else if (/\bpdf\b/i.test(text)) v += 2; else return;
    v += w.filter((x) => s.includes(x)).length * 1.5;
    if (/\b(?:full|whole|complete|entire|book|all chapters|single)\b/i.test(text + " " + p)) v += 3;
    if (/chapter|\bch\d|lecture|slides?|errata|solution|syllabus|homework|problem|exercise|contents|appendi|flyer|review|sample|index|cover|poster|\bcv\b/i.test(text + " " + p)) v -= 5;
    if ((out.get(u.href) || { v: -99 }).v < v) out.set(u.href, { u: u.href, v });
  };
  for (const m of doc.querySelectorAll("meta[name='citation_pdf_url']")) add(m.content, "pdf full book", 6);
  for (const a of doc.querySelectorAll("a[href]")) add(a.getAttribute("href"), (a.textContent || "") + " " + (a.title || "") + " " + (a.getAttribute("aria-label") || ""));
  return [...out.values()].filter((x) => x.v > 0).sort((a, b) => b.v - a.v).map((x) => x.u);
}
const NOTPART = /slides?|homework|project|solution|errata|syllabus|exam|quiz|assignment|figures?\b|\bcode\b|cover|poster|flyer|\bcv\b|review|advert|order|licen[cs]e|instructor|whole book|full book|complete book|entire/i;
const NUMW = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];
const digits = (t) => String(t).replace(/(chapter|ch|part|lecture)([\s_-]+)([a-z]+)/gi, (m, a, b, w) => { const n = NUMW.indexOf(w.toLowerCase()); return n > 0 ? a + b + n : m; });
const fileOf = (u) => decodeURIComponent(u.split("/").pop().split("?")[0].replace(/%(?![0-9a-f]{2})/gi, "%25"));
/** A book its author published as one PDF per chapter: the chapter files in reading order (empty when the page isn't that). */
export function chapterLinks(html, base) {
  const doc = new DOMParser().parseFromString(html, "text/html"), out = [], seen = new Map();
  let i = 0;
  for (const a of doc.querySelectorAll("a[href]")) {
    let u; try { u = new URL(a.getAttribute("href"), base); } catch (e) { continue; }
    if (!/^https?:$/.test(u.protocol) || !(/\.pdf$/i.test(u.pathname) || /[?&]type=pdf|format=pdf/i.test(u.search))) continue;
    u.hash = ""; const file = decodeURIComponent(u.pathname.split("/").pop().replace(/%(?![0-9a-f]{2})/gi, "%25")), text = (a.textContent || "").replace(/\s+/g, " ").trim();
    const old = seen.get(u.href); if (old && !old.own && /^(?:chapter|part|lecture|appendix)\b/i.test(text)) { old.t = text; old.own = true; }
    if (old || NOTPART.test(text + " " + file.replace(/[_-]/g, " "))) continue;
    const box = a.closest("td, li, p, tr, div"), near = box ? (box.textContent || "").replace(/\s+/g, " ").trim() : "";
    const num = (t) => { const m = /^\W*(?:chapter|ch\.?|part|lecture|section)?\s*(\d{1,3})\b(?!\s*(?:mb|kb|pages))/i.exec(digits(t)); return m ? +m[1] : null; };
    let n = num(text); if (n == null) n = num(near); if (n == null) { const m = /(?:^|ch(?:apter|ap)?[_\- ]?|[_\- ])0*(\d{1,2})(?=[_\-. ]|$)/i.exec(digits(file.replace(/\.pdf$/i, ""))); n = m ? +m[1] : null; }
    const named = /^[\p{L}\p{N}]/u.test(text) && !/^(?:pdf|download|link|here|\[?pdf\]?)$/i.test(text); seen.set(u.href, out[out.length] = { u: u.href, own: named, t: named ? text : near.slice(0, 90) || file, n, i: i++, h: u.hostname });
  }
  // the files of one book sit on one host
  const by = {}; for (const x of out) (by[x.h] = by[x.h] || []).push(x);
  let L = Object.values(by).sort((a, b) => b.length - a.length)[0] || [];
  if (L.length < 4) return [];
  // when the chapters share one naming ("BookCh1", "BookCh2"…), the page's other files (papers, handouts) are not the book
  const fam = {}; for (const x of L) { const f = digits(fileOf(x.u)).replace(/\.pdf$/i, "").replace(/\[[^\]]*\]/g, ""), d = f.match(/\d+/g), k = f.toLowerCase().replace(/\d+/g, "").replace(/[\s_-]+/g, "-"); x.k = k; if (d) (fam[k] = fam[k] || []).push({ x, d: +d[d.length - 1] }); }
  const F = Object.entries(fam).sort((p, q) => q[1].length - p[1].length)[0];
  if (F && F[1].length >= 5) {
    const v = F[1].map((o) => o.d), stem = F[0].replace(/-?ch(?:apter|ap)?-?$/, "");
    if (new Set(v).size === v.length && Math.max(...v) - Math.min(...v) < v.length + 3) {
      const tail = stem.length >= 12 ? L.filter((x) => x.k !== F[0] && x.k.startsWith(stem) && /appendi|glossary|index|references|bibliograph/.test(x.k)) : [];
      return [...F[1].sort((p, q) => p.d - q.d).map((o) => (o.x.own && !/\.pdf$/i.test(o.x.t) ? o.x : { ...o.x, t: "Chapter " + o.d })), ...tail].map((x) => ({ u: x.u, t: x.t.slice(0, 100) }));
    }
  }
  const nums = L.filter((x) => x.n != null), firstN = L.findIndex((x) => x.n != null);
  if (nums.length >= L.length * 0.6 && new Set(nums.map((x) => x.n)).size >= nums.length * 0.7) {
    const back = /appendi|index|bibliograph|references|glossary|afterword/i;
    const key = (x, k) => x.n != null && !back.test(x.t) ? x.n : back.test(x.t) || k > firstN + nums.length / 2 ? 1000 + x.i / 1000 : -1 + x.i / 1000;
    L = L.map((x, k) => ({ x, k: key(x, k) })).sort((a, b) => a.k - b.k || a.x.i - b.x.i).map((o) => o.x);
  }
  return L.map(({ u, t }) => ({ u, t: t.slice(0, 100) }));
}
export function pageText(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const e of doc.querySelectorAll("script,style,noscript,svg")) e.remove();
  const meta = [...doc.querySelectorAll("meta[name^='citation_'],meta[name='description'],meta[property^='og:']")].map((m) => m.content).join(" \n ");
  return ((doc.title || "") + " \n " + meta + " \n " + (doc.body ? doc.body.textContent : "")).replace(/[ \t]+/g, " ");
}

// ------------------------------------------------------------ one book --
// A range asked of a web page can come back cut (servers cut the compressed bytes), so only an
// address that looks like a file is read by pieces; anything too big that way is asked again in pieces.
const CDN = /(?:^|\.)(?:wpmucdn\.com|squarespace\.com|squarespace-cdn\.com|amazonaws\.com|cloudfront\.net|wixstatic\.com|wp\.com|website-files\.com|githubusercontent\.com|googleapis\.com|b-cdn\.net|su\.domains)$/i;
const FILEISH = /\.pdf(?:$|\?)|\/pdf\b|bitstream|\bdownload\b|viewcontent|format=pdf|type=pdf/i;
export async function open(url, get) {
  url = url.replace(/^(https:\/\/github\.com\/[^/]+\/[^/]+)\/blob\/(.+\.pdf)$/i, "$1/raw/$2");   // GitHub shows a file inside a page; this is the file
  const R = { range: [0, 1572863] };
  if (FILEISH.test(url)) { const r = await get(url, R); return (r.status === 206 && r.buf && !isPdf(r.buf)) || r.status === 416 ? get(url, { max: 30e6 }) : r; }
  const r = await get(url, { max: 8e6 }); return r.err === "big" ? get(url, R) : r;
}
/**
 * deps: get(url,{range}) -> {status,url,headers,buf,err}; json(url) -> object|null; openPdf(url, first) -> facts|{err}
 * opt: {minYear, minPages, list}
 * returns {state:"ok"|"hand"|"maybe"|"no", why, f:{…}}; "hand" = a real free book whose file he fetches himself
 */
export async function checkBook(b, deps, opt) {
  const f = { how: [], tried: [] };
  const no = (why) => ({ state: "no", why, f }), maybe = (why) => ({ state: "maybe", why, f }), hand = (why) => ({ state: "hand", why, f });
  if (!b.t || !(b.a || []).length) return no("ناقصه اسم الكتاب أو المؤلف");
  if (onList(b, opt.list)) return no("موجود في لستتك");
  if (/intech|mdpi/i.test(b.p + " " + b.u + " " + b.d)) return no("مجموعة مقالات متفرقة، مو كتاب واحد");
  if (opt.paid && opt.paid(b)) return no("هو نفسه الكتاب المدفوع");
  const cat = await catalog(b, deps).catch(() => ({}));
  f.cat = cat;
  const urls = [];
  const push = (u, from) => { if (u && /^https?:\/\//.test(u) && !urls.some((x) => x.u === u)) urls.push({ u, from }); };
  if (cat.publisher === "OpenStax" || cat.libre) push(cat.pdfs[0], "الفهرس"); push(b.d, "جيميناي"); for (const u of cat.pdfs || []) push(u, "الفهرس"); push(b.u, "جيميناي"); for (const u of cat.pages || []) push(u, "الفهرس");
  const clean = urls.filter((x) => !["pirate", "shop", "bad"].includes(kind(x.u)));
  if (!clean.length) return no(urls.length ? "روابطه لمتاجر أو مواقع مو رسمية" : "ما له رابط");
  let page = null, pdf = null, opened = false, best = null, dead = 0;
  const queue = [...clean], done = new Set();
  let pdfTries = 0;
  while (queue.length && done.size < 12) {
    const x = queue.shift(); if (done.has(x.u)) continue; done.add(x.u);
    const r = await open(x.u, deps.get);
    f.tried.push([x.u, r.status || r.err]);
    if (!(r.status === 200 || r.status === 206) || !r.buf) { dead++; continue; }
    opened = true;
    if (["pirate", "shop"].includes(kind(r.url))) continue;
    if (isPdf(r.buf)) {
      if (++pdfTries > 5) break;
      const p = await deps.openPdf(r.url, r);
      if (p.err) { f.tried.push([x.u, p.err]); continue; }
      const m = Math.max(titleIn(b.t, p.first), titleIn(b.t, p.metaTitle)), au = authorIn(b.a, p.first + " " + p.metaAuthor);
      const good = m >= 0.7 && (au || m === 1 && x.page);
      const cand = { ...p, u: r.url, link: x.u, m, au, good, page: x.page || null };
      if (!best || (cand.good && !best.good) || (cand.good === best.good && cand.pages > best.pages)) best = cand;
      if (good && p.pages >= opt.minPages) {
        // a book's page can offer several editions: look at the files beside this one too and keep the newest
        const yr = (c) => Math.max(0, ...yearsIn(c.first).map((z) => z.y));
        if (!pdf || yr(cand) > yr(pdf)) pdf = cand;
        const more = x.page && pdfTries < 3 ? queue.findIndex((q) => q.page === x.page && !done.has(q.u)) : -1;
        if (more < 0) break; queue.unshift(...queue.splice(more, 1)); continue;
      }
      if (pdf) break;
      continue;
    }
    const html = decode(r.buf, r.headers), text = pageText(html);
    const m = titleIn(b.t, text), au = authorIn(b.a, text);
    if (m >= 0.7 && (au || m === 1)) {
      if (!page || (au && !page.au)) page = { u: r.url, text, au, html };
      const links = pdfLinks(html, r.url, b.t).filter((u) => !["pirate", "shop"].includes(kind(u))).slice(0, 4);
      queue.unshift(...links.map((u) => ({ u: u.replace(/\.pdf\.download\.html$/i, ".pdf"), page: r.url })));
    }
  }
  if (pdf && !page && pdf.page) page = { u: pdf.page, text: "", au: true };
  // when the PDF was reached first, his page still helps (a link for people, and what it says about being free)
  if (pdf && !page && b.u && !done.has(b.u) && !["pirate", "shop", "bad"].includes(kind(b.u))) {
    const r = await open(b.u, deps.get);
    if ((r.status === 200 || r.status === 206) && r.buf && !isPdf(r.buf)) { const text = pageText(decode(r.buf, r.headers)); if (titleIn(b.t, text) >= 0.7) page = { u: r.url, text, au: authorIn(b.a, text), site: decode(r.buf, r.headers) }; }
  }
  // a book that has a site to itself (intro.quantecon.org): the site's first page is its page
  if (pdf && !page && kind(pdf.u) !== "academic") {
    const home = new URL("/", pdf.link).href, r = done.has(home) ? {} : await open(home, deps.get);
    if (r.status === 200 && r.buf && !isPdf(r.buf)) { const h = decode(r.buf, r.headers), text = pageText(h); if (titleIn(b.t, text) >= 0.9 && authorIn(b.a, text)) page = { u: r.url, text, au: true, site: h }; }
  }
  f.page = page && page.u;
  const parts = page && page.html ? chapterLinks(page.html, page.u) : [];
  // one chapter of a book that comes as chapter files isn't the book, however long it is
  const nameOf = (u) => decodeURIComponent(u.replace(/[?#].*$/, "").split("/").pop());
  if (pdf && parts.length >= 5 && !/book|full|complete|whole|entire/i.test(nameOf(pdf.link)) && (parts.some((p) => p.u === pdf.link) || /ch(?:apter|ap)?[_\- ]?\d/i.test(nameOf(pdf.link)))) pdf = null;
  if (!pdf) {
    if (parts.length >= 5) { f.parts = parts; f.pages = null; f.heads = parts.map((p) => p.t).join("; ").slice(0, 2200); return finish(null); }
    // some publishers' sites (Springer, OAPEN) turn a tool away; the scientific index still records the whole book as free from its publisher
    if (cat.whole && cat.year >= opt.minYear && (!opened || dead)) { f.year = cat.year; f.yearFrom = "من الفهرس العلمي"; f.page = (page && page.u) || (cat.pages || [])[0] || (cat.pdfs || [])[0] || b.u; f.pdf = (cat.pdfs || [])[0] || null; f.unread = true; f.how = ["الفهرس العلمي مسجله كتاب كامل ومجاني من ناشره"]; return { state: "ok", why: "", f }; }
    if (!opened) { f.page = b.u; return dead ? (cat.seen ? hand("الكتاب موجود في الفهارس، بس موقعه ما فتح للأداة") : maybe("صفحته ما انفتحت للأداة")) : no("ما له رابط شغال"); }
    if (page && (LICENCE.test(page.text) || cat.oa || kind(page.u) === "open")) { f.pages = null; return finish("مجاني من صفحته، بس ما لقيت له ملف PDF"); }
    if (best && best.good && best.pages < opt.minPages) return no(`الملف المجاني ${best.pages} صفحة بس، يعني فصل أو عينة`);
    if (page) return no("صفحته موجودة، بس ما فيها نسخة PDF مجانية كاملة");
    return no(best ? "الملف اللي في الرابط مو نفس الكتاب" : "الرابط ما يوصل لصفحة الكتاب");
  }
  Object.assign(f, { pdf: pdf.u, pages: pdf.pages, heads: pdf.heads });
  if (SAMPLE.test(pdf.first.slice(0, 6000))) return no("الملف المجاني عينة مو الكتاب كامل");
  if (pdf.toc && pdf.toc > pdf.pages * 1.12 + 40) return no(`الملف المجاني ناقص: فهرسه يوصل صفحة ${pdf.toc} وهو ${pdf.pages}`);
  return finish(null);

  async function finish(soft) {
    // the year: what the book prints first, then the catalogues
    const own = pdf ? yearsIn(pdf.first) : [], ys = own.map((x) => x.y);
    const pageY = page ? yearsIn(page.text.slice(0, 60000)).filter((x) => x.w !== "التاريخ").map((x) => x.y) : [];
    let y = ys.length ? Math.max(...ys) : cat.year || (pageY.length ? Math.max(...pageY) : 0);
    if (cat.libre && cat.year) y = cat.year;   // its files print the day they were made, not the book's year
    f.year = y || null; f.yearFrom = ys.length ? "من الكتاب نفسه" : cat.year ? "من الفهرس" : y ? "من صفحته" : null;
    if (!y && f.parts) {   // chapter files: the newest date the server gives for them
      for (const p of f.parts.slice(1, 5)) { const r = await deps.get(p.u, { range: [0, 1023] }), m = /last-modified:[^\n]*?((?:19|20)\d\d)/i.exec(r.headers || ""); if (m) y = Math.max(y, +m[1]); }
      if (y) { f.year = y; f.yearFrom = "من تاريخ ملفاته"; }
    }
    if (cat.first && y && cat.first < y - 1) f.firstYear = cat.first;
    if (cat.libre && cat.year) f.yearFrom = "آخر تحديث في LibreTexts";
    if (y && y < opt.minYear) return no(`قديم: ${y}`);
    // who offers this copy
    const ptxt = (page && page.text) || "", src = pdf ? pdf.u : page.u, file = pdf ? [pdf.u, pdf.link].map((u) => u.replace(/[?#].*$/, "").split("/").pop()).filter((n) => n.length > 6) : [],
      near = page && (site(page.u) === site(src) || (pdf && site(page.u) === site(pdf.link)) || (CDN.test(host(src)) || (kind(page.u) === "academic" && ["academic", "open"].includes(kind(src)))) && file.some((n) => String(page.html || page.site || "").includes(n)));   // many sites keep their files on a storage host
    const legit = [];
    if (pdf && LICENCE.test(pdf.first)) legit.push("مجاني من صاحبه");
    if (cat.doab) legit.push("مسجل في دليل الكتب المجانية DOAB");
    if (cat.otl) legit.push("مسجل في مكتبة الكتب الجامعية المجانية");
    if (cat.oa && (!pdf || kind(src) !== "other" || (cat.hosts || []).includes(host(src)))) legit.push("مسجل مجاني في الفهرس العلمي");
    if (kind(src) === "open") legit.push("موقع الناشر");
    const own2 = ownedBy(src, b.a) || (near && ownedBy(page.u, b.a));
    if (own2) legit.push("صفحة المؤلف نفسه");
    const locked = pdf && /all rights reserved/i.test(pdf.first) && !FREE.test(pdf.first);
    if (!legit.length && near && kind(page.u) === "academic" && page.au && (FREE.test(ptxt) || !locked)) legit.push("موقع جامعة أو جهة رسمية");
    // the book's own site: its home page (not a page deep in a download site) names the authors and offers the file
    const deep = page ? new URL(page.u).pathname.split("/").filter((x) => x && !/^index\./.test(x)).length : 9;
    if (!legit.length && near && page.au && (LICENCE.test(ptxt) || (FREE.test(ptxt) && deep <= (/\.(?:github|gitlab|netlify|readthedocs)\.io$|\.netlify\.app$/.test(host(page.u)) ? 1 : 0)))) legit.push("موقع الكتاب نفسه");
    if (!legit.length && near && page.au && !deep && tokens(mainTitle(b.t)).some((w) => w.length >= 5 && host(page.u).replace(/[^a-z]/g, "").includes(w))) legit.push("موقع الكتاب نفسه");   // statlearning.com for "Statistical Learning"
    f.how = legit;
    if (!legit.length && !page) return no("ما له صفحة رسمية تعرضه مجاني");
    if (!legit.length) return maybe("لقيت ملف كامل، بس ما تأكدت إنه النسخة الرسمية");
    if (soft) return hand(soft);
    if (!y) return maybe("كامل ومجاني، بس ما لقيت سنته");
    return { state: "ok", why: "", f };
  }
}

// ----------------------------------------------------------- catalogues --
const alike = (b, t, names) => { const a = tokens(mainTitle(b.t)), c = new Set(tokens(t)); return a.length && a.filter((x) => c.has(x)).length / a.length >= 0.8 && (!names || !names.length || authorIn(b.a, names.join(" "))); };
let stax = null;   // OpenStax writes its pages with scripts, so its own book list (title, date, file) is read once
const openstax = (deps) => stax || (stax = deps.json("https://openstax.org/apps/cms/api/v2/pages/?type=books.Book&fields=title,book_state,publish_date,high_resolution_pdf_url&limit=250").then((r) => (r && r.items) || (stax = null) || []));
let libreList = null;   // LibreTexts' own list of its books: each has one address for the whole book as a PDF
export const libre = (deps) => libreList || (libreList = deps.json("https://commons.libretexts.org/api/v1/commons/catalog?limit=6000&location=central").then((r) => {
  const L = ((r && r.books) || []).filter((x) => x.bookID && x.title).map((x) => ({ id: x.bookID, lib: x.bookID.split("-")[0], t: x.title, a: String(x.author || "").split(/\s*(?:,|;|&| and )\s*/).filter(Boolean).slice(0, 3), y: +(/\b(20\d\d)\b/.exec(x.lastUpdated || "") || [])[1] || 0, u: (x.links || {}).online || "", d: `https://downloads.libretexts.org/api/v1/download/${x.bookID}/pdf` }));
  if (!L.length) libreList = null; return L;
}).catch(() => { libreList = null; return []; }));
export async function catalog(b, deps) {
  const out = { pdfs: [], pages: [], hosts: [] };
  const q = encodeURIComponent(mainTitle(b.t).replace(/[,|]/g, " ").trim());
  const jobs = [
    (async () => {
      const r = await deps.json(`https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(mainTitle(b.t) + " " + surname((b.a || [])[0]))}&filter=type:book,type:monograph,type:edited-book&rows=5&select=title,author,editor,issued,publisher,license,DOI,type`);
      for (const w of (r && r.message && r.message.items) || []) {
        if (!alike(b, (w.title || [])[0] || "", [...(w.author || []), ...(w.editor || [])].map((a) => a.family || a.name || "").filter(Boolean))) continue;
        out.seen = true; const y = ((w.issued || {})["date-parts"] || [[0]])[0][0];
        if (y) { out.year = Math.max(out.year || 0, y); out.first = Math.min(out.first || 9999, y); }
        if (!out.publisher) out.publisher = w.publisher;
        if ((w.license || []).some((l) => /creativecommons\.org/i.test(l.URL || ""))) { out.oa = out.whole = true; out.pages.push("https://doi.org/" + w.DOI); }
      }
    })(),
    (async () => {
      const r = await deps.json(`https://openlibrary.org/search.json?title=${q}&fields=title,author_name,first_publish_year,publish_year,publisher&limit=6`);
      for (const w of (r && r.docs) || []) if (alike(b, w.title, w.author_name)) { out.seen = true; out.first = Math.min(out.first || 9999, w.first_publish_year || 9999); if (!out.year && w.publish_year) out.year = Math.max(...w.publish_year.filter((y) => y <= DAY())); }
    })(),
    (async () => {
      const r = await deps.json(`https://directory.doabooks.org/rest/search?query=${encodeURIComponent('dc.title:"' + mainTitle(b.t).replace(/"/g, "") + '"')}&expand=metadata,bitstreams&limit=5`, true);
      for (const w of Array.isArray(r) ? r : []) {
        const md = (k) => (w.metadata || []).filter((m) => m.key === k).map((m) => m.value);
        if (!alike(b, w.name || md("dc.title")[0] || "", [...md("dc.contributor.author"), ...md("dc.contributor.editor")])) continue;
        out.doab = out.oa = out.seen = true;
        const y = +String(md("dc.date.issued")[0] || "").slice(0, 4); if (y) { out.year = Math.max(out.year || 0, y); out.first = Math.min(out.first || 9999, y); }
        for (const u of [...md("BITSTREAM Download URL"), ...md("dc.identifier"), ...md("dc.identifier.uri"), ...md("oapen.identifier.doi").map((d) => "https://doi.org/" + d)]) if (/^https?:/.test(u)) (/\.pdf($|\?)|bitstream/i.test(u) ? out.pdfs : out.pages).push(u);
      }
    })(),
    (async () => {
      const r = await deps.json(`https://open.umn.edu/opentextbooks/textbooks.json?q=${q}`);
      for (const w of (r && r.data) || []) if (alike(b, w.title, (w.contributors || []).map((c) => c.last_name || ""))) {
        out.otl = out.oa = out.seen = true;
        if (w.copyright_year) { out.year = Math.max(out.year || 0, w.copyright_year); out.first = Math.min(out.first || 9999, w.copyright_year); }
        for (const x of w.formats || []) if (x.url) (/pdf/i.test(x.type) ? out.pdfs : out.pages).push(x.url);
      }
    })(),
  ];
  if (/libretexts/i.test(b.p + " " + b.u + " " + b.d)) jobs.push((async () => {
    const plain = (t) => norm(String(t).replace(/\s*[(（].*$/, "")), L = await libre(deps), key = (u) => decodeURIComponent(String(u)).toLowerCase().replace(/[?#].*$/, "").replace(/\/$/, "");
    const w = L.find((x) => x.u && key(x.u) === key(b.u)) || L.find((x) => plain(x.t) === plain(b.t) && (!x.a.length || authorIn(b.a, x.a.join(" ")))) || L.find((x) => plain(x.t) === plain(b.t));
    if (w) { out.oa = out.seen = out.libre = true; out.year = w.y || out.year; out.publisher = "LibreTexts"; out.pdfs.unshift(w.d); if (w.u) out.pages.unshift(w.u); }
  })());
  if (/openstax/i.test(b.p + " " + b.u + " " + b.d)) jobs.push((async () => {
    const plain = (t) => norm(t).replace(/ \d+e$/, ""), w = (await openstax(deps)).filter((x) => x.book_state === "live" && plain(x.title) === plain(b.t)).sort((x, y) => String(y.publish_date).localeCompare(String(x.publish_date)))[0];
    if (w && w.high_resolution_pdf_url) { out.oa = out.seen = true; out.year = +String(w.publish_date).slice(0, 4) || out.year; out.publisher = "OpenStax"; out.pdfs.unshift(w.high_resolution_pdf_url); out.pages.unshift(w.meta.html_url); }
  })());
  await Promise.all(jobs.map((p) => p.catch(() => null)));
  // OpenAlex gives each address a small free share a day, so it is asked only when the others don't know the book as free
  if (!out.oa) await (async () => {
      const r = await deps.json(`https://api.openalex.org/works?filter=title.search:${q},type:book|book-chapter|report|other|preprint&per-page=8&select=display_name,publication_year,type,open_access,best_oa_location,primary_location,authorships`);
      for (const w of (r && r.results) || []) {
        if (!alike(b, w.display_name, (w.authorships || []).map((a) => a.author.display_name))) continue;
        out.seen = true;
        if (w.publication_year) { out.year = Math.max(out.year || 0, w.publication_year); out.first = Math.min(out.first || 9999, w.publication_year); }
        const l = w.best_oa_location || {};
        if (w.open_access && w.open_access.is_oa) {
          if (l.license || ["gold", "hybrid", "diamond"].includes(w.open_access.oa_status)) { out.oa = true; if (w.type === "book" && ["gold", "hybrid", "diamond"].includes(w.open_access.oa_status)) out.whole = true; }
          if (l.pdf_url) out.pdfs.push(l.pdf_url); if (l.landing_page_url) out.pages.push(l.landing_page_url); if (w.open_access.oa_url) out.pages.push(w.open_access.oa_url);
        }
        const s = (w.primary_location || {}).source; if (s && !out.publisher) out.publisher = (s.host_organization_name || s.display_name || "").replace(/ eBooks$/, "");
      }
  })().catch(() => null);
  if (out.libre) delete out.first;
  if (out.first === 9999) delete out.first;
  out.pdfs = [...new Set(out.pdfs)].slice(0, 3); out.pages = [...new Set(out.pages)].slice(0, 3); out.hosts = [...out.pdfs, ...out.pages].map(host);
  return out;
}

// ------------------------------------------------------------------ pdf --
/** Opens a PDF by pieces (pdf.js asks for the ranges it needs), and reads its first pages. */
export function pdfOpener(pdfjs, get) {
  return async (url, r) => {
    const m = /content-range:\s*bytes\s+\d+-\d+\/(\d+)/i.exec(r.headers || ""), total = m ? +m[1] : r.buf.byteLength;
    if (r.status === 206 && !m) return { err: "ما عرفت حجم الملف" };
    const opts = { disableAutoFetch: true, disableStream: true, isEvalSupported: false, stopAtErrors: false, verbosity: 0, useSystemFonts: true };
    let failed = null;
    if (r.status === 206 && total > r.buf.byteLength) {
      const T = new pdfjs.PDFDataRangeTransport(total, new Uint8Array(r.buf.slice(0)));
      T.requestDataRange = async (a, z) => {
        for (let i = 0; i < 3; i++) { const x = await get(url, { range: [a, z - 1] }); if (x.status === 206 && x.buf && x.buf.byteLength) return T.onDataRange(a, new Uint8Array(x.buf)); if (x.status === 200) break; }
        failed = "الملف وقف أثناء القراءة"; stop();
      };
      opts.range = T; opts.rangeChunkSize = 262144; opts.length = total;
    } else opts.data = new Uint8Array(r.buf.slice(0));
    let stop = () => {}; const dead = new Promise((_, x) => { stop = () => x(new Error(failed || "طوّل")); }); dead.catch(() => {});
    const t = setTimeout(() => stop(), 150000);
    const task = pdfjs.getDocument(opts);
    try {
      const doc = await Promise.race([task.promise, dead]);
      const pages = doc.numPages; let meta = {}; try { meta = (await Promise.race([doc.getMetadata(), dead])).info || {}; } catch (e) { /* none */ }
      let first = ""; const lines = [];
      for (let i = 1; i <= Math.min(pages, 26); i++) {
        const c = await Promise.race([doc.getPage(i).then((p) => p.getTextContent()), dead]);
        let line = "", s = "";
        for (const it of c.items) { line += it.str || ""; if (it.hasEOL) { s += line + "\n"; lines.push(line.trim()); line = ""; } }
        if (line) { s += line + "\n"; lines.push(line.trim()); }
        if (i <= 14) first += s + "\n";
      }
      return { pages, first, toc: contentsEnd(lines), heads: lines.filter((l) => /\p{L}{3}.*?[\s.·…]+\d{1,4}\s*$/u.test(l) || /^(?:chapter|part|\d{1,2}(?:\.\d+)?)\s+\p{L}/iu.test(l)).map((l) => l.replace(/[.·…\s]{3,}/g, " ").slice(0, 90)).join("; ").slice(0, 2200), metaTitle: String(meta.Title || ""), metaAuthor: String(meta.Author || ""), size: total };
    } catch (e) { return { err: /password/i.test(e.name + e.message) ? "الملف مقفول" : String(e.message || e).slice(0, 80) }; }
    finally { clearTimeout(t); try { task.destroy(); } catch (e) { /* gone */ } }
  };
}
