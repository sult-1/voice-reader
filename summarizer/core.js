// The summarizer's logic, with no browser parts: which pages are the book's
// material, the plan of replies, the messages for Gemini, the text files for
// Gemini, and checking Gemini's replies. Same rules as summarize_book.py.
//
// A "book" here is { n, texts: [page text], outline: [[level, title, page0]] }.

export const CONFIG = {
  words_per_reply: 4300, ratio: 0.30, dense_ratio: 0.38, light_ratio: 0.12,
  min_ratio: 0.10, max_ratio: 0.42, dense_min: 3.0,
};

export const SHORT_SUFFIX = " Short";
const B = "(?![\\p{L}\\p{N}_])";               // word end that also works for Arabic

export const fmt = (n) => Math.round(n).toLocaleString("en-US");
export const norm = (s) => (s || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

const WORD = /[\p{L}\p{M}]{2,}/gu;
const MATHSPAN = /\$\$[\s\S]+?\$\$|\$[^$\n]+?\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)/g;
/** Words made of letters only, so equations and numbers don't count. */
export function countWords(text) {
  const m = (text || "").replace(MATHSPAN, " ").match(WORD);
  return m ? m.length : 0;
}

export const HEAD = /\[\[\s*PART\s+(\d+)\s*\|\s*PAGES?\s*([^\]\s→]+?)\s*(?:→|->|[-–])\s*([^\]\s→]+?)\s*\]\]/gi;
export const TAIL = /\[\[\s*END\s+PART\s+(\d+)\s*\|\s*(?:NEXT\s+PAGE\s*([^\]\s]+)|BOOK\s+FINISHED)\s*\]\]/i;
const STOP = /\[\[\s*STOP\s*:?([\s\S]*?)\]\]/;

// ------------------------------------------------- pages that aren't content --
export const SKIP_TITLES = /^\s*(table of contents|contents|index|bibliography|references|acknowledg|list of (figures|tables)|about the author|المحتويات|الفهرس|المراجع|قائمة)/i;

export const NOT_CONTENT = new RegExp(
  "^\\s*(?:\\d+[.)]?\\s*)?(?:selected\\s+|general\\s+|chapter\\s+)?" +
  "(table of contents|contents|brief contents|detailed contents|index(?:es)?(?: of [\\w ]+)?|subject index|name index|" +
  "notes(?: and (?:references|sources|further reading))?|notes on (?:sources|the text|contributors)|endnotes|" +
  "bibliography|references(?: and notes| and further reading)?|further reading|suggested reading|recommended reading|" +
  "sources(?: and notes)?|works cited|citations|glossary|acknowledge?ments?|about the authors?|about the publisher|" +
  "also by\\b.*|by the same author.*|copyright(?: page)?|dedication|epigraph|permissions|" +
  "(?:illustration|picture|photo(?:graph)?|image|art|figure) credits|credits|praise(?: for\\b.*)?|" +
  "title page|half[- ]title(?: page)?|cover|front ?matter|back ?matter|list of (?:figures|tables|illustrations|plates|abbreviations)|" +
  "المحتويات|فهرس(?: المحتويات)?|الفهرس|المراجع|مراجع|المصادر|الهوامش|الحواشي|شكر وتقدير|كلمة شكر|عن المؤلفين?|حقوق النشر|الإهداء)" +
  "\\s*[:.]?\\s*$", "iu");
const CONTENT_START = new RegExp(
  "^\\s*(?:chapter\\s+(?:\\d+|[ivxlc]+|one|two|1st)\\b|part\\s+(?:\\d+|[ivxlc]+|one)\\b|prologue|introduction|preface|foreword|" +
  "\\d{1,2}\\s*[.:]?\\s+[A-Z]|الفصل|الباب|مقدمة|المقدمة|تمهيد)", "iu");
const CONTENT_AGAIN = new RegExp("^\\s*(?:chapter\\s+\\w+|epilogue|afterword|appendix|conclusion|الفصل|خاتمة|ملحق)" + B, "iu");
const CITE = /(\(\s*(?:19|20)\d\d[a-z]?\s*\)|\b(?:19|20)\d\d[a-z]?[.;,)]|\bet al\b|\bdoi\b|\bpp?\.\s*\d|\bvol\.|\bjournal\b|\bproc\.|\buniversity press\b|\bibid\b|\bop\. cit\b|https?:\/\/|www\.)/i;
const INDEX_LINE = /[A-Za-z\u0600-\u06FF].*?,\s*\d{1,4}(?:\s*[-–]\s*\d{1,4})?(?:\s*,\s*\d{1,4}(?:\s*[-–]\s*\d{1,4})?)*[a-z]?\s*$/;
const TOC_LINE = /\S.*?(?:\.{2,}|\s)\s*(?:\d{1,4}|[ivxlc]{1,6})\s*$/i;

export const lines = (t) => (t || "").split("\n").map((l) => l.trim()).filter(Boolean);
function pageHeading(ls) {
  for (const l of ls.slice(0, 4)) if (l.length < 60 && NOT_CONTENT.test(l)) return l;
  return null;
}
const looksLike = (ls, rx, share) => ls.length >= 8 && ls.filter((l) => rx.test(l)).length >= share * ls.length;
const cites = (ls) => ls.length >= 8 && ls.filter((l) => CITE.test(l)).length >= 0.4 * ls.length;

/** The book's bookmarks, unless they are a few labels repeated over and over
 *  (a chart's headings bookmarked again and again): those say nothing about
 *  where the book starts or where its chapters are. */
export function outlineOf(book) {
  const o = (book.outline || []).filter(([, t]) => (t || "").trim());
  if (o.length >= 8 && new Set(o.map(([, t]) => norm(t))).size < 0.5 * o.length) return [];
  return book.outline || [];
}

export function tocHeadings(book) {
  return outlineOf(book).filter(([, t]) => t.trim() && !SKIP_TITLES.test(t) && !NOT_CONTENT.test(t))
    .map(([l, t, p]) => [l, t.trim(), p]);
}

/** For every page: null if it is the book's material, else why not. */
export function findNonContent(book, counts) {
  const n = book.n;
  const skip = new Array(n).fill(null);
  const ls = book.texts.map(lines);
  const outline = outlineOf(book).filter(([, t, p]) => t.trim() && p >= 0 && p < n)
    .map(([l, t, p]) => [p, l, t.trim()]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  // 1) Outline sections with a non-content title, up to the next heading at its level or above.
  outline.forEach(([pg, lvl, t], i) => {
    if (!NOT_CONTENT.test(t)) return;
    let end = n;
    for (const [pg2, lvl2] of outline.slice(i + 1)) if (lvl2 <= lvl && pg2 > pg) { end = pg2; break; }
    for (let q = pg; q < end; q++) skip[q] = skip[q] || t;
  });
  const real = outline.filter(([, , t]) => !NOT_CONTENT.test(t)).map(([pg]) => pg);

  // 2) Front matter: everything before the first real heading.
  let start = null;
  const startsHere = (p) => ls[p].slice(0, 4).some((l) => CONTENT_START.test(l) && l.length < 80) && !pageHeading(ls[p]);
  if (real.length) {
    start = Math.min(...real);
    // The first bookmark is far into the book: the pages before it may be the
    // book itself (bookmarks that miss the first chapters), not its cover and
    // contents. Start where the text says it starts, or at the first full page.
    if (start > Math.max(15, 0.1 * n)) {
      let t = null;
      for (let p = 0; p < start && t === null; p++) if (startsHere(p) && (counts[p] > 120 || (p + 1 < n && counts[p + 1] > 120))) t = p;
      if (t === null) for (let p = 0; p < start && t === null; p++) if (counts[p] > 200 && !pageHeading(ls[p]) && !looksLike(ls[p], TOC_LINE, 0.5)) t = p;
      if (t !== null) start = t;
    }
  } else {
    for (let p = 0; p < Math.min(n, Math.max(12, Math.floor(n / 6))); p++) {
      if (startsHere(p) && (counts[p] > 120 || (p + 1 < n && counts[p + 1] > 120))) { start = p; break; }
    }
  }
  if (start) for (let q = 0; q < start; q++) skip[q] = skip[q] || "صفحات قبل بداية الكتاب (غلاف، حقوق، محتويات...)";

  // 3) Page text: Notes / Index / Bibliography headings, and pages that read
  //    like a reference list, an index or a table of contents.
  let back = null;
  const BACKWORD = /notes|index|bibliograph|references|sources|reading|works cited|acknowledg|about the|credits|glossary|الهوامش|المراجع|الفهرس|المصادر/i;
  for (let p = 0; p < n; p++) {
    const h = pageHeading(ls[p]);
    if (h && skip[p] === null) {
      skip[p] = h;
      if (p >= 0.6 * n && BACKWORD.test(h)) back = back === null ? p : back;
    } else if (skip[p] === null) {
      if (cites(ls[p])) skip[p] = "قائمة مراجع";
      else if (looksLike(ls[p], INDEX_LINE, 0.55) && p >= 0.6 * n) skip[p] = "فهرس";
      else if (looksLike(ls[p], TOC_LINE, 0.5) && p < Math.max(15, 0.12 * n)) skip[p] = "محتويات";
    }
  }
  if (back !== null) {
    for (let p = back + 1; p < n; p++) {
      if (ls[p].slice(0, 3).some((l) => CONTENT_AGAIN.test(l) && l.length < 80) && !pageHeading(ls[p])
          && counts[p] > 120 && !cites(ls[p])) break;
      skip[p] = skip[p] || "آخر الكتاب (هوامش، مراجع، فهرس...)";
    }
  }
  const CONT = /notes|references|bibliograph|index|sources|reading|المراجع|الهوامش|الفهرس/i;
  for (let p = 1; p < n; p++) {
    if (skip[p] === null && skip[p - 1] && NOT_CONTENT.test(skip[p - 1]) && CONT.test(skip[p - 1])
        && (cites(ls[p]) || looksLike(ls[p], INDEX_LINE, 0.4))) skip[p] = skip[p - 1];
  }
  return skip;
}

/** [[first, last, why]] runs of skipped pages, 0-based. */
export function skippedRanges(skip) {
  const out = [];
  for (let p = 0; p < skip.length;) {
    if (skip[p]) { let q = p; while (q + 1 < skip.length && skip[q + 1] === skip[p]) q++; out.push([p, q, skip[p]]); p = q + 1; }
    else p++;
  }
  return out;
}

const NUM_WORDS = "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty";
const CH_LINE = new RegExp("^\\s*(chapter\\s+\\w+|prologue|introduction|epilogue|afterword|الفصل\\s+\\S+|مقدمة|المقدمة|خاتمة)" + B, "iu");
const BARE_NUM = new RegExp(`^\\s*(?:\\d{1,2}|${NUM_WORDS})\\s*$`, "i");

/** [{title, first, last, pages}] for the book's chapters. */
export function chapterList(book, skip, titles = []) {
  const n = book.n;
  const outline = outlineOf(book).filter(([, t, p]) => t.trim() && p >= 0 && p < n && !NOT_CONTENT.test(t) && !skip[p]);
  let rows = [];
  if (outline.length) {
    const levels = [...new Set(outline.map((x) => x[0]))].sort((a, b) => a - b);
    const lvl = levels.find((l) => outline.filter((x) => x[0] === l).length >= 3) ?? levels[0];
    rows = outline.filter((x) => x[0] === lvl).map(([, t, p]) => [t.trim(), p]);
  } else {
    for (let q = 0; q < n; q++) {
      if (skip[q]) continue;
      const top = lines(book.texts[q]).slice(0, 3);
      let hit = top.find((l) => l.length < 80 && CH_LINE.test(l));
      if (!hit && top.length > 1 && top[1].length < 70 && BARE_NUM.test(top[0])) hit = top[0];
      if (hit) {
        const i = top.indexOf(hit);
        const nxt = i + 1 < top.length ? top[i + 1] : "";
        rows.push([hit.length > 14 || !nxt || nxt.length > 70 ? hit : `${hit} ${nxt}`, q]);
      }
    }
    if (rows.length < 3 && titles.length) {
      rows = [];
      const tops = new Map();
      for (let q = 0; q < n; q++) if (!skip[q]) tops.set(q, norm(lines(book.texts[q]).slice(0, 4).join(" ")));
      for (const t of titles) {
        const key = norm(t.replace(/^\s*(?:chapter\s+)?[\divxlc]+\s*[.:]?\s*/i, "")) || norm(t);
        const last = rows.length ? rows[rows.length - 1][1] : -1;
        for (const [q, s] of tops) if (key && q > last && s.includes(key.slice(0, 30))) { rows.push([t, q]); break; }
      }
    }
  }
  const seen = new Set(), uniq = [];
  for (const r of rows.sort((a, b) => a[1] - b[1])) if (!seen.has(r[1])) { seen.add(r[1]); uniq.push(r); }
  const content = [];
  for (let q = 0; q < n; q++) if (!skip[q]) content.push(q);
  if (!uniq.length || !content.length) return [];
  const lastPage = content[content.length - 1];
  const out = [];
  uniq.forEach(([t, pg], i) => {
    let end = i + 1 < uniq.length ? uniq[i + 1][1] - 1 : lastPage;
    end = Math.min(end, lastPage);
    let pages = 0;
    for (let q = pg; q <= end; q++) if (!skip[q]) pages++;
    if (pages) out.push({ title: t, first: pg, last: end, pages });
  });
  return out;
}

// "Chapter One: The Behavior", "1. The Behavior" and "One - The Behavior" are the same chapter
const NUMW = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];
const ROMAN = (r) => { const v = { i: 1, v: 5, x: 10, l: 50, c: 100 }; let x = 0; for (let k = 0; k < r.length; k++) { const a = v[r[k]], b = v[r[k + 1]] || 0; x += a < b ? -a : a; } return x; };
/** A title as {num, words}: its chapter number (if it starts with one) and the rest, letters only. */
export function titleKey(t) {
  let s = String(t || "").normalize("NFKC").toLowerCase().replace(/[*_`#]/g, " ").trim();
  s = s.replace(/^(?:chapter|ch\.?|الفصل)\s*/, "");
  let num = null;
  const m = /^(\d{1,3})(?!\d)|^((?=[ivx])x{0,3}(?:ix|iv|v?i{0,3}))(?=[\s.:)\-–—]|$)/.exec(s);
  if (m) { num = m[1] ? +m[1] : ROMAN(m[2]); s = s.slice(m[0].length); }
  else {
    const w = /^([a-z]+)(?=[\s.:)\-–—]|$)/.exec(s);
    const k = w ? NUMW.indexOf(w[1]) : -1;
    if (k > 0) { num = k; s = s.slice(w[0].length); }
  }
  return { num, words: norm(s) };
}
/** Same chapter: the numbers agree when both have one, and the words agree when both have some. */
export function sameTitle(a, b) {
  if (a.num !== null && b.num !== null && a.num !== b.num) return false;
  if (a.words && b.words) {
    const x = a.words.slice(0, 30), y = b.words.slice(0, 30);
    return x.startsWith(y.slice(0, Math.min(y.length, 20))) || y.startsWith(x.slice(0, Math.min(x.length, 20)));
  }
  return a.num !== null && a.num === b.num;
}

/** Rows for the one overview page: chapter, pages in book, share, words in summary. */
export function overviewRows(chapters, parts) {
  if (!chapters.length) return null;
  const body = parts.filter((p) => p.clean).map((p) => p.clean).join("\n");
  const heads = [...body.matchAll(/^#\s+(.+)$/gm)].map((m) => [m.index, titleKey(m[1])]);
  // chapters come in order: each one looks for its heading after the one before it
  let from = 0;
  const pos = chapters.map(({ title }) => {
    const t = titleKey(title);
    const i = heads.findIndex(([at, h], k) => k >= from && sameTitle(t, h));
    if (i < 0) return null;
    from = i + 1;
    return heads[i][0];
  });
  const starts = pos.filter((v) => v !== null).sort((a, b) => a - b);
  const total = chapters.reduce((s, c) => s + c.pages, 0);
  const rows = chapters.map((c, i) => {
    let w = "";
    if (pos[i] !== null) {
      const next = starts.find((x) => x > pos[i]);
      w = fmt(countWords(body.slice(pos[i], next ?? body.length)));
    }
    return [String(i + 1), c.title, String(c.pages), (total ? Math.round(100 * c.pages / total) : 0) + "%", w];
  });
  return { total, rows };
}

// ----------------------------------------------------------- page weights --
const LIGHT_ALWAYS = /(exercises?|references|bibliography|further reading|suggested reading|(?<!sample )(?<!worked )problems\s*$|questions\s*$|تمارين|المراجع|مراجع|أسئلة|مسائل)/i;
const LIGHT_SOFT = /^\s*(?:chapter\s+\w+\s*[:.\-]?\s*|[\d.]+\s*)?(introduction|preface|foreword|prologue|epilogue|history|historical|overview|acknowledg|about this book|how to use|مقدمة|المقدمة|تمهيد|تاريخ|نبذة)/i;
const MATH_CHARS = new Set("=±√∫∑∏∂∞≈≠≤≥×÷→⇒∝′″αβγδεζηθικλμνξπρστυφχψωΓΔΘΛΞΠΣΦΨΩ²³⁴ⁿ₀₁₂");
const WORKED = new RegExp("(sample problem|worked example|example\\s+\\d|solution\\b|proof\\b|derivation|\\bbox\\s+\\d|objection\\s+\\d|مثال\\s*\\d|الحل" + B + "|برهان|اشتقاق)", "giu");
const EQ_LINE = /^[^A-Za-z\u0600-\u06FF]{0,6}\S{0,30}\s*=\s*\S/gm;

function mathDensity(text, words) {
  let sym = 0;
  for (const c of text) if (MATH_CHARS.has(c)) sym++;
  const eq = (text.match(EQ_LINE) || []).length, wk = (text.match(WORKED) || []).length;
  return 100 * (sym + 4 * eq + 15 * wk) / Math.max(words, 40);
}

/** Summary ratio for every page: more for math, less for intros/history/exercises,
 *  0 for pages that aren't the material; the whole book comes to cfg.ratio. */
export function pageRatios(book, toc, cfg = CONFIG) {
  const n = book.n;
  const raw = book.texts.map(countWords);
  const skip = findNonContent(book, raw);
  const counts = raw.map((c, p) => (skip[p] ? 0 : c));
  const marks = toc.map(([, t, pg]) => [pg, t]).sort((a, b) => a[0] - b[0]);
  const title = new Array(n).fill("");
  for (let p = 0, j = 0; p < n; p++) { while (j < marks.length && marks[j][0] <= p) j++; title[p] = j ? marks[j - 1][1] : ""; }
  const dens = book.texts.map((t, p) => mathDensity(t, counts[p]));
  const real = dens.filter((d, p) => counts[p] > 80).sort((a, b) => a - b);
  const cut = Math.max(real.length ? real[Math.floor(real.length * 0.6)] : 0, cfg.dense_min ?? 3);
  const kinds = dens.map((d, p) => skip[p] ? "skip" : LIGHT_ALWAYS.test(title[p]) ? "light"
    : d >= cut ? "dense" : LIGHT_SOFT.test(title[p]) ? "light" : "normal");
  const base = { dense: cfg.dense_ratio, normal: cfg.ratio, light: cfg.light_ratio };
  const tot = { dense: 0, normal: 0, light: 0 };
  kinds.forEach((k, p) => { if (k in tot) tot[k] += counts[p]; });
  const want = cfg.ratio * counts.reduce((a, b) => a + b, 0);
  if (tot.normal) {
    const rest = (want - base.dense * tot.dense - base.light * tot.light) / tot.normal;
    base.normal = Math.min(cfg.ratio + 0.06, Math.max(cfg.ratio - 0.08, rest));
  }
  const got = (base.dense * tot.dense + base.normal * tot.normal + base.light * tot.light) || 1;
  const f = want / got;
  const ratios = kinds.map((k) => k === "skip" ? 0 : Math.min(cfg.max_ratio, Math.max(cfg.min_ratio, base[k] * f)));
  return { ratios, kinds, counts, skip };
}

// -------------------------------------------------------------------- plan --
/** Cut the book into replies of about perReply summary words, at chapter or section starts. */
export function makePlan(book, toc, weights, perReply = CONFIG.words_per_reply) {
  const n = book.n;
  const { ratios, kinds, counts } = weights;
  let keep = [];
  for (let p = 0; p < n; p++) if (kinds[p] !== "skip" && counts[p] > 0) keep.push(p);
  if (!keep.length) keep = [...Array(n).keys()];
  const first = keep[0], last = keep[keep.length - 1];
  const words = counts.map((c, p) => c * ratios[p]);
  const sum = (a, b) => { let s = 0; for (let i = a; i < b; i++) s += words[i]; return s; };
  const total = sum(first, last + 1);
  const replies = Math.max(1, Math.round(total / perReply + 0.4));
  const goal = total / replies;
  const heads = new Map();
  for (const [lvl, t, pg] of toc) if (pg >= first && pg <= last && !heads.has(pg)) heads.set(pg, [lvl, t]);

  const cuts = [];
  let s = first;
  while (s <= last && cuts.length < replies - 1) {
    let acc = 0, e = s;
    while (e <= last && acc + words[e] <= goal) { acc += words[e]; e++; }
    const window = [...heads.keys()].filter((pg) => pg > s && pg <= last && Math.abs(sum(s, pg) - goal) <= 0.2 * goal);
    let cut;
    if (window.length) {
      window.sort((a, b) => heads.get(a)[0] - heads.get(b)[0] || Math.abs(sum(s, a) - goal) - Math.abs(sum(s, b) - goal));
      cut = window[0];
    } else cut = Math.max(s + 1, e);
    cuts.push([s, cut - 1]);
    s = cut;
  }
  if (s <= last) cuts.push([s, last]);

  const skipMarks = kinds.map((k) => (k === "skip" ? "s" : null));
  const sortedHeads = [...heads.entries()].sort((a, b) => b[0] - a[0]);
  const plan = cuts.map(([a, b], i) => {
    const head = heads.get(a) || (sortedHeads.find(([pg]) => pg <= a) || [null, null])[1];
    let src = 0; for (let q = a; q <= b; q++) src += counts[q];
    const w = sum(a, b + 1);
    return {
      index: i + 1, start: a, end: b, words: Math.round(w / 50) * 50,
      skipped: skippedRanges(skipMarks).filter(([x, y]) => a <= x && y <= b).map(([x, y]) => [x, y]),
      pct: Math.round(100 * w / (src || 1)), from: head ? head[1] : "", finished: i === cuts.length - 1,
    };
  });
  return { plan, total: Math.round(total) };
}

/** The book as text files Gemini reads whole: about 4-5 files by length, each
 *  page led by '=== PAGE n ===', pages that aren't the material left out. */
export function textFiles(book, toc, skip, stem, maxBytes = 250000) {
  const enc = new TextEncoder();
  const pages = book.texts.map((t, i) => (skip[i] ? "" : `=== PAGE ${i + 1} ===\n${t.trim()}\n`));
  const sizes = pages.map((t) => enc.encode(t).length);
  const totalBytes = sizes.reduce((a, b) => a + b, 0);
  const want = totalBytes < 150000 ? 3 : totalBytes < 500000 ? 4 : 5;
  const target = Math.min(maxBytes, Math.ceil(totalBytes / want) + 2000);
  const chapters = new Set(toc.filter(([l]) => l === 1).map(([, , pg]) => pg));
  const files = [];
  for (let s = 0; s < pages.length;) {
    let e = s, acc = 0;
    while (e < pages.length && acc + sizes[e] <= target) { acc += sizes[e]; e++; }
    e = Math.max(e, s + 1);
    if (e < pages.length) {
      const back = [...chapters].filter((pg) => s + Math.floor(3 * (e - s) / 4) < pg && pg < e);
      if (back.length) e = Math.max(...back);
    }
    files.push([s, e - 1]);
    s = e;
  }
  return files.filter(([a, b]) => pages.slice(a, b + 1).some(Boolean))
    .map(([a, b], i) => ({ name: `${stem} - ${i + 1}.txt`, text: pages.slice(a, b + 1).join(""), first: a, last: b }));
}

// ---------------------------------------------------------------- messages --
export const RULES = String.raw`ممنوع:
- لا تشغّل أي كود أو أداة، ولا تصنع PDF ولا صور ولا Canvas، ولا ترسل أو تنزّل أي صورة. نص فقط، والصور أضيفها أنا من الكتاب.
- لا مقدمة ولا تعليق ولا أسئلة.
- لو ما قدرت تكمل لأي سبب، اكتب سطر واحد [[STOP: السبب]] ولا تكتب ملخص بديل.

الشروط:
1. اللغة: نفس لغة الكتاب، بدون ترجمة.
2. الطول: كل جزء له عدد كلمات في الخطة، ونسبته من صفحاته مكتوبة جنبه. النسبة تختلف حسب المحتوى: الصفحات اللي فيها معادلات واشتقاقات وأمثلة محلولة تاخذ 35-40%، والمقدمات والتاريخ والتمارين 10-15%، والباقي حوالي 30%. داخل الجزء وزّع الكلمات بنفس الطريقة: تفصيل أكثر للمعادلات والاشتقاقات والأمثلة، واختصار للسرد التاريخي والمقدمات. لا تنزل عن عدد كلمات الجزء. لا تقصّر عشان تغطي صفحات أكثر: التزم بصفحات الجزء بس.
3. لا تحذف: الأفكار الأساسية، الأمثلة، التجارب، المعادلات والاشتقاقات خطوة بخطوة، المسائل المحلولة، الصناديق (Boxes)، الاعتراضات والردود عليها، الحوارات، التشبيهات، والملاحظات الختامية. خذ من كل وحدة بنسبتها.
4. الترتيب: نفس ترتيب الكتاب وعناوينه الفرعية بالضبط. كل عنوان من الكتاب يكون عنوان Markdown بنفس نصه ورقمه (# للفصل، ## للقسم، ### للقسم الفرعي).
5. المعادلات: LaTeX فقط. داخل السطر بين $...$، والمعادلة المستقلة في سطر لحالها بين $$...$$ ورقمها داخلها هكذا \tag{1.2.3}.
6. الأشكال: مكان كل شكل اكتب سطر لحاله فيه [FIGURE رقم الشكل] مثل [FIGURE 2.4]. الشكل اللي ما له رقم: [FIGURE p.رقم الصفحة] مثل [FIGURE p.37].
7. أرقام الصفحات: الرقم اللي في سطر === PAGE رقم === قبل كل صفحة في الملفات المرفقة، مو الرقم المطبوع في الكتاب.
8. أول سطر في كل رد: [[PART رقم الجزء | PAGES من-إلى]] وآخر سطر: [[END PART رقم الجزء | NEXT PAGE رقم]]، وفي آخر جزء: [[END PART رقم الجزء | BOOK FINISHED]]
9. المادة العلمية فقط: لا تكتب فهرس ولا محتويات ولا قوائم مراجع ولا هوامش ولا مصادر ولا شكر ولا إهداء ولا معلومات عن المؤلف أو الناشر أو حقوق النشر أو مديح الكتاب، ولا تذكر أسماء الأبحاث والمراجع في نهاية الفقرات. هذي الصفحات محذوفة من الملفات أصلاً، ولو لقيت شي منها داخل صفحات الجزء تجاهله. التمارين (EXERCISES) لخّص فكرة كل تمرين بسطر.
قبل ما ترسل: عدّ كلماتك تقريباً، وإذا أقل من المطلوب كمّل قبل الإرسال.`;

const SHORT_RULES = "المادة العلمية فقط بدون فهرس ولا محتويات ولا مراجع ولا هوامش ولا شكر ولا معلومات المؤلف والنشر، نفس لغة الكتاب، تفصيل أكثر للمعادلات والاشتقاقات والأمثلة المحلولة واختصار للمقدمات والتاريخ والتمارين، لا تحذف أمثلة ولا اشتقاقات ولا مسائل محلولة ولا Boxes ولا اعتراضات ولا حوارات، " +
  "نفس ترتيب العناوين كعناوين Markdown، المعادلات LaTeX بين $ و $$، مكان كل شكل [FIGURE رقمه]، بدون كود ولا صور ولا PDF، وبدون مقدمة";

export function partLine(p) {
  const first = `[[PART ${p.index} | PAGES ${p.start + 1}-${p.end + 1}]]`;
  const last = p.finished ? `[[END PART ${p.index} | BOOK FINISHED]]` : `[[END PART ${p.index} | NEXT PAGE ${p.end + 2}]]`;
  const where = p.from ? ` (يبدأ من «${p.from}»)` : "";
  const gap = p.skipped && p.skipped.length
    ? "، والصفحات " + p.skipped.map(([a, b]) => (a !== b ? `${a + 1}-${b + 1}` : `${a + 1}`)).join("، ") + " محذوفة من الملفات لأنها مو مادة علمية" : "";
  return `الجزء ${p.index}: صفحات ${p.start + 1}-${p.end + 1}${where}${gap}، حوالي ${fmt(p.words)} كلمة (${p.pct}% من صفحاته). أول سطر ${first} وآخر سطر ${last}`;
}

/** Parts written in one Gemini chat. A long chat gets slow and freezes, so
 *  after this many parts the userscript opens a new chat, attaches only the
 *  files that hold the next parts' pages, and sends that part's "fresh" message. */
export const CHAT_PARTS = 3;

/** The messages the userscript sends, one per part, and a redo for each. */
export function messages(stem, plan, total, nFiles, cfg = CONFIG) {
  const book = "الملفات المرفقة";
  const first = [
    `${book} كتاب واحد (${stem}) بالترتيب، وكل صفحة تبدأ بسطر === PAGE رقمها ===.`,
    `لخّص الكتاب على ${plan.length} أجزاء، جزء في كل رد، كنص فقط.`,
    `الملخص كله حوالي ${fmt(total)} كلمة (${Math.round(cfg.ratio * 100)}% من الكتاب). الخطة:`,
    ...plan.map(partLine), "", RULES, "", "اكتب الحين الجزء 1 فقط ووقف.",
  ].join("\n");
  const fresh = (k) => {
    const ps = plan.slice(k - 1, k - 1 + CHAT_PARTS), last = k - 1 + ps.length;
    return [
      `الملفات المرفقة صفحات من كتاب واحد (${stem}) بالترتيب، فيها الصفحات اللي تحتاجها لهالأجزاء، وكل صفحة تبدأ بسطر === PAGE رقمها ===.`,
      `الكتاب ملخص على ${plan.length} أجزاء، جزء في كل رد، كنص فقط. ` +
        `باقي الأجزاء تنكتب في محادثة ثانية، وهنا نكتب الأجزاء ${k} إلى ${last} بس.`,
      "خطة هالأجزاء:", ...ps.map(partLine), "", RULES, "", `اكتب الحين الجزء ${k} فقط ووقف.`,
    ].join("\n");
  };
  return plan.map((p) => {
    const min = fmt(Math.floor(p.words * 0.9));
    return {
      index: p.index, target: p.words, pct: p.pct,
      pages: [p.start + 1, p.end + 1], chatParts: CHAT_PARTS, fresh: fresh(p.index),
      message: p.index === 1 ? first
        : `نفس الكتاب المرفق (${stem}، ${book} بالترتيب). اكتب ${partLine(p)}. بس هذي الصفحات، ولا تنزل عن ${min} كلمة. نفس الشروط: ${SHORT_RULES}.`,
      redo: `ردك على الجزء ${p.index} طلع أقصر من المطلوب أو ناقص. نفس الكتاب المرفق (${stem}، ${book} بالترتيب). ` +
        `أعد كتابة ${partLine(p)} كامل من جديد، ولا تنزل عن ${min} كلمة. نفس الشروط: ${SHORT_RULES}.`,
    };
  });
}

// ----------------------------------------------------------------- replies --
/** Cut the replies into parts by their header lines; a later copy of a part wins. */
export function splitReplies(raw) {
  raw = (raw || "").replace(/\r\n/g, "\n");
  const heads = [...raw.matchAll(HEAD)];
  const parts = new Map();
  heads.forEach((m, i) => {
    const end = i + 1 < heads.length ? heads[i + 1].index : raw.length;
    const chunk = raw.slice(m.index + m[0].length, end);
    const tail = TAIL.exec(chunk);
    parts.set(+m[1], {
      index: +m[1], startLabel: m[2], endLabel: m[3],
      text: tail ? chunk.slice(0, tail.index) : chunk,
      complete: !!tail, finished: !!(tail && !tail[2]),
    });
  });
  return [...parts.keys()].sort((a, b) => a - b).map((k) => parts.get(k));
}

/** Words at the top and bottom of each page, where printed page numbers sit. */
export function edgeWords(book) {
  return book.texts.map((t) => {
    const ls = lines(t);
    const edge = [...ls.slice(0, 3), ...ls.slice(-3)];
    return new Set(edge.flatMap((l) => l.split(/\s+/)).map((w) => w.replace(/^[.,;:()]+|[.,;:()]+$/g, "")));
  });
}

export function resolvePages(parts, book) {
  let edges = null, floor = 0;
  const find = (label, lo) => {
    if (/^\d+$/.test(label)) return +label - 1;
    edges = edges || edgeWords(book);
    const hits = edges.map((w, i) => (w.has(label) ? i : -1)).filter((i) => i >= 0);
    const after = hits.filter((i) => i >= lo);
    return (after.length ? after : hits.length ? hits : [null])[0];
  };
  for (const p of parts) {
    const a = find(p.startLabel, floor);
    const b = find(p.endLabel, a ?? floor);
    if (a === null || b === null) { p.start = -1; p.end = -1; } else { p.start = a; p.end = b; floor = b; }
  }
  return parts;
}

const END_LINE = /^\s*\[\[\s*(?:BATCH|PART)\s+\d+\s+(?:START|END)\s*\]\]\s*$/gim;
/** Remove what the chat adds around the summary: code fences, file-name chips, marker lines. */
export function cleanReply(text, bookFile = "") {
  text = (text || "").replace(/\r\n/g, "\n").replace(/\u200b/g, "").replace(/^```[a-zA-Z]*\s*$/gm, "");
  const stem = bookFile.toLowerCase();
  text = text.split("\n").filter((ln) => {
    const s = ln.trim(), low = s.toLowerCase();
    return !(s && ((/\.(pdf|txt)$/.test(low) && s.length < 120 && !/\s/.test(s.replace(/^[\d]+|[\d]+$/g, "")))
      || (stem && (low === stem || (low.startsWith(stem) && /\.(txt|pdf)$/.test(low) && s.length < 160)))));
  }).join("\n").replace(END_LINE, "");
  return text.trim() + "\n";
}

/** True when the math was copied from the screen (one symbol per line). */
export function looksCopiedRendered(text) {
  const ls = lines(text);
  return ls.length >= 40 && ls.filter((l) => l.length <= 2).length > 0.25 * ls.length;
}

/** Fill in words, target and problems for every part; returns book-level notes. */
export function checkParts(parts, book, toc, weights, bookFile) {
  const n = book.n;
  const notes = [];
  let prevEnd = null;
  for (const p of parts) {
    const probs = [];
    if (p.start < 0 || p.end >= n || p.end < p.start) {
      probs.push(`أرقام الصفحات غلط (${p.start + 1}-${p.end + 1}، الكتاب ${n} صفحة)`);
      p.start = Math.max(0, Math.min(p.start, n - 1));
      p.end = Math.max(p.start, Math.min(p.end, n - 1));
    }
    const stop = STOP.exec(p.text);
    if (stop) probs.push("جيميناي وقف: " + stop[1].trim().slice(0, 100));
    if (looksCopiedRendered(p.text)) probs.push("المعادلات منسوخة من الشاشة مو بزر النسخ");
    p.clean = cleanReply(p.text, bookFile);
    p.words = countWords(p.clean);
    let src = 0, tgt = 0;
    for (let q = p.start; q <= p.end; q++) { src += weights.counts[q]; tgt += weights.counts[q] * weights.ratios[q]; }
    p.sourceWords = src; p.targetWords = Math.floor(tgt);
    if (!p.complete) probs.push("ما فيه سطر النهاية، الرد انقطع");
    if (p.words < Math.floor(p.targetWords * 0.85)) probs.push(`قصير: ${fmt(p.words)} كلمة والمطلوب ${fmt(p.targetWords)}`);
    if (prevEnd !== null) {
      if (p.start > prevEnd + 1) {
        probs.push(`فيه صفحات ناقصة قبله: ${p.start === prevEnd + 2 ? prevEnd + 2 : `${prevEnd + 2}-${p.start}`}`);
        p.redoFrom = prevEnd + 1;
      } else if (p.start < prevEnd) probs.push(`يعيد صفحات من الجزء اللي قبله (${p.start + 1}-${prevEnd + 1})`);
    }
    const heads = toc.filter(([, , pg]) => pg >= p.start && pg <= p.end);
    if (heads.length) {
      const top = Math.min(...heads.map((h) => h[0]));
      const want = heads.filter(([l]) => l <= top + 1).map(([, t]) => t);
      const got = new Set(p.clean.split("\n").filter((l) => l.trim().startsWith("#")).map((l) => norm(l.replace(/^\s*#+/, ""))));
      const body = norm(p.clean);
      const miss = want.filter((t) => !got.has(norm(t)) && !body.includes(norm(t).slice(0, 40)));
      if (miss.length > Math.max(1, 0.3 * want.length)) probs.push("ناقص عناوين: " + miss.slice(0, 3).join("، ") + (miss.length > 3 ? " ..." : ""));
    }
    p.problems = probs;
    prevEnd = Math.max(prevEnd ?? -1, p.end);
  }
  if (parts.length) {
    const content = weights.kinds.map((k, i) => (k !== "skip" ? i : -1)).filter((i) => i >= 0);
    const lastContent = content.length ? content[content.length - 1] : n - 1;
    if (!parts.some((p) => p.finished) && parts[parts.length - 1].end < lastContent)
      notes.push(`الملخص واقف عند صفحة ${parts[parts.length - 1].end + 1} والكتاب يكمل.`);
    const idx = new Set(parts.map((p) => p.index));
    const holes = [];
    for (let i = 1; i <= Math.max(...idx); i++) if (!idx.has(i)) holes.push(i);
    if (holes.length) notes.push("أجزاء ناقصة: " + holes.join("، "));
  }
  return notes;
}
