// The summarizer's logic, with no browser parts: which pages are the book's
// material, the plan of replies, the messages for Gemini, the text files for
// Gemini, and checking Gemini's replies. Same rules as summarize_book.py.
//
// A "book" here is { n, texts: [page text], outline: [[level, title, page0]] }.

// words_per_reply: about two thirds of a Gemini reply at most (Sultan, Dec 19: long replies froze Gemini; was 4300, near the max)
export const CONFIG = {
  words_per_reply: 3000, ratio: 0.30, dense_ratio: 0.38, light_ratio: 0.12,
  min_ratio: 0.10, max_ratio: 0.42, dense_min: 3.0,
};

/** Three ways a book can go (Sultan, Dec 20), picked per book:
 *  summary: Gemini summarizes to about 30% (long books);
 *  full:    Gemini rewrites without cutting, about 88%, every proof and derivation kept (short, dense math books);
 *  audio:   no Gemini, the book's own text, without contents, references, copyright pages or
 *           running heads, goes straight to the PDF and the audio (short prose books). */
export const MODES = ["summary", "full", "audio"];
export const MODE_NAMES = { summary: "تلخيص (حوالي 30%)", full: "تبسيط بدون حذف (حوالي 88%)", audio: "صوت مباشر بدون جيميناي" };
export const MODE_CFG = {
  summary: CONFIG,
  // Gemini's first reply in this mode came to about 1,450 words (Moitra, Dec 20), so its parts are smaller
  full: { ...CONFIG, words_per_reply: 2000, ratio: 0.88, dense_ratio: 0.92, light_ratio: 0.45, min_ratio: 0.4, max_ratio: 0.97 },
  audio: { ...CONFIG, ratio: 1, dense_ratio: 1, light_ratio: 1, min_ratio: 1, max_ratio: 1 },
};
export const cfgFor = (mode) => MODE_CFG[mode] || CONFIG;

export const SHORT_SUFFIX = " Short";
const B = "(?![\\p{L}\\p{N}_])";               // word end that also works for Arabic

export const fmt = (n) => Math.round(n).toLocaleString("en-US");
export const norm = (s) => (s || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

const WORD = /[\p{L}\p{M}]{2,}/gu;
const MATHSPAN = /\$\$[\s\S]+?\$\$|\$[^$\n]+?\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)/g;
/** Words made of letters only, so equations and numbers don't count. */
// In a summary an equation stands in for words: a display one counts as 8, an inline one as 2
// (the book's own pages have no $ signs, so their counts don't change).
const DISPLAYSPAN = /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]/g;
export function countWords(text) {
  const t = text || "";
  const m = t.replace(MATHSPAN, " ").match(WORD);
  const big = (t.match(DISPLAYSPAN) || []).length, small = (t.replace(DISPLAYSPAN, " ").match(MATHSPAN) || []).length;
  return (m ? m.length : 0) + 8 * big + 2 * small;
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
// A copyright / publishing page: © lines, "All rights reserved", ISBN, Library of Congress,
// printing lines, reprint permissions. Two of these on one page is enough.
const LEGAL = [/copyright\s*©|©\s*(?:19|20)\d\d|\(c\)\s*(?:19|20)\d\d|copyright\s+(?:19|20)\d\d/i, /all rights reserved/i, /\bisbn\b[\s:-]*(?:97[89])?[\d-]{9,}/i,
  /library of congress|cataloging[- ]in[- ]publication|british library cataloguing/i, /printed in (?:the )?(?:united states|great britain|u\.?s\.?a|canada|china)/i,
  /no part of this (?:book|publication) may be (?:reproduced|used)/i, /(?:grateful )?acknowledg(?:e)?ment is made|permission to reprint|reprinted (?:by|with) permission/i,
  /first (?:edition|published)|\b10 9 8 7 6 5 4 3 2 1\b|\bebook isbn\b|jacket design|book design by|published by\b/i,
  /جميع الحقوق محفوظة|حقوق الطبع|حقوق النشر|ردمك|الطبعة الأولى/];
const legalPage = (t) => LEGAL.filter((rx) => rx.test(t)).length >= 2;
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
    if (skip[p] === null && counts[p] < 700 && legalPage(book.texts[p] || "")) { skip[p] = "حقوق النشر"; continue; }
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

/** What the factory goes by when it suggests a mode: the book's own pages (no contents,
 *  references or index), its words, and how much of it is math. */
export function bookStats(book, toc) {
  const w = pageRatios(book, toc);
  let pages = 0, words = 0, mathPages = 0;
  for (let p = 0; p < book.n; p++) {
    if (w.skip[p] || w.counts[p] < 40) continue;
    pages++; words += w.counts[p];
    if (mathDensity(book.texts[p] || "", w.counts[p]) >= MATH_PAGE) mathPages++;
  }
  return { pages, words, math: pages ? Math.round(100 * mathPages / pages) : 0 };
}
// a page this full of symbols, equation lines and worked examples is a math page
const MATH_PAGE = 6;
export const SHORT_BOOK = 160;    // pages of material; longer books get summarized
export const MATH_BOOK = 25;      // % of math pages that makes a book a math book
export function suggestMode(st) {
  if (!st || st.pages >= SHORT_BOOK) return "summary";
  return st.math >= MATH_BOOK ? "full" : "audio";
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
export const RULES = String.raw`الشروط:
- لا كود ولا صور ولا Canvas، ولا مقدمة ولا تعليق ولا أسئلة.
- نفس لغة الكتاب. المادة العلمية فقط: بدون فهرس ولا مراجع ولا هوامش ولا شكر ولا معلومات نشر.
- التزم بصفحات الجزء وعدد كلماته ولا تنزل عنه. فصّل المعادلات والاشتقاقات والأمثلة المحلولة، واختصر المقدمات والتاريخ والتمارين. لا تحذف مثال ولا اشتقاق ولا Box.
- نفس ترتيب الكتاب، وعناوينه عناوين Markdown بنفس نصها ورقمها (# للفصل، ## للقسم).
- المعادلات LaTeX: $...$ داخل السطر، و$$...$$ في سطر لحالها مع \tag{رقمها}.
- مكان كل شكل سطر لحاله: [FIGURE رقمه] مثل [FIGURE 2.4]، أو [FIGURE p.37] للشكل اللي بدون رقم.
- رقم الصفحة هو اللي في سطر === PAGE رقم ===.
- لو ما قدرت تكمل، اكتب سطر واحد [[STOP: السبب]] بس.`;

const SAME_RULES = "نفس الشروط";

export function partLine(p) {
  const first = `[[PART ${p.index} | PAGES ${p.start + 1}-${p.end + 1}]]`;
  const last = p.finished ? `[[END PART ${p.index} | BOOK FINISHED]]` : `[[END PART ${p.index} | NEXT PAGE ${p.end + 2}]]`;
  const where = p.from ? ` من «${p.from}»` : "";
  const gap = p.skipped && p.skipped.length
    ? ` (بدون صفحات ${p.skipped.map(([a, b]) => (a !== b ? `${a + 1}-${b + 1}` : `${a + 1}`)).join("، ")})` : "";
  return `الجزء ${p.index}: صفحات ${p.start + 1}-${p.end + 1}${where}${gap}، حوالي ${fmt(p.words)} كلمة. أول سطر ${first} وآخر سطر ${last}`;
}

/** Parts written in one Gemini chat. A long chat gets slow and freezes, so
 *  after this many parts the userscript opens a new chat, attaches only the
 *  files that hold the next parts' pages, and sends that part's "fresh" message. */
export const CHAT_PARTS = 1;   // Dec 19: two parts' pages in one file made Gemini sum up both in the first reply

// «تبسيط بدون حذف»: the same rules, but nothing is cut, and the audio can follow it
export const FULL_RULES = String.raw`- هذا مو تلخيص: أعد كتابة صفحات الجزء كاملة بكلماتك وبنفس التفصيل تقريبًا. لا تحذف تعريف ولا مبرهنة ولا برهان ولا خطوة اشتقاق ولا مثال ولا خوارزمية، واختصر بس المقدمات والتاريخ.
- الملف يُسمع بالصوت والمعادلات ما تنقرأ: بعد كل معادلة مهمة اكتب جملة قصيرة بالكلمات تقول وش تعني.`;
export const rulesFor = (mode) => (mode === "full" ? RULES + "\n" + FULL_RULES : RULES);

/** The messages the userscript sends, one per part, and a redo for each. */
export function messages(stem, plan, total, nFiles, cfg = CONFIG, mode = "summary") {
  const RULES = rulesFor(mode);
  const SHORT_RULES = mode === "full" ? "نفس الشروط، وبدون حذف: أعد كتابته كامل مو ملخص" : SAME_RULES;
  const first = [
    `الملفات المرفقة كتاب (${stem})، وكل صفحة تبدأ بسطر === PAGE رقمها ===.`,
    `لخّصه على ${plan.length} أجزاء، جزء في كل رد:`,
    ...plan.map(partLine), "", RULES, "", "اكتب الحين الجزء 1 فقط.",
  ].join("\n");
  const fresh = (k) => {
    const ps = plan.slice(k - 1, k - 1 + CHAT_PARTS);
    return [
      `الملفات المرفقة صفحات من كتاب (${stem})، وكل صفحة تبدأ بسطر === PAGE رقمها ===.`,
      `لخّصها على ${ps.length > 1 ? ps.length + " أجزاء" : "جزء واحد"}، جزء في كل رد:`,
      ...ps.map(partLine), "", RULES, "", `اكتب الحين الجزء ${k} فقط.`,
    ].join("\n");
  };
  return plan.map((p) => {
    const min = fmt(Math.floor(p.words * 0.9));
    return {
      index: p.index, target: p.words, pct: p.pct,
      pages: [p.start + 1, p.end + 1], chatParts: CHAT_PARTS, fresh: fresh(p.index),
      message: p.index === 1 ? first : `اكتب ${partLine(p)}. لا تنزل عن ${min} كلمة. ${SHORT_RULES}.`,
      redo: `ردك على الجزء ${p.index} طلع قصير أو ناقص. أعد كتابة ${partLine(p)} كامل، ولا تنزل عن ${min} كلمة. ${SHORT_RULES}.`,
    };
  });
}

// ------------------------------------------------------------ direct audio --
const MD_SPECIAL = /([\\`*_[\]<>|$])/g;
const escMd = (s) => s.replace(MD_SPECIAL, "\\$1").replace(/^(\s*)([#=+>-]|\d+[.)]\s)/, "$1\\$2");
const ENDS = /[.!?:;"”’)\]]$/;
/** Lines at the top or bottom of pages that are running heads or page numbers. */
function runningLines(book, skip) {
  // a running head is the same line on many pages' edges ("THE BOOK"), the same line on the
  // pages of one chapter ("CHAPTER 7: SETTING EXPECTATIONS"), or a title with the page number
  // in front or behind ("12 CHAPTER 2. NONNEGATIVE ..."); a chapter's own first line
  // ("Chapter 3") is none of these
  const key = (l) => norm(l.replace(/\d+/g, ""));
  const exact = new Map(), loose = new Map();
  const edges = (ls) => [...ls.slice(0, 2), ...ls.slice(-2)];
  let pages = 0;
  for (let p = 0; p < book.n; p++) {
    if (skip[p]) continue;
    pages++;
    const es = edges(lines(book.texts[p])).filter((x) => x.length < 90);
    for (const l of new Set(es.map(norm))) if (l) exact.set(l, (exact.get(l) || 0) + 1);
    for (const l of new Set(es.map(key))) if (l) loose.set(l, (loose.get(l) || 0) + 1);
  }
  return (l) => {
    const t = l.trim();
    if (/^(?:page\s+)?(?:\d{1,4}|[ivxlc]{1,6})$/i.test(t)) return true;
    if (t.length >= 90) return false;
    const k = key(t);
    return (exact.get(norm(t)) || 0) >= 3 || (loose.get(k) || 0) >= Math.max(4, 0.25 * pages)
      || (/^\d{1,4}\s|\s\d{1,4}$/.test(t) && k.length >= 12 && (loose.get(k) || 0) >= 3);
  };
}
/** «صوت مباشر»: the book's own text as Markdown parts, the way Gemini's replies would come,
 *  so the same PDF and audio steps take it. Pages that aren't the material are left out,
 *  running heads and page numbers go, lines join into paragraphs, the outline's headings
 *  become Markdown headings, and a figure's caption gets its [FIGURE n] marker. */
export function directParts(book, toc, skip, plan) {
  const running = runningLines(book, skip);
  const heads = new Map();
  for (const [lvl, t, pg] of toc) { if (!heads.has(pg)) heads.set(pg, []); heads.get(pg).push([lvl, t]); }
  const parts = [];
  for (const pl of plan) {
    const out = [];
    let para = "";
    const flush = () => { if (para.trim()) out.push(escMd(para.trim())); para = ""; };
    for (let p = pl.start; p <= pl.end; p++) {
      if (skip[p]) continue;
      let ls = lines(book.texts[p]);
      // running heads and page numbers sit at the page's edges
      for (let k = 0; k < 2 && ls.length && running(ls[0]); k++) ls = ls.slice(1);
      for (let k = 0; k < 2 && ls.length && running(ls[ls.length - 1]); k++) ls = ls.slice(0, -1);
      // each outline heading goes where its line is on the page (or on top, if no line matches)
      const lens = ls.map((l) => l.length).sort((a, b) => a - b);
      const full = lens.length ? lens[Math.floor(lens.length * 0.7)] : 60;
      const items = ls.slice();
      const top = [];
      let from = 0;
      for (const [lvl, t] of heads.get(p) || []) {
        const k = norm(t), h = { h: "#".repeat(Math.min(3, Math.max(1, lvl))) + " " + t.replace(/[#*_`]/g, "").trim() };
        const i = items.findIndex((l, j) => j >= from && typeof l === "string" && l.length < 120 && (() => { const n = norm(l); return n && (n === k || (k.length > 6 && n.length > 3 && (k.endsWith(n) || n.endsWith(k) || n.startsWith(k)))); })());
        if (i >= 0) { items[i] = h; from = i + 1; } else top.push(h);
      }
      const seq = [...top, ...items];
      for (let i = 0; i < seq.length; i++) {
        const l = seq[i];
        if (typeof l !== "string") { flush(); out.push(l.h); continue; }
        // a short line with no full stop between paragraphs is a subheading: a paragraph of its own
        // (at a page's top it is a heading even after a sentence cut by the page break: "Chapter 2")
        const short = l.length < full * 0.6 && l.length < 70 && !ENDS.test(l) && /^[\p{Lu}\d“"]/u.test(l) && typeof seq[i + 1] === "string" && /^[\p{Lu}\d“"]/u.test(seq[i + 1]);
        if (short && (!para || i < 2)) { flush(); out.push(escMd(l)); continue; }
        const cap = /^(?:figure|fig\.)\s*(\d+(?:[.\-]\d+)*)/i.exec(l);
        if (cap) { flush(); out.push(`[FIGURE ${cap[1]}]`); }
        if (para.endsWith("-") && /^[a-z]/.test(l)) para = para.slice(0, -1) + l;
        else para += (para ? " " : "") + l;
        // a short line that ends a sentence ends its paragraph
        if (ENDS.test(l) && l.length < full * 0.8) flush();
      }
    }
    flush();
    const text = out.join("\n\n");
    parts.push(`[[PART ${pl.index} | PAGES ${pl.start + 1}-${pl.end + 1}]]\n${text}\n${pl.finished ? `[[END PART ${pl.index} | BOOK FINISHED]]` : `[[END PART ${pl.index} | NEXT PAGE ${pl.end + 2}]]`}`);
  }
  return parts.join("\n\n") + "\n";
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
  }).join("\n").replace(END_LINE, "").replace(/^[ \t]*=== PAGE \d+ ===[ \t]*$/gm, "");   // 3.40: the page marks of the text file, copied by Gemini now and then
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
    if (p.words < Math.floor(p.targetWords * 0.7)) probs.push(`قصير: ${fmt(p.words)} كلمة والمطلوب ${fmt(p.targetWords)}`);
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
