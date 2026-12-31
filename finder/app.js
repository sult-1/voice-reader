// The finder's page. One run: free candidates from the open catalogues go to Gemini with his list
// and the rules; Gemini proposes; every proposal is checked (check.js) on its own page and PDF;
// a science that is still short goes back to Gemini with the reasons. Nothing is shown as sure
// unless the check passed.
const Q = new URL(import.meta.url).search;
await import("./steady.js" + Q);   // 5.3: keeps time in a minimized window
const { SCIENCES, START_OFF } = await import("./sciences.js" + Q);
const C = await import("./check.js" + Q);
const J = await import("./merge.js" + Q);
const F = await import("./shelf.js" + Q);
const T = await import("./ticks.js" + Q);   // 5.6: «قريته», his own green tick
export const VERSION = "5.6", NEED_CORE = "1.1";
const $ = (id) => document.getElementById(id);
const KEY = "bf.v1";
const S = Object.assign({ list: "", doc: "", next: 0, sci: SCIENCES.map((s) => s.id).filter((x) => !START_OFF.includes(x)), per: 2, minYear: 2015, swaps: "", batch: 3, joins: "", src: {}, lib: {}, mark: {}, sought: {}, fields: {}, open: {}, nope: [], keep: {}, auto: false, tab: "new", books: [], run: null, alt: { books: [], run: null } }, JSON.parse(localStorage.getItem(KEY) || "{}"));
let other = false;   // 5.5: another finder page is open and does the work: this one only shows, and never writes over its notes
const save = () => { if (other) return; try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* full */ } };
const vnum = (v) => String(v || 0).split(".").reduce((a, x, i) => a + +x * [1e6, 1e3, 1][i], 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIN_PAGES = 150, GOOD_YEAR = 2018, ROUNDS = 3, NEAR = 2, SHARE = 0.3;   // NEAR: more rounds one step aside from the subject; SHARE: his limit (Dec 29), 3 open numbers of every 10 are fine, more than that and new books wait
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
const known = () => S.list + "\n" + [...S.nope.map((x) => x.t), ...(S.log || []).map((e) => e.wasLine || "")].join("\n");   // what he turned down is never proposed again
// Numbers matter to him: a replacement takes the number of the book it replaces, a joined book its own
// number, and only a book without one takes the next number after the last in his list.
const entries = () => S.list.split("\n").map((l, i) => { const m = /^\s*(\d{1,4})\s*[.\-)]\s*(.+)$/.exec(l); return m && { i, n: +m[1], t: m[2].split(/\s+[—–]\s+/)[0].trim(), l }; }).filter(Boolean);
function numberOf(title) { const a = C.norm(C.mainTitle(title)).replace(/^(?:the|a|an) /, ""); if (a.length < 5) return null; const e = entries().find((x) => { const b = C.norm(C.mainTitle(x.t)).replace(/^(?:the|a|an) /, ""); return b === a || (a.split(" ").length > 2 && b.startsWith(a)) || (b.split(" ").length > 2 && a.startsWith(b)); }); return e ? e.n : null; }
/** Every line gets its number at once: its own, the one its book has in the list, or the next free one. */
const numbered = (l) => { let n = Math.max(C.lastNumber(S.list), ...l.map((o) => o.n || 0)); return l.map((o) => ({ ...o, n: o.n || numberOf(o.x.split(/\s+[—–]\s+/)[0]) || ++n })); };
const splitNum = (l) => { const m = /^\s*(\d{1,4})(?:\s*[.\-):]\s*|\s+)(?=\S)(.+)$/.exec(l); return m ? { n: +m[1], x: m[2].trim() } : { n: null, x: l.trim() }; };
// Each book on his list has a field (S.fields: number -> science), so Gemini reads only his books of the field it is
// asked about; the check against the whole list is done here. The first time, Gemini sorts them by itself.
const fieldOf = (n) => S.fields[n] || "";
const mineIn = (id) => entries().filter((e) => fieldOf(e.n) === id).map((e) => e.t.slice(0, 80));
async function classify() {
  const left = [...new Map(entries().map((e) => [e.n, e])).values()].filter((e) => !S.fields[e.n]); if (!left.length) return;
  for (let i = 0; i < left.length && !stopped; i += 100) {
    say(`أصنّف كتب لستتك حسب المجال (${left.length})`);
    const text = await askGemini(["Give each book the one field it belongs to.", "Fields: " + SCIENCES.map((x) => `${x.id} = ${x.en.split(":")[0]}`).join("; ") + "; other = none of these.", "", ...left.slice(i, i + 100).map((e) => `${e.n}. ${e.t}`), "", "Reply with ONE code block and nothing else, a line for each book: its number, a space, the field id."].join("\n")); if (!text) return;
    for (const m of text.matchAll(/^\s*(\d{1,4})[.:)]?\s+([a-z]+)\s*$/gm)) if (m[2] === "other" || SCIENCES.some((x) => x.id === m[2])) S.fields[m[1]] = m[2];
    save(); paintList();
  }
}
function prompt(group, cands, round) {
  const g0 = group[0], swap = !!g0.swap, near = !!g0.near, L = [];
  if (swap) {
    L.push(`Find complete free books that can take the place of this one, which the reader cannot get as a file: "${g0.swap}".`);
    L.push(near ? "On exactly its subject no free book of that depth was found, so take one step aside: the neighbouring subjects that share its objects, methods or mathematics. Same depth or deeper, never lighter." : "Same subject and scope, same depth or deeper.");
    L.push("First name from your own knowledge what a professor of the subject would give a student instead: books that authors and universities put online themselves, open access books of Springer, Cambridge, MIT Press, Princeton, OAPEN and university presses, book-length lecture notes. Then search the web, many searches, to confirm each one, its newest edition and its address, and to find others.");
  } else {
    L.push("Find free books for a personal list of deep science books. Search the web, several searches for each field, open the results, and list only books whose own page you found.");
    if (near) L.push("The core subjects gave no more books that pass: take less obvious branches of the field and its borders with other sciences, at the same depth.");
  }
  L.push("", "Every book must be:");
  L.push("- offered whole by its author, a university or its publisher, as one PDF or one PDF for each chapter, 200 pages or more; no shop page, no pirated copy");
  L.push(`- last edition ${S.minYear} or later, ${GOOD_YEAR} or later preferred`);
  L.push("- a textbook or monograph at advanced undergraduate or graduate level, with real mathematics, methods or evidence" + (swap ? "" : "; the core of its field first, not one species, drug, device or country"));
  L.push("- one work by its authors: no IntechOpen or MDPI, no proceedings or collected papers, no slides, web modules or single chapters");
  L.push("- established science: no psychology, self-help, philosophy or speculation");
  L.push("- real: never invent a title or an address" + (swap ? "; not the book above itself, in any edition" : ""));
  L.push("");
  for (const g of group) {
    L.push(`[${g.id}] ${swap ? "" : g.en + ". "}Give ${swap ? 6 : Math.min(8, g.need * 2 + 2)} different books, the deepest first.`);
    const c = cands[g.id] || [], have = [...mineIn(g.sci || g.id), ...R().books.filter((b) => b.s === g.id && b.state === "ok").map((b) => b.t)];
    if (have.length) L.push("  The reader has these, do not repeat: " + [...new Set(have)].join("; "));
    if (c.length) L.push("  Seen in open catalogues, take one only if it fits: " + c.map((x) => `"${x.t}" (${x.a.join(", ")}, ${x.y || "?"})`).join("; "));
    if (c.shelf && c.shelf.length && (!swap || round > 1)) L.push(`  Whole on LibreTexts (publisher "LibreTexts", its page in "u"), at most ${swap ? "one" : "two"}, only if as deep: ` + c.shelf.slice(0, 30).join("; "));
    if (g.fails && g.fails.length) L.push("  Checked and rejected already: " + g.fails.slice(-14).map((x) => `"${x.t}" (${x.why})`).join("; "));
  }
  L.push("", 'End with ONE code block, one JSON object per line: "s" the id in brackets; "t" title; "a" array of authors; "e" edition; "y" its year; "p" publisher or university; "u" the book\'s own page; "d" address of the whole PDF, "" if unknown; "lv" "grad", "advanced" or "undergrad"; "ar" title in Arabic; "x" two short simple Arabic sentences: what it teaches, and ' + (swap ? "how it compares with the book it replaces" + (near ? " and what joins the two subjects" : "") : "why it is worth reading") + ". Nothing about copyright or licences.");
  return L.join("\n");
}
/** The last question before a book enters the list: is it deep enough? Gemini judges from the contents the tool read inside the file, not from the title. */
function judgePrompt(list, groups) {
  const L = ["Judge whether these books are deep enough for a reader at advanced undergraduate and graduate level, from the contents given (read from the files) and what you know of them."];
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
    // deep, whole and free, only not on exactly the subject: kept for the step to a neighbouring subject, and it wins there if nothing better comes
    if (g.swap && !b.near && b.j.c >= 4 && (b.j.k === "collection" ? b.j.d >= 8 : b.j.d >= 7 && b.j.c < 5)) { b.state = "no"; b.side = true; b.why = "موضوعه جنب موضوع الأصلي. " + b.j.r; g.fails.push({ t: b.t, why: "kept for a neighbouring subject" }); continue; }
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
const lock = () => { const off = running || !link || !S.allow2 || other; for (const id of ["goNew", "goAlt", "goFiles", "goLinks"]) $(id).disabled = off; $("stop").classList.toggle("hide", !running); for (const t of document.querySelectorAll("[data-tab]")) t.disabled = running; if (running) showWork(true); };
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
const pool = (id) => R().books.filter((b) => b.s === id && b.state === "ok" && !b.off && !(b.f && b.f.unread && !b.no)).sort((a, b) => score(b) - score(a));
const enough = (g) => g.need - pool(g.id).length;
/** What is still open from an earlier search stays on the screen beside the new one; what he took is only kept for copying. */
function carry(store, groups, mode) {
  const old = store.run ? store.books.filter((b) => b.state === "ok" && !b.off && !b.no) : []; store.books = []; const out = [];
  for (const g of store.run ? store.run.groups : []) {
    const l = old.filter((b) => b.s === g.id), same = groups.find((x) => x.id === g.id); if (!l.length) continue;
    if (same && mode === "alt") continue;                        // asked for again: starts over
    store.books.push(...l); if (same) same.need += l.length; else out.push({ ...g, need: g.n ? 1 : l.length });
  }
  return out;
}
const terms = (groups) => ({ minYear: S.minYear, minPages: MIN_PAGES, list: known(), paid: (x) => { const g = groups.find((y) => y.id === x.s); if (!g || !g.swap) return false; const [t, by] = g.swap.split(/\s+[—–]\s+/); return C.norm(C.mainTitle(x.t)) === C.norm(C.mainTitle(t)) && (!by || C.authorIn(x.a, by)); } });
/** 5.4 (his ask, Dec 29): a book that could not be confirmed is the page's own work, not his. It is looked at again, three times
 *  at most, some hours apart; confirmed and deep enough it waits for his word like any other, otherwise it is dropped quietly. */
async function recheck() {
  for (const [mode, store] of [["alt", S.alt], ["new", S]]) {
    if (!store.run) continue; let changed = false;
    const group = (b) => store.run.groups.find((x) => x.id === b.s), full = (g) => store.books.some((b) => b.s === g.id && (b.no || (b.state === "ok" && !b.off)));
    for (const b of store.books) if (b.state === "maybe") { const g = group(b); if (!g || (g.n && full(g)) || (b.tries || 0) >= 3) { b.state = "no"; b.why = !g || (g.n && full(g)) ? "رقمه أخذ كتاب ثاني" : "ما قدرت أتأكد منه بعد 3 محاولات. " + (b.why || ""); changed = true; } }
    const l = store.books.filter((b) => b.state === "maybe" && !(b.tryAt > Date.now())).slice(0, 3); if (!l.length) { if (changed) { save(); paint(); } continue; }
    running = true; fresh(); runMode = mode; lock(); const passed = [];
    try {
      for (const b of l) {
        if (stopped) break; say(`أعيد التأكد من «${b.t}»`); const g = { ...group(b), fails: [] }; let r;
        try { r = await Promise.race([sleep(240000).then(() => null), halted.then(() => null), C.checkBook(b, { get, json, openPdf }, terms([g]))]); } catch (e) { r = null; }
        if (stopped) break; b.tries = (b.tries || 0) + 1; b.tryAt = Date.now() + 3 * 36e5; if (!r || r.state === "maybe") continue;
        Object.assign(b, r); if (b.state === "ok" && b.f.unread) { b.state = "hand"; b.why = "مجاني، بس موقعه ما يعطي الملف للأداة"; }
        if (b.state === "ok" || b.state === "hand") { const was = b.state; b.j = null; await judge([b], [{ ...g, en: g.en || (SCIENCES.find((x) => x.id === g.id) || {}).en || g.ar }]); if (!b.j && b.state === was) { b.state = "maybe"; b.tries--; } if (b.state === "ok") passed.push(b); }   // Gemini did not answer: not shown without its word on the depth
      }
      say("");
    } catch (e) { say(""); }
    running = false; postMessage({ bf: "stop" }, location.origin); for (const b of passed) await take((z) => z === b, true).catch((e) => console.warn(e));
    runMode = null; save(); paint(); lock(); return true;
  }
  return false;
}
async function go(mode, lines, other) {
  if (running) return;
  const groups = other ? [other] : mode === "alt"
    ? numbered((lines || S.swaps).split("\n").map(splitNum).filter((o) => o.x)).map(({ n, x }) => ({ n, id: "swap" + C.norm(x).replace(/ /g, "").slice(0, 30), ar: x, en: "", need: 1, swap: x, fails: S.nope.filter((y) => y.n === n).map((y) => ({ t: y.t, why: "the reader did not want it" })), from: n && entries().some((e) => e.n === n) ? "list" : "" }))
    : SCIENCES.filter((s) => S.sci.includes(s.id)).map((s) => ({ ...s, need: S.per, fails: [] }));
  showWork(true);
  if (!groups.length) return say(mode === "alt" ? "اكتب كتاب واحد على الأقل." : "اختر علم واحد على الأقل.");
  if (!(await allowedNow())) return;
  running = true; fresh(); let failed = false;   // a search that broke off found nothing out: it is done again, not written down as an answer
  runMode = mode;
  S.next = C.lastNumber(S.list) + 1; $("next").value = S.next;
  const store = R(), kept = carry(store, groups, mode); store.copied = false; // a new run starts clean; what he copied is in his list text already
  store.run = { t: Date.now(), groups: groups.map((g) => ({ id: g.id, ar: g.ar, need: g.need, n: g.n || null, swap: g.swap || null, from: g.from || "", was: g.was || "", sci: g.sci || "", other: !!g.other })).concat(kept), asked: 0, proposed: 0 };
  save(); paint(); lock(); setBar(0.02);
  try {
    await classify(); if (stopped) throw new Error("stop");
    for (const g of groups) if (g.swap) g.sci = fieldOf(g.n);
    say("أجمع الكتب المفتوحة من الفهارس العلمية");
    if (mode === "alt") {   // first the book itself: it may be free as it is
      for (const g of groups) {
        if (stopped) break; if (!g.swap) continue; const [t, by] = g.swap.split(/\s+[—–]\s+/), a = (by || "").split(/\s*[,،]\s*/).filter(Boolean); if (S.sought[g.n] || !a.length || (S.src[g.n] || {}).files || (S.src[g.n] || {}).web) continue;
        say(`أدوّر ملف الكتاب نفسه: ${g.ar}`); const b = { s: g.id, t, a, e: "", gy: null, p: "", u: (S.src[g.n] || {}).page || "", d: "", lv: "", ar: "", x: "", own: true };
        let r; try { r = await Promise.race([halted.then(() => null), C.checkBook(b, { get, json, openPdf }, { minYear: 1900, minPages: 100, list: "" })]); } catch (e) { r = null; } if (!r) continue;
        if (r.state === "ok" && !r.f.unread) { Object.assign(b, r); store.books.push(b); save(); paint(); }
      }
    }
    const cands = {}; await Promise.all(groups.map(async (g) => { cands[g.id] = g.swap ? await shelfFor(g.swap) : await candidates(g); }));
    const size = mode === "alt" ? 1 : 3, batches = []; for (let i = 0; i < groups.length; i += size) batches.push(groups.slice(i, i + size));
    let step = 0; const extra = mode === "alt" ? NEAR : 1, all = ROUNDS + extra, steps = batches.length * all;
    for (const batch of batches) {
      for (let round = 1; round <= all && !stopped; round++, step++) {
        const short = batch.filter((g) => enough(g) > 0); if (!short.length) { step += all - round; break; } const near = round > ROUNDS; short.forEach((g) => { g.near = near; });
        if (near && round === ROUNDS + 1) for (const b of store.books) if (b.side && short.some((g) => g.id === b.s)) Object.assign(b, b.f.unread ? { state: "hand", why: "مجاني، بس موقعه ما يعطي الملف للأداة", near: true } : { state: "ok", why: "", near: true });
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
          try { r = await Promise.race([sleep(240000).then(() => ({ state: "maybe", why: "موقعه طوّل وما رد", f: {} })), (async () => store.books.some((x) => x.state === "ok" && !x.off && C.norm(C.mainTitle(x.t)) === C.norm(C.mainTitle(b.t))) ? { state: "no", why: "مقترح لرقم ثاني", f: {} } : await C.checkBook(b, { get, json, openPdf }, terms(short)))()]); } catch (e) { r = { state: "maybe", why: "التأكد وقف: " + e.message, f: {} }; }
          if (stopped) return; Object.assign(b, r); if (near) b.near = true;
          if (r.state === "ok" && r.f.unread) { b.state = "hand"; b.why = "مجاني، بس موقعه ما يعطي الملف للأداة"; r = b; }   // a file the tool can't fetch would leave its number empty
          store.books.push(b); const g = short.find((x) => x.id === b.s);
          if (g.other) b.sci = g.sci;
          if (r.state !== "ok") g.fails.push({ t: b.t, why: WHY(r) });
          if (stopped) return; left--; doing(); save(); paint();
        } }))]);
        const good = list.filter((b) => b.state === "ok" || b.state === "hand");   // the ones he would fetch himself are judged too, so his side list holds no light books
        if (good.length && !stopped) { onNote = () => say(`${tag}: جيميناي يقيّم عمق ${good.length} كتاب`); onNote(); await judge(good, short); onNote = () => {}; save(); paint(); }
      }
      if (stopped) break;
    }
    if (mode === "alt" && !stopped) for (const g of groups) if (g.swap) S.sought[g.n] = { t: Date.now(), ok: pool(g.id).length > 0 };
    const n = groups.reduce((a, g) => a + Math.min(g.need, pool(g.id).length), 0), want = groups.reduce((a, g) => a + g.need, 0);
    say(stopped ? "وقفت. اللي تأكدت منه تحت." : n >= want ? `خلصت: ${n} كتاب مجاني متأكد منها.` : mode === "alt" ? `خلصت: ${n} من ${want} لها كتاب. الباقي ما لقيت له بديل بعمقه، ورقمه ياخذه أول كتاب جديد.` : `خلصت: لقيت ${n} من ${want}. الباقي ما لقيت له كتاب مجاني يجتاز التأكد.`);
  } catch (e) { failed = true; for (const g of groups) if (g.n) delete S.sought[g.n]; if (!stopped) say("وقف الشغل: " + e.message + (S.auto && Number.isFinite(autoAt) ? ". أعيد المحاولة لحالي بعد نص ساعة." : ". ابدأ البحث مرة ثانية.")); }
  running = false; postMessage({ bf: "stop" }, location.origin); setBar(null);
  store.run.end = Date.now(); store.run.stopped = stopped;
  if (!stopped) {   // 5.5 (his word, Dec 29): the page has full authority: it takes what passed its rules, says what it did and why, and he can change it
    if (mode === "alt" && !failed) for (const g of groups) if (g.swap && S.sought[g.n] && !S.sought[g.n].ok) log({ n: g.n, b: g.ar.split(/\s+[—–]\s+/)[0], why: "ما لقيت له ملف مجاني كامل، ولا بديل بعمقه في موضوعه أو قريب منه. رقمه ياخذه أول كتاب جديد." });
    try { await take(null, true); } catch (e) { console.warn(e); }
  }
  runMode = null; save(); paint(); lock(); if (S.tab !== "new" && S.tab !== "alt") paintFiles(); share().catch(() => {});
}
const WHY = (r) => { const w = r.why || ""; return /لستتك/.test(w) ? "already on the list" : /قديم/.test(w) ? "too old: " + w.replace(/\D/g, "") : /صفحة بس|عينة|ناقص/.test(w) ? "free file is not the complete book" : /ما فيها نسخة PDF/.test(w) ? "no free PDF on its page" : /ما انفتحت|شغال|ما يوصل|مو نفس/.test(w) ? "address wrong or does not open" : /متاجر/.test(w) ? "shop or unofficial address" : "could not be confirmed as a legal complete free PDF"; };

// --------------------------------------------------------------- paint --
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const LV = { grad: "دراسات عليا", advanced: "بكالوريوس متقدم", undergrad: "بكالوريوس" };
// 5.4: a number takes one book; what else was found for it is only a second choice
const chosen = () => { const out = []; if (!R().run) return out; for (const g of R().run.groups) { const p = pool(g.id).sort((a, b) => (b.no ? 1 : 0) - (a.no ? 1 : 0)), had = p.filter((b) => b.no).length, k = g.n ? 1 : Math.max(g.need, had); out.push({ g, list: p.slice(0, k), more: g.n && had ? [] : p.slice(k) }); } return out; };
// a number once taken stays with its book: `no` is set when he takes the result (or copies it)
const empty1 = () => Object.entries(S.sought).filter(([n, x]) => x && x.ok === false && !S.mark[n] && !S.keep[n]).map(([n]) => +n).sort((a, b) => a - b);
const oldName = (n) => (entries().find((e) => e.n === n) || {}).t || "";
/** Hands out numbers for new books: first the ones whose book was never found, then the next after the last. */
function giver() { const free = empty1().filter((n) => ![...S.books, ...((S.alt || {}).books || [])].some((b) => b.no === n)); let n = firstFree(); return () => (free.length ? free.shift() : n++); }
const searching = () => running && !!R().run && !R().run.end;   // files being fetched don't keep him from taking a result
const firstFree = () => Math.max(S.next || 1, ...[...S.books, ...((S.alt || {}).books || [])].map((b) => (b.no || 0) + 1));
const EDW = (b) => (b.e && !/^\d{4}$/.test(b.e) ? "، " + b.e : "");
function facts(b) { const f = b.f || {}; return [(b.a || []).slice(0, 4).join(", "), (f.year || b.gy || "") + (f.firstYear ? ` (أول طبعة ${f.firstYear})` : ""), b.p || (f.cat || {}).publisher, f.pages ? f.pages + " صفحة" : "", LV[b.lv]].filter(Boolean).join(" · "); }
/** Open or shrunk is his choice, and the page remembers it. */
function fold(d, id, open) { d.open = S.open[id] ?? open; d.querySelector("summary").addEventListener("click", () => setTimeout(() => { S.open[id] = d.open; save(); })); return d; }
let stand = new Map();   // number -> where its file is, from the last look at the folders
const WHERE = (r) => (!r ? "" : r.st === "done" ? "تلخص ✓" : r.st === "ready" ? "ملفه جاهز، ينتظر المصنع" : r.st === "work" ? "ملفه تحت الشغل" : r.next ? "ملفه ينزل لحاله بالدور" : r.st === "later" ? "مؤجل" : "ملفه يحتاجك، شفه في «الملفات»");
function card(b, n) {
  const d = el("details", "book"), f = b.f || {}, top = el("summary");
  top.append(el("b", "", (n ? n + ". " : "") + (b.ar || "")), " ", el("span", "en" + (b.ar ? " sec" : ""), b.t + EDW(b))); if (b.no) top.append(" ", el("span", "facts", WHERE(stand.get(b.no))));
  d.append(top, el("div", "facts", facts(b))); fold(d, "b" + (b.no || C.norm(b.t).slice(0, 40)), !b.no);
  if (b.x) d.append(el("div", "", b.x));
  if (b.state === "ok") d.append(el("div", "facts ok", f.unread ? (f.how || []).join("، ") + ". موقعه ما فتح ملفه للأداة، فافتحه أنت قبل تعتمده." : f.parts ? `منشور فصول: ${f.parts.length} ملف PDF، ` + (f.how || []).join("، ") + ". تنجمع في ملف واحد من «الملفات»" : "تأكدت: فتحت الملف ولقيته كامل، " + (f.how || []).join("، ") + ". السنة " + (f.yearFrom || "")));
  else d.append(el("div", "facts " + (b.state === "no" ? "bad" : "warn"), b.why));
  if (b.state === "ok" && (b.own || b.near || (b.j && b.j.o))) d.append(el("div", "facts ok", b.own ? "هذا الكتاب نفسه، وله ملف مجاني كامل." : b.near ? "موضوع قريب، لأن نفس الموضوع ما له كتاب مجاني بعمقه." : "نفس الموضوع."));
  if (b.state === "ok" && b.j) d.append(el("div", "facts", `العمق ${b.j.d} من 10${b.j.o ? `، والأصلي ${b.j.o}` : ""}. ${b.j.r}`));
  if (n && !b.no && b.state === "ok" && !String(b.s).startsWith("swap") && oldName(n)) d.append(el("div", "facts warn", `ياخذ رقم ${n} بدل «${oldName(n)}».`));
  const r = el("div", "row");
  const a = (u, t) => { if (!u || !/^https?:/.test(u)) return; const x = el("a", "", t); x.href = u; x.target = "_blank"; x.rel = "noopener noreferrer"; r.append(x); };
  a(f.page || (b.state !== "ok" ? b.u : ""), "صفحة الكتاب"); if (b.state !== "maybe") a(f.pdf, "ملف PDF");   // an unconfirmed copy is not linked
  if (b.no) r.append(el("span", "ok", "معتمد برقم " + b.no)); else if (b.state === "ok") { const y = el("button", "", "اعتمده"); y.disabled = searching(); y.onclick = () => take((z) => z === b).catch((e) => say(e.message)); const x = el("button", "", "ما أبيه"); x.onclick = () => { b.off = true; save(); paint(); }; r.append(y, x); }
  if (b.state === "hand") { const x = el("button", "", "شفته وتمام، ضيفه"); x.onclick = () => { b.state = "ok"; b.f.how = ["أنت تأكدت منه"]; b.f.yearFrom = b.f.year ? b.f.yearFrom : "حسب جيميناي"; save(); paint(); }; r.append(x); }
  if (r.childNodes.length) d.append(r);
  return d;
}
function paint() {
  $("out").classList.toggle("hide", !R().run || !["new", "alt"].includes(S.tab));
  if (!R().run) return;
  const ch = chosen(), box = $("books"); box.textContent = ""; const give = giver(), mine = [], none = []; let fresh1 = 0;
  // 5.4: what waits for his word comes first, whole; what he took shrinks to a line each; what was not found is one line
  for (const { g, list, more } of ch) {
    const wait1 = list.filter((b) => !b.no); for (const b of list) if (b.no) mine.push(b);
    if (!list.length) { if (!running) none.push(g); continue; } if (!wait1.length) continue;
    box.append(el("h3", "", (g.n ? g.n + ". " : "") + g.ar + (g.swap && g.from ? " (في لستتك الحين)" : "")));
    for (const b of wait1) { b.num = g.n || give(); fresh1++; box.append(card(b, b.num)); }
    if (more.length) { const x = el("details"); x.append(el("summary", "", `خيار ثاني (${more.length})`)); more.forEach((b) => x.append(card(b))); box.append(fold(x, "more" + g.id, false)); }
  }
  if (fresh1) box.prepend(el("div", "warn", `${fresh1} تنتظر موافقتك:`)); else if (!running) box.append(el("div", "muted", "اللي يعدي الشروط أحطه في لستتك لحالي، والسبب فوق في «وش سويت وليش»."));
  if (mine.length) { const x = el("details"); x.append(el("summary", "", `دخلت لستتك (${mine.length})`), ...mine.sort((a, b) => a.no - b.no).map((b) => card(b, b.no))); box.append(fold(x, "mine", true)); }
  if (none.length) { const x = el("details"); x.append(el("summary", "", `ما لقيت لها كتاب (${none.length})`), ...none.map((g) => el("div", "facts", (g.n ? g.n + ". " : "") + g.ar + (g.n ? "، ورقمه ياخذه أول كتاب جديد" : "")))); box.append(fold(x, "none", false)); }
  const M = R().books.filter((b) => b.state === "maybe"), H = R().books.filter((b) => b.state === "hand" && !ch.some((c) => c.g.id === b.s && c.g.n && c.list.length));   // a number that has its book needs nothing from him
  $("tally").textContent = M.length && !running ? `أعيد التأكد من ${M.length} لحالي` : "";
  $("handN").textContent = `(${H.length})`; $("hands").replaceChildren(...H.map((b) => card(b, (ch.find((c) => c.g.id === b.s && c.g.n && !c.list.length) || { g: {} }).g.n))); $("handBox").classList.toggle("hide", !H.length);
  $("take").disabled = searching() || !fresh1; $("take").classList.toggle("hide", !fresh1); $("take").textContent = `اعتمدها كلها، وتدخل المصنع لحالها (${fresh1})`;
  $("copy").disabled = searching(); paintTop();
}
function paintLink() { $("linkPanel").classList.toggle("hide", !!link); $("allowPanel").classList.toggle("hide", !link || !!S.allow2); lock(); if (link && vnum(link) < vnum(NEED_CORE)) say("حدّث الصفحة عشان تجي نسخة الوصلة الجديدة."); }
function paintList() { const by = new Map(); for (const e of new Map(entries().map((x) => [x.n, x])).values()) { const k = fieldOf(e.n) || "?"; by.set(k, [...(by.get(k) || []), e]); }
  $("fields").replaceChildren(...[...SCIENCES.map((x) => [x.id, x.ar]), ["other", "علوم ثانية"], ["?", "تتصنف مع أول بحث"]].filter(([k]) => by.has(k)).map(([k, ar]) => { const d = el("div", "book"); d.append(el("b", "", `${ar} (${by.get(k).length}): `), el("span", "en", by.get(k).map((e) => `${e.n}. ${e.t}`).join("; "))); return d; }));
  const n = C.lastNumber(S.list); $("listInfo").textContent = S.list ? `(آخر رقم ${n})` : "(فاضية)"; }

// ---------------------------------------------------------------- copy --
const esc = (t) => String(t || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function build(only, any) {
  const give = giver(); let html = "", text = ""; const day = new Date().toLocaleDateString("ar-u-nu-latn-ca-gregory", { day: "numeric", month: "long", year: "numeric" }); const used = [];
  for (const { g, list: first, more } of chosen()) {
    const list = (any ? [...first, ...more] : first).filter((b) => b.no || !only || only(b)); if (!list.length) continue;
    html += `<h2 dir="rtl">${esc(g.ar)}</h2>`; text += `\n${g.ar}\n`;
    for (const b of list) {
      const f = b.f, rows = [["المؤلف", (b.a || []).join(", ")], ["السنة والناشر", [f.year || b.gy, b.p || (f.cat || {}).publisher, f.pages && f.pages + " صفحة"].filter(Boolean).join("، ")], ["الشرح", b.x], ["السعر", "مجاني"], ["التوفر ومكان الوجود", (f.parts ? `منشور فصول، ${f.parts.length} ملف PDF مجاني.` : f.unread ? `كامل ومجاني من ناشره، وملفه ما انفتح للأداة (${day}).` : `الكتاب كامل ملف PDF مجاني، انفتح وتأكدت منه الأداة في ${day}.`)]];
      const no = b.no || g.n || give(); if (only && !only(b)) continue; const title = `${no}. ${b.ar ? b.ar + " " : ""}(${b.t}${EDW(b)})`;
      html += `<h3 dir="rtl">${esc(title)}</h3>` + rows.filter((r) => r[1]).map(([k, v]) => `<p dir="rtl"><b>${k}:</b> ${esc(v)}</p>`).join("");
      text += `\n${title}\n` + rows.filter((r) => r[1]).map(([k, v]) => `${k}: ${v}`).join("\n");
      for (const [k, u] of [["الرابط", f.page || f.pdf], ["ملف PDF", f.page && f.pdf]]) if (u) { html += `<p dir="rtl"><b>${k}:</b> <a href="${esc(u)}">${esc(u)}</a></p>`; text += `\n${k}: ${u}`; }
      text += "\n"; used.push({ b, n: no }); if (g.n) break;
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
  const n = [...new Set((S.aside || []).flatMap((x) => x.n))].sort((a, b) => a - b); $("asideBox").classList.toggle("hide", !n.length);
  $("asideN").textContent = n.length ? `${n.length} من كتبك المعتمدة ما انكتبت في مستند اللستة: ${n.join("، ")}. هي في لستتك هنا وملفاتها تنزل عادي، والنسخ بس عشان المستند.` : "";
}
/** His one press: the books on the screen take their numbers for good and join the line, and their files start coming. */
async function take(only, self) {
  if (searching()) return; const w = build((b) => !b.no && (!only || only(b)), !!only), o = w.used; if (!o.length) return;
  for (const { b, n } of o) { delete S.sought[n]; delete S.mark[n]; if (SCIENCES.some((x) => x.id === b.s)) S.fields[n] = b.s; else if (b.sci) S.fields[n] = b.sci; }
  for (const { b, n } of o) { const g = R().run.groups.find((x) => x.id === b.s) || {}; logPick(b, n, g, R().books.filter((x) => x !== b && x.s === b.s && g.n && x.state === "ok" && !x.off && !x.no), !self); }
  intoList(o); S.aside = [...(S.aside || []), { html: w.html, text: w.text, n: o.map((x) => x.n) }]; S.auto = true; save(); paint(); paintAside();
  $("copied").textContent = `اعتمدت ${o.length}: ${o.map((x) => x.n).join("، ")}. ملفاتها تنزل لحالها بالدور، وتشوفها في «الملفات».`; if (self) $("copied").textContent = "";
  await share(); if (!self) await refill();
}

// ------------------------------------------------------------ what it did --
// 5.5: one place, newest first: the number, what was done, why, and a way to change it while its file is not down yet.
function log(e) { S.log = [{ t: Date.now(), ...e }, ...(S.log || [])].slice(0, 120); }
const short1 = (t) => C.mainTitle(t || "") || t;
const LVN = { grad: 3, advanced: 2, undergrad: 1 };
function better(a, b) {
  const j = a.j || {}, k = b.j || {}, f = a.f || {}, h = b.f || {};
  return j.d > k.d ? `أعمق: ${j.d} من 10 مقابل ${k.d}` : j.c > k.c ? "أقرب لصلب الموضوع" : (LVN[a.lv] || 0) > (LVN[b.lv] || 0) ? "مستواه أعلى: " + LV[a.lv] : f.pages > h.pages ? `أشمل: ${f.pages} صفحة مقابل ${h.pages}` : f.year > h.year ? `أحدث: ${f.year} مقابل ${h.year}` : "أنسب بشكل عام";
}
function whyOf(b, g, others) {
  const was = short1(g.other ? g.was : g.swap ? g.swap.split(/\s+[—–]\s+/)[0] : ""), ar = (id) => (SCIENCES.find((x) => x.id === id) || {}).ar || "", deep = b.j ? `، وعمقه ${b.j.d} من 10${b.j.o ? ` والأصلي ${b.j.o}` : ""}` : "";
  const s = b.own ? "كتابك نفسه، لقيت له ملف مجاني كامل." : g.other ? `بدل «${was}»، بموضوع مختلف: ${ar(b.sci || g.sci) || "مجال ثاني"}${deep}.` : g.swap ? `«${was}» ما قدرت أجيب ملفه كامل، وهذا مجاني و${b.near ? "موضوعه قريب منه" : "بنفس موضوعه"}${deep}.` : `كتاب جديد في ${g.ar || ar(b.s)}${deep}.`;
  return s + (others && others.length ? ` اخترته على «${short1(others[0].t)}» لأنه ${better(b, others[0])}.` : "");
}
function logPick(b, n, g, others, him) {
  const line = (entries().filter((e) => e.n === n).pop() || {}).l || "";
  log({ n, b: b.t, why: whyOf(b, g, others), him, mode: runMode || S.tab, sci: b.sci || g.sci || (g.swap ? "" : b.s), other: !!g.other, own: !!b.own, book: { ...b, no: undefined }, alt: others[0] ? { ...others[0], off: undefined } : null, wasLine: g.swap ? `${n}. ${g.swap}` : line, wasSrc: S.src[n] || null });
}
const flag = (t, n) => { for (const st of [S, S.alt]) for (const b of st.books || []) { if (b.no === n) delete b.no; if (t && b.t === t) { b.no = n; b.off = false; } } };
const setLine = (n, line) => { const L = S.list.split("\n"), e = entries().filter((x) => x.n === n).pop(); if (e && line) { L[e.i] = line; S.list = L.join("\n"); $("list").value = S.list; paintList(); } };
/** He prefers the other one that was found. */
function swapIn(e, why, him) {
  const b = e.alt; flag("", e.n); delete S.sought[e.n]; intoList([{ b, n: e.n }]); flag(b.t, e.n); delete S.lib[e.n];
  log({ ...e, t: Date.now(), b: b.t, why, him: !!him, book: b, alt: him ? e.book : null });
}
async function useOther(e) { swapIn(e, `أخذت الثاني مثل ما تبي، بدل «${short1(e.book.t)}».`, true); save(); paint(); await share(); refill().catch(() => {}); }
/** He does not want it: it is never proposed again, and another one is looked for under the same number. */
async function bringOther(e) {
  S.nope.push({ n: e.n, t: `${e.book.t} — ${(e.book.a || []).slice(0, 2).join(", ")}` }); flag("", e.n); for (const st of [S, S.alt]) for (const b of st.books || []) if (b.t === e.book.t) b.off = true;
  setLine(e.n, e.wasLine); S.src[e.n] = e.wasSrc || {}; if (S.src[e.n].files && e.mode !== "alt") S.src[e.n] = {}; delete S.lib[e.n]; S.sought[e.n] = { t: Date.now(), ok: false };
  log({ n: e.n, b: e.book.t, why: "شلته لأنك ما تبيه، وأدوّر غيره بنفس الرقم.", him: true }); save(); paint();
  const x = SCIENCES.find((y) => y.id === e.sci), was = e.wasLine.replace(/^\s*\d+\s*[.\-)]\s*/, "");
  if (e.other || e.mode !== "alt") { if (!x) return another({ n: e.n, t: short1(was.split(/\s+[—–]\s+/)[0]) }); tab("alt"); return go("alt", null, { ...x, id: "other" + e.n, sci: x.id, other: true, ar: `${x.ar}، بدل «${short1(e.book.t)}»`, n: e.n, need: 1, fails: [{ t: e.book.t, why: "the reader did not want it" }], was: e.book.t }); }
  tab("alt"); return go("alt", `${e.n}. ${was}`);
}
/** The first book goes back on its number, and he fetches its file himself. */
async function putBack(e) {
  flag("", e.n); setLine(e.n, e.wasLine); S.src[e.n] = e.wasSrc || {}; delete S.lib[e.n]; S.sought[e.n] = { t: Date.now(), ok: false }; S.keep[e.n] = 1;
  log({ n: e.n, b: e.wasLine.replace(/^\s*\d+\s*[.\-)]\s*/, "").split(/\s+[—–]\s+/)[0], why: "رجّعت الأصلي مثل ما تبي، وملفه تجيبه أنت.", him: true }); save(); paint(); await share();
}
const asks = (rows) => rows.filter((r) => r.hold || r.prop || (r.st === "work" && r.why) || (r.st === "miss" && !r.next && (S.keep[r.n] || !!S.sought[r.n])));
const askText = (r) => (r.prop ? "لقيت له بديل قبل توقّف البحث. شفه في «لستة كتب» واعتمده لو ناسبك." : r.hold ? `${r.why}. أنزّله كذا؟` : r.st === "work" ? `${r.why}. أكمّله كذا؟` : S.keep[r.n] ? `تبيه هو نفسه: نزّله من صفحته وحطه في «${F.WORK}»، وأنا أكمّل.` : `${/مجاني من صفحته|ما يعطي الملف/.test(r.why || "") ? "مجاني، بس موقعه ما يعطي ملفه إلا لشخص. افتح صفحته ونزّله وحطه في «" + F.WORK + "»" : "ما لقيت ملفه كامل، ولا بديل بعمقه. تجيبه أنت"}، أو أجيب بداله كتاب بموضوع ثاني، أو أأجّله؟`);
function paintTop() {
  const rows = [...stand.values()], Q1 = asks(rows), L = S.log || [], newest = new Map(); for (const e of L) if (!newest.has(e.n)) newest.set(e.n, e);
  $("askPanel").classList.toggle("hide", !Q1.length); $("askN").textContent = `(${Q1.length})`; $("askL").replaceChildren(...Q1.map((r) => rowCard({ ...r, why: "", next: false }, askText(r))));
  const one = (e) => {
    const d = el("div", "book"), w = el("div", "row"), r = stand.get(e.n), was = short1(e.wasLine ? e.wasLine.replace(/^\s*\d+\s*[.\-)]\s*/, "").split(/\s+[—–]\s+/)[0] : "");
    d.append(el("b", "", e.n + ". "), el("b", "en", short1(e.b)), " ", el("span", "facts", new Date(e.t).toLocaleString("ar-u-nu-latn-ca-gregory", { day: "numeric", month: "numeric", hour: "numeric", minute: "2-digit" }) + (e.him ? "، بطلبك" : e.ok ? "، بموافقتك" : "")), el("div", "", e.why));
    if (e.book && newest.get(e.n) === e && r && !other) {
      if (r.st !== "miss") d.append(el("div", "facts", WHERE(r)));
      else { const b = (t, f) => { const x = el("button", "", t); x.disabled = running || !link || !S.allow2; x.onclick = () => f(e).catch((err) => say(err.message)); w.append(x); };
        if (e.alt) b(`خذ «${short1(e.alt.t)}» بداله`, useOther); b("هات غيره", bringOther); if (e.mode === "alt" && !e.other && !e.own && was) b("رجّع الأصلي وأجيبه أنا", putBack); }
    }
    if (w.childNodes.length) d.append(w); return d;
  };
  $("didPanel").classList.toggle("hide", !L.length); $("didN").textContent = L.length ? `(${L.length})` : ""; const nodes = L.slice(0, 5).map(one);
  if (L.length > 5) { const x = el("details"); x.append(el("summary", "", `الأقدم (${L.length - 5})`), ...L.slice(5).map(one)); nodes.push(fold(x, "didOld", false)); }
  $("didL").replaceChildren(...nodes);
}
/** Choices made before this place existed are written down once. */
function firstLog() {
  if (S.logv === 2) return; S.logv = 2; S.log = []; const A = S.alt || {}, mine = { mode: "alt", ok: true };
  const old = [[76, "Advanced Macroeconomics: An Easy Guide — Filipe Campante, Federico Sturzenegger, Andrés Velasco", /^Economic Dynamics/, "عمقه 8 من 10 والأصلي 6. فضّلته على «Economic Networks» لأنه أشمل: 424 صفحة مقابل 295."], [56, "Classical and Bayesian Statistical Approaches in Infectious Disease Data Analysis — Khan, Baldi, Chiaruttini, Gregori", /^Nonparametric/, "عمقه 7 من 10 والأصلي 6."], [54, "Prevention and Treatment of Atherosclerosis — Arnold von Eckardstein, Christoph J. Binder", /^High Density/, "عمقه 8 من 10 مثل الأصلي، وموضوعه قريب منه."], [52, "Quantitative Ecology: A New Unified Approach — Clarence Lehman, Shelby Loberg, Adam Clark", /^Sensitivity/, "عمقه 9 من 10 والأصلي 7. فضّلته على «Modeling and Analysis of Complex Systems» لأنه أعمق وأقرب للموضوع."], [46, "The Narrow Corridor — Daron Acemoglu, James A. Robinson", /^The Development/, "عمقه 8 من 10 والأصلي 6."], [45, "End Times — Peter Turchin", /^Cultural Evolution/, "فضّلته على «Unequal Democracies» لأن مستواه أعلى، وطريقته أقرب لطريقة Turchin: نماذج رياضية للمجتمعات."], [13, "التاريخ الحضاري للأندلس", /^Rain or Shine/, "بموضوع مختلف مثل ما طلبت: فيزياء التربة، وعمقه 7 من 10."]];
  for (const [n, was, rx, why] of old) { const e = entries().filter((x) => x.n === n).pop(); if (!e || !rx.test(e.t)) continue; const w = was.split(" — ")[0];
    log({ ...mine, n, b: e.t, why: (n === 13 ? "" : `«${w}» ما قدرت أجيب ملفه كامل، وهذا مجاني. `) + why, other: n === 13, sci: S.fields[n], book: { t: e.t, a: authorsOf(e.l) }, wasLine: `${n}. ${was}` }); S.log[0].t = Date.UTC(2026, 11, 29, 16, 5); }
  S.log.sort((a, b) => a.n - b.n);
  for (const n of [52, 54]) if ((S.lib[n] || {}).st === "miss" && S.log.some((e) => e.n === n)) { if (n === 52) { S.lib[n].again = 1; delete S.sought[n]; } }
  if (!A.run) return;
  for (const g of [...A.run.groups].sort((x, y) => (y.n || 0) - (x.n || 0))) {
    const b = A.books.find((x) => x.s === g.id && x.no); if (!b || S.log.some((e) => e.n === b.no)) continue; if (g.id.startsWith("other")) Object.assign(g, { other: true, sci: b.sci || g.sci || "" });
    const rest = A.books.filter((x) => x !== b && x.s === g.id && x.state === "ok" && !x.no); rest.forEach((x) => { x.off = false; }); const keepTab = runMode; runMode = "alt"; logPick(b, b.no, g, rest, true); runMode = keepTab; S.log[0].t = A.run.end || A.run.t; S.log[0].wasSrc = null;
  }
  if (S.src[59] && (S.src[59].files || []).length === 12) log({ n: 59, b: (entries().find((e) => e.n === 59) || {}).t, why: "يكمل بدون الفصل 0، لأن موقعه ما يعطي ملف المقدمة. باقي فصوله كاملة، وينزل متأخر لأنه كبير.", him: true });
}
async function copy() {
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
const tab = (t) => { S.tab = t; save(); for (const b of document.querySelectorAll("[data-tab]")) b.setAttribute("aria-selected", String(b.dataset.tab === t)); for (const p of document.querySelectorAll("[data-pane]")) p.classList.toggle("hide", p.dataset.pane !== t); if (t === "files") paintFiles(); $("copied").textContent = ""; if (!running) say(""); paint(); if (t === "new" || t === "alt") account().then(() => paint()).catch(() => {}); };
for (const b of document.querySelectorAll("[data-tab]")) b.onclick = () => tab(b.dataset.tab);
const start = async (m) => {
  if (m === "new") { const a = await account(), l = a.st === "ok" ? lack(a).filter((r) => !S.sought[r.n]) : []; if (l.length > limitOf(a)) { await go("alt", linesOf(l)); if (stopped) return; tab("new"); } }
  return go(m);
};
$("goNew").onclick = () => start("new"); $("goAlt").onclick = () => start("alt");
$("stop").onclick = () => { stopped = true; autoAt = Infinity; halt(); for (const [, f] of wait) f({ status: 0, err: "stop" }); wait.clear(); say("أوقف"); };

// ----------------------------------------------------------------- files --
const authorsOf = (l) => (l.split(/\s+[—–]\s+/)[1] || "").split(/\s*[,،]\s*/).filter(Boolean);
const books = () => { const m = new Map(); for (const e of entries()) if (!m.has(e.n)) m.set(e.n, { n: e.n, t: e.t, a: authorsOf(e.l) }); return [...m.values()].sort((x, y) => x.n - y.n); };
const AHEAD = 5, LOW = 2;   // books come a few at a time so his disk doesn't fill: up to five wait for the factory, and more come when two are left
/** Is a replacement for this number waiting for his word? */
const offered = (n) => { const A = S.alt || {}, g = A.run && A.run.groups.find((x) => x.n === n); return !!g && !A.books.some((b) => b.s === g.id && b.no) && A.books.some((b) => b.s === g.id && b.state === "ok" && !b.off && !b.no && !b.f.unread); };
/** Where each numbered book stands now, read from the folders themselves. */
async function account() {
  const s = await F.scan(), by = (l) => { const m = new Map(); for (const f of l) if (f.n && !m.has(f.n)) m.set(f.n, f); return m; }, R1 = by(s.files.ready), W1 = by(s.files.work);
  const rows = books().map((e) => {
    const l = S.lib[e.n] || {}, src = S.src[e.n] || {}, done = s.done && s.done.has(e.n), f = R1.get(e.n) || W1.get(e.n);
    const mark = S.mark[e.n], st = done || mark === "done" ? "done" : R1.has(e.n) ? "ready" : W1.has(e.n) ? "work" : mark === "later" ? "later" : "miss", soft = l.st === "miss" && !!l.why && l.again > 0 && l.again < 4, tried = l.st === "miss" && !!l.why && !soft;   // soft: its site stumbled, asked again in some hours
    const why = st === "work" ? l.why || "ينتظر الفحص" : st !== "miss" ? "" : tried ? l.why + (src.page && /موقعه|ملفه ميت|يفتح صفحة/.test(l.why) ? `. نزّله من صفحته وحطه في «${F.WORK}»` : "") : src.none || src.hold || (src.files || src.web ? soft ? "موقعه تعطل، وأعيد المحاولة لحالي بعد كم ساعة" : "ينزل لما يجي دوره" : "ما دوّرت ملفه للحين");
    return { ...e, st, file: f, pages: l.pages, why, page: src.page || (src.files && src.files.length === 1 ? src.files[0].u : ""), none: !!src.none, hold: st === "miss" && !!src.hold, tried, mine: !done && mark === "done", gap: (st === "miss" && (tried || !!src.none)) || (st === "work" && !!l.why), prop: offered(e.n), next: st === "miss" && !tried && !src.none && !src.hold, cool: soft && Date.now() - (l.at || 0) < 3 * 36e5 };
  });
  if (s.st === "ok") stand = new Map(rows.map((r) => [r.n, r]));
  return { ...s, rows, stray: s.files.work.filter((f) => !f.n) };
}
/** The list for the factory's page, kept in the browser beside the factory's own notes: every number and where its file stands. Written only when it changed. */
let shared = "";
async function share(a) {
  a = a || await account(); if (a.st !== "ok" || !holder) return;
  const o = { auto: S.auto, limit: limitOf(a), rows: a.rows.map((r) => ({ n: r.n, t: r.t, st: r.st, why: r.prop ? "له بديل ينتظر موافقتك في باحث الكتب" : r.why, next: r.next, mine: r.mine, page: r.page })) }, t = JSON.stringify(o); if (t === shared) return;
  await F.hand({ v: 2, at: Date.now(), ...o }); shared = t;
}
// one finder page does the work by itself; a second one open leaves it alone. The factory's page sees this lock and knows the finder is open.
let holder = false;
try {
  await navigator.locks.request("bf-page", { ifAvailable: true }, (l) => { other = !l; });
  if (other) navigator.locks.request("bf-page", () => { location.reload(); return new Promise(() => {}); });   // the other one closed: this one starts afresh from its notes
  else navigator.locks.request("bf-page", () => { holder = true; refill().catch(() => {}); return new Promise(() => {}); }); } catch (e) { holder = true; }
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
/** One book of the list with its buttons; `ask` is the question it stands with at the top of the page. */
const rowCard = (r, ask) => { const d = el("details", "book"), w = el("div", "row"), top = el("summary"); top.append(el("b", "", r.n + ". "), el("b", "en", r.t)); if (r.st === "done") top.append(" ", el("span", "facts ok", r.mine ? "خلصته قبل المصنع ✓" : "تلخص ✓")); d.append(top); if (typeof ask === "string") { d.open = true; d.append(el("div", "", ask)); } else fold(d, "f" + r.n, r.st !== "done" && r.st !== "later"); if (r.why) d.append(el("div", "facts " + (r.next ? "" : r.tried ? "bad" : "warn"), r.why)); else if (r.file) d.append(el("div", "facts", [r.pages && r.pages + " صفحة", mb(r.file.size)].filter(Boolean).join("، ")));
  if (r.st === "miss" && r.page && !r.next) { const x = el("a", "", "صفحة الكتاب"); x.href = r.page; x.target = "_blank"; x.rel = "noopener noreferrer"; w.append(x); }
  if (r.hold) { const x = el("button", "", "أبيه كذا، نزّله"); x.disabled = running || !link || !S.allow2; x.onclick = () => collect({ only: [r.n], force: true }); w.append(x); }
  if (r.st === "work") { const x = el("button", "", "تمام كذا، انقله للكتب"); x.disabled = running; x.onclick = async () => { x.disabled = true; try { await F.accept(await F.where(true, true), r.file); S.lib[r.n] = { ...(S.lib[r.n] || {}), st: "ready", why: "" }; save(); } catch (e) { say("ما انتقل: " + e.message); } paintFiles(); }; w.append(x); }
  
  if ((r.st === "miss" && !r.next) || r.st === "later") { const y = el("button", "", "خلصته"), z = el("button", "", r.st === "later" ? "رجّعه" : "أجّله"); y.onclick = () => { S.mark[r.n] = "done"; save(); paintFiles().then(share); }; z.onclick = () => { if (r.st === "later") delete S.mark[r.n]; else S.mark[r.n] = "later"; save(); paintFiles().then(share); }; w.append(y, z); if (!r.prop) { const o = el("button", "", "هات بداله كتاب بموضوع ثاني"); o.disabled = running || !link || !S.allow2; o.onclick = () => another(r); w.append(o); } }
  if (w.childNodes.length) d.append(w); return d; };
// 5.6 (his ask, Dec 31): his whole list by number, each with a tick he puts on when he has read it
let readShow = "all";
function paintRead() {
  const l = books(), got = l.filter((b) => T.isRead(b.n, b.t)), show = readShow === "read" ? got : readShow === "left" ? l.filter((b) => !T.isRead(b.n, b.t)) : l;
  $("readN").textContent = `✓ قريت ${got.length} من ${l.length}`; for (const b of $("readF").children) { const on = b.dataset.r === readShow, n = b.dataset.r === "read" ? got.length : b.dataset.r === "left" ? l.length - got.length : l.length; b.setAttribute("aria-pressed", String(on)); b.textContent = { all: "الكل", read: "اللي قريتها", left: "الباقي" }[b.dataset.r] + ` (${n})`; }
  $("readL").replaceChildren(...show.map((b) => { const d = el("div", "rrow"); d.append(T.button(b.n, b.t), el("b", "", b.n + ". "), el("span", "en", b.t)); return d; }));
}
for (const b of $("readF").children) b.onclick = () => { readShow = b.dataset.r; paintRead(); };
T.onChange(paintRead); T.load().then(() => T.first(books(), [1, 2, 3, 4, 5, 6, 7, 8, 9])).then(paintRead).catch((e) => console.warn("ticks:", e));
$("list").addEventListener("change", () => setTimeout(paintRead, 300));
let painted = 0;
async function paintFiles() {
  const turn = ++painted, a = await account(); if (turn !== painted) return a; const gaps = a.rows.filter((r) => r.gap), later = a.rows.filter((r) => r.st === "later"); const st = a.st, box = (id, n) => $(id).classList.toggle("hide", !n);
  $("where").className = st === "ok" ? "ok" : st === "ask" ? "muted" : "bad";
  $("where").textContent = st === "ok" ? `مجلد «${F.TOP}» على الكمبيوتر ✓ الكتاب الكامل ينحفظ في «${F.READY}» اللي ياخذ منه المصنع، والناقص في «${F.WORK}».` : st === "ask" ? "كروم يبي إذنك لمجلد المصنع مرة ثانية. اختر «السماح في كل زيارة»." : st === "gone" ? "مجلد المصنع ما ألقاه على الكمبيوتر." : "افتح المصنع في نفس المتصفح واختر مجلده أول.";
  $("dir").classList.toggle("hide", st !== "ask");
  const L = (k) => a.rows.filter((r) => r.st === k), ready = L("ready"), fin = L("done"), work = L("work"), miss = L("miss"), next = miss.filter((r) => r.next), need = miss.filter((r) => !r.next);
  $("count").textContent = st !== "ok" ? "" : `${fin.length} من ${a.rows.length} تلخصت، و${ready.length} جاهزة تنتظر المصنع، و${next.length} تنزل لحالها بالدور، و${asks(a.rows).length} تحتاج منك شي.`;
  $("gapSaid").textContent = st !== "ok" ? "" : !gaps.length ? `ما فيه أرقام معلقة. الحد 3 من كل 10.` : `أرقام بدون كتاب: ${gaps.length}. الحد 3 من كل 10، يعني ${limitOf(a)} الحين. ${lack(a).filter((r) => !S.sought[r.n]).length} منها أدوّر لها الحين.` + (gaps.length > limitOf(a) ? " الكتب الجديدة تنتظر لين تنزل تحت الحد." : "");
  $("gapSaid").className = gaps.length > limitOf(a) ? "warn" : "muted"; $("goGaps").classList.toggle("hide", !gaps.some((r) => !r.prop)); $("goGaps").disabled = running || !link || !S.allow2; $("seeGaps").classList.toggle("hide", !gaps.some((r) => r.prop));
  const Q1 = new Set(asks(a.rows).map((r) => r.n)), row = rowCard; paintTop();
  $("laterN").textContent = `(${later.length})`; box("laterBox", later.length);
  $("goFiles").textContent = S.auto && !running ? "وقّف الجمع" : "اجمع الكتب"; $("autoSaid").textContent = S.auto && !running ? `الجمع شغال: كل ما بقى ${LOW} ينتظرون المصنع أنزّل غيرهم، لين ${AHEAD}. خل هالصفحة مفتوحة.` : "";
  $("laterL").replaceChildren(...later.map(row));
  const look = need.filter((r) => !Q1.has(r.n)), chk = work.filter((r) => !Q1.has(r.n)); $("missN").textContent = `(${look.length})`; $("missL").replaceChildren(...look.map(row)); box("missBox", look.length);
  $("workN").textContent = `(${chk.length + a.stray.length})`; $("workL").replaceChildren(...chk.map(row), ...a.stray.map((f) => { const d = el("div", "book"); d.append(el("b", "", f.name), el("div", "facts warn", (Object.values(S.lib).find((l) => l.name === f.name) || {}).why || "ينفحص لما تضغط «اجمع». لو عرفت رقمه اكتبه في أول اسمه")); return d; })); box("workBox", chk.length + a.stray.length);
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
    const todo = a.rows.filter((r) => r.st === "miss" && (only ? only.includes(r.n) : !r.hold && !r.none && (!r.tried || retry) && (!r.cool || retry))).sort((x, y) => late(x.n) - late(y.n) || x.n - y.n);   // the largest files, the giants and whole sites come last
    const room = only ? todo.length : Math.max(0, AHEAD - waiting); total = Math.min(room, todo.length);
    for (const e of todo) {
      if (stopped || got >= room) break; tag = `${e.n}. ${e.t}: `; let r = null;
      try {
        let s = src(e.n); if (!(s.files || s.web)) { step("أدوّر ملفه", 0); s = await Promise.race([halted.then(() => null), findSource(e)]); if (stopped) break; if (s.files) S.src[e.n] = s; }
        r = s.files || s.web ? await F.bring(e, s, w, { get, pdfjs: await reader(), say: step, stop, force }) : { st: "miss", why: s.why };
      } catch (x) { r = { st: "miss", why: x.message }; if (/مساحة|أكتب في المجلد/.test(x.message)) throw x; }
      if (!r) break; const l0 = S.lib[e.n] || {}; if (r.st === "miss" && /خطأ 5\d\d|ما رد|طوّل/.test(r.why || "")) r.again = (l0.again || 0) + 1;
      // the file of a book it chose does not come: the second one it found takes the number, before a whole new search
      const pick1 = (S.log || []).find((x) => x.n === e.n); if (r.st === "miss" && !(r.again < 4) && pick1 && pick1.alt && pick1.book && pick1.book.t === e.t) { swapIn(pick1, `ملف «${short1(e.t)}» ما نزل (${r.why})، فأخذت الثاني اللي لقيته له.`); save(); continue; }
      S.lib[e.n] = { ...r, at: Date.now() };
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
/** His limit: of the numbers still to be done, 3 of every 10 may be without a book. */
const limitOf = (a) => Math.max(3, Math.floor(SHARE * a.rows.filter((r) => r.st !== "done" && r.st !== "later").length));
const lack = (a) => a.rows.filter((r) => r.gap && !r.prop && !S.keep[r.n]);
const first1 = (n) => { const e = [...(S.log || [])].reverse().find((x) => x.n === n && x.wasLine && x.mode === "alt" && !x.other); return e && e.wasLine; };
const linesOf = (l) => l.map((r) => first1(r.n) || `${r.n}. ${r.t}${r.a.length ? " — " + r.a.join(", ") : ""}`).join("\n");
$("goGaps").onclick = async () => { const l = lack(await account()); for (const r of l) delete S.sought[r.n]; if (!l.length) return; tab("alt"); go("alt", linesOf(l)); };
/** A number whose book he dropped: one new book from the field he has the least of, under the same number. */
async function another(r) {
  const count = (id) => mineIn(id).length, l = SCIENCES.filter((x) => S.sci.includes(x.id) && !START_OFF.includes(x.id)).sort((x, y) => count(x.id) - count(y.id) || Math.random() - 0.5), x = l[0]; if (!x) return;
  tab("alt"); await go("alt", null, { ...x, id: "other" + r.n, sci: x.id, other: true, ar: `${x.ar}، بدل «${r.t}»`, n: r.n, need: 1, fails: [], was: r.t });
}
$("seeGaps").onclick = () => tab("alt");
/** While the page is open it looks every few minutes whether the factory has worked through what it had. */
async function refill() {
  if (running || !holder) return; let a = await account(); if (a.st !== "ok") return; if (await sweep(a)) a = await account(); await share(a); if (S.tab === "files") paintFiles();
  if (!S.auto || !link || !S.allow2) return;
  if (Date.now() > autoAt) { const l = lack(a).filter((r) => !S.sought[r.n]); if (l.length) { autoAt = Date.now() + 1800000; return void await go("alt", linesOf(l)); } }   // a number without a book gets its replacement looked for at once
  if (await recheck()) return;
  if (a.st === "ok" && a.rows.some((r) => r.next && !r.cool) && a.rows.filter((r) => r.st === "ready").length <= LOW) collect({ quiet: true }); }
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
$("noDoc").onclick = () => { S.aside = []; save(); paintAside(); };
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
try { firstLog(); save(); } catch (e) { console.warn(e); S.log = S.log || []; }
tab(["new", "alt", "files", "mine"].includes(S.tab) ? S.tab : "files"); paintAside();
$("otherSaid").classList.toggle("hide", !other); account().then(() => paintTop()).catch(() => {});
// 5.5: a new version is loaded by the page itself, between jobs
setInterval(async () => { if (running || other) return; try { const m = /id="ver">[^<\d]*([\d.]+)</.exec(await (await fetch("index.html?t=" + Date.now(), { cache: "no-store" })).text()); if (m && vnum(m[1]) > vnum(VERSION) && !running) location.reload(); } catch (e) { /* later */ } }, 600000);
if (R().run && !R().run.end) say("البحث وقف قبل يكمل. اللي تأكدت منه تحت.");
for (const d of document.querySelectorAll("details[id]")) fold(d, d.id, d.id === "askBox" ? !S.alt.run : d.open);
window.bfOK = true;
for (let i = 0; i < 12 && !link; i++) { postMessage({ bf: "ping" }, location.origin); await sleep(i < 4 ? 250 : 700); }
paintLink(); refill().catch(() => {});
if (/[?&]test\b/.test(location.search)) window.__bf = { refill, sweep, share, take, chosen, paint, S, C, J, F, account, collect, findSource, books, reader, get, json, openPdf, candidates, prompt, parse, judge, go, build, recheck, intoList, useOther, bringOther, putBack, paintTop, stands: () => stand, state: () => ({ other, holder, running }), SCIENCES };
