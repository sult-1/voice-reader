// ملخّص الكتب: a book factory in the browser. Nothing is uploaded anywhere;
// everything stays in the one folder the user picked:
//   <folder>/الكتب/            the books to do, each name starts with its number
//   <folder>/الكتب النهائية/    for each book: "<book> Short.pdf" and right under
//                              it "<book> Short.vrbook" (audio for the voice reader)
//   <folder>/الأجزاء/<book>/    work files: text parts for Gemini, الحالة.json,
//                              ردود جيميناي.txt, تقرير.txt
// Two lanes run side by side while the factory is on:
//   Gemini lane: book by book in number order: plan, Gemini (through the
//     user's own Gemini tab and the Tampermonkey script), build the PDF.
//   Audio lane: turns each finished PDF into a .vrbook with the voice
//     reader's own converter (tts.js).
// Every step is saved, so a reload carries on where it stopped.
import * as pdfjs from "./vendor/pdf.min.mjs?v=20261229d";
import { marked } from "./vendor/marked.esm.js?v=20261229d";
import * as core from "./core.js?v=20261229d";
import { readBook } from "./pdftext.js?v=20261229d";
import { findFigures } from "./figures.js?v=20261229d";
import { buildPdf } from "./pdfbuild.js?v=20261229d";
import { svgToPng } from "./mathsvg.js?v=20261229d";
import * as tts from "./tts.js?v=20261229d";
import * as web from "./drivesend.js?v=20261229d";
import { paintChain } from "./chain.js?v=20261229d";
import { setTimeout, clearTimeout, setInterval, keepAwake } from "./timers.js?v=20261229d";   // keep time in the background

const HERE = new URL("./", import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = HERE + "vendor/pdf.worker.min.mjs?v=20261229d";
const PDF_OPTS = { standardFontDataUrl: HERE + "vendor/standard_fonts/", cMapUrl: HERE + "vendor/cmaps/", cMapPacked: true, verbosity: 0 };
const Q = new URLSearchParams(location.search);
const TEST = Q.has("test"), FAKE = TEST && Q.get("fake"), NO_AUDIO = TEST && Q.get("audio") === "0";
let selfUpd = null;   // 3.9: the newer version the page waits to update itself to (see self-update)
const SIDE = "تحت الشغل", LIST = "القائمة.json";   // the finder's side: books that wait, and its list of all numbers
const IN = "الكتب", FINAL = "الكتب النهائية", WORK = "الأجزاء";
const STATE = "الحالة.json", REPLIES = "ردود جيميناي.txt", REPORT = "تقرير.txt";
const GEMINI = "https://gemini.google.com/app";
const US_VERSION = "3.0";                       // the Gemini script this page expects
const BEAT_FRESH = 4 * 60000;                   // a Gemini tab is alive if it spoke within this
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null)); return e; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------- storage --
// one connection for the page: kv() used to open a new one on every call, hundreds a minute while audio ran
let dbP = null;
function idb() {
  return dbP || (dbP = new Promise((res, rej) => {
    const r = indexedDB.open("bsum", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => { const db = r.result; db.onclose = () => { dbP = null; }; db.onversionchange = () => { db.close(); dbP = null; }; res(db); };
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
// The audio job keeps each finished piece under its own key, written once (the job used to be
// saved whole with all its audio every 150 sentences, so each save wrote the book's audio again).
const partKey = (stem, n) => `audio-part:${stem}:${String(n).padStart(5, "0")}`;
async function dropAudio() {
  await kv("audio", null).catch(() => {});
  const db = await idb();
  await new Promise((res) => {
    const tx = db.transaction("kv", "readwrite");
    tx.objectStore("kv").delete(IDBKeyRange.bound("audio-part:", "audio-part:\uffff"));
    tx.oncomplete = tx.onerror = tx.onabort = () => res();
  });
}

let root = null;
const sub = (d, name, create = true) => d.getDirectoryHandle(name, { create });
async function write(d, name, data) {
  const fh = await d.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(data);
  await w.close();
}
async function read(d, name) { return (await d.getFileHandle(name)).getFile(); }
async function readText(d, name) { try { return await (await read(d, name)).text(); } catch (e) { return null; } }
async function exists(d, name) { try { await d.getFileHandle(name); return true; } catch (e) { return false; } }
async function workDir(stem, create = true) { return sub(await sub(root, WORK, create), stem, create); }
async function loadState(stem) { try { const t = await readText(await workDir(stem, false), STATE); return t ? JSON.parse(t) : null; } catch (e) { return null; } }
// For the queue's picture only (never changed): a state holds all of Gemini's replies, and the
// queue used to read and parse every book's state on each repaint, many times a second while
// audio ran. Now a state is read again only when its file changed.
const stateMemo = new Map();
async function peekState(stem) {
  let f;
  try { f = await read(await workDir(stem, false), STATE); } catch (e) { stateMemo.delete(stem); return null; }
  const m = stateMemo.get(stem);
  if (m && m.t === f.lastModified && m.n === f.size) return m.s;
  let s = null;
  try { s = JSON.parse(await f.text()); } catch (e) { return null; }
  stateMemo.set(stem, { t: f.lastModified, n: f.size, s });
  return s;
}
async function saveState(s) { await write(await workDir(s.stem), STATE, JSON.stringify(s, null, 1)); }
// every change to a book's state goes through here, one at a time
let chain = Promise.resolve();
function locked(fn) { const p = chain.then(fn); chain = p.catch(() => {}); return p; }
let pendingUpd = 0;   // 3.9: changes to a book's state not written yet (a self-update waits for them)
function update(stem, fn) {
  pendingUpd++;
  return locked(async () => {
    const s = await loadState(stem);
    if (!s) return null;
    if ((await fn(s)) !== false) await saveState(s);
    return s;
  }).finally(() => { pendingUpd--; });
}

async function folderStatus() {
  if (TEST) { root = await navigator.storage.getDirectory(); return "ok"; }
  if (!window.showDirectoryPicker) return "unsupported";
  const h = await kv("root");
  if (!h) return "none";
  root = h;
  return (await h.queryPermission({ mode: "readwrite" })) === "granted" ? "ok" : "ask";
}

async function paintFolder() {
  const s = await folderStatus();
  const txt = $("folderState");
  for (const b of ["pickFolder", "allowFolder", "changeFolder"]) $(b).classList.add("hide");
  for (const p of ["factoryPanel", "queuePanel", "drivePanel", "chainPanel"]) $(p).classList.toggle("hide", s !== "ok");
  if (s === "unsupported") {
    txt.className = "bad";
    txt.textContent = "هالمتصفح ما يقدر يحفظ في مجلد على جهازك. افتح الصفحة في Chrome على الكمبيوتر.";
  } else if (s === "none") {
    txt.className = "muted";
    txt.textContent = "اختر مجلد واحد للأداة (مثلاً سوّ مجلد جديد في المستندات اسمه «مصنع الكتب»). الأداة تحط فيه ثلاث مجلدات: «الكتب» تحط فيه كتبك، و«الكتب النهائية» يطلع فيه الملخص والصوت، و«الأجزاء» لملفات الشغل.";
    $("pickFolder").classList.remove("hide");
  } else if (s === "ask") {
    txt.className = "muted";
    txt.textContent = `المتصفح يبي إذنك مرة ثانية للمجلد «${root.name}».`;
    $("allowFolder").classList.remove("hide");
    $("changeFolder").classList.remove("hide");
  } else {
    txt.className = "ok";
    txt.textContent = TEST ? "مجلد التجربة جاهز." : `المجلد: «${root.name}» ✓ فيه «${IN}» و«${FINAL}» و«${WORK}».`;
    if (!TEST) $("changeFolder").classList.remove("hide");
    await sub(root, IN); await sub(root, FINAL); await sub(root, WORK);
    await paintQueue();
    await paintDrive();
    chainNow().catch((e) => console.warn("chain:", e));
    upgradeRunning().catch(console.error);
    libraryBackfill().then(syncDrive).catch((e) => console.error(e));
  }
  return s;
}

async function pickFolder() {
  try {
    const h = await window.showDirectoryPicker({ id: "bsum", mode: "readwrite", startIn: "documents" });
    await kv("root", h);
  } catch (e) {
    if (e.name !== "AbortError") say("ما قدرت أفتح هالمجلد: " + e.message + ". جرّب مجلد ثاني (مو التنزيلات نفسها ولا سطح المكتب نفسه).", true);
  }
  if ((await paintFolder()) === "ok" && factoryOn) startLanes();
}
$("pickFolder").onclick = pickFolder;
$("changeFolder").onclick = pickFolder;
$("allowFolder").onclick = async () => { await root.requestPermission({ mode: "readwrite" }); if ((await paintFolder()) === "ok" && factoryOn) startLanes(); };

// ----------------------------------------------------------------- log --
function say(t, bad = false) { const l = $("log"); l.textContent = t; l.className = bad ? "bad" : "muted"; }

// ---------------------------------------------------------------- queue --
const isBook = (name) => /\.pdf$/i.test(name) && !/ Short\.pdf$/i.test(name);
const stemOf = (name) => name.replace(/\.pdf$/i, "");
const numOf = (name) => { const m = /^\s*(\d+)/.exec(name); return m ? +m[1] : Infinity; };
const titleOf = (stem) => stem.replace(/^\s*\d+[\s._-]*/, "").replace(/_/g, " ").trim() || stem;

/** The books in «الكتب» in number order, each with its saved state. */
async function queue() {
  const out = [];
  const fin = await sub(root, FINAL);
  const redo = new Set((await kv("redo").catch(() => null)) || []);   // books he asked to summarize again
  for await (const [name, h] of (await sub(root, IN)).entries()) {
    if (h.kind !== "file" || !isBook(name)) continue;
    const stem = stemOf(name);
    let s = await peekState(stem);
    // no work files (say after «بداية نظيفة») but the summary is already in «الكتب النهائية»: it's done
    if (!s && !cleaning && !redo.has(stem) && await exists(fin, stem + core.SHORT_SUFFIX + ".pdf")) {
      const audio = NO_AUDIO || await exists(fin, stem + core.SHORT_SUFFIX + ".vrbook");
      s = { v: 2, stem, book: name, created: Date.now(), got: {}, note: "", status: audio ? "done" : "built" };
      await locked(() => saveState(s));
    }
    out.push({ name, stem, num: numOf(name), s });
  }
  return out.sort((a, b) => a.num - b.num || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

const live = {};             // stem -> {text, frac}: what a lane is doing right now

// ----------------------------------------------------------------- modes --
// Each book goes one of three ways (core.MODES). He picks it per book; until he does, the
// factory goes by its suggestion (page count and how much of the book is math).
async function modeOf(stem) { const m = (await kv("modes").catch(() => null)) || {}; return core.MODES.includes(m[stem]) ? m[stem] : null; }
async function rememberSuggestion(stem, stats) {
  const all = (await kv("suggest").catch(() => null)) || {};
  all[stem] = { ...stats, mode: core.suggestMode(stats) };
  await kv("suggest", all);
}
/** The mode picker on a book's card: open while the book hasn't gone to Gemini yet, and after
 *  it is done (a new mode then takes effect with «أعد التلخيص»). */
function modeRow(b, modes, sugg) {
  const s = b.s, sg = sugg[b.stem];
  // a book planned before the modes existed was a summary
  const finished = s && ["built", "done"].includes(s.status);
  const now = finished && modes[b.stem] ? modes[b.stem] : s && s.status !== "failed" ? s.mode || "summary" : modes[b.stem] || (sg && sg.mode) || null;
  const busy = s && ["gemini", "replies"].includes(s.status);
  const sel = el("select", { disabled: !!busy });
  const hint = sg ? `اقتراح المصنع: ${core.MODE_NAMES[sg.mode]} (${sg.pages} صفحة، ${sg.math}% رياضيات)` : "المصنع يقترح لما يقرأ الكتاب";
  if (!now) sel.append(el("option", { value: "", textContent: "يختار لحاله لما يوصل دوره" }));
  for (const m of core.MODES) sel.append(el("option", { value: m, textContent: core.MODE_NAMES[m] + (sg && sg.mode === m ? " ✓ المقترح" : ""), selected: m === now }));
  sel.onchange = () => setMode(b, sel.value);
  const done = finished && modes[b.stem] && modes[b.stem] !== (s.mode || "summary");
  return el("div", { className: "row muted", style: "margin-top:6px;gap:8px;align-items:center" }, el("span", { textContent: "الوضع:" }), sel,
    el("span", { textContent: busy ? "(يشتغل الحين، ما يتغير)" : done ? "يطبق لما تضغط «أعد التلخيص»" : hint }));
}
async function setMode(b, mode) {
  const all = (await kv("modes").catch(() => null)) || {};
  if (mode) all[b.stem] = mode; else delete all[b.stem];
  await kv("modes", all);
  const s = await loadState(b.stem);
  if (s && ["planned", "failed"].includes(s.status) && s.mode !== mode) {
    // not in Gemini yet: plan it again with the new mode
    await locked(async () => { try { await (await sub(root, WORK)).removeEntry(b.stem, { recursive: true }); } catch (e) { /* none */ } });
    say(`«${b.stem}»: ${core.MODE_NAMES[mode]}. يخطط له من جديد بدوره.`);
  } else if (s && ["built", "done"].includes(s.status)) say(`«${b.stem}»: ${core.MODE_NAMES[mode]}. اضغط «أعد التلخيص» عشان يطبق.`);
  else say(`«${b.stem}»: ${core.MODE_NAMES[mode]}.`);
  poke(); paintSoon();
}
/** Read the books still waiting and keep the factory's suggestion for each, so he sees it
 *  before the book's turn. One book at a time, in the background. */
let suggesting = false;
async function suggestAhead() {
  if (suggesting || !root) return;
  suggesting = true;
  try {
    for (const b of await queue()) {
      if (b.s) continue;
      const have = (await kv("suggest").catch(() => null)) || {};
      if (have[b.stem]) continue;
      while (audioBusy && factoryOn) await sleep(60000);              // reading a whole book competes with the audio: wait for a gap between books
      const pdf = await openPdf(await bookData(b.name));
      const book = await readBook(pdf, null, { textOnly: true });
      await pdf.destroy();
      await rememberSuggestion(b.stem, core.bookStats(book, core.tocHeadings(book)));
      paintSoon();
    }
  } catch (e) { console.error(e); } finally { suggesting = false; }
}
// A running step reports often (audio: every sentence). Repainting the whole queue each time read
// every book's files and rebuilt every card, all the time: that load slowed the page and the
// audio with it. Now only the running card's line and bar change, at most twice a second.
const liveEls = {};
let liveTimer = null;
function setLive(stem, text, frac = null) {
  const had = !!live[stem];
  if (text == null) delete live[stem]; else live[stem] = { text, frac };
  if (had !== (text != null) || !liveEls[stem]) return paintSoon();
  if (!liveTimer) liveTimer = setTimeout(paintLive, 500);
}
function paintLive() {
  liveTimer = null;
  for (const [stem, L] of Object.entries(live)) {
    const e = liveEls[stem];
    if (!e || !e.line.isConnected) continue;
    if (e.line.textContent !== L.text) e.line.textContent = L.text;
    if (e.bar && L.frac != null) e.bar.style.width = Math.round(100 * L.frac) + "%";
  }
}

function countdown(until) {
  const s = Math.max(0, Math.round((until - Date.now()) / 1000));
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
  return h ? `${h} ساعة و${m} دقيقة` : m ? `${m} دقيقة و${x} ثانية` : `${x} ثانية`;
}

function statusOf(b) {
  const s = b.s, L = live[b.stem];
  if (L) return { text: L.text, frac: L.frac };
  if (!s) return { text: "ينتظر دوره", cls: "muted" };
  const n = s.plan ? s.plan.length : 0, got = Object.keys(s.got || {}).length;
  switch (s.status) {
    case "planned": return { text: "جاهز يدخل جيميناي", cls: "muted" };
    case "gemini": {
      const g = s.gem || {};
      const k = Math.max(1, Math.min(n, g.k || got + 1));
      if (g.state === "limit") return { text: "خلص حد جيميناي. يكمّل لحاله بعد ", until: g.until, frac: got / n };
      if (g.state === "retry") return { text: "جيميناي علّق، يعيد المحاولة بعد ", until: g.until, frac: got / n };
      if (g.state === "needfiles") return { text: "جيميناي يرفع ملف الكتاب من جديد بنفسه…", cls: "" };
      if (gemPaused && ["run", "attach", "limit", "retry"].includes(g.state)) return { text: "جيميناي موقف مؤقتاً منك. اضغط «رجّع جيميناي يشتغل» فوق.", cls: "bad", frac: got / n };
      if (g.state === "paused") return { text: "موقف في جيميناي. اضغط «كمّل» في لوحة الأداة هناك.", cls: "bad" };
      if (g.state === "run") return { text: `يلخّص في جيميناي: خلص ${got} من ${n} جزء`, frac: got / n };
      if (g.state === "attach") return { text: "يرفق ملفات الكتاب في محادثة جديدة…", frac: 0 };
      if (g.state === "queued" && geminiAlive()) return { text: "دوره في جيميناي: يبدأ أول ما يفضى تبويب من الكتاب اللي قبله", cls: "muted", frac: 0 };
      return { text: geminiAlive() ? "يفتح محادثة جديدة في جيميناي…" : "ينتظر تبويب جيميناي (اضغط «افتح جيميناي» فوق).", frac: 0 };
    }
    case "replies": return { text: "يبني الـPDF…", frac: 1 };
    case "built": return { text: NO_AUDIO ? "الملخص جاهز" : "الملخص جاهز، ينتظر تحويل الصوت", cls: "muted" };
    case "done": return { text: "جاهز ✓" + (s.note ? ` (${s.note})` : ""), cls: "ok" };
    case "failed": return { text: "ما زبط: " + (s.note || "خطأ") + ". تخطيته.", cls: "bad" };
  }
  return { text: s.status };
}

let chainT = 0, chainLate = 0;
function chainSoon(ms) { if (!chainLate) chainLate = setTimeout(() => { chainLate = 0; chainNow().catch(() => {}); }, ms); }
/** «سير الكتب»: every number on his list and where it stands, from the file to Drive. */
async function chainNow() {
  if (!root || TEST && !Q.get("chain")) return;
  const fin = {}; for await (const [name, h] of (await sub(root, FINAL)).entries()) if (h.kind === "file" && finished(name)) fin[name] = 1;
  let list = null; try { list = JSON.parse(await readText(await sub(root, SIDE, false), LIST)); } catch (e) { /* the finder has not written it yet */ }
  const books = await queue(), left = await driveLeft();
  const open = !!(await navigator.locks.query()).held.find((l) => l.name === "bf-page");
  paintChain($("chain"), { books: books.map((b) => ({ ...b, st: statusOf(b) })), list, fin, left: new Set(left.map((x) => x.name)), now: driveNow, err: driveErr, linked: !!web.linked(), finder: open, on: factoryOn, numOf, titleOf, suffix: core.SHORT_SUFFIX });
  chainT = Date.now();
  return { books, list, open };
}
// 3.18: one page is enough to start the chain. While the factory runs, the helper opens Gemini or the
// finder's page in the background when the work needs it and it isn't open.
const tried = { gemini: 0, finder: 0 }; let noGem = 0, noFinder = 0;
async function keepOpen() {
  if (!root || TEST || !factoryOn || !lanes || !web.linked()) return;
  const c = await chainNow(); if (!c) return;
  const wants = c.books.some((b) => !b.s || ["planned", "gemini"].includes(b.s.status));
  noGem = bridge && !gemPaused && wants && !geminiAlive() && !gemTabs ? noGem || Date.now() : 0;
  noFinder = c.list && c.list.auto && !c.open && c.list.rows.some((r) => r.next) ? noFinder || Date.now() : 0;
  for (const [k, since, gap] of [["gemini", noGem, 10], ["finder", noFinder, 30]]) if (since && Date.now() - since > 90000 && Date.now() - tried[k] > gap * 60000) { tried[k] = Date.now(); web.openTab(k); }
}
setInterval(() => { keepOpen().catch((e) => console.warn("keepOpen:", e)); }, 60000);
let painting = null, paintAgain = false;
function paintSoon() { if (painting) { paintAgain = true; return; } painting = setTimeout(async () => { await paintQueue().catch(() => {}); if (Date.now() - chainT > 4000) await chainNow().catch((e) => console.warn("chain:", e)); else chainSoon(4500); painting = null; if (paintAgain) { paintAgain = false; paintSoon(); } }, 150); }
async function paintQueue() {
  if (!root) return;
  const list = $("queue");
  const books = await queue();
  const modes = (await kv("modes").catch(() => null)) || {}, sugg = (await kv("suggest").catch(() => null)) || {};
  list.replaceChildren();
  if (!books.length) { list.className = "muted"; list.textContent = `ما فيه كتب. اجمعها من صفحة باحث الكتب، أو حط ملفات PDF في مجلد «${IN}» (يبدأ اسم كل كتاب برقمه)، أو أضفها من فوق.`; return; }
  list.className = "";
  // «أخفِ الكتب اللي خلصت»: a long queue is mostly finished books
  const hide = $("hideDone").checked, done = books.filter((b) => b.s && b.s.status === "done").length;
  $("hideDoneLabel").textContent = `أخفِ الكتب اللي خلصت (${done})`;
  for (const b of books) {
    if (hide && b.s && b.s.status === "done") continue;
    const st = statusOf(b);
    const card = el("div", { className: "book" });
    const line = el("div", { className: st.cls || "" }, st.text);
    delete liveEls[b.stem];
    if (st.until) { const c = el("span", { className: "count", textContent: countdown(st.until) }); c.dataset.until = st.until; line.append(c); }
    card.append(el("b", { textContent: b.stem }), line);
    if (b.s && b.s.plan && b.s.status !== "done") card.append(el("div", { className: "muted", textContent: b.s.mode === "audio"
      ? `${b.s.pages} صفحة، صوت مباشر بدون جيميناي، حوالي ${core.fmt(b.s.total)} كلمة`
      : `${b.s.pages} صفحة، ${b.s.plan.length} ردود من جيميناي، ${b.s.mode === "full" ? "النسخة المبسطة" : "الملخص"} حوالي ${core.fmt(b.s.total)} كلمة` }));
    card.append(modeRow(b, modes, sugg));
    if (st.frac != null) { const bar = el("div", { className: "bar" }, el("i")); bar.firstChild.style.width = Math.round(100 * st.frac) + "%"; card.append(bar); if (live[b.stem]) liveEls[b.stem] = { line, bar: bar.firstChild }; }
    else if (live[b.stem]) liveEls[b.stem] = { line, bar: null };
    const row = el("div", { className: "row" });
    const btn = (t, fn) => { const x = el("button", { textContent: t }); x.onclick = fn; row.append(x); };
    if (b.s && ["built", "done"].includes(b.s.status)) btn("افتح الملخص", () => openSummary(b.stem));
    if (b.s && b.s.status === "failed") btn("أعد المحاولة", () => retry(b.stem));
    if (b.s && ["built", "done"].includes(b.s.status)) btn("أعد بناء الـPDF", () => rebuildPdf(b.stem));
    if (b.s && ["built", "done"].includes(b.s.status)) btn("أعد التلخيص", () => redoBook(b.stem));
    if (b.s && b.s.status === "gemini") btn("الصق الردود يدوياً", () => showPaste(b.stem));
    if (row.childElementCount) card.append(row);
    list.append(card);
  }
  if (books.some((b) => !b.s && !sugg[b.stem])) suggestAhead();
}
setInterval(() => { for (const c of document.querySelectorAll(".count[data-until]")) c.textContent = countdown(+c.dataset.until); }, 1000);
$("hideDone").checked = localStorage.getItem("bsum_hide_done") === "1";
$("hideDone").onchange = () => { localStorage.setItem("bsum_hide_done", $("hideDone").checked ? "1" : "0"); paintSoon(); };

// ↑ and ↓ at the page's corner, like Gemini's arrow to the end of a chat: each shows only where it helps
let jumpFrame = 0;
function paintJump() {
  jumpFrame = 0;
  const below = document.documentElement.scrollHeight - innerHeight - scrollY;
  $("toTop").classList.toggle("hide", scrollY < 300);
  $("toBottom").classList.toggle("hide", below < 300);
}
addEventListener("scroll", () => { if (!jumpFrame) jumpFrame = requestAnimationFrame(paintJump); }, { passive: true });
addEventListener("resize", () => { if (!jumpFrame) jumpFrame = requestAnimationFrame(paintJump); });
new ResizeObserver(() => { if (!jumpFrame) jumpFrame = requestAnimationFrame(paintJump); }).observe(document.body);
$("toTop").onclick = () => scrollTo({ top: 0, behavior: "smooth" });
$("toBottom").onclick = () => scrollTo({ top: document.documentElement.scrollHeight, behavior: "smooth" });

async function openSummary(stem) {
  const f = await read(await sub(root, FINAL), stem + core.SHORT_SUFFIX + ".pdf");
  window.open(URL.createObjectURL(new Blob([await f.arrayBuffer()], { type: "application/pdf" })), "_blank");
}
async function retry(stem) {
  await update(stem, (s) => { s.status = s.failedAt === "audio" ? "built" : s.failedAt === "build" ? "replies" : "planned"; s.note = ""; s.gem = null; });
  await dropAudio();
  poke(); paintSoon();
}

/** Summarize a finished book again from the start, with the factory's current
 *  rules. Its work files go; the old summary and audio stay in «الكتب النهائية»
 *  until the new ones take their place. */
async function redoBook(stem) {
  if (!confirm(`أعيد تلخيص «${stem}» من البداية؟\nالملخص والصوت القديمين يبقون لين يخلص الجديد ويتبدلون فيه.`)) return;
  const redo = new Set((await kv("redo").catch(() => null)) || []);
  redo.add(stem);
  await kv("redo", [...redo]);
  const a = await kv("audio").catch(() => null);
  if (a && a.stem === stem) await dropAudio();
  await locked(async () => { try { await (await sub(root, WORK)).removeEntry(stem, { recursive: true }); } catch (e) { /* no work files */ } });
  const shelved = ((await kv("shelved").catch(() => null)) || []).filter((x) => x !== stem + core.SHORT_SUFFIX + ".vrbook");
  await kv("shelved", shelved);   // the new audio goes on the reader's shelf in place of the old one
  say(`«${stem}» رجع للطابور، والمصنع يلخصه من جديد بدوره.`);
  poke(); paintSoon();
}

/** Build a finished book's summary again from Gemini's replies already saved in «الأجزاء»,
 *  with the factory's current PDF rules (2.9: no equation code in the PDF), then make its
 *  audio again. Nothing goes to Gemini. The old summary is replaced when the new one is
 *  built; the old audio stays until the new audio is done. */
async function rebuildPdf(stem) {
  const s = await loadState(stem);
  let text = null;
  try { text = await readText(await workDir(stem, false), REPLIES); } catch (e) { text = null; }
  if (!s || !s.plan || !text || !text.trim()) {
    say(`ما لقيت ردود جيميناي المحفوظة لـ«${stem}» في «${WORK}» (تنمسح مع «بداية نظيفة»)، فما أقدر أبنيه بدون جيميناي. «أعد التلخيص» يرسله لجيميناي من أول.`, true);
    return;
  }
  if (!confirm(`أعيد بناء ملخص «${stem}» من ردود جيميناي المحفوظة، بدون ما أرسل شيء لجيميناي؟
بعدها أحوّل صوته من جديد. الملخص الجديد ياخذ مكان القديم لما يخلص بناؤه، والصوت القديم يبقى لين يخلص الجديد.`)) return;
  const a = await kv("audio").catch(() => null);
  if (a && a.stem === stem) await dropAudio();
  const shelved = ((await kv("shelved").catch(() => null)) || []).filter((x) => x !== stem + core.SHORT_SUFFIX + ".vrbook");
  await kv("shelved", shelved);   // the new audio goes on the reader's shelf in place of the old one
  await update(stem, (x) => { x.status = "replies"; x.note = ""; x.failedAt = null; });
  say(`«${stem}»: أبني الملخص من جديد من ردوده المحفوظة، وبعده الصوت.`);
  poke(); paintSoon();
}

// add books: copied into «الكتب», never over a file that is already there
const drop = $("drop"), input = $("bookInput");
drop.onclick = () => { input.value = ""; input.click(); };
input.onchange = () => addBooks([...input.files]);
drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
drop.ondragleave = () => drop.classList.remove("over");
drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); addBooks([...e.dataTransfer.files]); };
async function addBooks(files) {
  const dir = await sub(root, IN);
  let added = 0, skipped = 0;
  for (const f of files) {
    if (!isBook(f.name) || await exists(dir, f.name)) { skipped++; continue; }
    await write(dir, f.name, f);
    added++;
  }
  say(`أضفت ${added} كتاب لمجلد «${IN}».` + (skipped ? ` تخطيت ${skipped} (موجود من قبل أو مو PDF).` : ""));
  poke(); paintSoon();
}

// ---------------------------------------------------------------- plan --
// 3.17: a very large book is read by pieces as its pages are needed: some are 500 MB, too much for memory at once
async function openPdf(data) {
  if (!(data instanceof Blob)) return pdfjs.getDocument({ ...PDF_OPTS, data }).promise;
  const T = new pdfjs.PDFDataRangeTransport(data.size, new Uint8Array(await data.slice(0, 1 << 20).arrayBuffer()));
  let bad = () => {}; const broken = new Promise((_, no) => { bad = no; }); broken.catch(() => {});
  T.requestDataRange = async (a, z) => { for (let i = 0; ; i++) { try { return T.onDataRange(a, new Uint8Array(await data.slice(a, z).arrayBuffer())); } catch (e) { if (i > 4) return bad(new Error(`ملف الكتاب ما انقرأ من «${IN}»`)); await sleep(3000); } } };
  return Promise.race([pdfjs.getDocument({ ...PDF_OPTS, range: T, rangeChunkSize: 1 << 20, disableAutoFetch: true, disableStream: true }).promise, broken]);
}
async function bookData(name) { const f = await read(await sub(root, IN), name); return f.size > 160e6 ? f : new Uint8Array(await f.arrayBuffer()); }

async function plan(b) {
  const stem = b.stem;
  setLive(stem, "أقرأ الكتاب وأجهّز الخطة…", 0);
  const pdf = await openPdf(await bookData(b.name));
  const book = await readBook(pdf, (i, n) => setLive(stem, `أقرأ الكتاب: صفحة ${i} من ${n}`, i / n));
  await pdf.destroy();
  const toc = core.tocHeadings(book);
  const stats = core.bookStats(book, toc);
  const mode = (await modeOf(stem)) || core.suggestMode(stats);
  await rememberSuggestion(stem, stats);
  const w = core.pageRatios(book, toc, core.cfgFor(mode));
  const words = w.counts.reduce((a, c) => a + c, 0);
  const s = { v: 2, stem, book: b.name, pages: book.n, created: Date.now(), got: {}, note: "", mode, stats };
  if (words < 300) Object.assign(s, { status: "failed", failedAt: "plan", note: "الكتاب صور بدون نص (مسحوب سكانر)، والأداة تحتاج نص" });
  else if (mode === "audio") {
    // «صوت مباشر»: no Gemini; the book's own text goes to the PDF and the audio as it is
    const { plan: pl, total } = core.makePlan(book, toc, w, 6000);
    const dir = await workDir(stem);
    await write(dir, REPLIES, core.directParts(book, toc, w.skip, pl));
    Object.assign(s, { status: "replies", total, plan: pl, files: [], skipped: core.skippedRanges(w.skip).map(([a, c, why]) => [a + 1, c + 1, why]), job: null });
  } else {
    const { plan: pl, total } = core.makePlan(book, toc, w, core.cfgFor(mode).words_per_reply);
    const files = core.textFiles(book, toc, w.skip, stem);
    const dir = await workDir(stem);
    for (const f of files) await write(dir, f.name, f.text);
    Object.assign(s, {
      status: "planned", total, plan: pl, msgs: core.messages(stem, pl, total, files.length, core.cfgFor(mode), mode), files: files.map((f) => f.name),
      skipped: core.skippedRanges(w.skip).map(([a, c, why]) => [a + 1, c + 1, why]), job: null,
    });
  }
  await locked(() => saveState(s));
  const redo = ((await kv("redo").catch(() => null)) || []).filter((x) => x !== stem);
  await kv("redo", redo);
  setLive(stem, null);
}

// --------------------------------------------------------------- bridge --
// The Tampermonkey script marks the page and talks through DOM events.
let gemOld = 0;   // Gemini tabs on a version before 3.6.0
let bridge = null, beatAt = 0, gemTabs = null;   // gemTabs: Gemini tabs working now (the script says, from 3.1)
const geminiAlive = () => Date.now() - beatAt < BEAT_FRESH;
const older = (a, b) => { const x = String(a).split(".").map(Number), y = String(b).split(".").map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0); } return false; };
function paintBridge() {
  const v = document.documentElement.dataset.bsumBridge;
  if (v) bridge = v;
  const st = $("bridgeState");
  $("openGemini").classList.toggle("hide", FAKE || !factoryOn || !bridge);   // always there while the factory runs: a closed tab can still look alive for a few minutes
  $("openGemini").textContent = gemTabs === 1 ? "افتح تبويب جيميناي الثاني" : "افتح جيميناي";
  if (FAKE) { st.className = "ok"; st.textContent = "وضع التجربة: ردود جيميناي مصطنعة."; $("bridgeInstall").classList.add("hide"); return; }
  if (!bridge) {
    st.className = "muted";
    st.textContent = "أداة جيميناي مو شغالة هنا. تأكد إن Tampermonkey شغال وفيه الأداة، بعدين حدّث الصفحة.";
  } else if (older(bridge, US_VERSION)) {
    st.className = "bad";
    st.textContent = `الأداة عندك نسخة ${bridge}، والمصنع يحتاج نسخة ${US_VERSION}. افتح كود الأداة من الرابط تحت، انسخه كله، والصقه مكان الكود القديم في Tampermonkey واحفظ، بعدين حدّث الصفحة. هذي آخر مرة تلصقه: من نسخة 3.0 الأداة تجيب تحديثاتها لحالها.`;
  } else {
    st.className = "ok";
    st.textContent = `الأداة متصلة ✓ (نسخة ${bridge}).` + (gemTabs != null
      ? (gemTabs ? ` تبويبات جيميناي الشغالة: ${gemTabs} من 2 ✓` + (gemTabs < 2 ? " (افتح الثاني عشان يخلص أسرع)" : "") : " تبويب جيميناي مو مفتوح.")
      : geminiAlive() ? " تبويب جيميناي مفتوح ✓" : " تبويب جيميناي مو مفتوح.");
    if (gemOld) { st.className = "bad"; st.textContent += ` ${gemOld === 1 ? "تبويب جيميناي واحد" : "تبويبين جيميناي"} على نسخة قديمة من الأداة: حدّثه (F5) عشان ياخذ الكتاب اللي بعده.`; }
  }
  $("bridgeInstall").classList.toggle("hide", !!bridge && !older(bridge, US_VERSION));
}
const fire = (name, detail) => document.dispatchEvent(new CustomEvent(name, { detail: typeof detail === "string" ? detail : JSON.stringify(detail) }));
document.addEventListener("bsum:ready", (e) => { bridge = e.detail || "2"; paintBridge(); fire("bsum:pull", ""); poke(); upgradeRunning().catch(console.error); });
/** A book already in Gemini from before «a new chat every few parts» gets the new messages. */
async function upgradeRunning() {
  if (!root || !bridge || older(bridge, "3.0.5")) return;
  for (const b of await queue()) {
    const s = b.s;
    if (!s || s.status !== "gemini" || !s.job || !s.plan || !s.msgs || (s.msgs[0] && s.msgs[0].fresh)) continue;
    const msgs = core.messages(s.stem, s.plan, s.total, (s.files || []).length, core.cfgFor(s.mode), s.mode);
    await update(s.stem, (x) => { x.msgs = msgs; });
    fire("bsum:parts", { id: s.job, parts: msgs });
  }
}
document.addEventListener("bsum:beat", (e) => {
  const was = geminiAlive();
  beatAt = Date.now() - (+e.detail || 0);
  if (was !== geminiAlive()) { paintBridge(); paintSoon(); poke(); }
});
// «وقّف جيميناي مؤقتاً»: the Gemini tabs send nothing new till he presses it again (tool 3.4.4+)
let gemPaused = false;
document.addEventListener("bsum:paused", (e) => { gemPaused = e.detail === "1"; paintPause(); paintSoon(); });
function paintPause() {
  const b = $("pauseGemini");
  b.classList.toggle("hide", FAKE || !bridge || older(bridge, "3.4.4"));
  b.textContent = gemPaused ? "▶ رجّع جيميناي يشتغل" : "⏸ وقّف جيميناي مؤقتاً";
  b.classList.toggle("primary", gemPaused);
}
$("pauseGemini").onclick = () => {
  const was = gemPaused;
  fire("bsum:pause", was ? "0" : "1");
  say(was ? "رجّعت جيميناي. التبويبات تكمّل من نفس الجزء." : "وقّفت جيميناي مؤقتاً. التبويبات تخلص الرد اللي تكتبه الحين وما ترسل شيء بعده. الصوت يكمّل عادي.");
};
document.addEventListener("bsum:lanes", (e) => { const n = +e.detail; if (n !== gemTabs) { gemTabs = n; paintBridge(); } });
// 3.5: every 5 minutes, which version of the Gemini tool is on the site; the tool's own part on this
// page passes it to the Gemini tabs, which update themselves at a safe moment (tool 3.7.0)
async function lookCoreVersion() {
  if (FAKE || !bridge) return;
  try {
    const r = await fetch("gemini-core.js?t=" + Date.now(), { cache: "no-store" });
    const m = /const VERSION = "([\d.]+)"/.exec((await r.text()).slice(0, 4000));
    if (m) fire("bsum:corever", m[1]);
  } catch (e) { /* offline now: next time */ }
}
setInterval(lookCoreVersion, 5 * 60000);
setTimeout(lookCoreVersion, 20000);
document.addEventListener("bsum:oldtabs", (e) => { const n = +e.detail || 0; if (n !== gemOld) { gemOld = n; paintBridge(); } });
// Gemini's freezes, counted by the Gemini tool (3.5.0+): the last hour and the last day
document.addEventListener("bsum:freezes", (e) => {
  let f = null; try { f = JSON.parse(e.detail); } catch (err) { return; }
  const box = $("gemFreeze");
  if (!f || !f.day || !f.day.n) { box.classList.add("hide"); return; }
  box.classList.remove("hide");
  const part = (w) => (w && w.k ? ` (الجزء ${w.k}${w.stem ? " من «" + w.stem + "»" : ""})` : "");
  box.textContent = `تعليق صفحات جيميناي: آخر ساعة ${f.hour.n} مرة، أطولها ${Math.round(f.hour.max)} ثانية${part(f.hour.worst)}. آخر 24 ساعة ${f.day.n} مرة، مجموعها ${f.day.total} ثانية، أطولها ${Math.round(f.day.max)} ثانية${part(f.day.worst)}.`;
});
document.addEventListener("bsum:progress", (e) => { try { onProgress(JSON.parse(e.detail)); } catch (err) { console.error(err); } });
setInterval(paintBridge, 15000);

/** Open a Gemini tab. Needs a click, so it only runs from a button. Up to two
 *  tabs work on a book together; each takes the next parts nobody has. */
function openGemini() {
  window.open(GEMINI, "_blank");
}
$("openGemini").onclick = openGemini;

async function sendToGemini(stem) {
  const s = await loadState(stem);
  const dir = await workDir(stem);
  const files = [];
  for (const name of s.files) files.push({ name, text: await readText(dir, name) });
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const msgs = core.messages(stem, s.plan, s.total, s.files.length, core.cfgFor(s.mode), s.mode);   // always the current wording
  await update(stem, (x) => { Object.assign(x, { job: id, status: "gemini", got: {}, gem: { state: "queued", t: Date.now() }, note: "", msgs }); });
  fire("bsum:send", { id, stem, parts: msgs, files, created: Date.now(), auto: true });
}

const savedSig = new Map();
async function onProgress(p) {
  if (!root || !p || !p.stem) return;
  const collected = String(p.id || "").startsWith("collect-");
  const got = p.got || {};
  const sig = p.id + "|" + Object.entries(got).map(([k, v]) => k + ":" + (v.text || "").length).join(",") + "|" + p.state + "|" + p.note + "|" + p.until;
  if (savedSig.get(p.stem) === sig) return;
  savedSig.set(p.stem, sig);
  const dir = await workDir(p.stem, false).catch(() => null);
  if (!dir) return;
  await update(p.stem, async (s) => {
    if (!collected && p.id !== s.job) return false;               // an older run of this book
    if (collected && ((p.t || 0) < s.created || !["gemini", "planned", "failed"].includes(s.status))) return false;
    if (!collected && s.status !== "gemini") return false;        // already past Gemini
    const old = splitByPart(await readText(dir, REPLIES) || "");
    for (const [k, v] of Object.entries(got)) if (v && v.text) old[k] = v.text.trim();
    await write(dir, REPLIES, Object.keys(old).map(Number).sort((a, b) => a - b).map((k) => old[k]).join("\n\n") + "\n");
    s.got = Object.fromEntries(Object.keys(old).map((k) => [k, { words: core.countWords(old[k]) }]));
    s.gem = { state: p.state, k: p.k, n: p.n, until: p.until || null, note: p.note || "", t: Date.now() };
    const all = Object.keys(s.got).length >= s.plan.length;
    if ((p.state === "done" || collected) && Object.keys(s.got).length) { s.status = "replies"; s.note = all ? "" : "فيه أجزاء ناقصة"; }
    else if (p.state === "failed" || p.state === "stopped") { s.status = "failed"; s.failedAt = "gemini"; s.note = p.state === "stopped" ? "انلغى في جيميناي" : (p.note || "جيميناي ما زبط"); }
  });
  poke(); paintSoon();
}

/** Each part's raw reply, from its [[PART ...]] line to the next one; a later copy wins. */
function splitByPart(text) {
  const out = {};
  const heads = [...(text || "").matchAll(core.HEAD)];
  heads.forEach((m, i) => { out[+m[1]] = text.slice(m.index, i + 1 < heads.length ? heads[i + 1].index : text.length).trim(); });
  return out;
}

// ---------------------------------------------------------------- paste --
let pasteStem = null;
function showPaste(stem) { pasteStem = stem; $("pasteFor").textContent = stem; $("pasteBox").value = ""; $("pastePanel").classList.remove("hide"); $("pasteBox").focus(); }
$("pasteCancel").onclick = () => $("pastePanel").classList.add("hide");
$("pasteSave").onclick = async () => {
  const raw = splitByPart($("pasteBox").value);
  const parts = Object.keys(raw);
  if (!parts.length) return say("ما لقيت ردود فيها سطر [[PART ...]] في اللي لصقته.", true);
  $("pastePanel").classList.add("hide");
  await onProgress({ id: "collect-paste-" + Date.now(), stem: pasteStem, got: Object.fromEntries(parts.map((k) => [k, { text: raw[k] }])), state: "collected", t: Date.now() + 1, note: "" });
  say(`حفظت ${parts.length} أجزاء لـ«${pasteStem}». المصنع يبني الملخص لما يجي دوره.`);
};

// ---------------------------------------------------------------- build --
let mathReady = null;
function loadMath() {
  if (mathReady) return mathReady;
  window.MathJax = { svg: { fontCache: "none" }, startup: { typeset: false }, options: { enableMenu: false } };
  mathReady = new Promise((res, rej) => {
    const sc = el("script", { src: HERE + "vendor/tex-svg-full.js", async: true });
    sc.onload = () => window.MathJax.startup.promise.then(res, rej);
    sc.onerror = () => rej(new Error("ما قدرت أحمّل أداة المعادلات"));
    document.head.append(sc);
  });
  return mathReady;
}
async function rasterSvg(svg, pw, ph) {
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    // onload, not decode(): decode() can wait until the tab is shown again
    await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error("svg")); img.src = url; });
    const c = el("canvas", { width: pw, height: ph });
    c.getContext("2d").drawImage(img, 0, 0, pw, ph);
    return await pngOf(c);
  } finally { URL.revokeObjectURL(url); }
}
const pngOf = (c) => new Promise((res) => c.toBlob(async (b) => res(new Uint8Array(await b.arrayBuffer())), "image/png"));
async function renderMath(tex, display, size) {
  const node = window.MathJax.tex2svg(tex, { display });
  const svg = node.querySelector("svg");
  // MathJax draws TeX it can't read as a red error box: that counts as not drawn (pdfbuild tidies and tries again)
  if (!svg || svg.querySelector('[data-mml-node="merror"], [data-mjx-error]')) return null;
  return svgToPng(svg.outerHTML, size, rasterSvg);
}
let fonts = null;
async function loadFonts() {
  if (fonts) return fonts;
  const get = async (n) => new Uint8Array(await (await fetch(HERE + "fonts/" + n)).arrayBuffer());
  const [regular, bold, italic, bolditalic, mono, sans, sansbold] = await Promise.all(["LiberationSerif-Regular.ttf", "LiberationSerif-Bold.ttf", "LiberationSerif-Italic.ttf",
    "LiberationSerif-BoldItalic.ttf", "LiberationMono-Regular.ttf", "DejaVuSans.ttf", "DejaVuSans-Bold.ttf"].map(get));
  return (fonts = { regular, bold, italic, bolditalic, mono, sans, sansbold });
}

async function build(stem) {
  const s = await loadState(stem);
  const dir = await workDir(stem);
  const text = await readText(dir, REPLIES);
  if (!text || !text.trim()) throw new Error("ما فيه ردود محفوظة");
  setLive(stem, "أبني الـPDF: أقرأ الكتاب…", 0);
  const pdf = await openPdf(await bookData(s.book || stem + ".pdf"));
  const book = await readBook(pdf, (i, n) => setLive(stem, "أبني الـPDF: أقرأ الكتاب…", i / n * 0.4));
  const toc = core.tocHeadings(book);
  const w = core.pageRatios(book, toc, core.cfgFor(s.mode));
  const found = core.resolvePages(core.splitReplies(text), book);
  const notes = core.checkParts(found, book, toc, w, stem + ".pdf");
  // one entry per planned part, missing ones say so in the PDF
  const byIndex = new Map(found.map((p) => [p.index, p]));
  const parts = s.plan.map((pl) => byIndex.get(pl.index) || { index: pl.index, start: pl.start, end: pl.end, clean: "" });
  for (const p of found) if (!s.plan.some((pl) => pl.index === p.index)) parts.push(p);
  parts.sort((a, b) => a.index - b.index);
  const pages = new Set();
  for (const p of parts) if (p.clean) for (let q = p.start; q <= p.end; q++) if (!w.skip[q]) pages.add(q);
  const figures = await findFigures(pdf, book, [...pages].sort((a, b) => a - b), {
    canvas: (a, b) => el("canvas", { width: a, height: b }), png: pngOf,
    onPage: (i, n) => setLive(stem, `أبني الـPDF: أدوّر على صور الكتاب (${i} من ${n} صفحة)`, 0.4 + 0.4 * i / n),
  });
  await pdf.destroy();
  setLive(stem, "أبني الـPDF: المعادلات والخطوط…", 0.82);
  await Promise.all([loadMath(), loadFonts()]);
  const heads = parts.flatMap((p) => [...(p.clean || "").matchAll(/^#\s+(.+)$/gm)].map((m) => m[1].trim()));
  const overview = core.overviewRows(core.chapterList(book, w.skip, heads), parts.filter((p) => p.clean));
  const all = book.texts.join(" ");
  const rtl = (all.match(/[\u0600-\u06FF]/g) || []).length > (all.match(/[A-Za-z]/g) || []).length;
  setLive(stem, "أبني الـPDF: أكتب الملف…", 0.9);
  const { bytes, report } = await buildPdf(
    { PDFLib: window.PDFLib, fontkit: window.fontkit, marked, fonts, renderMath },
    { title: stem + core.SHORT_SUFFIX, parts, figures, edges: core.edgeWords(book), overview, rtl, toc });
  const name = stem + core.SHORT_SUFFIX + ".pdf";
  await write(await sub(root, FINAL), name, bytes);
  await driveForce(name);
  syncDrive();
  const missing = parts.filter((p) => !p.clean).map((p) => p.index);
  const lines = [
    `الملخص: ${FINAL}/${name}`, `الصفحات: ${report.pages}`,
    `الصور: ${figures.length} لقيتها، ${report.placed.length} حطيتها` + (report.unknown.length ? `، وما عرفت ${report.unknown.length} علامة: ${report.unknown.join("، ")}` : ""),
    `المعادلات: ${report.mathOk} تمام` + (report.mathFailed.length ? `، ${report.mathFailed.length} ما انرسمت فانشالت من الملخص: ${report.mathFailed.map((t) => t.replace(/\s+/g, " ").slice(0, 80)).join(" | ")}` : ""),
    missing.length ? `أجزاء ناقصة: ${missing.join("، ")}` : "كل الأجزاء موجودة",
    ...notes, "",
    ...parts.filter((p) => p.clean).map((p) => `الجزء ${p.index}: ${core.fmt(p.words || 0)} كلمة من ${core.fmt(p.targetWords || 0)}` + (p.problems && p.problems.length ? ` (${p.problems.join("، ")})` : "")),
  ];
  await write(dir, REPORT, lines.join("\n") + "\n");
  await update(stem, (x) => {
    Object.assign(x, { status: NO_AUDIO ? "done" : "built", built: Date.now(), note: missing.length ? `أجزاء ناقصة: ${missing.join("، ")}` : "",
      report: { pages: report.pages, figures: figures.length, placed: report.placed.length, math: report.mathOk, mathFailed: report.mathFailed.length } });
  });
  if (s.job) fire("bsum:forget", s.job);
  setLive(stem, null);
}

// ---------------------------------------------------------------- audio --
const audioMode = () => (tts.superMode() ? "super" : tts.gameMode() ? "game" : "normal");
let audioBusy = false;
async function makeAudio(stem) {
  audioBusy = true;
  try { return await makeAudio0(stem); } finally { audioBusy = false; }
}
async function makeAudio0(stem) {
  const short = stem + core.SHORT_SUFFIX;
  let j = await kv("audio").catch(() => null);
  if (!j || j.stem !== stem) {
    setLive(stem, "أجهّز نص الصوت…", 0);
    const data = new Uint8Array(await (await read(await sub(root, FINAL), short + ".pdf")).arrayBuffer());
    const pdf = await openPdf(data);
    const { text, pages } = await tts.pdfText(pdf, titleOf(stem));
    await pdf.destroy();
    if (tts.isArabic(text)) {
      await update(stem, (s) => { s.status = "done"; s.note = "بدون صوت: الملخص عربي والصوت الطبيعي إنجليزي بس"; });
      return setLive(stem, null);
    }
    await dropAudio();   // pieces of an earlier book's audio, if any
    j = tts.newJob(stem, titleOf(stem) + core.SHORT_SUFFIX, text, pages);
    await kv("audio", j);
  }
  const mode = audioMode();
  if (selfUpd) return setLive(stem, null);                       // the page is about to update itself
  const blob = await tts.convert(j, {
    save: (x) => kv("audio", x),
    putPart: async (n, b) => { await kv(partKey(stem, n), b); return (await kv(partKey(stem, n))) || b; },   // the copy read back lives on disk, not in memory
    getPart: (n) => kv(partKey(stem, n)),
    onStatus: (t, f) => setLive(stem, t, f),
    shouldStop: () => !factoryOn || audioMode() !== mode || !!selfUpd,
  });
  if (!blob) return setLive(stem, null);                        // factory stopped; carries on later
  await write(await sub(root, FINAL), short + ".vrbook", blob);
  await driveForce(short + ".vrbook");
  await dropAudio();
  await update(stem, (s) => { s.status = "done"; s.audioMB = +(blob.size / 1048576).toFixed(1); });
  setLive(stem, null);
  libraryBackfill().then(syncDrive).catch((e) => console.error(e));
}

// ------------------------------------------------------------ delivery --
// Finished books go two places, names untouched:
//  1. a copy in Google Drive: <picked folder>/«ملخص الكتب»/«الكتب النهائية»/,
//     through the "Google Drive for desktop" folder on this computer;
//  2. the audio onto the voice reader's shelf on this computer (same site,
//     so the same IndexedDB "vr2" and localStorage "vr2.books" it uses).
const DRIVE_TOP = "ملخص الكتب", LIB_MAX = 30, finished = (n) => / Short\.(pdf|vrbook)$/i.test(n);
let drive = null;
async function driveStatus() {
  if (TEST) { drive = await sub(await navigator.storage.getDirectory(), "درايف-تجربة"); return "ok"; }
  if (!window.showDirectoryPicker) return "unsupported";
  const h = await kv("drive").catch(() => null);
  if (!h) return "none";
  drive = h;
  if ((await h.queryPermission({ mode: "readwrite" })) !== "granted") return "ask";
  // 3.10: a folder that is gone (moved, deleted, or the Drive disk came back after a restart) is reported, not written into
  try { for await (const k of h.keys()) break; } catch (e) { return "gone"; }
  return "ok";
}
// 3.10 (his report, Dec 22): picking «الكتب النهائية» itself made «ملخص الكتب/الكتب النهائية» inside it, and every
// new pick nested one level deeper with every book copied again. Now the books go straight into the folder
// picked when it is «الكتب النهائية» or already holds finished books; into its «الكتب النهائية» when it is
// «ملخص الكتب»; and only a plain folder (like My Drive) gets «ملخص الكتب/الكتب النهائية» made inside it.
async function driveDest() {
  if (drive.name === FINAL) return drive;
  if (drive.name === DRIVE_TOP) return sub(drive, FINAL);
  for await (const [n, h] of drive.entries()) if (h.kind === "file" && finished(n)) return drive;
  return sub(await sub(drive, DRIVE_TOP), FINAL);
}
const drivePath = () => (drive.name === FINAL ? `«${FINAL}»` : drive.name === DRIVE_TOP ? `«${DRIVE_TOP}/${FINAL}»` : `«${drive.name}/${DRIVE_TOP}/${FINAL}»`);
function driveNote(t, bad = false) { const n = $("driveNote"); n.textContent = t || ""; n.className = bad ? "bad" : "muted"; }
// 3.18 (his ask, Dec 29): the finished files go up by themselves through Drive's own web page, in a background
// tab that the installed helper opens and closes, so no Google program is needed. The Drive disk stays
// as a second way where the helper isn't installed. What has arrived is kept by name and size
// («driveSent»), so nothing goes twice, whichever way it went.
let driveErr = null, driveNow = null;          // why the last try failed; the file on its way {name, text}
const sentRec = async () => (await kv("driveSent").catch(() => null)) || {};
const folderId = (t) => { const m = /(?:folders\/)?([\w-]{20,80})(?:[/?#]|$)/.exec(String(t || "").trim()); return m ? m[1] : null; };
async function paintDrive() {
  const s = await driveStatus(), txt = $("driveState"), id = await kv("driveFolder").catch(() => null), on = web.linked() && !TEST;
  for (const b of ["allowDrive", "driveLink", "driveIdRow", "driveTry"]) $(b).classList.add("hide");
  if (on) {
    txt.className = id ? "ok" : "bad";
    txt.textContent = id ? `الدرايف ✓ كل كتاب يخلص يرتفع ملخصه وصوته لحالهم إلى «${FINAL}». المصنع يفتح تبويب الدرايف وقت الرفع ويسكره، وما عليك إلا حسابك يكون مسجل دخول.` : `الصق رابط مجلد «${FINAL}» من الدرايف مرة وحدة.`;
    if (!id) $("driveIdRow").classList.remove("hide");
  } else if (s === "ok") {
    txt.className = "ok";
    txt.textContent = `الدرايف ✓ الكتب تنسخ لـ${drivePath()} عن طريق برنامج Google Drive.`;
    if (!TEST) $("driveLink").classList.remove("hide");
  } else {
    txt.className = "bad";
    txt.textContent = "الرفع للدرايف يحتاج وصلة صغيرة تتركب مرة وحدة. اضغط الزر، وبعدين «Install» في صفحة Tampermonkey اللي تفتح، وارجع هنا.";
    $("driveLink").classList.remove("hide");
    if (s === "ask") $("allowDrive").classList.remove("hide");
  }
  if (driveErr) $("driveTry").classList.remove("hide");
  return s;
}
$("driveLink").onclick = () => { linkAsked = true; window.open("https://raw.githubusercontent.com/sult-1/voice-reader/main/drive/drive.user.js", "_blank"); };   // from this address Tampermonkey opens its install page; from our own site the page's service worker answers first and only the code shows
let linkAsked = false;
document.addEventListener("visibilitychange", () => {   // back from installing: the page has to load again to meet the helper
  if (document.hidden || !linkAsked || web.linked()) return;
  linkAsked = false; if (selfUpd) return; selfUpd = "link"; poke();
  driveNote("أحدّث الصفحة عشان أشوف الوصلة، والصوت يكمل من نفس الجملة."); calm(3000).then(() => location.reload());
});
$("driveIdSave").onclick = async () => { const id = folderId($("driveId").value); if (!id) return driveNote("هذا مو رابط مجلد في الدرايف.", true); await kv("driveFolder", id); driveNote(""); await paintDrive(); syncDrive(); };
$("driveTry").onclick = () => { driveErr = null; paintDrive(); syncDrive(); };
$("allowDrive").onclick = async () => { await drive.requestPermission({ mode: "readwrite" }); await paintDrive(); syncDrive(); };

let syncing = null;
function syncDrive() {
  if (!syncing) syncing = copyToDrive().catch((e) => { console.error(e); driveNote("ما قدرت أوصّل للدرايف: " + ((e && e.message) || e) + ". أحاول مرة ثانية بعد شوي.", true); }).finally(() => { syncing = null; driveNow = null; paintSoon(); });
  return syncing;
}
async function driveForce(name) { const f = new Set((await kv("driveForce").catch(() => null)) || []); f.add(name); await kv("driveForce", [...f]); }
/** What else the factory is doing, for the audio log (3.4): a slow minute of audio can then be read against it. */
async function doing(tag, p) { tts.stats.doing.add(tag); try { return await p; } finally { tts.stats.doing.delete(tag); } }
/** Finished files that have not arrived, PDF before its audio, in number order. */
async function driveLeft() {
  const fin = await sub(root, FINAL), sent = await sentRec(), force = new Set((await kv("driveForce").catch(() => null)) || []), out = [];
  for await (const [name, h] of fin.entries()) if (h.kind === "file" && finished(name)) { const f = await h.getFile(); if (f.size && (!sent[name] || sent[name].size !== f.size || force.has(name))) out.push({ name, size: f.size, force: force.has(name) }); }
  return out.sort((a, b) => numOf(a.name) - numOf(b.name) || a.name.localeCompare(b.name, undefined, { numeric: true }));
}
/** One page at a time: a second factory page leaves the delivery to the first. */
async function copyToDrive() {
  if (TEST) return doing("drive", copyToDriveNow());
  return navigator.locks.request("bsum-drive", { ifAvailable: true }, async (l) => { if (l) await copyToDriveNow(); });
}
async function arrived(name, size, how) {
  const all = await sentRec(); all[name] = { size, how, at: Date.now() }; await kv("driveSent", all);
  const force = new Set((await kv("driveForce").catch(() => null)) || []); if (force.delete(name)) await kv("driveForce", [...force]);
}
const WAITS = [2, 5, 10, 20, 30];               // minutes until the next try after a failure
async function copyToDriveNow() {
  if (!root) return;
  const id = await kv("driveFolder").catch(() => null), viaWeb = web.linked() && id && !TEST, disk = viaWeb ? "" : await driveStatus();
  if (!viaWeb && disk !== "ok") return paintDrive();
  if (driveErr && Date.now() < driveErr.next) return;
  let dest = null, count = 0;
  if (!viaWeb) {                                // the disk shows what is there already
    dest = await driveDest();
    for (const x of await driveLeft()) { let have = -1; try { have = (await read(dest, x.name)).size; } catch (e) { /* not there yet */ } if (have === x.size && !x.force) await arrived(x.name, x.size, "disk"); }
  }
  try {
    for (;;) {
      if (selfUpd) break;                       // the page is about to update itself; the rest goes after
      const x = (await driveLeft())[0]; if (!x) break;
      const f = await read(await sub(root, FINAL), x.name), on = (t) => { driveNow = { name: x.name, text: t }; driveNote(`${x.name}: ${t}`); chainSoon(2000); };
      on("أجهّزه للرفع");
      tts.stats.doing.add("drive");
      try {
        if (viaWeb) await web.send(id, x.name, f, { replace: x.force, on }); else await write(dest, x.name, f);
      } catch (e) { driveErr = { name: x.name, why: (e && e.message) || String(e), n: (driveErr ? driveErr.n : 0) + 1 }; driveErr.next = Date.now() + WAITS[Math.min(WAITS.length - 1, driveErr.n - 1)] * 60000; throw e; } finally { tts.stats.doing.delete("drive"); }
      await arrived(x.name, f.size, viaWeb ? "web" : "disk"); driveErr = null; count++;
    }
  } finally { if (viaWeb) web.close(); paintDrive(); }
  const all = Object.keys(await sentRec()).length;
  driveNote(`في الدرايف ${all} ملف${count ? ` (وصل الحين ${count})` : ""}. آخر مرة شيّكت: ${new Date().toLocaleTimeString("ar", { hour: "numeric", minute: "2-digit" })}`);
}
setInterval(() => { if (root) syncDrive(); }, 2 * 60000);
web.find(() => { paintDrive(); if (root) syncDrive(); });

function readerDb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open("vr2", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("b");
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
const shelf = () => { try { return JSON.parse(localStorage.getItem("vr2.books") || "[]"); } catch (e) { return []; } };
/** Puts one .vrbook on the voice reader's shelf, titled by its file name. */
async function addToReader(name, file) {
  const h = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (!(h[0] === 86 && h[1] === 82 && h[2] === 66 && h[3] === 49)) return "bad";
  const n = new DataView(h.buffer).getUint32(4, true);
  const j = JSON.parse(await file.slice(8, 8 + n).text());
  const fp = j.text.length + ":" + j.pairs.length + ":" + j.title;
  if (shelf().some((b) => b.fp === fp)) return "have";
  const title = name.replace(/\.vrbook$/i, "");
  const old = shelf().find((b) => b.title === title);   // a book summarized again: its new audio takes the old one's place
  if (!old && shelf().length >= LIB_MAX) return "full";
  const id = "b" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const db = await readerDb();
  try {
    await new Promise((res, rej) => {
      const t = db.transaction("b", "readwrite");
      t.objectStore("b").put({ text: j.text, pages: j.pages, pairs: j.pairs, audio: new Blob([file.slice(8 + n)], { type: "audio/mpeg" }) }, id);
      t.oncomplete = res; t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    });
  } finally { db.close(); }
  let books = shelf();                         // read again right before writing: the reader may have saved meanwhile
  if (old) {
    books = books.filter((b) => b.id !== old.id);
    const db2 = await readerDb();
    try { await new Promise((res) => { const t = db2.transaction("b", "readwrite"); t.objectStore("b").delete(old.id); t.oncomplete = res; t.onerror = res; t.onabort = res; }); } finally { db2.close(); }
  }
  books.push({ id, title, fp, len: j.text.length, pos: 0, rate: 1, dur: (file.size - 8 - n) * 8 / ((j.kbps || 32) * 1000), updated: Date.now() });
  localStorage.setItem("vr2.books", JSON.stringify(books));
  return "added";
}
/** Adds every finished audio that never went on the shelf. A book he removed
 *  from the shelf himself is not added again. */
let shelving = null;
function libraryBackfill() {
  if (!shelving) shelving = (async () => {
    if (!root || NO_AUDIO) return;
    const fin = await sub(root, FINAL), done = new Set((await kv("shelved").catch(() => null)) || []);
    const names = [];
    for await (const [name, h] of fin.entries()) if (h.kind === "file" && /\.vrbook$/i.test(name) && !done.has(name)) names.push(name);
    names.sort((a, b) => numOf(a) - numOf(b) || a.localeCompare(b, undefined, { numeric: true }));
    for (const name of names) {
      const r = await addToReader(name, await read(fin, name));
      if (r === "full") { say(`رف القارئ الصوتي مليان (${LIB_MAX} كتاب)، ما أضفت «${name}». شيل كتاب من القارئ وأضيفه.`, true); break; }
      done.add(name);
      await kv("shelved", [...done]);
    }
  })().finally(() => { shelving = null; });
  return shelving;
}
if (TEST) window.__bsumDeliver = { addToReader, syncDrive, libraryBackfill };

// -------------------------------------------------------------- factory --
let factoryOn = false, lanes = 0, waiters = [];
function poke() { const w = waiters; waiters = []; for (const f of w) f(); }
const nap = (ms) => new Promise((r) => { const go = () => { clearTimeout(t); r(); }; const t = setTimeout(() => { waiters = waiters.filter((x) => x !== go); r(); }, ms); waiters.push(go); });

async function fail(stem, at, e) {
  console.error(e);
  await update(stem, (s) => { s.status = "failed"; s.failedAt = at; s.note = (e && e.message) || String(e); });
  setLive(stem, null);
}

async function directNext(books) {
  const modes = (await kv("modes").catch(() => null)) || {}, sugg = (await kv("suggest").catch(() => null)) || {};
  return books.find((x) => !x.s && (modes[x.stem] || (sugg[x.stem] || {}).mode) === "audio") || null;
}
async function geminiLane() {
  while (factoryOn) {
    if (selfUpd) { await nap(5000); continue; }   // 3.9: nothing new starts while the page waits to update itself
    const books = await queue().catch(() => []);
    // a book already in Gemini goes on first, so a book put back in the queue (or added with a lower number) waits its turn
    // replies waiting to be built go first: building needs no Gemini, so it doesn't wait for a book in Gemini («أعد بناء الـPDF»)
    // 3.3: with a Gemini tool of 3.6.0 or later, two books can be in Gemini at once: a tab with nothing
    // left in the first book (its last part is in the other tab) starts the next one instead of waiting
    const inGem = books.filter((x) => x.s && x.s.status === "gemini").length;
    const cap = !FAKE && bridge && !older(bridge, "3.6.0") ? 2 : 1;
    const b = books.find((x) => x.s && x.s.status === "replies")
      || (inGem < cap && books.find((x) => !x.s || x.s.status === "planned"))
      || (inGem >= cap && await directNext(books))   // 3.18: a book that goes straight to audio needs no Gemini, so it doesn't wait for a place there
      || books.find((x) => x.s && x.s.status === "gemini") || books.find((x) => !x.s || ["planned", "gemini", "replies"].includes(x.s.status));
    if (!b) { await nap(30000); continue; }
    const stem = b.stem;
    const at = !b.s ? "plan" : b.s.status === "replies" ? "build" : "gemini";
    try {
      if (!b.s) { await doing("plan", plan(b)); continue; }
      const s = b.s;
      if (s.status === "planned") {
        if (FAKE) { await fakeRun(stem); continue; }
        if (!bridge || older(bridge, US_VERSION)) { paintBridge(); await nap(15000); continue; }
        await sendToGemini(stem);
        continue;
      }
      if (s.status === "gemini") { await nap(20000); continue; }   // the Gemini tab reports back
      if (s.status === "replies") await doing("pdf", build(stem));
    } catch (e) { await fail(stem, at, e); }
  }
}

async function audioLane() {
  while (factoryOn) {
    if (selfUpd) { await nap(5000); continue; }
    const books = await queue().catch(() => []);
    const saved = await kv("audio").catch(() => null);             // a book whose audio was half done goes first
    const b = books.find((x) => saved && x.stem === saved.stem && x.s && x.s.status === "built") || books.find((x) => x.s && x.s.status === "built");
    if (!b) { await nap(30000); continue; }
    try { await makeAudio(b.stem); } catch (e) { await fail(b.stem, "audio", e); }
  }
}

let wl = null;
async function wake(on) { try { if (on && !wl && navigator.wakeLock) { wl = await navigator.wakeLock.request("screen"); wl.addEventListener("release", () => (wl = null)); } else if (!on && wl) { await wl.release(); wl = null; } } catch (e) { /* not allowed now */ } }
document.addEventListener("visibilitychange", () => { if (!document.hidden && factoryOn) wake(true); });

// 3.21: one factory page works at a time. A second one open only shows, and takes over when the first is closed.
let laneWait = false, otherTab = false, laneEnd = () => {};
function startLanes() {
  if (lanes || !root || laneWait) return;
  if (TEST) return runLanes();
  laneWait = true;
  const t = setTimeout(() => { otherTab = true; paintFactory(); }, 1500);
  navigator.locks.request("bsum-lanes", async () => {
    clearTimeout(t); laneWait = false; otherTab = false;
    factoryOn = !!(await kv("factory").catch(() => factoryOn));
    paintFactory();
    if (factoryOn && !lanes) { const over = new Promise((r) => { laneEnd = r; }); runLanes(); await over; }
  });
}
function runLanes() {
  const done = () => { if (--lanes === 0) { laneEnd(); paintFactory(); } };
  lanes = NO_AUDIO ? 1 : 2;
  geminiLane().finally(done);
  if (!NO_AUDIO) audioLane().finally(done);
}
function paintFactory() {
  $("startFactory").classList.toggle("hide", factoryOn);
  $("stopFactory").classList.toggle("hide", !factoryOn);
  paintPause();
  $("factoryState").textContent = factoryOn && otherTab ? "المصنع شغال في صفحة ثانية مفتوحة عندك. هذي تعرض بس، ولو سكرت الثانية تكمل هي." : factoryOn ? "المصنع شغال. خلّ هالصفحة وتبويب جيميناي مفتوحين، والكمبيوتر ما ينام."
    : lanes ? "أوقّف بعد الخطوة الحالية…" : "المصنع واقف.";
  $("factoryState").className = factoryOn ? "ok" : "muted";
  paintBridge();
}
$("startFactory").onclick = async () => {
  factoryOn = true;
  // the click lets the page open a Gemini tab; later books go to the same tab
  if (!FAKE && bridge && !geminiAlive()) openGemini();
  await kv("factory", true);
  wake(true); paintFactory(); startLanes(); poke();
};
$("stopFactory").onclick = async () => {
  factoryOn = false;
  await kv("factory", false);
  wake(false); poke(); paintFactory();
  say("وقّفت المصنع: الصوت والكتب الجديدة وقفت. الكتاب اللي في جيميناي الحين يكمّل هناك، ولو تبي توقفه اضغط «وقّف جيميناي مؤقتاً».");
};
// A small meter under the audio switches: how fast the audio goes over the last minutes,
// the engines at work, and the memory this page itself uses (Chrome's own count, when it gives one).
// The engines run in their own workers, so their memory is not in that count.
function paintMeter() {
  const m = $("meter"), st = tts.stats;
  if (!audioBusy || !st.on) { m.classList.add("hide"); return; }
  m.classList.remove("hide");
  const r = st.rates, last = r.slice(-6), avg = last.length ? Math.round(last.reduce((a, b) => a + b, 0) / last.length) : 0;
  const top = Math.max(1, ...r), bars = "▁▂▃▄▅▆▇█";
  const spark = r.map((x) => bars[Math.min(7, Math.floor(x / top * 7.999))]).join("");
  const lo = last.length ? Math.min(...last) : 0, hi = last.length ? Math.max(...last) : 0;
  const mem = performance.memory ? ` · ذاكرة الصفحة ${Math.round(performance.memory.usedJSHeapSize / 1048576)} ميقا` : "";
  const idle = st.idle && st.idle.length >= 10 ? Math.round(100 * st.idle.reduce((x, y) => x + y, 0) / st.idle.length) : null;
  const eng = (st.dev === "gpu" ? `${st.engines} ${st.engines === 1 ? "محرك" : "محركات"} على كرت الشاشة` : "على المعالج") + (idle != null ? ` (فاضية بدون شغل ${idle}% من الوقت)` : "");
  m.replaceChildren(
    el("span", { textContent: r.length ? `سرعة الصوت آخر دقيقة: ${avg} حرف/ث (${lo} إلى ${hi})` : "سرعة الصوت: أقيس…" }),
    el("span", { textContent: ` · ${eng}${mem} ` }),
    el("span", { className: "spark", title: "السرعة كل 10 ثواني، آخر 5 دقائق", textContent: spark }));
}
setInterval(paintMeter, 2000);
// Super charge's engine count (2 unless he picks another; it applies from the next book or restart)
// 3.11 (his ask, Dec 22): two engines on short pieces; his setting moves to 2 once, and he can still pick another
try { if (!localStorage.getItem("bsum.gpu314")) { tts.setGpuLimitMB(3200); localStorage.setItem("bsum.gpu314", "1"); } } catch (e) { /* ignore */ }
try { if (!localStorage.getItem("bsum.eng311")) { tts.setSuperEngines(2); localStorage.setItem("bsum.eng311", "1"); } } catch (e) { /* ignore */ }
$("superEngines").value = String(tts.superEngines());
$("gpuLimit").value = String(tts.gpuLimitMB());
$("gpuLimit").onchange = () => { tts.setGpuLimitMB(+$("gpuLimit").value); say(`حد كرت الشاشة للمحركات: ${(+$("gpuLimit").value / 1000).toFixed(1)} جيجا، من الكتاب الجاي (أو لما توقف المصنع وتشغله).`); };
$("superEngines").onchange = () => { tts.setSuperEngines(+$("superEngines").value); say(`سوبر تشارج: ${$("superEngines").value} محركات، من الكتاب الجاي (أو لما توقف المصنع وتشغله).`); };
// The audio log: rows every 10 s while audio runs, kept 12 hours (older rows deleted), downloadable as a small text file
const DIAG_KEEP = 12 * 3600e3;
let diagSaved = 0;
async function saveDiag() {
  const rows = tts.stats.diag.filter((r) => r.t > diagSaved);
  if (!rows.length) return;
  const d = (await kv("diag").catch(() => null)) || { rows: [] };
  const cut = Date.now() - DIAG_KEEP;
  d.rows = d.rows.filter((r) => r.t > cut).concat(rows);
  d.info = tts.stats.info || d.info || null;
  diagSaved = rows[rows.length - 1].t;
  await kv("diag", d);
}
setInterval(() => { saveDiag().catch((e) => console.warn("diag:", e)); }, 60000);
$("diagBtn").onclick = async () => {
  await saveDiag().catch(() => {});
  const d = (await kv("diag").catch(() => null)) || { rows: [] };
  const rows = d.rows.filter((r) => r.t > Date.now() - DIAG_KEEP);
  if (!rows.length) { say("ما فيه سجل للحين: السجل يبدأ لما يشتغل تحويل الصوت، ويكتب سطر كل 10 ثواني.", true); return; }
  const cols = ["time", "engines", "jobs", "chars", "charsPerSec", "gpuBusyPct", "idlePct", "waitMsPerSec", "inflight", "buffered", "encBacklog", "renews", "heapMB", "jobsPerEngine", "msPerChar", "lagMs", "engMB", "gpuBufMB", "gpuBufs", "pageTotalMB", "audioHeldMB", "bufCap", "wasmMB", "splitOn", "hidden", "doing", "backoff", "ease", "easeOns", "easedS", "lenMs"];
  const lines = [
    "factory " + document.querySelector("h1 small").textContent.trim() + " | gemini tool " + (bridge || "?") + " | audio " + audioMode() + " | engines set " + tts.superEngines() + " | gpu limit MB " + tts.gpuLimitMB(),
    "machine: " + JSON.stringify(d.info || {}),
    cols.join(","),
    ...rows.map((r) => [new Date(r.t).toLocaleTimeString("en-GB"), r.engines, r.jobs, r.chars, r.charsPerSec, r.gpuBusyPct, r.idlePct, r.waitMsPerSec, r.inflight, r.buffered, r.encBacklog, r.renews, r.heapMB, r.jobsPerEngine, r.msPerChar, r.lagMs, r.engMB, r.gpuBufMB, r.gpuBufs, r.pageTotalMB, r.audioHeldMB, r.bufCap, r.wasmMB, r.splitOn, r.hidden, r.doing, r.backoff, r.ease, r.easeOns, r.easedS, r.lenMs].map((v) => (v == null ? "" : v)).join(",")),
  ];
  const a = el("a", { href: URL.createObjectURL(new Blob([lines.join("\n") + "\n"], { type: "text/plain" })), download: "سجل الصوت " + new Date().toISOString().slice(0, 16).replace("T", " ").replace(":", "-") + ".txt" });
  document.body.append(a); a.click(); a.remove();
  say(`نزّلت سجل الصوت (${rows.length} سطر، آخر ${Math.round(rows.length / 6)} دقيقة تقريباً). أرسله لي في المحادثة.`);
};
const audioModes = () => { $("game").checked = tts.gameMode(); $("superCharge").checked = tts.superMode(); };
audioModes();
// a change takes effect at once: the audio in hand stops at the sentence it is on and goes on in the new mode
$("game").onchange = () => { tts.setGameMode($("game").checked); audioModes(); };
$("superCharge").onchange = () => { tts.setSuperMode($("superCharge").checked); audioModes(); };

// --------------------------------------------------------- clean start --
// Stops everything, empties «الأجزاء», has the Gemini tab forget its run and
// open a clean chat, then starts again from the first book with no summary.
// «الكتب» and «الكتب النهائية» are never touched.
let cleaning = false;
async function cleanStart(asked) {
  if (!root || cleaning) return;
  if (!asked && !confirm(`بداية نظيفة؟\nأوقف الشغل، وأمسح كل ملفات الشغل في «${WORK}»، وأنظّف جيميناي، وأبدأ من أول كتاب ما له ملخص.\nكتبك في «${IN}» والملخصات والصوت في «${FINAL}» ما تنمس.`)) return;
  cleaning = true;
  const left = [];
  try {
    say("أوقف المصنع…");
    factoryOn = false; poke(); paintFactory();
    for (let t = 0; t < 120 && lanes; t++) await sleep(500);     // let the step in hand end
    fire("bsum:reset", "");
    say("أمسح ملفات الشغل…");
    try { await root.removeEntry(WORK, { recursive: true }); }
    catch (e) {
      const w = await sub(root, WORK);
      for await (const [name] of w.entries()) await w.removeEntry(name, { recursive: true }).catch(() => left.push(name));
    }
    await sub(root, WORK);
    await dropAudio();
    savedSig.clear();
    for (const k of Object.keys(live)) delete live[k];
  } finally { cleaning = false; }
  factoryOn = true;
  await kv("factory", true);
  wake(true); paintFactory(); startLanes(); poke(); paintSoon();
  const gem = document.documentElement.dataset.bsumReset ? "" : " حدّث تبويب جيميناي عشان يتنظف هو بعد.";
  say("بداية نظيفة ✓ المصنع يبدأ من أول كتاب ما له ملخص." + gem + (left.length ? ` ما قدرت أمسح: ${left.join("، ")} (يمكن مفتوح في برنامج ثاني).` : ""), !!left.length);
}
$("cleanStart").onclick = () => cleanStart(false);
document.addEventListener("bsum:reset-req", () => cleanStart(true));   // the Gemini panel's button (it asked him already)

// ----------------------------------------------------------- test mode --
// Makes replies from the book's own text so the whole factory can be tried
// without Gemini. Only with ?test=1&fake=1 (fake=limit also shows a short
// Gemini-limit countdown first).
async function fakeRun(stem) {
  const s = await loadState(stem);
  const dir = await workDir(stem);
  let all = "";
  for (const n of s.files) all += await readText(dir, n);
  const pages = {};
  for (const m of all.matchAll(/=== PAGE (\d+) ===\n([\s\S]*?)(?=\n=== PAGE \d+ ===|$)/g)) pages[+m[1]] = m[2];
  const got = {};
  for (const p of s.plan) {
    const out = [`[[PART ${p.index} | PAGES ${p.start + 1}-${p.end + 1}]]`];
    for (let q = p.start + 1; q <= p.end + 1 && pages[q] != null; q++) {
      const t = pages[q];
      const head = /^(\d+(?:\.\d+)*)\s+([A-Z][^\n]{2,60})$/m.exec(t);
      if (head) out.push(`${head[1].includes(".") ? "##" : "#"} ${head[1]} ${head[2]}`);
      out.push(t.replace(/\s+/g, " ").split(" ").slice(0, Math.max(20, Math.round(p.words / (p.end - p.start + 1)))).join(" "));
      for (const f of t.matchAll(/^(?:Figure|Fig\.)\s+(\d+(?:\.\d+)*)/gm)) out.push(`[FIGURE ${f[1]}]`);
      if (q === p.start + 1) out.push(`$$ \\frac{d^2 r}{d\\tau^2} = -\\frac{GM}{r^2} \\tag{${p.index}.1} $$`);
    }
    out.push(p.finished ? `[[END PART ${p.index} | BOOK FINISHED]]` : `[[END PART ${p.index} | NEXT PAGE ${p.end + 2}]]`);
    got[p.index] = { text: out.join("\n\n") };
  }
  const id = "fake-" + Date.now();
  await update(stem, (x) => { Object.assign(x, { job: id, status: "gemini", got: {} }); });
  if (FAKE === "limit") {
    await onProgress({ id, stem, got: {}, state: "limit", k: 1, n: s.plan.length, until: Date.now() + 15000, note: "" });
    await sleep(15000);
  }
  await onProgress({ id, stem, got, state: "done", k: s.plan.length, n: s.plan.length, note: "" });
}

// ---------------------------------------------------------- self-update --
// 3.9 (his ask, Dec 22): the factory page updates itself when a new version is on the site, like the
// Gemini tabs. Every 5 minutes it reads the version on the site; when it's newer, nothing new starts,
// the audio stops after the sentence it's on and saves (as when he presses stop), and once no PDF is
// being built, no Drive copy is being written, no book's state is half written and he hasn't touched
// the page for a minute, the page reloads. It then carries on by itself the way it was (factory on or
// off, super charge or game mode, the same engines: all of that is saved). A version that doesn't
// load is tried again after 30 minutes, 3 times at most. If Chrome ever asks for the folder again
// after such a reload, the page says so and stops updating itself (it says a new version is out).
const MY_VER = (TEST && Q.get("myver") && !sessionStorage.getItem("bsum_t_rl") && Q.get("myver"))   // test: act as an older page until the first reload
  || ((document.querySelector("h1 small") || {}).textContent || "").replace(/[^\d.]/g, "") || "0";
const vnum = (v) => { const x = String(v || "0").split(".").map(Number); return (x[0] || 0) * 1e6 + (x[1] || 0) * 1e3 + (x[2] || 0); };
const UPD_KEY = "bsum_selfupd", NOAUTO_KEY = "bsum_noauto", UPD_TEST = TEST && Q.get("updto");
let lastInput = 0;
for (const ev of ["pointerdown", "keydown", "wheel"]) addEventListener(ev, () => { lastInput = Date.now(); }, true);
const updRec = () => { try { return JSON.parse(localStorage.getItem(UPD_KEY) || "null"); } catch (e) { return null; } };
function updNote(t) { const n = $("updNote"); if (!n) return; n.textContent = t || ""; n.classList.toggle("hide", !t); }
/** Until nothing is half done (the audio has stopped at a sentence, no file is being written) and he hasn't touched the page for a while. */
async function calm(quiet) { for (;;) { await sleep(2000); if (!(audioBusy || tts.stats.doing.size || pendingUpd || Date.now() - lastInput < quiet)) return; } }
async function lookMyVersion() {
  if (selfUpd) return;
  let v = UPD_TEST;
  if (!v) { try { const m = /نسخة ([\d.]+)/.exec(await (await fetch("index.html?t=" + Date.now(), { cache: "no-store" })).text()); v = m && m[1]; } catch (e) { return; } }
  if (!v || vnum(v) <= vnum(MY_VER)) return;
  if (localStorage.getItem(NOAUTO_KEY) === "1") return updNote(`فيه نسخة جديدة للمصنع (${v}): حدّث هالصفحة بنفسك لما يناسبك.`);
  const t = updRec();
  if (t && t.to === v && (t.n >= 3 || Date.now() - t.t < 30 * 60000)) {
    if (t.n >= 3) updNote(`النسخة ${v} ما تحمّلت بعد 3 محاولات: حدّث هالصفحة بنفسك لما يناسبك.`);
    return;
  }
  selfUpd = v; poke();
  updNote(`فيه نسخة جديدة للمصنع (${v}): أحدّث الصفحة أول ما يخلص اللي شغال عليه الحين، والصوت يكمل من نفس الجملة.`);
  await calm(60000);
  if (root && !TEST) {
    try { if ((await root.queryPermission({ mode: "readwrite" })) !== "granted") { localStorage.setItem(NOAUTO_KEY, "1"); selfUpd = null; poke(); return updNote(`فيه نسخة جديدة للمصنع (${v}): حدّث هالصفحة بنفسك لما يناسبك.`); } } catch (e) { /* ask nothing now */ }
  }
  localStorage.setItem(UPD_KEY, JSON.stringify({ from: MY_VER, to: v, n: t && t.to === v ? t.n + 1 : 1, t: Date.now() }));
  if (TEST) sessionStorage.setItem("bsum_t_rl", "1");
  location.reload();
}
setInterval(lookMyVersion, (UPD_TEST ? 0.25 : 5) * 60000);
setTimeout(lookMyVersion, UPD_TEST ? 5000 : 30000);

// ---------------------------------------------------------------- start --
if (TEST) $("testNote").classList.remove("hide");
factoryOn = !!(await kv("factory").catch(() => false));
paintFactory();
const folderNow = await paintFolder();
if (folderNow === "ok" && factoryOn) { wake(true); startLanes(); }
{ // 3.9: what came of the last self-update
  const t = updRec();
  if (t && Date.now() - t.t < 3 * 60000) {
    if (vnum(MY_VER) >= vnum(t.to)) { localStorage.removeItem(UPD_KEY); updNote(`حدّثت نفسي من النسخة ${t.from} إلى ${MY_VER}` + (factoryOn ? " وكملت الشغل." : ".")); setTimeout(() => updNote(""), 10 * 60000); }
    else updNote(`حاولت أحدّث الصفحة للنسخة ${t.to} بس ما تحمّلت (المحاولة ${t.n} من 3): ` + (t.n >= 3 ? "حدّثها بنفسك لما يناسبك." : "بجرب مرة ثانية بعد نص ساعة."));
    if (folderNow === "ask") { localStorage.setItem(NOAUTO_KEY, "1"); updNote("حدّثت الصفحة بنفسي، بس Chrome يبي إذنك للمجلد مرة ثانية: اضغط «اسمح» فوق عشان يكمل المصنع. بعدها ما راح أحدّث الصفحة بنفسي، بقول لك بس."); }
  }
}
setTimeout(paintBridge, 1500);
if (bridge) fire("bsum:pull", "");
keepAwake("bsum-factory");   // Chrome doesn't freeze the factory while it sits behind other tabs
window.__bsumOK = true;
