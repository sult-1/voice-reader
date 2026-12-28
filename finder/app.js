// The finder's page. One run: free candidates from the open catalogues go to Gemini with his list
// and the rules; Gemini proposes; every proposal is checked (check.js) on its own page and PDF;
// a science that is still short goes back to Gemini with the reasons. Nothing is shown as sure
// unless the check passed.
const Q = new URL(import.meta.url).search;
const { SCIENCES, START_OFF } = await import("./sciences.js" + Q);
const C = await import("./check.js" + Q);
const J = await import("./merge.js" + Q);
const W = await import("./web.js" + Q);
export const VERSION = "3.7", NEED_CORE = "1.1";
const $ = (id) => document.getElementById(id);
const KEY = "bf.v1";
const S = Object.assign({ list: "", doc: "", next: 0, sci: SCIENCES.map((s) => s.id).filter((x) => !START_OFF.includes(x)), per: 2, minYear: 2015, swaps: "", batch: 3, joins: "", tab: "new", books: [], run: null, alt: { books: [], run: null }, joined: [] }, JSON.parse(localStorage.getItem(KEY) || "{}"));
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* full */ } };
const vnum = (v) => String(v || 0).split(".").reduce((a, x, i) => a + +x * [1e6, 1e3, 1][i], 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIN_PAGES = 150, GOOD_YEAR = 2018, ROUNDS = 3;
// two result sets: new books (S.books, S.run) and free replacements (S.alt); R is the one on screen
const R = () => (S.tab === "alt" ? S.alt : S);

// -------------------------------------------------------------- bridge --
let link = null, seq = 0; const wait = new Map();
let onNote = () => {};
addEventListener("message", (e) => {
  const d = e.data; if (e.origin !== location.origin || !d || typeof d !== "object") return;
  if (d.bf === "hello") { link = d.v; paintLink(); }
  if (d.bf === "res" || d.bf === "reply") { const f = wait.get(d.id); if (f) { wait.delete(d.id); f(d); } }
  if (d.bf === "note") onNote(d.text);
  if (d.bf === "dbg") { (window.bfLog = window.bfLog || []).push(d.text); if (window.bfLog.length > 60) window.bfLog.shift(); }
});
const post = (m) => new Promise((r) => { const id = Date.now().toString(36) + "-" + (++seq); wait.set(id, r); postMessage({ ...m, id }, location.origin); });
let running = false, stopped = false, halt = () => {}, halted = new Promise(() => {});
const fresh = () => { stopped = false; halted = new Promise((r) => { halt = r; }); };   // «وقّف» ends a job at once, whatever it was waiting for
let slots = 8; const line = [];
async function limited(fn) { if (slots <= 0) await new Promise((r) => line.push(r)); slots--; try { return await fn(); } finally { slots++; const n = line.shift(); if (n) n(); } }
// OAPEN answers one request at a time and asks for a pause when hurried
const turn = {}; const SLOW = /(?:^|\.)(?:oapen\.org|doabooks\.org)$|^(?!commons|downloads)[a-z]+\.libretexts\.org$/;
async function get(url, o) {
  if (stopped) return { status: 0, err: "stop" };
  let h = ""; try { h = new URL(url).hostname; } catch (e) { /* the helper says so */ }
  if (!SLOW.test(h)) return limited(() => post({ bf: "get", url, ...o }));
  const mine = (turn[h] || Promise.resolve()).then(async () => { let r; for (let i = 0; i < 3; i++) { r = await post({ bf: "get", url, ...o }); await sleep(r.status === 429 ? 12000 : 700); if (r.status !== 429 || stopped) break; } return r; });
  turn[h] = mine.catch(() => null); return mine;
}
const DIRECT = /^https:\/\/(api\.openalex\.org|api\.crossref\.org|openlibrary\.org|open\.umn\.edu|openstax\.org\/apps)\b/;
let noAlex = 0;   // its daily share is used up: not asked again before then
async function json(url) {
  try {
    const alex = url.startsWith("https://api.openalex.org/"); if (alex && Date.now() < noAlex) return null;
    if (DIRECT.test(url)) { const r = await fetch(url, { signal: AbortSignal.timeout(25000) }); if (alex && r.status === 429) noAlex = Date.now() + 36e5; return r.ok ? await r.json() : null; }
    const r = await get(url, { accept: "application/json" }); return r.status === 200 ? JSON.parse(C.decode(r.buf, r.headers)) : null;
  } catch (e) { return null; }
}
let pdfjs = null;
async function openPdf(url, r) {
  if (!pdfjs) { pdfjs = await import("./vendor/pdf.min.mjs"); pdfjs.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdf.worker.min.mjs", import.meta.url).href; }
  return C.pdfOpener(pdfjs, get)(url, r);
}

// ---------------------------------------------------------- candidates --
const CORE = /introduction|principles|fundamentals?|foundations?|theory|theoretical|methods|mathematic|lectures?|course|textbook|primer|analysis|modell?ing|dynamics|mechanics|physics|chemistry|biology|statistic|econom|engineering|comput|algorithm|learning|systems|geology|climate/i;
const SKIP = /proceedings|conference|congress|\breport\b|guidelines?|yearbook|statistics 20|global .* 20\d\d|workshop|selected papers|abstracts|festschrift/i;
async function candidates(s) {
  const out = [];
  const add = (t, a, y, p, u) => { if (t && !SKIP.test(t) && !C.onList({ t, a }, known()) && !out.some((x) => C.norm(x.t) === C.norm(t))) out.push({ t, a: a.slice(0, 3), y, p, u }); };
  const [oa, lib, ...otl] = await Promise.all([
    json(`https://api.openalex.org/works?filter=type:book,is_oa:true,language:en,from_publication_date:${Math.max(S.minYear, GOOD_YEAR)}-01-01,${s.oa}&sort=cited_by_count:desc&per-page=100&select=display_name,publication_year,open_access,best_oa_location,primary_location,authorships`),
    C.libre({ json }),
    ...s.otl.map((q) => json(`https://open.umn.edu/opentextbooks/textbooks.json?q=${encodeURIComponent(q)}`)),
  ]);
  for (const o of otl) for (const w of ((o && o.data) || []).filter((w) => (w.copyright_year || 0) >= S.minYear)) add(w.title, (w.contributors || []).map((c) => [c.first_name, c.last_name].filter(Boolean).join(" ")), w.copyright_year, ((w.publishers || [])[0] || {}).name, w.url);
  let n = 0;
  for (const w of (oa && oa.results) || []) {
    const src = (w.primary_location || {}).source || {}, p = src.host_organization_name || src.display_name || "";
    if (/intech|mdpi|multidisciplinary digital/i.test(p + src.display_name) || !["gold", "hybrid", "diamond"].includes(w.open_access.oa_status) || !w.authorships.length || w.authorships.length > 5 || !CORE.test(w.display_name)) continue;
    add(w.display_name, w.authorships.map((a) => a.author.display_name), w.publication_year, p, (w.best_oa_location || {}).landing_page_url);
    if (++n >= 10) break;
  }
  // LibreTexts: titles only, the whole shelf, so Gemini picks from books that are really there
  const shelf = (lib || []).filter((x) => s.libs.includes(x.lib) && x.y >= S.minYear && !/^(?:map|book|remixer|supplement|exercises?|worksheets?|lab)\b|introductory chemistry|preparatory|survey of|concepts in|for allied|high school|k-?12|pre-?(?:algebra|calculus)|elementary|beginning|basic |trigonometry|college (?:algebra|math)|corequisite|arithmetic|for (?:elementary|liberal|the liberal|non)|guide|manual|workbook|project|readings/i.test(x.t) && !C.onList({ t: x.t, a: x.a }, known()));
  // a part of the shelf each time, another part next time: a question near 30,000 letters sometimes would not leave Gemini's box
  for (let i = shelf.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [shelf[i], shelf[j]] = [shelf[j], shelf[i]]; }
  out.shelf = [...new Set(shelf.map((x) => x.t.slice(0, 80)))].slice(0, 55);
  return out;
}

/** For a replacement: the LibreTexts books and open textbooks whose titles share a word with the paid one. */
async function shelfFor(title) {
  const out = [], words = [...new Set(C.norm(C.mainTitle(title.split(/\s+[—–]\s+/)[0])).split(" "))].filter((w) => w.length > 4 && !/^(?:introduction|introductory|principles?|fundamentals?|foundations?|elements|modern|advanced|theory|basic|applied|science|engineering|methods|edition|textbook|their|about)$/.test(w)).map((w) => w.replace(/(?:ical|ics|ies|ing|al|ic|es|s|y)$/, ""));
  if (!words.length) return out;
  const L = await C.libre({ json });
  out.shelf = L.filter((x) => x.y >= S.minYear && !/^(?:map|exercises?|worksheets?|lab)\b/i.test(x.t) && words.some((w) => C.norm(x.t).includes(w)) && !C.onList({ t: x.t, a: x.a }, known())).map((x) => x.t + (x.a[0] ? " (" + x.a[0] + ")" : "")).slice(0, 40);
  return out;
}

// -------------------------------------------------------------- gemini --
const titlesOf = (list) => {   // his list as short lines: only the lines that name a book in Latin letters
  const out = [];
  for (const l of String(list).split("\n")) { if (/^\s*(?:\*\*)?(?:الرابط|التوفر|الشرح|السنة|السعر|https?:)/.test(l)) continue; const m = l.match(/[A-Za-z][A-Za-z0-9'’:,.&+\- ]{5,}/g); if (m && (/\d/.test(l) || /\(/.test(l))) out.push(m.join(" | ").replace(/\s+/g, " ").slice(0, 110)); }
  return [...new Set(out)].slice(0, 220);
};
const known = () => S.list;
// Numbers matter to him: a replacement takes the number of the book it replaces, a joined book its own
// number, and only a book without one takes the next number after the last in his list.
const entries = () => S.list.split("\n").map((l, i) => { const m = /^\s*(\d{1,4})\s*[.\-)]\s*(.+)$/.exec(l); return m && { i, n: +m[1], t: m[2].split(/\s+[—–]\s+/)[0].trim(), l }; }).filter(Boolean);
function numberOf(title) { const a = C.norm(C.mainTitle(title)).replace(/^(?:the|a|an) /, ""); if (a.length < 5) return null; const e = entries().find((x) => { const b = C.norm(C.mainTitle(x.t)).replace(/^(?:the|a|an) /, ""); return b === a || (a.split(" ").length > 2 && b.startsWith(a)) || (b.split(" ").length > 2 && a.startsWith(b)); }); return e ? e.n : null; }
const splitNum = (l) => { const m = /^\s*(\d{1,4})(?:\s*[.\-):]\s*|\s+)(?=\S)(.+)$/.exec(l); return m ? { n: +m[1], x: m[2].trim() } : { n: null, x: l.trim() }; };
function prompt(group, cands, round) {
  const L = [], swap = group.some((g) => g.swap);
  if (swap) L.push("You are helping one reader replace paid science books with FREE and LEGAL ones: the author, a university or the publisher offers the COMPLETE book online. For each paid book below, think like a professor of that subject who tells a student without money what to read instead. Step 1: from your own knowledge, name the serious free textbooks on that subject: the ones professors put on their own pages, open access books of Springer, Cambridge, MIT Press, Princeton, university presses, long complete lecture-note books, open textbooks. Step 2: search the web to confirm each one, its newest edition and its address, and to find others you did not know (\"<subject> textbook open access pdf\", \"<subject> free book author website\", \"<subject> lecture notes book pdf\"). List real books only: never a web module, a course page, a chapter, a repository, a list of links, slides or a test bank, and never invent a title or an address.");
  else L.push("You are helping one reader extend a personal list of deep science books. Every book must be FREE and LEGAL: the author, a university or the publisher offers the COMPLETE book as one PDF file. Work in two steps. Step 1: search the web, several searches for each field, such as \"<topic> graduate textbook free pdf\", \"<topic> open access textbook 2022\", \"<topic> lecture notes book pdf professor site\", and open the results. Step 2: list only books whose own page you found in those searches. Never invent a title or an address.");
  L.push("", "Rules:");
  L.push(`- Edition or last update in ${S.minYear} or later, ${GOOD_YEAR} or later preferred. Give the newest free edition and its true year.`);
  L.push("- University level or above; prefer advanced undergraduate and graduate textbooks or monographs with real mathematics, methods or evidence. No popular science, no school level, no thin introductions.");
  L.push("- Choose the core of the field first: a full course textbook a professor would assign, or a broad reference. Start from the well-known free textbooks that authors and universities put online themselves. Avoid narrow topics (one species, one drug, one instrument, one country) and edited collections of chapters.");
  L.push("- Never IntechOpen, MDPI or other collections of separate papers.");
  L.push("- The complete book, at least 200 pages, in one PDF. Not a sample, a single chapter, slides, a journal issue, conference proceedings or an edited pile of unrelated papers.");
  L.push("- No psychology, self-help, philosophy or anything speculative or unproven.");
  L.push("- Never a pirated copy or a shop page. Good places: authors' own pages, university sites, Springer Open, Cambridge/MIT/Princeton open access, OAPEN/DOAB, LibreTexts, Open Book Publishers, arXiv books.");
  L.push(swap ? "- Never the paid book itself, in any edition." : "- Never a book on the reader's list below, in any edition.");
  L.push(`- ${swap ? "" : "Fill every field with the full number of books asked. "}If you know the book is free but not the PDF's address, give its page in \"u\" and leave "d" empty; every book is checked afterwards.`);
  L.push("", "Fields to fill:");
  for (const g of group) {
    L.push(`[${g.id}] ${g.en}. Give exactly ${g.swap ? 4 : Math.min(8, g.need * 2 + 2)} different books, the best and deepest first, on different topics${g.swap ? " if possible" : " within the field"}.`);
    const c = cands[g.id] || [];
    if (c.length) L.push("  Hints only, free books seen in open catalogues (most are too narrow; take one only if it meets every rule): " + c.map((x) => `"${x.t}" (${x.a.join(", ")}, ${x.y || "?"}${x.p ? ", " + x.p : ""})`).join("; "));
    if (g.swap && round > 1 && c.shelf && c.shelf.length) L.push("  Search the open web first. At most ONE of your books for this field may come from this LibreTexts shelf (publisher \"LibreTexts\", its libretexts.org page in \"u\"), and only if it is as deep as the paid book: " + c.shelf.join("; "));
    if (!g.swap && c.shelf && c.shelf.length) L.push("  Books that LibreTexts holds whole as one free PDF (publisher \"LibreTexts\", give its libretexts.org page in \"u\"); take the deepest that fit, if any: " + c.shelf.join("; "));
    if (g.fails && g.fails.length) L.push("  Already checked and rejected, do not repeat: " + g.fails.slice(-14).map((x) => `"${x.t}" (${x.why})`).join("; "));
    const have = R().books.filter((b) => b.s === g.id && b.state === "ok").map((b) => b.t); if (have.length) L.push("  Already accepted, do not repeat: " + have.join("; "));
  }
  if (!swap) L.push("", "Reader's list (do not repeat):", titlesOf(known()).map((t) => t.slice(0, 80)).join("\n"));   // replacements are compared with his list afterwards, so the question stays short
  L.push("", 'End your reply with ONE code block: one JSON object per line, no array, no comments. A few short lines about your searches may come before it. Keys: "s" field id from the brackets above; "t" exact title in English; "a" array of authors; "e" edition or version, "" if none; "y" year of that edition; "p" publisher or university; "u" the book\'s official page; "d" direct address of the complete PDF, "" if unknown; "lv" one of "grad","advanced","undergrad"; "ar" the title in Arabic; "x" what the book teaches and why it is worth reading, in 2 short simple Arabic sentences.');
  L.push("Do not write anything about copyright, licences, permissions or terms of use, not in the fields and not around the code block. The list is for one person's private study.");
  if (round > 1) L.push("The earlier proposals failed the check, so verify each address with a search this time.");
  return L.join("\n");
}
/** The last question before a book enters the list: is it deep enough? Gemini judges from the contents the tool read inside the file, not from the title. */
function judgePrompt(list, groups) {
  const L = ["You judge whether free books are deep enough for a reader who studies at advanced undergraduate and graduate level. Judge from the contents given, which were read from the files themselves, and from what you know of the book."];
  L.push("", "Books:");
  list.forEach((b, i) => { const g = groups.find((x) => x.id === b.s); L.push(`#${i + 1} "${b.t}" (${(b.a || []).join(", ")}, ${b.f.year || "?"}, ${b.f.pages ? b.f.pages + " pages" : b.f.parts ? b.f.parts.length + " chapter files" : "pages unknown"}). ${g.swap ? `Meant to replace the paid book "${g.swap}"` : `Meant as a core book for: ${g.en}`}. Contents: ${b.f.heads || "not read"}`); });
  L.push("", 'Reply with ONE code block and nothing else: one JSON object per line, one line per book. Keys: "i" the number; "k" one of "textbook","monograph","notes","collection"; "d" depth 0 to 10, where 10 is a leading graduate textbook and 5 a light first-year text; "c" 0 to 10: for a book meant as a core book, how central its subject is to that field (a subject every university programme teaches as a full course is 7 or more, even if it is only one branch; one narrow topic, one device or one species is 3 or less); for a replacement, how much of the paid book\'s subject it covers; "w" the year the authors last wrote or revised this text themselves (search for it: many LibreTexts books are old course notes, and the year above is only the last update of the site), a corrected printing or a corrected file of an old edition is not a revision: give the year of that edition, 0 if you cannot find it; "r" the reason in one short simple Arabic sentence. Be strict. Nothing about copyright or licences.');
  return L.join("\n");
}
async function judge(list, groups) {
  if (!list.length) return;
  const text = await askGemini(judgePrompt(list, groups)); if (!text) return;
  for (const m of text.matchAll(/\{[^{}]*\}/g)) {
    let o; try { o = JSON.parse(m[0]); } catch (e) { continue; } const b = list[+o.i - 1]; if (!b) continue;
    const g = groups.find((x) => x.id === b.s), w = +o.w || 0;
    if (w > 1900 && w < (b.f.year || 9999) && /LibreTexts|الفهرس|ملفاته/.test(b.f.yearFrom || "")) { b.f.year = w; b.f.yearFrom = "حسب جيميناي، والموقع حدّث نسخته بعدها"; if (w < S.minYear) { b.state = "no"; b.why = "قديم: نصه من " + w; g.fails.push({ t: b.t, why: "too old: " + w }); continue; } }
    if (w > 1900 && w < S.minYear && b.f.firstYear && b.f.firstYear <= w) { b.state = "no"; b.why = "قديم: آخر طبعة له " + w; g.fails.push({ t: b.t, why: "too old: " + w }); continue; }   // a corrected file of an old edition
    b.j = { d: +o.d || 0, c: +o.c || 0, k: String(o.k || ""), r: String(o.r || "").slice(0, 200) };
    if (b.j.k === "collection" || b.j.d < 6 || b.j.c < (g.swap && b.j.d < 7 ? 6 : 5)) { b.state = "no"; b.why = (b.j.k === "collection" ? "مجموعة مقالات، مو كتاب واحد. " : b.j.d < 6 ? "أخف من اللي تبيه. " : "موضوعه ضيق. ") + b.j.r; g.fails.push({ t: b.t, why: b.j.k === "collection" ? "a collection of papers" : b.j.d < 6 ? "not deep enough" : "too narrow" }); }
  }
}
function parse(text, group) {
  const out = [], ids = group.map((g) => g.id);
  const take = (o) => { if (Array.isArray(o)) return o.forEach(take); if (!o || typeof o !== "object" || !o.t) return; const a = Array.isArray(o.a) ? o.a : String(o.a || "").split(/\s*(?:,|;| and )\s*/); const s = String(o.s || "").replace(/[[\]]/g, ""); out.push({ s: ids.includes(s) ? s : ids.length === 1 ? ids[0] : null, t: String(o.t).trim(), a: a.map(String).filter(Boolean), e: String(o.e || ""), gy: +o.y || null, p: String(o.p || ""), u: clean(o.u), d: clean(o.d), lv: String(o.lv || ""), ar: String(o.ar || ""), x: String(o.x || "") }); };
  const clean = (u) => { const m = /https?:\/\/[^\s)\]"'<>]+/.exec(String(u || "")); return m ? m[0] : ""; };
  try { take(JSON.parse(text)); } catch (e) {
    let depth = 0, from = -1, str = false, esc = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (str) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') str = false; continue; }
      if (c === '"' && depth) str = true; else if (c === "{") { if (!depth++) from = i; } else if (c === "}" && depth && !--depth) { try { take(JSON.parse(text.slice(from, i + 1))); } catch (x) { /* a broken line is dropped */ } }
    }
  }
  return out.filter((b) => b.s);
}

// ----------------------------------------------------------------- run --

const say = (t) => { $("status").textContent = t; $("work").classList.toggle("hide", !t); };
const showWork = (on) => $("work").classList.toggle("hide", !on);
const lock = () => { const off = running || !link || !S.allow2; for (const id of ["goNew", "goAlt", "goJoin"]) $(id).disabled = off; $("stop").classList.toggle("hide", !running); for (const t of document.querySelectorAll("[data-tab]")) t.disabled = running; if (running) showWork(true); };
const setBar = (x) => { $("bar").classList.toggle("hide", x == null); if (x != null) $("bar").firstElementChild.style.width = Math.round(x * 100) + "%"; };
async function askGemini(text) {
  for (let i = 0; i < 4 && !stopped; i++) {
    const r = await post({ bf: "ask", text });
    if (stopped) return null;
    if (r.text) return r.text;
    if (r.err === "limit") { const at = r.until || Date.now() + 1800e3; while (Date.now() < at && !stopped) { say("خلص حد Neon وHelium. أكمّل لحالي الساعة " + new Date(at).toLocaleTimeString("ar-SA-u-nu-latn", { hour: "numeric", minute: "2-digit" })); await sleep(5000); } i--; continue; }
    say("جيميناي: " + r.err + ". أعيد المحاولة"); await sleep(8000);
    if (i === 2) throw new Error(r.err);
  }
  return null;
}
const score = (b) => (b.j ? b.j.d * 0.8 + b.j.c * 0.6 : 0) + (b.f.year >= GOOD_YEAR ? 4 : 0) + ({ grad: 3, advanced: 2 }[b.lv] || 0) + (b.f.pages >= 250 ? 2 : 0) + Math.min(2, (b.f.how || []).length) + (b.f.unread ? -3 : 0) + Math.max(0, (b.f.year || 0) - 2020) * 0.2;
const pool = (id) => R().books.filter((b) => b.s === id && b.state === "ok" && !b.off).sort((a, b) => score(b) - score(a));
const enough = (g) => g.need - pool(g.id).length;
async function go(mode) {
  if (running) return;
  const groups = mode === "alt"
    ? S.swaps.split("\n").map(splitNum).filter((o) => o.x).map(({ n, x }) => ({ n: n || numberOf(x.split(/\s+[—–]\s+/)[0]), id: "swap" + C.norm(x).replace(/ /g, "").slice(0, 30), ar: "بديل " + x, en: `a free replacement for the paid book "${x}": same subject, same scope, same depth or deeper`, need: 1, swap: x, fails: [] }))
    : SCIENCES.filter((s) => S.sci.includes(s.id)).map((s) => ({ ...s, need: S.per, fails: [] }));
  showWork(true);
  if (!groups.length) return say(mode === "alt" ? "اكتب كتاب واحد على الأقل." : "اختر علم واحد على الأقل.");
  if (!(await allowedNow())) return;
  running = true; fresh();
  putAside();
  const store = R(); store.books = []; store.copied = false; // a new run starts clean; what he copied is in his list text already
  store.run = { t: Date.now(), groups: groups.map((g) => ({ id: g.id, ar: g.ar, need: g.need, n: g.n || null, swap: g.swap || null })), asked: 0, proposed: 0 };
  save(); paint(); lock(); setBar(0.02);
  try {
    say("أجمع الكتب المفتوحة من الفهارس العلمية");
    const cands = {}; await Promise.all(groups.map(async (g) => { cands[g.id] = g.swap ? await shelfFor(g.swap) : await candidates(g); }));
    const size = Math.max(1, S.batch || 3), batches = []; for (let i = 0; i < groups.length; i += size) batches.push(groups.slice(i, i + size));
    let step = 0; const steps = batches.length * ROUNDS;
    for (const batch of batches) {
      for (let round = 1; round <= ROUNDS && !stopped; round++, step++) {
        const short = batch.filter((g) => enough(g) > 0); if (!short.length) { step += ROUNDS - round; break; }
        const names = short.map((g) => g.ar).join("، "), tag = `المجموعة ${batches.indexOf(batch) + 1} من ${batches.length}`;
        onNote = (t) => { if (running) say(`${tag}: ${t} (${names})`); };
        say(`${tag}: أسأل جيميناي عن ${names}`);
        const text = await askGemini(prompt(short.map((g) => ({ ...g, need: enough(g) })), cands, round));
        onNote = () => {};
        if (!text) break;
        store.run.asked++;
        const same = (x, b) => x !== b && x.s === b.s && C.norm(C.mainTitle(x.t)) === C.norm(C.mainTitle(b.t)) && C.surname((x.a || [])[0]) === C.surname((b.a || [])[0]);
        const all = parse(text, short), list = all.filter((b, i) => !all.some((x, j) => same(x, b) && ((x.gy || 0) > (b.gy || 0) || ((x.gy || 0) === (b.gy || 0) && j < i)))).filter((b) => !store.books.some((x) => x.s === b.s && C.norm(C.mainTitle(x.t)) === C.norm(C.mainTitle(b.t))));
        store.run.proposed += list.length; let left = list.length;
        const doing = () => { say(`${tag}: أتأكد من ${left} كتاب، كل واحد في صفحته`); setBar((step + 1 - left / Math.max(1, list.length) * 0.8) / steps); };
        doing();
        const q = [...list];
        await Promise.race([halted, Promise.all([0, 1, 2, 3, 4].map(async () => { while (q.length && !stopped) {
          const b = q.shift(); let r;
          try { r = await C.checkBook(b, { get, json, openPdf }, { minYear: S.minYear, minPages: MIN_PAGES, list: known(), paid: (x) => { const g = short.find((y) => y.id === x.s); if (!g || !g.swap) return false; const [t, by] = g.swap.split(/\s+[—–]\s+/); return C.norm(C.mainTitle(x.t)) === C.norm(C.mainTitle(t)) && (!by || C.authorIn(x.a, by)); } }); } catch (e) { r = { state: "maybe", why: "التأكد وقف: " + e.message, f: {} }; }
          if (stopped) return; Object.assign(b, r); store.books.push(b); const g = short.find((x) => x.id === b.s);
          if (r.state !== "ok") g.fails.push({ t: b.t, why: WHY(r) });
          if (stopped) return; left--; doing(); save(); paint();
        } }))]);
        const good = list.filter((b) => b.state === "ok" || b.state === "hand");   // the ones he would fetch himself are judged too, so his side list holds no light books
        if (good.length && !stopped) { onNote = () => say(`${tag}: جيميناي يقيّم عمق ${good.length} كتاب`); onNote(); await judge(good, short); onNote = () => {}; save(); paint(); }
      }
      if (stopped) break;
    }
    const n = groups.reduce((a, g) => a + Math.min(g.need, pool(g.id).length), 0), want = groups.reduce((a, g) => a + g.need, 0);
    say(stopped ? "وقفت. اللي تأكدت منه تحت." : n >= want ? `خلصت: ${n} كتاب مجاني متأكد منها.` : `خلصت: لقيت ${n} من ${want}. الناقص ما لقيت له كتاب مجاني يجتاز التأكد.`);
  } catch (e) { say("وقف الشغل: " + e.message + ". ابدأ البحث مرة ثانية."); }
  running = false; postMessage({ bf: "stop" }, location.origin); setBar(null);
  store.run.end = Date.now(); save(); paint(); lock();
}
const WHY = (r) => { const w = r.why || ""; return /لستتك/.test(w) ? "already on the list" : /قديم/.test(w) ? "too old: " + w.replace(/\D/g, "") : /صفحة بس|عينة|ناقص/.test(w) ? "free file is not the complete book" : /ما فيها نسخة PDF/.test(w) ? "no free PDF on its page" : /ما انفتحت|شغال|ما يوصل|مو نفس/.test(w) ? "address wrong or does not open" : /متاجر/.test(w) ? "shop or unofficial address" : "could not be confirmed as a legal complete free PDF"; };

// --------------------------------------------------------------- paint --
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const LV = { grad: "دراسات عليا", advanced: "بكالوريوس متقدم", undergrad: "بكالوريوس" };
const chosen = () => { const out = []; if (!R().run) return out; for (const g of R().run.groups) out.push({ g, list: pool(g.id).slice(0, g.need), more: pool(g.id).slice(g.need) }); return out; };
const EDW = (b) => (b.e && !/^\d{4}$/.test(b.e) ? "، " + b.e : "");
function facts(b) { const f = b.f || {}; return [(b.a || []).slice(0, 4).join(", "), (f.year || b.gy || "") + (f.firstYear ? ` (أول طبعة ${f.firstYear})` : ""), b.p || (f.cat || {}).publisher, f.pages ? f.pages + " صفحة" : "", LV[b.lv]].filter(Boolean).join(" · "); }
function card(b, n) {
  const d = el("div", "book"), f = b.f || {};
  d.append(el("b", "", (n ? n + ". " : "") + (b.ar || "")), " ", el("span", "en", b.t + EDW(b)), el("div", "facts", facts(b)));
  if (b.x) d.append(el("div", "", b.x));
  if (b.state === "ok") d.append(el("div", "facts ok", f.unread ? (f.how || []).join("، ") + ". موقعه ما فتح ملفه للأداة، فافتحه أنت قبل تعتمده." : f.parts ? `منشور فصول: ${f.parts.length} ملف PDF، ` + (f.how || []).join("، ") + (f.joined ? `. جمعتها في «${f.joined}»` : ". اضغط «اجمعه» يصير ملف واحد") : "تأكدت: فتحت الملف ولقيته كامل، " + (f.how || []).join("، ") + ". السنة " + (f.yearFrom || "")));
  else d.append(el("div", "facts " + (b.state === "no" ? "bad" : "warn"), b.why));
  if (b.state === "ok" && b.j) d.append(el("div", "facts", `العمق ${b.j.d} من 10، والتغطية ${b.j.c} من 10. ${b.j.r}`));
  const r = el("div", "row");
  const a = (u, t) => { if (!u || !/^https?:/.test(u)) return; const x = el("a", "", t); x.href = u; x.target = "_blank"; x.rel = "noopener noreferrer"; r.append(x); };
  a(f.page || (b.state !== "ok" ? b.u : ""), "صفحة الكتاب"); if (b.state !== "maybe") a(f.pdf, "ملف PDF");   // an unconfirmed copy is not linked
  if (b.state === "ok" && f.parts && !f.joined) { const x = el("button", "", "اجمعه في PDF واحد"); x.disabled = running; x.onclick = () => joinBook({ url: f.page, title: b.t, author: (b.a || []).join(", "), parts: f.parts, n: b.num }, (name, pages) => { f.joined = name; f.pages = pages; }); r.append(x); }
  if (b.state === "ok") { const x = el("button", "", "ما أبيه"); x.onclick = () => { b.off = true; save(); paint(); }; r.append(x); }
  if (b.state === "maybe" || b.state === "hand") { const x = el("button", "", "شفته وتمام، ضيفه"); x.onclick = () => { b.state = "ok"; b.f.how = ["أنت تأكدت منه"]; b.f.yearFrom = b.f.year ? b.f.yearFrom : "حسب جيميناي"; save(); paint(); }; r.append(x); }
  if (r.childNodes.length) d.append(r);
  return d;
}
function paint() {
  $("out").classList.toggle("hide", !R().run || !["new", "alt"].includes(S.tab));
  if (!R().run) return;
  const ch = chosen(), box = $("books"); box.textContent = ""; let n = S.next || 1, total = 0;
  for (const { g, list, more } of ch) {
    if (!list.length && running) continue;
    box.append(el("h3", "", (g.n ? g.n + ". " : "") + g.ar));
    for (const b of list) { b.num = g.n || n++; box.append(card(b, b.num)); total++; }
    if (!list.length) box.append(el("div", "muted", "ما لقيت له كتاب مجاني يجتاز التأكد."));
    if (more.length) { const x = el("details"); x.append(el("summary", "", `احتياط (${more.length})`)); more.forEach((b) => x.append(card(b))); box.append(x); }
  }
  const M = R().books.filter((b) => b.state === "maybe"), H = R().books.filter((b) => b.state === "hand"), N = R().books.filter((b) => b.state === "no" || b.off);
  $("tally").textContent = `${total} في اللستة، من ${R().run.proposed} مقترح`;
  $("handN").textContent = `(${H.length})`; $("hands").replaceChildren(...H.map((b) => card(b, (ch.find((c) => c.g.id === b.s && c.g.n && !c.list.length) || { g: {} }).g.n))); $("handBox").classList.toggle("hide", !H.length);
  $("maybeN").textContent = `(${M.length})`; $("noN").textContent = `(${N.length})`;
  $("maybes").replaceChildren(...M.map((b) => card(b))); $("nos").replaceChildren(...N.map((b) => { const d = el("div", "facts"); d.style.marginTop = "6px"; d.append(el("span", "en", b.t), " — " + (b.off ? "شلته أنت" : b.why)); return d; }));
  $("maybeBox").classList.toggle("hide", !M.length); $("noBox").classList.toggle("hide", !N.length);
  $("copy").disabled = !total && !H.length && !(S.aside || []).length;
}
function paintLink() { $("linkPanel").classList.toggle("hide", !!link); $("allowPanel").classList.toggle("hide", !link || !!S.allow2); lock(); if (link && vnum(link) < vnum(NEED_CORE)) say("حدّث الصفحة عشان تجي نسخة الوصلة الجديدة."); }
function paintList() { const n = C.lastNumber(S.list); $("listInfo").textContent = S.list ? `(آخر رقم ${n})` : "(فاضية)"; }

// ---------------------------------------------------------------- copy --
const esc = (t) => String(t || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function build() {
  let n = S.next || 1, html = "", text = ""; const day = new Date().toLocaleDateString("ar-u-nu-latn-ca-gregory", { day: "numeric", month: "long", year: "numeric" }); const used = [];
  for (const { g, list } of chosen()) {
    if (!list.length) continue;
    html += `<h2 dir="rtl">${esc(g.ar)}</h2>`; text += `\n${g.ar}\n`;
    for (const b of list) {
      const f = b.f, rows = [["المؤلف", (b.a || []).join(", ")], ["السنة والناشر", [f.year || b.gy, b.p || (f.cat || {}).publisher, f.pages && f.pages + " صفحة"].filter(Boolean).join("، ")], ["الشرح", b.x], ["السعر", "مجاني"], ["التوفر ومكان الوجود", (f.parts ? `منشور فصول، ${f.parts.length} ملف PDF مجاني.${f.joined ? ` مجموعة في ملف واحد: ${f.joined}.` : ""}` : f.unread ? `كامل ومجاني من ناشره، وملفه ما انفتح للأداة (${day}).` : `الكتاب كامل ملف PDF مجاني، انفتح وتأكدت منه الأداة في ${day}.`)]];
      const no = g.n || n++, title = `${no}. ${b.ar ? b.ar + " " : ""}(${b.t}${EDW(b)})`;
      html += `<h3 dir="rtl">${esc(title)}</h3>` + rows.filter((r) => r[1]).map(([k, v]) => `<p dir="rtl"><b>${k}:</b> ${esc(v)}</p>`).join("");
      text += `\n${title}\n` + rows.filter((r) => r[1]).map(([k, v]) => `${k}: ${v}`).join("\n");
      for (const [k, u] of [["الرابط", f.page || f.pdf], ["ملف PDF", f.page && f.pdf]]) if (u) { html += `<p dir="rtl"><b>${k}:</b> <a href="${esc(u)}">${esc(u)}</a></p>`; text += `\n${k}: ${u}`; }
      text += "\n"; used.push({ b, n: no });
    }
  }
  const hands = R().books.filter((b) => b.state === "hand");
  if (hands.length) {
    html += `<h2 dir="rtl">كتب مجانية تجيب ملفها بنفسك</h2>`; text += "\nكتب مجانية تجيب ملفها بنفسك\n";
    for (const b of hands) { const u = (b.f && b.f.page) || b.u, l = `${b.ar ? b.ar + " " : ""}(${b.t}) — ${(b.a || []).join(", ")}`; html += `<p dir="rtl">${esc(l)}<br><a href="${esc(u)}">${esc(u)}</a></p>`; text += `• ${l}\n${u}\n`; }
  }
  return { html, text: text.trim() + "\n", used, next: n };
}
// a result he has not copied is never lost: a new search first puts it aside with its numbers, and the next copy takes it along
function intoList(used) {
  for (const { b, n } of used) {
    const line = `${n}. ${b.t} — ${(b.a || []).slice(0, 3).join(", ")}`, L = S.list.split("\n"), e = entries().filter((x) => x.n === n).pop();
    if (e) L[e.i] = line; else { const last = entries().pop(); last ? L.splice(last.i + 1, 0, line) : L.push(line); }
    S.list = L.join("\n");
  }
  $("list").value = S.list; paintList();
}
function putAside() {
  const store = R(); if (!store.run || store.copied) return;
  const o = build(); if (!o.used.length) return;
  intoList(o.used); S.aside = [...(S.aside || []), { html: o.html, text: o.text, n: o.used.map((x) => x.n) }]; store.copied = true;
  S.next = C.lastNumber(S.list) + 1; $("next").value = S.next; save(); paintAside();
}
function paintAside() {
  const A = S.aside || []; $("asideBox").classList.toggle("hide", !A.length); if (!A.length) return;
  $("asideN").textContent = `(${A.flatMap((x) => x.n).join("، ")})`;
  $("asides").replaceChildren(...A.map((x) => { const d = el("div", "facts"); d.dir = "auto"; d.style.whiteSpace = "pre-wrap"; d.textContent = x.text; return d; }));
}
async function copy() {
  const now = build(), A = S.aside || [], fresh = R().run && !(R().copied && A.length) ? now : { html: "", text: "", used: [] };
  const o = { used: fresh.used, html: A.map((x) => x.html).join("") + fresh.html, text: A.map((x) => x.text).join("\n") + fresh.text }, count = o.used.length + A.reduce((a, x) => a + x.n.length, 0);
  if (!o.text.trim()) return;
  try { await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([o.html], { type: "text/html" }), "text/plain": new Blob([o.text], { type: "text/plain" }) })]); }
  catch (e) { await navigator.clipboard.writeText(o.text); }
  // his list in the page follows: same number replaced in its place, a new number added at the end
  intoList(o.used); S.aside = []; R().copied = true; paintAside();
  save();
  $("copied").textContent = `نسختها (${count}). ${S.tab === "alt" ? "كل كتاب برقم اللي بدّله، فحطها مكانه." : "الصقها في آخر المستند."}`;
}

// ---------------------------------------------------------------- start --
$("ver").textContent = "نسخة " + VERSION;
for (const s of SCIENCES) { const b = el("button", "", s.ar); b.type = "button"; b.dataset.id = s.id; b.onclick = () => { S.sci = S.sci.includes(s.id) ? S.sci.filter((x) => x !== s.id) : [...S.sci, s.id]; save(); chips(); }; $("chips").append(b); }
const chips = () => { for (const b of $("chips").children) b.setAttribute("aria-pressed", String(S.sci.includes(b.dataset.id))); };
chips();
$("all").onclick = () => { S.sci = SCIENCES.map((s) => s.id); save(); chips(); };
$("none").onclick = () => { S.sci = []; save(); chips(); };
for (const [id, k] of [["per", "per"], ["minYear", "minYear"], ["next", "next"]]) { $(id).value = S[k] || ""; $(id).oninput = () => { S[k] = +$(id).value || S[k]; save(); if (k === "next") paint(); }; }
$("batch").value = String(S.batch); $("batch").onchange = () => { S.batch = +$("batch").value; save(); };
$("swaps").value = S.swaps; $("swaps").oninput = () => { S.swaps = $("swaps").value; save(); };
$("joins").value = S.joins; $("joins").oninput = () => { S.joins = $("joins").value; save(); };
$("list").value = S.list; $("list").oninput = () => { S.list = $("list").value; S.next = C.lastNumber(S.list) + 1; $("next").value = S.next; save(); paintList(); paint(); };
$("addNum").onclick = () => {
  const names = $("adds").value.split("\n").map((x) => x.trim()).filter(Boolean); if (!names.length) return;
  let n = C.lastNumber(S.list); const from = n + 1, L = S.list.split("\n"), last = entries().pop();
  L.splice(last ? last.i + 1 : L.length, 0, ...names.map((x) => `${++n}. ${x}`)); S.list = L.join("\n"); $("list").value = S.list; $("adds").value = ""; S.next = n + 1; $("next").value = S.next; save(); paintList(); paint();
  $("addSaid").textContent = names.length === 1 ? `أخذ رقم ${n}` : `أخذت الأرقام من ${from} إلى ${n}`;
};
if (!S.next) { S.next = C.lastNumber(S.list) + 1; $("next").value = S.next; }
paintList();
if (S.doc) { $("doc").href = S.doc; $("doc").classList.remove("hide"); }
const tab = (t) => { S.tab = t; save(); for (const b of document.querySelectorAll("[data-tab]")) b.setAttribute("aria-selected", String(b.dataset.tab === t)); for (const p of document.querySelectorAll("[data-pane]")) p.classList.toggle("hide", p.dataset.pane !== t); $("copied").textContent = ""; if (!running) say(""); paint(); };
for (const b of document.querySelectorAll("[data-tab]")) b.onclick = () => tab(b.dataset.tab);
const start = (m) => { if (running) return; putAside(); S.next = C.lastNumber(S.list) + 1; $("next").value = S.next; go(m); };
$("goNew").onclick = () => start("new"); $("goAlt").onclick = () => start("alt");
$("stop").onclick = () => { stopped = true; halt(); for (const [, f] of wait) f({ status: 0, err: "stop" }); wait.clear(); say("أوقف"); };

// --------------------------------------------------------------- joining --
const paintDir = async () => { const h = await J.folder(false); $("dirSaid").textContent = h ? `الحفظ في مجلد «${h.name}»` : ""; $("dir").textContent = h ? "غيّر المجلد" : "اختر مجلد الحفظ"; };
$("dir").onclick = async () => { try { await J.pickFolder(); } catch (e) { /* he closed it */ } paintDir(); };
async function needDir() { let h = await J.folder(true); if (!h) h = await J.pickFolder(); paintDir(); return h; }
function paintJoined() {
  $("joined").replaceChildren(...S.joined.map((x) => {
    const d = el("div", "book"); d.append(el("b", "", x.n ? x.n + ". " : ""), el("b", "en", x.title));
    if (x.parts) d.append(el("div", "facts", `${x.parts.length} ملف لهذا الكتاب`));
    if (x.err || x.name) d.append(el("div", "facts " + (x.err ? "bad" : "ok"), x.err || `انجمعت في «${x.name}»، ${x.pages} صفحة` + (x.missing.length ? `. ناقصه: ${x.missing.join("، ")}` : "")));
    else d.append(el("div", "facts", x.now || "ينتظر دوره"));
    if (x.parts) { const t = el("details"); t.append(el("summary", "", "ترتيب الفصول")); const o = el("ol"); o.dir = "ltr"; x.parts.forEach((p) => o.append(el("li", "", p.t))); t.append(o); d.append(t); }
    if (x.web) { const r = el("div", "row"), b = el("button", "", "اجمع صفحاته للحفظ PDF"); b.disabled = running; b.onclick = () => webBook(x); r.append(b); d.append(r); }
    return d;
  }));
}
/** One book: its chapters into one file in his folder. */
async function joinBook(x, done) {
  if (running) return; let dir; try { dir = await needDir(); } catch (e) { return say("اختر مجلد الحفظ أول."); }
  running = true; fresh(); lock();
  try { const r = await joinOne(x, dir); if (r) { done && done(r.name, r.pages); say(`جمعته: «${r.name}»، ${r.pages} صفحة` + (r.missing.length ? `، وناقصه ${r.missing.join("، ")}` : "")); } else say("وقفت."); } catch (e) { say("ما ضبط الدمج: " + e.message); }
  running = false; setBar(null); save(); lock(); paint();
}
async function joinOne(x, dir) {
  const r = await J.merge(x.parts, x.title, x.author, get, (i, n, t) => { say(`أجمع «${x.title}»: ${i} من ${n} (${t})`); setBar(i / n); }, () => stopped);
  if (!r) return null;
  return { ...r, bytes: null, name: await J.saveTo(dir, (x.n ? x.n + " " : "") + x.title, r.bytes) };
}
$("goJoin").onclick = async () => {
  if (running) return; const rows = S.joins.split("\n").map((l) => { const u = l.match(/https?:\/\/[^\s،,]+/g), n = /^\s*(\d{1,4})\b/.exec(l), e = n && entries().find((x) => x.n === +n[1]); return u && { url: u[0], files: u.length > 1 || /\.pdf(?:$|\?)|\/pdf$/i.test(u[0]) ? u : null, n: n ? +n[1] : null, title: e ? e.t : u[0], named: !!e }; }).filter(Boolean);
  if (!rows.length) return say("الصق رابط صفحة كتاب واحد على الأقل.");
  if (!(await allowedNow())) return;
  let dir; try { dir = await needDir(); } catch (e) { return say("اختر مجلد الحفظ أول."); }
  running = true; fresh(); S.joined = rows; lock(); paintJoined(); let next = C.lastNumber(S.list);
  for (const x of rows) {   // first every book's own place, with its number and its chapters
    if (stopped) break; if (x.files) { x.parts = x.files.map((u, i) => ({ u, t: x.files.length > 1 ? "Part " + (i + 1) : x.title })); if (!x.n) x.n = ++next; continue; } x.now = "أقرأ صفحته"; paintJoined(); say("أقرأ صفحات الكتب");
    try {
      const p = await J.lookAt(x.url, get);
      if (p.err) x.err = p.err;
      else { if (!x.named) x.title = p.title; x.url = p.url; if (!x.n) x.n = numberOf(p.title) || ++next; if (p.parts.length < 4) { x.err = "ما فيه فصول PDF في هالصفحة، الكتاب صفحات ويب."; x.web = true; } else x.parts = p.parts; }
    } catch (e) { x.err = "ما ضبط: " + e.message; }
    x.now = ""; paintJoined();
  }
  for (const x of rows.filter((x) => x.parts)) {
    if (stopped) break; x.now = "أجمع فصوله"; paintJoined();
    try { const r = await joinOne(x, dir); if (!r) break; Object.assign(x, { name: r.name, pages: r.pages, files: r.files, missing: r.missing }); } catch (e) { x.err = "ما ضبط: " + e.message; }
    x.now = ""; save(); paintJoined();
  }
  const n = rows.filter((x) => x.name).length; say(stopped ? "وقفت." : `خلصت: ${n} من ${rows.length} انجمعت، كل كتاب في ملف باسمه ورقمه.`);
  running = false; setBar(null); save(); lock(); paintJoined();
};
async function webBook(x) {
  if (running) return; running = true; fresh(); lock();
  try {
    say("أقرأ فهرس الكتاب"); const r = await get(x.url, { timeout: 60000 }); if (r.status !== 200 || !r.buf) throw new Error("الصفحة ما انفتحت");
    const pages = W.pagesOf(C.decode(r.buf, r.headers), r.url || x.url); const whole = pages.length < 3 && r.buf.byteLength > 3e5; if (whole) pages.splice(0, 9, { u: r.url || x.url, t: x.title }); if (!whole && pages.length < 3) throw new Error("ما لقيت فهرس لصفحات الكتاب");
    const g = await W.gather(pages.slice(0, 600), get, (i, n, t) => { say(`أجمع «${x.title}»: صفحة ${i} من ${n} (${t})`); setBar(i / n); }, () => stopped);
    if (g) { x.err = `جمعت ${g.got} صفحة ويب` + (g.missing.length ? `، وما انفتحت ${g.missing.length}` : "") + ". في نافذة الطباعة اختر Save as PDF."; paintJoined(); say(x.err); await W.show((x.n ? x.n + " " : "") + x.title, g.box); } else say("وقفت.");
  } catch (e) { say("ما ضبط: " + e.message); }
  running = false; setBar(null); lock(); paintJoined();
}
$("copy").onclick = () => copy().catch((e) => { $("copied").textContent = "النسخ ما ضبط: " + e.message; });
// Tampermonkey asks once whether the helper may read any site. A small neutral page tells whether he allowed it.
// "Allow once" covers one request, so two sites must answer, and quickly.
async function probe() {
  const one = (u) => Promise.race([post({ bf: "get", url: u, timeout: 60000 }), sleep(12000).then(() => ({ status: 0 }))]);
  S.allow2 = (await one("https://example.com/")).status === 200 && (await one("https://www.iana.org/")).status === 200; save(); paintLink(); return S.allow2;
}
// the permission can lapse (a temporary one does): every job starts by checking it, and says so plainly
async function allowedNow() { say("أتأكد إن الوصلة مسموح لها"); if (await probe()) { say(""); return true; } say("سماح القراءة ما هو شغال الحين. الخطوات فوق ترجعه."); scrollTo({ top: 0, behavior: "smooth" }); return false; }
$("allow").onclick = async () => { $("allow").disabled = true; $("allowSaid").textContent = "أجرب…"; const ok = await probe(); $("allow").disabled = false; $("allowSaid").textContent = ok ? "" : "للحين ما انفتح السماح. تأكد إن النجمة * انضافت وانحفظت، وحدّث الصفحة."; if (ok) say("تمام، كل شيء جاهز. اختر العلوم واضغط «ابحث»."); };
let sent = false;
$("install").onclick = () => { sent = true; open("finder.user.js", "_blank"); };
document.addEventListener("visibilitychange", () => { if (!document.hidden && sent && !link) location.reload(); });
addEventListener("beforeunload", (e) => { if (running) e.preventDefault(); });
tab(["new", "alt", "join", "mine"].includes(S.tab) ? S.tab : "new"); paintJoined(); paintDir(); paintAside();
if (R().run && !R().run.end) say("البحث وقف قبل يكمل. اللي تأكدت منه تحت.");
window.bfOK = true;
for (let i = 0; i < 12 && !link; i++) { postMessage({ bf: "ping" }, location.origin); await sleep(i < 4 ? 250 : 700); }
paintLink();
if (/[?&]test\b/.test(location.search)) window.__bf = { S, C, J, W, joinOne, get, json, openPdf, candidates, prompt, parse, judge, go, build, putAside, intoList, SCIENCES };
