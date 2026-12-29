// The finder's page. One run: free candidates from the open catalogues go to Gemini with his list
// and the rules; Gemini proposes; every proposal is checked (check.js) on its own page and PDF;
// a science that is still short goes back to Gemini with the reasons. Nothing is shown as sure
// unless the check passed.
const Q = new URL(import.meta.url).search;
const { SCIENCES, START_OFF } = await import("./sciences.js" + Q);
const C = await import("./check.js" + Q);
const J = await import("./merge.js" + Q);
const F = await import("./shelf.js" + Q);
export const VERSION = "5.0", NEED_CORE = "1.1";
const $ = (id) => document.getElementById(id);
const KEY = "bf.v1";
const S = Object.assign({ list: "", doc: "", next: 0, sci: SCIENCES.map((s) => s.id).filter((x) => !START_OFF.includes(x)), per: 2, minYear: 2015, swaps: "", batch: 3, joins: "", src: {}, lib: {}, mark: {}, sought: {}, auto: false, tab: "new", books: [], run: null, alt: { books: [], run: null } }, JSON.parse(localStorage.getItem(KEY) || "{}"));
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* full */ } };
const vnum = (v) => String(v || 0).split(".").reduce((a, x, i) => a + +x * [1e6, 1e3, 1][i], 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIN_PAGES = 150, GOOD_YEAR = 2018, ROUNDS = 3, NEAR = 2, LIMIT = 3;   // NEAR: more rounds one step aside from the subject; LIMIT: numbers that may stay without a book before new books wait
// two result sets: new books (S.books, S.run) and free replacements (S.alt); R is the one on screen
let runMode = null;   // a search keeps its own results whichever tab he looks at meanwhile
const R = () => ((runMode || S.tab) === "alt" ? S.alt : S);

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
async function reader() { if (!pdfjs) { pdfjs = await import("./vendor/pdf.min.mjs"); pdfjs.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdf.worker.min.mjs", import.meta.url).href; } return pdfjs; }
async function openPdf(url, r) { return C.pdfOpener(await reader(), get)(url, r); }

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
/** Every line gets its number at once: its own, the one its book has in the list, or the next free one. */
const numbered = (l) => { let n = Math.max(C.lastNumber(S.list), ...l.map((o) => o.n || 0)); return l.map((o) => ({ ...o, n: o.n || numberOf(o.x.split(/\s+[—–]\s+/)[0]) || ++n })); };
const splitNum = (l) => { const m = /^\s*(\d{1,4})(?:\s*[.\-):]\s*|\s+)(?=\S)(.+)$/.exec(l); return m ? { n: +m[1], x: m[2].trim() } : { n: null, x: l.trim() }; };
function prompt(group, cands, round) {
  const L = [], swap = group.some((g) => g.swap), near = group.some((g) => g.near);
  if (near && swap) L.push("You are helping one reader fill places in a personal list of deep science books. For each book below no free book of the same depth was found on exactly its subject, so take ONE step aside: a neighbouring subject that shares its objects, methods or mathematics (for a chemistry book about one class of molecules: another class, or the theory and spectroscopy behind them), where a COMPLETE free textbook or monograph exists with the SAME depth or deeper. Never go lighter to stay closer. The author, a university or the publisher must offer the whole book online. Work in two steps. Step 1: from your own knowledge name the strongest free textbooks on the two or three nearest subjects: open access books of Springer, Cambridge, MIT Press, Princeton and university presses, books professors put on their own pages, long complete lecture-note books. Step 2: search the web, many searches, to confirm each one, its newest edition and its address. List real books only: never a web module, a course page, a chapter, slides or a list of links, and never invent a title or an address.");
  else if (swap) L.push("You are helping one reader replace paid science books with FREE and LEGAL ones: the author, a university or the publisher offers the COMPLETE book online. For each paid book below, think like a professor of that subject who tells a student without money what to read instead. Step 1: from your own knowledge, name the serious free textbooks on that subject: the ones professors put on their own pages, open access books of Springer, Cambridge, MIT Press, Princeton, university presses, long complete lecture-note books, open textbooks. Step 2: search the web to confirm each one, its newest edition and its address, and to find others you did not know (\"<subject> textbook open access pdf\", \"<subject> free book author website\", \"<subject> lecture notes book pdf\"). List real books only: never a web module, a course page, a chapter, a repository, a list of links, slides or a test bank, and never invent a title or an address.");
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
  if (near && !swap) L.push("(The core subjects of these fields gave no more books that pass. Widen now: less obvious branches of each field and its borders with other sciences, at the same depth.)");
  for (const g of group) {
    L.push(`[${g.id}] ${g.near && g.swap ? `a stand-in from a neighbouring subject for "${g.swap}"` : g.en}. Give exactly ${g.swap ? 4 : Math.min(8, g.need * 2 + 2)} different books, the best and deepest first, on different topics${g.swap ? " if possible" : " within the field"}.`);
    const c = cands[g.id] || [];
    if (c.length) L.push("  Hints only, free books seen in open catalogues (most are too narrow; take one only if it meets every rule): " + c.map((x) => `"${x.t}" (${x.a.join(", ")}, ${x.y || "?"}${x.p ? ", " + x.p : ""})`).join("; "));
    if (g.swap && round > 1 && c.shelf && c.shelf.length) L.push("  Search the open web first. At most ONE of your books for this field may come from this LibreTexts shelf (publisher \"LibreTexts\", its libretexts.org page in \"u\"), and only if it is as deep as the paid book: " + c.shelf.join("; "));
    if (!g.swap && c.shelf && c.shelf.length) L.push("  Books that LibreTexts holds whole as one free PDF (publisher \"LibreTexts\", give its libretexts.org page in \"u\"); take the deepest that fit, if any: " + c.shelf.join("; "));
    if (g.fails && g.fails.length) L.push("  Already checked and rejected, do not repeat: " + g.fails.slice(-14).map((x) => `"${x.t}" (${x.why})`).join("; "));
    const have = R().books.filter((b) => b.s === g.id && b.state === "ok").map((b) => b.t); if (have.length) L.push("  Already accepted, do not repeat: " + have.join("; "));
  }
  if (!swap) L.push("", "Reader's list (do not repeat):", titlesOf(known()).map((t) => t.slice(0, 80)).join("\n"));   // replacements are compared with his list afterwards, so the question stays short
  L.push("", 'End your reply with ONE code block: one JSON object per line, no array, no comments. A few short lines about your searches may come before it. Keys: "s" field id from the brackets above; "t" exact title in English; "a" array of authors; "e" edition or version, "" if none; "y" year of that edition; "p" publisher or university; "u" the book\'s official page; "d" direct address of the complete PDF, "" if unknown; "lv" one of "grad","advanced","undergrad"; "ar" the title in Arabic; "x" what the book teaches and why it is worth reading, in 2 short simple Arabic sentences' + (swap ? ": the first says what it teaches, the second how it compares with the book it replaces" + (near ? " and what joins the two subjects" : "") : "") + ".");
  L.push("Do not write anything about copyright, licences, permissions or terms of use, not in the fields and not around the code block. The list is for one person's private study.");
  if (round > 1) L.push("The earlier proposals failed the check, so verify each address with a search this time.");
  return L.join("\n");
}
/** The last question before a book enters the list: is it deep enough? Gemini judges from the contents the tool read inside the file, not from the title. */
function judgePrompt(list, groups) {
  const L = ["You judge whether free books are deep enough for a reader who studies at advanced undergraduate and graduate level. Judge from the contents given, which were read from the files themselves, and from what you know of the book."];
  L.push("", "Books:");
  list.forEach((b, i) => { const g = groups.find((x) => x.id === b.s); L.push(`#${i + 1} "${b.t}" (${(b.a || []).join(", ")}, ${b.f.year || "?"}, ${b.f.pages ? b.f.pages + " pages" : b.f.parts ? b.f.parts.length + " chapter files" : "pages unknown"}). ${g.near && g.swap ? `Meant to stand in, from a neighbouring subject, for "${g.swap}"` : g.swap ? `Meant to replace the book "${g.swap}"` : `Meant as a core book for: ${g.en}`}. Contents: ${b.f.heads || "not read"}`); });
  L.push("", 'Reply with ONE code block and nothing else: one JSON object per line, one line per book. Keys: "i" the number; "k" one of "textbook","monograph","notes","collection"; "d" depth 0 to 10, where 10 is a leading graduate textbook and 5 a light first-year text; "c" 0 to 10: for a book meant as a core book, how central its subject is to that field (a subject every university programme teaches as a full course is 7 or more, even if it is only one branch; one narrow topic, one device or one species is 3 or less); for a replacement, how much of the replaced book\'s subject it covers; for a stand-in from a neighbouring subject, how near and how useful that subject is to a reader of the replaced book; "o" for a replacement or a stand-in only: the depth 0 to 10 of the book it replaces, on the same scale; "w" the year the authors last wrote or revised this text themselves (search for it: many LibreTexts books are old course notes, and the year above is only the last update of the site), a corrected printing or a corrected file of an old edition is not a revision: give the year of that edition, 0 if you cannot find it; "r" the reason in one short simple Arabic sentence. Be strict. Nothing about copyright or licences.');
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
    b.j = { o: g.swap ? +o.o || 0 : 0, d: +o.d || 0, c: +o.c || 0, k: String(o.k || ""), r: String(o.r || "").slice(0, 200) };
    if (g.swap && b.j.o && b.j.d < b.j.o) { b.state = "no"; b.why = `أخف من الأصلي: عمقه ${b.j.d} والأصلي ${b.j.o}. ` + b.j.r; g.fails.push({ t: b.t, why: "lighter than the book it replaces" }); continue; }
    if (b.near && b.j.k !== "collection" && b.j.d >= 7 && b.j.c >= 4) continue;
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
const lock = () => { const off = running || !link || !S.allow2; for (const id of ["goNew", "goAlt", "goFiles", "goLinks"]) $(id).disabled = off; $("stop").classList.toggle("hide", !running); for (const t of document.querySelectorAll("[data-tab]")) t.disabled = running; if (running) showWork(true); };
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
/** What is still open from an earlier search stays on the screen beside the new one; what he took is only kept for copying. */
function carry(store, groups, mode) {
  const old = store.run ? store.books.filter((b) => b.state === "ok" && !b.off && !b.no) : []; store.books = []; const out = [];
  for (const g of store.run ? store.run.groups : []) {
    const l = old.filter((b) => b.s === g.id), same = groups.find((x) => x.id === g.id); if (!l.length) continue;
    if (same && mode === "alt") continue;                        // asked for again: starts over
    store.books.push(...l); if (same) same.need += l.length; else out.push({ ...g, need: l.length });
  }
  return out;
}
async function go(mode, lines) {
  if (running) return;
  const groups = mode === "alt"
    ? numbered((lines || S.swaps).split("\n").map(splitNum).filter((o) => o.x)).map(({ n, x }) => ({ n, id: "swap" + C.norm(x).replace(/ /g, "").slice(0, 30), ar: x, en: `a free replacement for the book "${x}": same subject, same scope, same depth or deeper`, need: 1, swap: x, fails: [], from: n && entries().some((e) => e.n === n) ? "list" : "" }))
    : SCIENCES.filter((s) => S.sci.includes(s.id)).map((s) => ({ ...s, need: S.per, fails: [] }));
  showWork(true);
  if (!groups.length) return say(mode === "alt" ? "اكتب كتاب واحد على الأقل." : "اختر علم واحد على الأقل.");
  if (!(await allowedNow())) return;
  running = true; fresh();
  runMode = mode;
  S.next = C.lastNumber(S.list) + 1; $("next").value = S.next;
  const store = R(), kept = carry(store, groups, mode); store.copied = false; // a new run starts clean; what he copied is in his list text already
  store.run = { t: Date.now(), groups: groups.map((g) => ({ id: g.id, ar: g.ar, need: g.need, n: g.n || null, swap: g.swap || null, from: g.from || "" })).concat(kept), asked: 0, proposed: 0 };
  save(); paint(); lock(); setBar(0.02);
  try {
    say("أجمع الكتب المفتوحة من الفهارس العلمية");
    if (mode === "alt") {   // first the book itself: it may be free as it is
      for (const g of groups) {
        if (stopped) break; const [t, by] = g.swap.split(/\s+[—–]\s+/), a = (by || "").split(/\s*[,،]\s*/).filter(Boolean); if (S.sought[g.n] || !a.length || (S.src[g.n] || {}).files || (S.src[g.n] || {}).web) continue;
        say(`أدوّر ملف الكتاب نفسه: ${g.ar}`); const b = { s: g.id, t, a, e: "", gy: null, p: "", u: (S.src[g.n] || {}).page || "", d: "", lv: "", ar: "", x: "", own: true };
        let r; try { r = await Promise.race([halted.then(() => null), C.checkBook(b, { get, json, openPdf }, { minYear: 1900, minPages: 100, list: "" })]); } catch (e) { r = null; } if (!r) continue;
        if (r.state === "ok" && !r.f.unread) { Object.assign(b, r); store.books.push(b); save(); paint(); }
      }
    }
    const cands = {}; await Promise.all(groups.map(async (g) => { cands[g.id] = g.swap ? await shelfFor(g.swap) : await candidates(g); }));
    const size = Math.max(1, S.batch || 3), batches = []; for (let i = 0; i < groups.length; i += size) batches.push(groups.slice(i, i + size));
    let step = 0; const extra = mode === "alt" ? NEAR : 1, all = ROUNDS + extra, steps = batches.length * all;
    for (const batch of batches) {
      for (let round = 1; round <= all && !stopped; round++, step++) {
        const short = batch.filter((g) => enough(g) > 0); if (!short.length) { step += all - round; break; } const near = round > ROUNDS; short.forEach((g) => { g.near = near; });
        const names = short.map((g) => g.ar).join("، "), tag = `المجموعة ${batches.indexOf(batch) + 1} من ${batches.length}`;
        onNote = (t) => { if (running) say(`${tag}: ${t} (${names})`); };
        say(`${tag}: ${near ? "أدوّر موضوع قريب بنفس العمق أو أعلى" : mode === "alt" ? "أدوّر بديل مجاني" : "أسأل جيميناي"} (${names})`);
        const text = await askGemini(prompt(short.map((g) => ({ ...g, need: enough(g) })), cands, round));
        onNote = () => {};
        if (!text) break;
        store.run.asked++;
        const same = (x, b) => x !== b && x.s === b.s && C.norm(C.mainTitle(x.t)) === C.norm(C.mainTitle(b.t)) && C.surname((x.a || [])[0]) === C.surname((b.a || [])[0]);
        const got1 = parse(text, short), list = got1.filter((b, i) => !got1.some((x, j) => same(x, b) && ((x.gy || 0) > (b.gy || 0) || ((x.gy || 0) === (b.gy || 0) && j < i)))).filter((b) => !store.books.some((x) => x.s === b.s && C.norm(C.mainTitle(x.t)) === C.norm(C.mainTitle(b.t))));
        store.run.proposed += list.length; let left = list.length;
        const doing = () => { say(`${tag}: أتأكد من ${left} كتاب، كل واحد في صفحته`); setBar((step + 1 - left / Math.max(1, list.length) * 0.8) / steps); };
        doing();
        const q = [...list];
        await Promise.race([halted, Promise.all([0, 1, 2, 3, 4].map(async () => { while (q.length && !stopped) {
          const b = q.shift(); let r;
          try { r = await C.checkBook(b, { get, json, openPdf }, { minYear: S.minYear, minPages: MIN_PAGES, list: known(), paid: (x) => { const g = short.find((y) => y.id === x.s); if (!g || !g.swap) return false; const [t, by] = g.swap.split(/\s+[—–]\s+/); return C.norm(C.mainTitle(x.t)) === C.norm(C.mainTitle(t)) && (!by || C.authorIn(x.a, by)); } }); } catch (e) { r = { state: "maybe", why: "التأكد وقف: " + e.message, f: {} }; }
          if (stopped) return; Object.assign(b, r); if (near) b.near = true;
          if (r.state === "ok" && r.f.unread) { b.state = "hand"; b.why = "مجاني، بس موقعه ما يعطي الملف للأداة"; r = b; }   // a file the tool can't fetch would leave its number empty
          store.books.push(b); const g = short.find((x) => x.id === b.s);
          if (r.state !== "ok") g.fails.push({ t: b.t, why: WHY(r) });
          if (stopped) return; left--; doing(); save(); paint();
        } }))]);
        const good = list.filter((b) => b.state === "ok" || b.state === "hand");   // the ones he would fetch himself are judged too, so his side list holds no light books
        if (good.length && !stopped) { onNote = () => say(`${tag}: جيميناي يقيّم عمق ${good.length} كتاب`); onNote(); await judge(good, short); onNote = () => {}; save(); paint(); }
      }
      if (stopped) break;
    }
    if (mode === "alt" && !stopped) for (const g of groups) S.sought[g.n] = { t: Date.now(), ok: pool(g.id).length > 0 };
    const n = groups.reduce((a, g) => a + Math.min(g.need, pool(g.id).length), 0), want = groups.reduce((a, g) => a + g.need, 0);
    say(stopped ? "وقفت. اللي تأكدت منه تحت." : n >= want ? `خلصت: ${n} كتاب مجاني متأكد منها.` : mode === "alt" ? `خلصت: ${n} من ${want} لها كتاب. الباقي ما لقيت له بديل بعمقه، ورقمه ياخذه أول كتاب جديد تعتمده.` : `خلصت: لقيت ${n} من ${want}. الباقي ما لقيت له كتاب مجاني يجتاز التأكد.`);
  } catch (e) { say("وقف الشغل: " + e.message + ". ابدأ البحث مرة ثانية."); }
  running = false; postMessage({ bf: "stop" }, location.origin); setBar(null);
  store.run.end = Date.now(); runMode = null; save(); paint(); lock(); if (S.tab !== "new" && S.tab !== "alt") paintFiles(); share().catch(() => {});
}
const WHY = (r) => { const w = r.why || ""; return /لستتك/.test(w) ? "already on the list" : /قديم/.test(w) ? "too old: " + w.replace(/\D/g, "") : /صفحة بس|عينة|ناقص/.test(w) ? "free file is not the complete book" : /ما فيها نسخة PDF/.test(w) ? "no free PDF on its page" : /ما انفتحت|شغال|ما يوصل|مو نفس/.test(w) ? "address wrong or does not open" : /متاجر/.test(w) ? "shop or unofficial address" : "could not be confirmed as a legal complete free PDF"; };

// --------------------------------------------------------------- paint --
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const LV = { grad: "دراسات عليا", advanced: "بكالوريوس متقدم", undergrad: "بكالوريوس" };
const chosen = () => { const out = []; if (!R().run) return out; for (const g of R().run.groups) { const p = pool(g.id).sort((a, b) => (b.no ? 1 : 0) - (a.no ? 1 : 0)), k = Math.max(g.need, p.filter((b) => b.no).length); out.push({ g, list: p.slice(0, k), more: p.slice(k) }); } return out; };
// a number once taken stays with its book: `no` is set when he takes the result (or copies it)
const empty1 = () => Object.entries(S.sought).filter(([n, x]) => x && x.ok === false && !S.mark[n]).map(([n]) => +n).sort((a, b) => a - b);
const oldName = (n) => (entries().find((e) => e.n === n) || {}).t || "";
/** Hands out numbers for new books: first the ones whose book was never found, then the next after the last. */
function giver() { const free = empty1().filter((n) => ![...S.books, ...((S.alt || {}).books || [])].some((b) => b.no === n)); let n = firstFree(); return () => (free.length ? free.shift() : n++); }
const searching = () => running && !!R().run && !R().run.end;   // files being fetched don't keep him from taking a result
const firstFree = () => Math.max(S.next || 1, ...[...S.books, ...((S.alt || {}).books || [])].map((b) => (b.no || 0) + 1));
const EDW = (b) => (b.e && !/^\d{4}$/.test(b.e) ? "، " + b.e : "");
function facts(b) { const f = b.f || {}; return [(b.a || []).slice(0, 4).join(", "), (f.year || b.gy || "") + (f.firstYear ? ` (أول طبعة ${f.firstYear})` : ""), b.p || (f.cat || {}).publisher, f.pages ? f.pages + " صفحة" : "", LV[b.lv]].filter(Boolean).join(" · "); }
function card(b, n) {
  const d = el("div", "book"), f = b.f || {};
  d.append(el("b", "", (n ? n + ". " : "") + (b.ar || "")), " ", el("span", "en", b.t + EDW(b)), el("div", "facts", facts(b)));
  if (b.x) d.append(el("div", "", b.x));
  if (b.state === "ok") d.append(el("div", "facts ok", f.unread ? (f.how || []).join("، ") + ". موقعه ما فتح ملفه للأداة، فافتحه أنت قبل تعتمده." : f.parts ? `منشور فصول: ${f.parts.length} ملف PDF، ` + (f.how || []).join("، ") + ". تنجمع في ملف واحد من «الملفات»" : "تأكدت: فتحت الملف ولقيته كامل، " + (f.how || []).join("، ") + ". السنة " + (f.yearFrom || "")));
  else d.append(el("div", "facts " + (b.state === "no" ? "bad" : "warn"), b.why));
  if (b.state === "ok" && (b.own || b.near || (b.j && b.j.o))) d.append(el("div", "facts ok", b.own ? "هذا الكتاب نفسه، وله ملف مجاني كامل." : b.near ? "موضوع قريب، لأن نفس الموضوع ما له كتاب مجاني بعمقه." : "نفس الموضوع."));
  if (b.state === "ok" && b.j) d.append(el("div", "facts", `العمق ${b.j.d} من 10${b.j.o ? `، والأصلي ${b.j.o}` : ""}. ${b.j.r}`));
  if (n && !b.no && b.state === "ok" && !String(b.s).startsWith("swap") && oldName(n)) d.append(el("div", "facts warn", `ياخذ رقم ${n} بدل «${oldName(n)}» اللي ما انلقى له ملف ولا بديل.`));
  const r = el("div", "row");
  const a = (u, t) => { if (!u || !/^https?:/.test(u)) return; const x = el("a", "", t); x.href = u; x.target = "_blank"; x.rel = "noopener noreferrer"; r.append(x); };
  a(f.page || (b.state !== "ok" ? b.u : ""), "صفحة الكتاب"); if (b.state !== "maybe") a(f.pdf, "ملف PDF");   // an unconfirmed copy is not linked
  if (b.no) r.append(el("span", "ok", "معتمد برقم " + b.no)); else if (b.state === "ok") { const y = el("button", "", "اعتمده"); y.disabled = searching(); y.onclick = () => take((z) => z === b).catch((e) => say(e.message)); const x = el("button", "", "ما أبيه"); x.onclick = () => { b.off = true; save(); paint(); }; r.append(y, x); }
  if (b.state === "maybe" || b.state === "hand") { const x = el("button", "", "شفته وتمام، ضيفه"); x.onclick = () => { b.state = "ok"; b.f.how = ["أنت تأكدت منه"]; b.f.yearFrom = b.f.year ? b.f.yearFrom : "حسب جيميناي"; save(); paint(); }; r.append(x); }
  if (r.childNodes.length) d.append(r);
  return d;
}
function paint() {
  $("out").classList.toggle("hide", !R().run || !["new", "alt"].includes(S.tab));
  if (!R().run) return;
  const ch = chosen(), box = $("books"); box.textContent = ""; const give = giver(); let total = 0, fresh1 = 0;
  for (const { g, list, more } of ch) {
    if (!list.length && running) continue;
    box.append(el("h3", "", (g.n ? g.n + ". " : "") + g.ar + (g.swap && g.from ? " (في لستتك الحين)" : "")));
    for (const b of list) { b.num = b.no || g.n || give(); if (!b.no) fresh1++; box.append(card(b, b.num)); total++; }
    if (!list.length) box.append(el("div", "muted", g.swap ? "ما لقيت له بديل مجاني بعمقه، لا في موضوعه ولا قريب منه. رقمه ياخذه أول كتاب جديد تعتمده." : "ما لقيت له كتاب مجاني يجتاز التأكد."));
    if (more.length) { const x = el("details"); x.append(el("summary", "", `احتياط (${more.length})`)); more.forEach((b) => x.append(card(b))); box.append(x); }
  }
  const M = R().books.filter((b) => b.state === "maybe"), H = R().books.filter((b) => b.state === "hand"), N = R().books.filter((b) => b.state === "no" || b.off);
  $("tally").textContent = `${total} في اللستة، من ${R().run.proposed} مقترح`;
  $("handN").textContent = `(${H.length})`; $("hands").replaceChildren(...H.map((b) => card(b, (ch.find((c) => c.g.id === b.s && c.g.n && !c.list.length) || { g: {} }).g.n))); $("handBox").classList.toggle("hide", !H.length);
  $("maybeN").textContent = `(${M.length})`; $("noN").textContent = `(${N.length})`;
  $("maybes").replaceChildren(...M.map((b) => card(b))); $("nos").replaceChildren(...N.map((b) => { const d = el("div", "facts"); d.style.marginTop = "6px"; d.append(el("span", "en", b.t), " — " + (b.off ? "شلته أنت" : b.why)); return d; }));
  $("maybeBox").classList.toggle("hide", !M.length); $("noBox").classList.toggle("hide", !N.length);
  $("take").disabled = searching() || !fresh1; $("take").classList.toggle("hide", !fresh1); $("take").textContent = `اعتمدها كلها، وتدخل المصنع لحالها (${fresh1})`;
  $("copy").disabled = searching() || (!fresh1 && !(S.aside || []).length);
}
function paintLink() { $("linkPanel").classList.toggle("hide", !!link); $("allowPanel").classList.toggle("hide", !link || !!S.allow2); lock(); if (link && vnum(link) < vnum(NEED_CORE)) say("حدّث الصفحة عشان تجي نسخة الوصلة الجديدة."); }
function paintList() { const n = C.lastNumber(S.list); $("listInfo").textContent = S.list ? `(آخر رقم ${n})` : "(فاضية)"; }

// ---------------------------------------------------------------- copy --
const esc = (t) => String(t || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function build(only) {
  const give = giver(); let html = "", text = ""; const day = new Date().toLocaleDateString("ar-u-nu-latn-ca-gregory", { day: "numeric", month: "long", year: "numeric" }); const used = [];
  for (const { g, list } of chosen()) {
    if (!list.length) continue;
    html += `<h2 dir="rtl">${esc(g.ar)}</h2>`; text += `\n${g.ar}\n`;
    for (const b of list) {
      const f = b.f, rows = [["المؤلف", (b.a || []).join(", ")], ["السنة والناشر", [f.year || b.gy, b.p || (f.cat || {}).publisher, f.pages && f.pages + " صفحة"].filter(Boolean).join("، ")], ["الشرح", b.x], ["السعر", "مجاني"], ["التوفر ومكان الوجود", (f.parts ? `منشور فصول، ${f.parts.length} ملف PDF مجاني.` : f.unread ? `كامل ومجاني من ناشره، وملفه ما انفتح للأداة (${day}).` : `الكتاب كامل ملف PDF مجاني، انفتح وتأكدت منه الأداة في ${day}.`)]];
      const no = b.no || g.n || give(); if (only && !only(b)) continue; const title = `${no}. ${b.ar ? b.ar + " " : ""}(${b.t}${EDW(b)})`;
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
  return { html, text: text.trim() + "\n", used };
}
// a result he has not copied is never lost: a new search first puts it aside with its numbers, and the next copy takes it along
function intoList(used) {
  for (const { b, n } of used) {
    const line = `${n}. ${b.t} — ${(b.a || []).slice(0, 3).join(", ")}`, L = S.list.split("\n"), e = entries().filter((x) => x.n === n).pop();
    if (e) L[e.i] = line; else { const last = entries().pop(); last ? L.splice(last.i + 1, 0, line) : L.push(line); }
    S.list = L.join("\n"); const f = b.f || {}, src0 = JSON.stringify(S.src[n] || null); b.no = n;   // where its file comes from, for «الملفات»
    if (f.parts) S.src[n] = { files: f.parts, page: f.page }; else if (f.pdf) S.src[n] = { files: [{ u: f.pdf, t: b.t }], page: f.page }; else S.src[n] = { page: f.page || b.u };
    if (JSON.stringify(S.src[n]) !== src0) delete S.lib[n];
  }
  $("list").value = S.list; paintList();
}
function paintAside() {
  const A = S.aside || []; $("asideBox").classList.toggle("hide", !A.length); if (!A.length) return;
  $("asideN").textContent = `(${A.flatMap((x) => x.n).join("، ")})`;
  $("asides").replaceChildren(...A.map((x) => { const d = el("div", "facts"); d.dir = "auto"; d.style.whiteSpace = "pre-wrap"; d.textContent = x.text; return d; }));
}
/** His one press: the books on the screen take their numbers for good and join the line, and their files start coming. */
async function take(only) {
  if (searching()) return; const w = build((b) => !b.no && (!only || only(b))), o = w.used; if (!o.length) return;
  for (const { n } of o) { delete S.sought[n]; delete S.mark[n]; }
  intoList(o); S.aside = [...(S.aside || []), { html: w.html, text: w.text, n: o.map((x) => x.n) }]; S.auto = true; save(); paint(); paintAside();
  $("copied").textContent = `اعتمدت ${o.length}: ${o.map((x) => x.n).join("، ")}. ملفاتها تنزل لحالها بالدور، وتشوفها في «الملفات».`;
  await share(); await refill();
}
async function copy() {
  if (!(S.aside || []).length) await take();   // copying takes them too, as it always did
  const A = S.aside || []; if (!A.length) return; const html = A.map((x) => x.html).join(""), text = A.map((x) => x.text).join("\n");
  try { await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([html], { type: "text/html" }), "text/plain": new Blob([text], { type: "text/plain" }) })]); }
  catch (e) { await navigator.clipboard.writeText(text); }
  S.aside = []; paintAside(); save(); paint();
  $("copied").textContent = `نسختها (${A.reduce((a, x) => a + x.n.length, 0)}). الصقها في المستند، والبديل حطه مكان اللي بدّله.`;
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
const tab = (t) => { S.tab = t; save(); for (const b of document.querySelectorAll("[data-tab]")) b.setAttribute("aria-selected", String(b.dataset.tab === t)); for (const p of document.querySelectorAll("[data-pane]")) p.classList.toggle("hide", p.dataset.pane !== t); if (t === "files") paintFiles(); $("copied").textContent = ""; if (!running) say(""); paint(); };
for (const b of document.querySelectorAll("[data-tab]")) b.onclick = () => tab(b.dataset.tab);
const start = async (m) => {
  if (m === "new") { const a = await account(), l = a.st === "ok" ? lack(a).filter((r) => !S.sought[r.n]) : []; if (l.length > LIMIT) { await go("alt", linesOf(l)); if (stopped) return; tab("new"); } }
  return go(m);
};
$("goNew").onclick = () => start("new"); $("goAlt").onclick = () => start("alt");
$("stop").onclick = () => { stopped = true; autoAt = Infinity; halt(); for (const [, f] of wait) f({ status: 0, err: "stop" }); wait.clear(); say("أوقف"); };

// ----------------------------------------------------------------- files --
const authorsOf = (l) => (l.split(/\s+[—–]\s+/)[1] || "").split(/\s*[,،]\s*/).filter(Boolean);
const books = () => { const m = new Map(); for (const e of entries()) if (!m.has(e.n)) m.set(e.n, { n: e.n, t: e.t, a: authorsOf(e.l) }); return [...m.values()].sort((x, y) => x.n - y.n); };
const AHEAD = 5, LOW = 2;   // books come a few at a time so his disk doesn't fill: up to five wait for the factory, and more come when two are left
/** Is a replacement for this number waiting for his word? */
const offered = (n) => { const A = S.alt || {}, g = A.run && A.run.groups.find((x) => x.n === n); return !!g && A.books.some((b) => b.s === g.id && b.state === "ok" && !b.off && !b.no); };
/** Where each numbered book stands now, read from the folders themselves. */
async function account() {
  const s = await F.scan(), by = (l) => { const m = new Map(); for (const f of l) if (f.n && !m.has(f.n)) m.set(f.n, f); return m; }, R1 = by(s.files.ready), W1 = by(s.files.work);
  const rows = books().map((e) => {
    const l = S.lib[e.n] || {}, src = S.src[e.n] || {}, done = s.done && s.done.has(e.n), f = R1.get(e.n) || W1.get(e.n);
    const mark = S.mark[e.n], st = done || mark === "done" ? "done" : R1.has(e.n) ? "ready" : W1.has(e.n) ? "work" : mark === "later" ? "later" : "miss", tried = l.st === "miss" && !!l.why;
    const why = st === "work" ? l.why || "ينتظر الفحص" : st !== "miss" ? "" : tried ? l.why + (src.page && /موقعه|ملفه ميت|يفتح صفحة/.test(l.why) ? `. نزّله من صفحته وحطه في «${F.WORK}»` : "") : src.none || src.hold || (src.files || src.web ? "ينزل لما يجي دوره" : "ما دوّرت ملفه للحين");
    return { ...e, st, file: f, pages: l.pages, why, page: src.page || (src.files && src.files.length === 1 ? src.files[0].u : ""), none: !!src.none, hold: st === "miss" && !!src.hold, tried, mine: !done && mark === "done", gap: (st === "miss" && (tried || !!src.none)) || (st === "work" && !!l.why), prop: offered(e.n), next: st === "miss" && !tried && !src.none && !src.hold };
  });
  return { ...s, rows, stray: s.files.work.filter((f) => !f.n) };
}
/** The list for the factory's page, kept in the browser beside the factory's own notes: every number and where its file stands. Written only when it changed. */
let shared = "";
async function share(a) {
  a = a || await account(); if (a.st !== "ok" || !holder) return;
  const o = { auto: S.auto, limit: LIMIT, rows: a.rows.map((r) => ({ n: r.n, t: r.t, st: r.st, why: r.prop ? "له بديل ينتظر موافقتك في باحث الكتب" : r.why, next: r.next, mine: r.mine, page: r.page })) }, t = JSON.stringify(o); if (t === shared) return;
  await F.hand({ v: 2, at: Date.now(), ...o }); shared = t;
}
// one finder page does the work by itself; a second one open leaves it alone. The factory's page sees this lock and knows the finder is open.
let holder = false;
try { navigator.locks.request("bf-page", () => { holder = true; refill().catch(() => {}); return new Promise(() => {}); }); } catch (e) { holder = true; }
/** A file he put in «تحت الشغل» himself joins by itself: checked, numbered, moved to «الكتب». No site is asked. */
async function sweep(a) {
  const said = Object.values(S.lib), fresh1 = a.files.work.filter((f) => !said.some((l) => l.st === "work" && l.name === f.name && l.size === f.size) && !odd.has(f.name + f.size)); if (!fresh1.length) return false;
  if (fresh1.some((f) => sizes.get(f.name) !== f.size)) { fresh1.forEach((f) => sizes.set(f.name, f.size)); return false; }   // still being copied: looked at again next time
  running = true; fresh(); lock(); let put = 0;
  try {
    const known = [...Object.entries(S.lib).map(([n, l]) => ({ n: +n, ...l })), ...odd.values()];
    for (const r of await F.sort(await F.where(false, true), books(), known, { pdfjs: await reader(), say, stop: () => stopped })) { if (r.n) { S.lib[r.n] = { ...r, at: Date.now() }; if (r.st === "ready") put++; } else odd.set(r.name + r.size, r); }
    if (put) say(`نقلت ${put} من «${F.WORK}» إلى «${F.READY}».`);
  } catch (e) { say("ما قدرت أفحص «" + F.WORK + "»: " + e.message); }
  running = false; save(); lock(); return true;
}
const odd = new Map(), sizes = new Map();
const mb = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + " قيقا" : Math.max(1, Math.round(n / 1e6)) + " ميقا");
let painted = 0;
async function paintFiles() {
  const turn = ++painted, a = await account(); if (turn !== painted) return a; const gaps = a.rows.filter((r) => r.gap), later = a.rows.filter((r) => r.st === "later"); const st = a.st, box = (id, n) => $(id).classList.toggle("hide", !n);
  $("where").className = st === "ok" ? "ok" : st === "ask" ? "muted" : "bad";
  $("where").textContent = st === "ok" ? `مجلد «${F.TOP}» على الكمبيوتر ✓ الكتاب الكامل ينحفظ في «${F.READY}» اللي ياخذ منه المصنع، والناقص في «${F.WORK}».` : st === "ask" ? "كروم يبي إذنك لمجلد المصنع مرة ثانية. اختر «السماح في كل زيارة»." : st === "gone" ? "مجلد المصنع ما ألقاه على الكمبيوتر." : "افتح المصنع في نفس المتصفح واختر مجلده أول.";
  $("dir").classList.toggle("hide", st !== "ask");
  const L = (k) => a.rows.filter((r) => r.st === k), ready = L("ready"), fin = L("done"), work = L("work"), miss = L("miss"), next = miss.filter((r) => r.next), need = miss.filter((r) => !r.next);
  $("count").textContent = st !== "ok" ? "" : `${fin.length} من ${a.rows.length} تلخصت، و${ready.length} جاهزة تنتظر المصنع، و${next.length} تنزل لحالها بالدور، و${need.length + work.length} تحتاج منك شي.`;
  $("gapSaid").textContent = st !== "ok" ? "" : !gaps.length ? `ما فيه أرقام معلقة. الحد ${LIMIT}.` : `أرقام بدون كتاب: ${gaps.length}، والحد ${LIMIT}. ${gaps.filter((r) => r.prop).length} منها لها بديل ينتظر موافقتك.` + (gaps.length > LIMIT ? " الكتب الجديدة تنتظر لين تنزل تحت الحد." : "");
  $("gapSaid").className = gaps.length > LIMIT ? "warn" : "muted"; $("goGaps").classList.toggle("hide", !gaps.some((r) => !r.prop)); $("goGaps").disabled = running || !link || !S.allow2; $("seeGaps").classList.toggle("hide", !gaps.some((r) => r.prop));
  $("laterN").textContent = `(${later.length})`; box("laterBox", later.length);
  $("goFiles").textContent = S.auto && !running ? "وقّف الجمع" : "اجمع الكتب"; $("autoSaid").textContent = S.auto && !running ? `الجمع شغال: كل ما بقى ${LOW} ينتظرون المصنع أنزّل غيرهم، لين ${AHEAD}. خل هالصفحة مفتوحة.` : "";
  const row = (r) => { const d = el("div", "book"), w = el("div", "row"); d.append(el("b", "", r.n + ". "), el("b", "en", r.t)); if (r.why) d.append(el("div", "facts " + (r.next ? "" : r.tried ? "bad" : "warn"), r.why)); else if (r.file) d.append(el("div", "facts", [r.pages && r.pages + " صفحة", mb(r.file.size)].filter(Boolean).join("، ")));
    if (r.st === "miss" && r.page && !r.next) { const x = el("a", "", "صفحة الكتاب"); x.href = r.page; x.target = "_blank"; x.rel = "noopener noreferrer"; w.append(x); }
    if (r.hold) { const x = el("button", "", "أبيه كذا، نزّله"); x.disabled = running || !link || !S.allow2; x.onclick = () => collect({ only: [r.n], force: true }); w.append(x); }
    if (r.st === "work") { const x = el("button", "", "تمام كذا، انقله للكتب"); x.disabled = running; x.onclick = async () => { x.disabled = true; try { await F.accept(await F.where(true, true), r.file); S.lib[r.n] = { ...(S.lib[r.n] || {}), st: "ready", why: "" }; save(); } catch (e) { say("ما انتقل: " + e.message); } paintFiles(); }; w.append(x); }
    if (r.prop) d.append(el("div", "facts ok", "له بديل ينتظر موافقتك في «لستة كتب»."));
    if ((r.st === "miss" && !r.next) || r.st === "later") { const y = el("button", "", "خلصته"), z = el("button", "", r.st === "later" ? "رجّعه" : "أجّله"); y.onclick = () => { S.mark[r.n] = "done"; save(); paintFiles().then(share); }; z.onclick = () => { if (r.st === "later") delete S.mark[r.n]; else S.mark[r.n] = "later"; save(); paintFiles().then(share); }; w.append(y, z); }
    if (w.childNodes.length) d.append(w); return d; };
  $("laterL").replaceChildren(...later.map(row));
  $("missN").textContent = `(${need.length})`; $("missL").replaceChildren(...need.map(row)); box("missBox", need.length);
  $("workN").textContent = `(${work.length + a.stray.length})`; $("workL").replaceChildren(...work.map(row), ...a.stray.map((f) => { const d = el("div", "book"); d.append(el("b", "", f.name), el("div", "facts warn", (Object.values(S.lib).find((l) => l.name === f.name) || {}).why || "ينفحص لما تضغط «اجمع». لو عرفت رقمه اكتبه في أول اسمه")); return d; })); box("workBox", work.length + a.stray.length);
  $("readyN").textContent = `(${ready.length})`; $("readyL").replaceChildren(...ready.map(row)); box("readyBox", ready.length);
  $("nextN").textContent = `(${next.length})`; $("nextL").replaceChildren(...next.map(row)); box("nextBox", next.length);
  $("facN").textContent = `(${fin.length})`; $("facL").replaceChildren(...fin.map(row)); box("facBox", fin.length);
  return a;
}
/** The factory's folder; Chrome asks him only when its permission has lapsed (that must follow a click). */
async function dirs() {
  const w = await F.where(true, true); if (w.st === "ok") return w;
  throw new Error(w.st === "none" ? "افتح المصنع في نفس المتصفح واختر مجلده أول" : w.st === "ask" ? "ما انسمح لي بمجلد المصنع" : "مجلد المصنع ما ألقاه على الكمبيوتر");
}
$("dir").onclick = async () => { try { await dirs(); say(""); } catch (e) { say(e.message); } paintFiles(); };
/** No address kept for this book: the catalogues and its own page are asked for one. */
async function findSource(e) {
  const old = S.src[e.n] || {}, r = await C.checkBook({ t: e.t, a: e.a.length ? e.a : ["?"], u: old.page || "", d: "", p: "" }, { get, json, openPdf }, { minYear: 1900, minPages: 60, list: "" });
  const f = r.f || {}; if (r.state === "ok" && (f.parts || f.pdf)) return { files: f.parts || [{ u: f.pdf, t: e.t }], page: f.page || old.page }; return { page: f.page || old.page, why: r.why || "ما لقيت له ملف مجاني" };
}
/**
 * Fetches the next books, by number, until AHEAD of them wait for the factory.
 * only: just these numbers, whatever waits; force: a book he wants although it is a giant or lacks a part;
 * retry: the ones whose site refused last time are asked once more; quiet: started by the page itself
 */
async function collect({ only, force, retry, quiet } = {}) {
  if (running) return; let w; try { w = quiet ? await F.where(false, true) : await dirs(); if (w.st !== "ok") return; } catch (e) { say(e.message); return paintFiles(); }
  if (!(await allowedNow())) return;
  running = true; fresh(); lock(); showWork(true); const stop = () => stopped; let done = 0, got = 0, put = 0, total = 0, tag = "";
  const step = (t, share) => { say(tag + t); if (total) setBar((done + Math.min(1, share || 0)) / total); };
  try {
    const list = books(), known = Object.entries(S.lib).map(([n, l]) => ({ n: +n, ...l }));
    for (const r of await F.sort(w, list, known, { pdfjs: await reader(), say: step, stop })) if (r.n) { S.lib[r.n] = { ...r, at: Date.now() }; if (r.st === "ready") put++; }
    save(); const a = await paintFiles(), waiting = a.rows.filter((r) => r.st === "ready").length, src = (n) => S.src[n] || {}, late = (n) => src(n).last || (src(n).web ? 1 : 0);
    const todo = a.rows.filter((r) => r.st === "miss" && (only ? only.includes(r.n) : !r.hold && !r.none && (!r.tried || retry))).sort((x, y) => late(x.n) - late(y.n) || x.n - y.n);   // the largest files, the giants and whole sites come last
    const room = only ? todo.length : Math.max(0, AHEAD - waiting); total = Math.min(room, todo.length);
    for (const e of todo) {
      if (stopped || got >= room) break; tag = `${e.n}. ${e.t}: `; let r = null;
      try {
        let s = src(e.n); if (!(s.files || s.web)) { step("أدوّر ملفه", 0); s = await Promise.race([halted.then(() => null), findSource(e)]); if (stopped) break; if (s.files) S.src[e.n] = s; }
        r = s.files || s.web ? await F.bring(e, s, w, { get, pdfjs: await reader(), say: step, stop, force }) : { st: "miss", why: s.why };
      } catch (x) { r = { st: "miss", why: x.message }; if (/مساحة|أكتب في المجلد/.test(x.message)) throw x; }
      if (!r) break; S.lib[e.n] = { ...r, at: Date.now() };
      if (r.st === "work") { const f = (await F.scan()).files.work.find((x) => x.name === r.name); if (f) S.lib[e.n].size = f.size; }
      if (r.st === "ready") { got++; done++; } save(); await paintFiles();
    }
    const b = await account(), left = b.rows.filter((r) => r.next).length, wait1 = b.rows.filter((r) => r.st === "ready").length;
    if (stopped) S.auto = false;
    say(stopped ? "وقفت. اضغط «اجمع الكتب» وتكمل من مكانها." : (put ? `نقلت ${put} من «${F.WORK}» إلى «${F.READY}». ` : "") + (got ? `نزّلت ${got}. ` : "") + (left ? `${wait1} تنتظر المصنع، وأنزّل الباقي لما يخلصون.` : "كل كتاب أقدر أنزّله صار عندك."));
  } catch (e) { S.auto = false; say("وقف الجمع: " + e.message); }
  running = false; setBar(null); save(); lock(); paintFiles().then((a) => share(a)).catch(() => {});
}
$("goFiles").onclick = () => { if (S.auto && !running) { S.auto = false; save(); say(""); share().catch(() => {}); return paintFiles(); } S.auto = true; save(); collect({ retry: true }); };
let autoAt = 0;   // when the page may look for missing replacements by itself again; «وقّف» holds it until he asks
const lack = (a) => a.rows.filter((r) => r.gap && !r.prop);
const linesOf = (l) => l.map((r) => `${r.n}. ${r.t}${r.a.length ? " — " + r.a.join(", ") : ""}`).join("\n");
$("goGaps").onclick = async () => { const l = lack(await account()); for (const r of l) delete S.sought[r.n]; if (!l.length) return; tab("alt"); go("alt", linesOf(l)); };
$("seeGaps").onclick = () => tab("alt");
/** While the page is open it looks every few minutes whether the factory has worked through what it had. */
async function refill() {
  if (running || !holder) return; let a = await account(); if (a.st !== "ok") return; if (await sweep(a)) a = await account(); await share(a); if (S.tab === "files") paintFiles();
  if (!S.auto || !link || !S.allow2) return;
  if (Date.now() > autoAt) { const l = lack(a).filter((r) => !S.sought[r.n]); if (l.length) { autoAt = Date.now() + 1800000; return void await go("alt", linesOf(l)); } }   // a number without a book gets its replacement looked for at once
  if (a.st === "ok" && a.rows.some((r) => r.next) && a.rows.filter((r) => r.st === "ready").length <= LOW) collect({ quiet: true }); }
setInterval(() => refill().catch(() => {}), 240000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) refill().catch(() => {}); });
// a page's address he pastes himself: its chapters or its file become that book's source
$("goLinks").onclick = async () => {
  if (running) return; const rows = S.joins.split("\n").map((l) => { const u = l.match(/https?:\/\/[^\s،,]+/g), n = /^\s*(\d{1,4})\b/.exec(l); return u && { u, n: n ? +n[1] : null }; }).filter(Boolean);
  if (!rows.length) return say("الصق رابط كتاب واحد على الأقل."); try { await dirs(); } catch (e) { return say(e.message); }
  if (!(await allowedNow())) return; const only = []; say("أقرأ صفحات الكتب"); showWork(true);
  for (const x of rows) {
    const known1 = x.n && books().find((b) => b.n === x.n); let title = known1 ? known1.t : "", src;
    if (x.u.length > 1) src = { files: x.u.map((u, i) => ({ u, t: "Part " + (i + 1) })), page: x.u[0], sure: true };
    else { const p = await J.lookAt(x.u[0], get); title = title || p.title || ""; src = p.parts && p.parts.length >= 4 ? { files: p.parts, page: p.url } : p.err && /PDF جاهز/.test(p.err) ? { files: [{ u: x.u[0], t: title }], page: x.u[0], sure: true } : p.err ? null : { page: x.u[0] }; if (!src) { if (x.n) S.lib[x.n] = { st: "miss", why: p.err }; continue; } }
    if (!x.n) x.n = numberOf(title) || C.lastNumber(S.list) + 1; if (!books().some((b) => b.n === x.n)) { S.list = S.list.replace(/\s*$/, "\n") + `${x.n}. ${title || "كتاب " + x.n}`; $("list").value = S.list; S.next = C.lastNumber(S.list) + 1; $("next").value = S.next; paintList(); }
    S.src[x.n] = src; delete S.lib[x.n]; only.push(x.n);
  }
  save(); if (only.length) await collect({ only, force: true }); else { say("ولا رابط انفتح."); paintFiles(); }
};
$("take").onclick = () => take().catch((e) => say(e.message));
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
$("install").onclick = () => { sent = true; open("https://raw.githubusercontent.com/sult-1/voice-reader/main/finder/finder.user.js", "_blank"); };
document.addEventListener("visibilitychange", () => { if (!document.hidden && sent && !link) location.reload(); });
addEventListener("beforeunload", (e) => { if (running) e.preventDefault(); });
tab(["new", "alt", "files", "mine"].includes(S.tab) ? S.tab : "files"); paintAside();
if (R().run && !R().run.end) say("البحث وقف قبل يكمل. اللي تأكدت منه تحت.");
window.bfOK = true;
for (let i = 0; i < 12 && !link; i++) { postMessage({ bf: "ping" }, location.origin); await sleep(i < 4 ? 250 : 700); }
paintLink(); refill().catch(() => {});
if (/[?&]test\b/.test(location.search)) window.__bf = { refill, sweep, share, take, chosen, paint, S, C, J, F, account, collect, findSource, books, reader, get, json, openPdf, candidates, prompt, parse, judge, go, build, putAside, intoList, SCIENCES };
