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
import * as pdfjs from "./vendor/pdf.min.mjs?v=20270101g";
import { marked } from "./vendor/marked.esm.js?v=20270101g";
import * as core from "./core.js?v=20270101g";
import { readBook, textLines } from "./pdftext.js?v=20270101g";
import { findFigures, needsOf, sameFig, rescue, pageLook } from "./figures.js?v=20270101g";
import { buildPdf, badEquations } from "./pdfbuild.js?v=20270101g";
import { svgToPng } from "./mathsvg.js?v=20270101g";
import * as tts from "./tts.js?v=20270101g";
import * as web from "./drivesend.js?v=20270101g";
import * as rev from "./review.js?v=20270101g";
import * as rep from "./repdf.js?v=20270101g";
import { paintChain } from "./chain.js?v=20270101g";
import * as ticks from "./ticks.js?v=20270101g";   // «قريته»: his own green tick
import { setTimeout, clearTimeout, setInterval, keepAwake } from "./timers.js?v=20270101g";   // keep time in the background

const HERE = new URL("./", import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = HERE + "vendor/pdf.worker.min.mjs?v=20270101g";
const PDF_OPTS = { standardFontDataUrl: HERE + "vendor/standard_fonts/", cMapUrl: HERE + "vendor/cmaps/", cMapPacked: true, verbosity: 0 };
const Q = new URLSearchParams(location.search);
const TEST = Q.has("test"), FAKE = TEST && Q.get("fake"), NO_AUDIO = TEST && Q.get("audio") === "0";
// 3.55 (his ask, Dec 30: a stuck book is passed over): a newer version waits for the PDF being built, and the voice goes on meanwhile. A build that takes
// longer than that is left and comes back after the others, except while its files are being written.
let updSoon = 0, saving = false; const UPD_WAIT = 8 * 60000, CUT_KEY = "bsum_cut" + (new URLSearchParams(location.search).has("test") ? "_t" : "");
let selfUpd = null;   // 3.9: the newer version the page waits to update itself to (see self-update)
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
    if (TEST) key = "test:" + key;   // a test never touches what the real factory keeps
    const r = value === undefined ? st.get(key) : value === null ? st.delete(key) : st.put(value, key);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
// The audio job keeps each finished piece under its own key, written once (the job used to be
// saved whole with all its audio every 150 sentences, so each save wrote the book's audio again).
const partKey = (stem, n) => `audio-part:${stem}:${String(n).padStart(5, "0")}`;
/** Half-made audio thrown away: this book's, or everything when no book is named. */
async function dropAudio(stem) {
  const now = await kv("audio").catch(() => null); if (!stem || !now || now.stem === stem) await kv("audio", null).catch(() => {});
  const aside = (await kv("audioAside").catch(() => null)) || {}; if (!stem) await kv("audioAside", {}).catch(() => {}); else if (aside[stem]) { delete aside[stem]; await kv("audioAside", aside); }
  const own = stem ? `audio-part:${stem}:` : "audio-part:", db = await idb();
  await new Promise((res) => {
    const tx = db.transaction("kv", "readwrite");
    tx.objectStore("kv").delete(IDBKeyRange.bound((TEST ? "test:" : "") + own, (TEST ? "test:" : "") + own + "\uffff"));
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
async function loadState(stem) {
  // 3.23: a state being written at this very moment can fail to read once: that must not look like a book without a state
  for (let i = 0; ; i++) {
    let d; try { d = await workDir(stem, false); if (!(await exists(d, STATE))) return null; } catch (e) { return null; }
    try { return JSON.parse(await (await read(d, STATE)).text()); } catch (e) { if (i > 5) return null; await sleep(300); }
  }
}
// For the queue's picture only (never changed): a state holds all of Gemini's replies, and the
// queue used to read and parse every book's state on each repaint, many times a second while
// audio ran. Now a state is read again only when its file changed.
const stateMemo = new Map();
async function peekState(stem) {
  let f;
  const m = stateMemo.get(stem);
  try { f = await read(await workDir(stem, false), STATE); } catch (e) { if (m && e.name !== "NotFoundError") return m.s; stateMemo.delete(stem); return loadState(stem); }
  if (m && m.t === f.lastModified && m.n === f.size) return m.s;
  let s = null;
  try { s = JSON.parse(await f.text()); } catch (e) { return m ? m.s : loadState(stem); }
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
    syncDrive().catch((e) => console.error(e));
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

const live = {}, moved = {};  // stem -> {text, frac}: what a lane is doing right now; and when that last changed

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
  moved[stem] = Date.now();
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
      if (s.run && ["run", "attach", "queued", "needfiles", "free"].includes(g.state)) { const m = s.run.map.length, x = s.run.n || 0; return { text: s.run.kind === "check" ? `جيميناي يراجع المحتوى مع صفحات الكتاب: خلص ${x} من ${m} جزء` : s.run.kind === "sum" ? `يعيد الأجزاء الناقصة: خلص ${x} من ${m}` : s.run.kind === "settle" ? `جيميناي يكتب الأجزاء اللي ما ثبتت مراجعتها من جديد: خلص ${x} من ${m}` : "يعيد كتابة المعادلات اللي ما انرسمت", frac: x / m }; }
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
    case "replies": return s.notBefore > Date.now() ? { text: "جيميناي ما كمّل، يعيد بعد ", until: s.notBefore } : { text: s.toBuild ? "خلص من جيميناي، ينتظر دوره في بناء الـPDF" : "يجهّز المراجعة…", frac: 1 };
    case "built": return { text: NO_AUDIO ? "الملخص جاهز" : "الملخص جاهز، ينتظر تحويل الصوت", cls: "muted" };
    case "done": return { text: "جاهز ✓" + (s.note ? ` (${s.note})` : ""), cls: "ok" };
    case "failed": if (s.failedAt === "hold") return { text: "وقف قبل الصوت والدرايف: " + s.note, cls: "bad" }; return { text: "ما زبط: " + (s.note || "خطأ") + ". تخطيته.", cls: "bad" };
  }
  return { text: s.status };
}

let chainT = 0, chainLate = 0;
function chainSoon(ms) { if (!chainLate) chainLate = setTimeout(() => { chainLate = 0; chainNow().catch(() => {}); }, ms); }
/** «سير الكتب»: every number on his list and where it stands, from the file to Drive. */
async function chainNow() {
  if (!root || TEST && !Q.get("chain")) return;
  const fin = {}; for await (const [name, h] of (await sub(root, FINAL)).entries()) if (h.kind === "file" && finished(name)) fin[name] = 1;
  const list = (await kv("chainList").catch(() => null)) || null;   // 3.22: the finder leaves its list of all numbers in the browser, not in his folders
  const books = await queue(), left = await driveLeft();
  const open = !!(await navigator.locks.query()).held.find((l) => l.name === "bf-page");
  paintChain($("chain"), { books: books.map((b) => ({ ...b, st: statusOf(b) })), list, fin, left: new Set(left.map((x) => x.name)), now: driveNow, err: driveErr, linked: !!web.linked(), finder: open, on: factoryOn, numOf, titleOf, suffix: core.SHORT_SUFFIX });
  chainT = Date.now();
  return { books, list, open };
}
// 3.18: one page is enough to start the chain. While the factory runs, the helper opens Gemini or the
// finder's page in the background when the work needs it and it isn't open.
const tried = { gemini: 0, finder: 0 }; let noGem = 0, noFinder = 0, fewGem = 0, resting = false;
document.addEventListener("bsum:resting", (e) => { const r = e.detail === "1"; if (r !== resting) { resting = r; paintSoon(); } });
const wantTabs = () => (bridge && older(bridge, "3.8.0") ? 2 : 4);   // 3.30 (his ask, Dec 30): two tabs write, two compare with the book
async function keepOpen() {
  if (!root || TEST || !factoryOn || !lanes || !web.linked()) return;
  const c = await chainNow(); if (!c) return;
  const wants = c.books.some((b) => !b.s || ["planned", "gemini"].includes(b.s.status));
  noGem = bridge && !gemPaused && wants && !geminiAlive() && !gemTabs ? noGem || Date.now() : 0;
  fewGem = bridge && !gemPaused && wants && gemTabs != null && gemTabs < wantTabs() ? fewGem || Date.now() : 0;
  noFinder = c.list && c.list.auto && !c.open && c.list.rows.some((r) => r.next) ? noFinder || Date.now() : 0;
  // 3.33: Gemini does not finish an upload in a tab nobody sees, so the page opens one only when none is left; the others are windows he opens with the button
  if (noGem && !resting && Date.now() - noGem > 90000 && Date.now() - tried.gemini > 10 * 60000) { tried.gemini = Date.now(); web.openTab("gemini"); }
  if (noFinder && Date.now() - noFinder > 90000 && Date.now() - tried.finder > 30 * 60000) { tried.finder = Date.now(); web.openTab("finder"); }
  if (noGem || noFinder || fewGem) paintSoon();
}
setInterval(() => { keepOpen().catch((e) => console.warn("keepOpen:", e)); }, 60000);
let painting = null, paintAgain = false;
function paintSoon() { if (painting) { paintAgain = true; return; } painting = setTimeout(async () => { await paintQueue().catch(() => {}); if (Date.now() - chainT > 4000) await chainNow().catch((e) => console.warn("chain:", e)); else chainSoon(4500); painting = null; if (paintAgain) { paintAgain = false; paintSoon(); } }, 150); }
ticks.onChange(() => { chainT = 0; paintSoon(); });
async function paintQueue() {
  if (!root) return; await ticks.load();
  const list = $("queue");
  const books = await queue(), names = new Map((((await kv("chainList").catch(() => null)) || {}).rows || []).map((r) => [r.n, r.t]));   // his list's own titles: a file may be called anything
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
    const name = el("b", { textContent: b.stem }); if (b.num !== Infinity) card.append(ticks.button(b.num, names.get(b.num) || titleOf(b.stem))); card.append(name, line);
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
    if (b.s && b.s.status === "failed" && b.s.failedAt === "hold") btn("كمّله كذا", async () => { if (!confirm(`يكمل «${b.stem}» للـPDF والصوت والدرايف وهو كذا؟\n${b.s.note}`)) return; await update(b.stem, (s) => { Object.assign(s, { status: "replies", force: true, note: "" }); }); poke(); paintSoon(); });
    if (b.s && ["built", "done"].includes(b.s.status)) btn("أعد بناء الـPDF", () => rebuildPdf(b.stem));
    if (b.s && ["built", "done"].includes(b.s.status)) btn("أعد التلخيص", () => redoBook(b.stem));
    if (b.s && b.s.status === "gemini") btn("الصق الردود يدوياً", () => showPaste(b.stem));
    if (row.childElementCount) card.append(row);
    list.append(card);
  }
  paintHeld(books).catch(() => {});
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
  const held = (await loadState(stem) || {}).failedAt === "hold";
  await update(stem, (s) => { s.status = s.failedAt === "audio" ? "built" : ["build", "hold"].includes(s.failedAt) || (s.failedAt === "gemini" && Object.keys(s.got || {}).length) ? "replies" : "planned"; Object.assign(s, { note: "", gem: null, missTry: 0, mathTry: 0, checkTry: 0, notBefore: 0, runs: 0, lost: 0 }); if (s.check && !s.check.done) for (const c of Object.values(s.check.parts)) if (!c.ok) Object.assign(c, { round: 0, left: [], done: [], settled: 0 }); s.toBuild = 0; });
  if (!held) await dropAudio(stem);   // 3.34: only this book's own half-made audio (it used to wipe whatever book was being read)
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
  await dropAudio(stem);
  await locked(async () => { try { await (await sub(root, WORK)).removeEntry(stem, { recursive: true }); } catch (e) { /* no work files */ } });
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
  await dropAudio(stem);
  await update(stem, (x) => { x.status = "replies"; x.note = ""; x.failedAt = null; x.noCheck = true; });   // nothing goes to Gemini for this one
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
  $("openGemini").textContent = gemTabs ? `افتح نافذة جيميناي (${gemTabs} من ${wantTabs()})` : "افتح جيميناي";
  if (gemTabs >= wantTabs()) $("openGemini").classList.add("hide");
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
      ? (gemTabs ? ` تبويبات جيميناي الشغالة: ${gemTabs} من ${wantTabs()} ✓` + (gemTabs < wantTabs() ? " (افتح الباقي من الزر، كل وحدة نافذة)" : wantTabs() === 4 ? ": 2 تلخّص و2 تطابق مع الكتاب" : "") : " تبويب جيميناي مو مفتوح.")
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
// 3.35 (his question, Dec 31: is it doing well or not?): the page says it by itself. The Gemini tool counts the replies by window;
// here every minute gets a letter, kept for 24 hours: w working, l waiting for Gemini's limit, n nothing to do, s stuck, p paused by him, x page closed.
let nowS = null, paceLog = null, workFrom = 0;
document.addEventListener("bsum:now", (e) => { try { nowS = JSON.parse(e.detail); } catch (err) { return; } paintPace().catch(() => {}); });
const paceState = (work) => { const last = Math.max(workFrom, ...nowS.win.map((w) => w.last)); return gemPaused ? "p" : nowS.limit ? "l" : !work && !nowS.jobs ? "n" : Date.now() - last > 15 * 60000 ? "s" : "w"; };
let paceWork = false;
async function paceMinute() {
  if (!root || TEST || !factoryOn || !lanes || !nowS) return;
  paceWork = (await queue().catch(() => [])).some((b) => !b.s || ["planned", "gemini"].includes(b.s.status));
  const m = Math.floor(Date.now() / 60000), p = (await kv("pace").catch(() => null)) || { m: m - 1, s: "" };
  const idle = !paceWork || nowS.limit || gemPaused; if (idle || !workFrom) workFrom = Date.now();
  if (m <= p.m) return;
  p.s = (p.s + "x".repeat(Math.min(1440, m - p.m - 1)) + paceState(paceWork)).slice(-1440); p.m = m; await kv("pace", p); paceLog = p;
}
setInterval(() => { paceMinute().catch((e) => console.warn("pace:", e)); }, 60000); setTimeout(() => { paceMinute().catch(() => {}); }, 15000);
const span = (min) => (min < 60 ? `${min} دقيقة` : `${Math.floor(min / 60)} ساعة` + (min % 60 ? ` و${min % 60} دقيقة` : ""));
let paceSig = "";
async function paintPace() {
  if (!nowS || !nowS.win) return;
  if (!paceLog || otherTab) paceLog = (await kv("pace").catch(() => null)) || null;
  const w = nowS.win, up = w.filter((x) => x.on), hour = w.reduce((a, x) => a + x.hour, 0), wrote = w.reduce((a, x) => a + x.w, 0), day = w.reduce((a, x) => a + x.day, 0);
  const s = paceLog ? paceLog.s : "", now = s.slice(-1) || (nowS.jobs ? "w" : "n"), hid = up.filter((x) => x.hid).map((x) => x.n), n = (c) => s.split(c).length - 1, last = Math.max(0, ...w.map((x) => x.last));
  const top = now === "p" ? ["موقف مؤقتاً منك.", "bad"] : nowS.limit ? [`خلص حد جيميناي، ويكمّل لحاله الساعة ${new Date(nowS.limit).toLocaleTimeString("ar", { hour: "numeric", minute: "2-digit" })}. هذا من جيميناي، مو من كروم.`, "muted"]
    : now === "n" && !nowS.jobs ? ["ما فيه شغل لجيميناي الحين، كل اللي عندك خلصه.", "ok"] : now === "s" ? [`فيه شغل بس ما وصل ولا رد من ${span(Math.round((Date.now() - last) / 60000))}. شف نوافذ جيميناي.`, "bad"]
    : nowS.rest || up.length < 4 ? [`شغال، بس على ${up.length} من 4 نوافذ.`, "bad"] : ["الأداء كويس ✓ النوافذ الأربع كلها شغالة" + (hid.length ? `، منها ${hid.length} مصغّرة.` : "."), "ok"];   // 3.46: tool 3.8.8 works while minimized
  const lines = [[top[0], top[1]],
    [`آخر ساعة: ${hour} رد` + (hour ? ` (${wrote} تلخيص، ${hour - wrote} مطابقة وتصحيح)` : "") + ". " + w.map((x) => `نافذة ${x.n}: ${x.on ? x.hour + (x.hid ? " (مصغّرة)" : "") : "مو شغالة"}`).join("، ") + (nowS.rest ? ". فيه نافذة ما رفعت ملفاتها، ترتاح 20 دقيقة وترجع لحالها" : "") + ".", "muted"]];
  if (s.length > 30) lines.push([`آخر ${span(s.length)}: ${day} رد. شغال ${span(n("w"))}` + (n("l") ? `، ينتظر حد جيميناي ${span(n("l"))}` : "") + (n("n") ? `، ما عنده شغل ${span(n("n"))}` : "") + (n("x") ? `، الصفحة مسكّرة ${span(n("x"))}` : "") + `. وقفات بدون سبب: ${n("s") ? span(n("s")) : "ما فيه ✓"}.`, "muted"]);
  const sig = JSON.stringify(lines); if (sig === paceSig) return; paceSig = sig;
  $("pace").classList.remove("hide"); $("paceBody").replaceChildren(...lines.map(([t, c]) => el("div", { className: c, textContent: t })));
}
document.addEventListener("bsum:progress", (e) => { try { onProgress(JSON.parse(e.detail)); } catch (err) { console.error(err); } });
setInterval(paintBridge, 15000);

/** Open a Gemini tab. Needs a click, so it only runs from a button. Up to two
 *  tabs work on a book together; each takes the next parts nobody has. */
function openGemini() {
  // 3.32: a window of its own (he keeps them side by side with an edge showing): Chrome slows a tab nobody sees
  const n = gemTabs || 0; window.open(GEMINI, "_blank", `popup,width=560,height=720,left=${60 + n * 90},top=${40 + n * 50}`);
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
  fire("bsum:send", { id, stem, parts: msgs, files, created: Date.now(), auto: true, kind: "write" });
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
  if (!collected && String(p.id).startsWith("run-")) return onRun(p);
  const kept = await update(p.stem, async (s) => {
    // an older run of this book. 3.24: while a run of its own is out (missing parts, the check), the first run's
    // old "done" news must not end it: with news read again every 2 minutes that started the check over and over
    if (s.run || (!collected && p.id !== s.job)) return false;
    if (collected && ((p.t || 0) < s.created || !["gemini", "planned", "failed"].includes(s.status))) return false;
    if (!collected && s.status !== "gemini") return false;        // already past Gemini
    const old = splitByPart(await readText(dir, REPLIES) || "");
    for (const [k, v] of Object.entries(got)) if (v && v.text) old[k] = v.text.trim();
    await write(dir, REPLIES, Object.keys(old).map(Number).sort((a, b) => a - b).map((k) => old[k]).join("\n\n") + "\n");
    s.got = Object.fromEntries(Object.keys(old).map((k) => [k, { words: core.countWords(old[k]) }]));
    s.gem = { state: p.state, k: p.k, n: p.n, until: p.until || null, note: p.note || "", t: Date.now() };
    const all = Object.keys(s.got).length >= s.plan.length;
    if ((p.state === "done" || collected) && Object.keys(s.got).length) { s.status = "replies"; s.toBuild = 0; s.note = all ? "" : "فيه أجزاء ناقصة"; }
    else if (p.state === "failed") { s.status = "replies"; s.gemWhy = p.note || "جيميناي ما كمّل"; s.notBefore = Date.now() + 5 * 60000; }   // 3.23: the parts that are missing are asked for again
    else if (p.state === "stopped") { s.status = "failed"; s.failedAt = "gemini"; s.note = "انلغى في جيميناي"; }
  }).catch(() => null);
  if (!kept) savedSig.delete(p.stem);   // the book's file could not be written now: the same news is taken again at the next pull
  poke(); paintSoon();
}

// 3.31 (book 58, Dec 30): a job can be lost on the way to the Gemini tabs (their list was full), and its book then waited
// for good. A job they know nothing of, twice in a row, is asked for again: the missing parts, the check or the equations.
const lostOnce = new Set();
document.addEventListener("bsum:known", async (e) => {
  let ids; try { ids = new Set(JSON.parse(e.detail)); } catch (x) { return; }
  if (!root || TEST && FAKE !== "lost" || !lanes) return;
  for (const b of await queue().catch(() => [])) {
    const s = b.s; if (!s || s.status !== "gemini") continue;
    const id = s.run ? s.run.id : s.job, since = s.run ? s.run.t : (s.gem || {}).t || 0;
    if (!id || ids.has(id) || Date.now() - since < (FAKE ? 0 : 3 * 60000)) { lostOnce.delete(id); continue; }
    if (!lostOnce.has(id)) { lostOnce.add(id); continue; }
    lostOnce.delete(id);
    if ((s.lost || 0) >= 5) { await hold(b.stem, "طلبه يضيع", "طلبه ضاع 5 مرات قبل يوصل جيميناي"); continue; }   // 3.39
    await cause(b.stem, "طلبه ضاع قبل يوصل جيميناي", "أرسله من جديد");
    await update(b.stem, (x) => { if (x.status !== "gemini" || (x.run ? x.run.id : x.job) !== id) return false; Object.assign(x, { status: "replies", run: null, toBuild: 0, notBefore: 0, lost: (x.lost || 0) + 1 }); });
    poke(); paintSoon();
  }
});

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
// 3.54: Chrome's toBlob waits up to a second for an idle moment, and with the voice running there is none: a book of 1,300 pictures took
// half an hour. A worker doesn't wait (measured on his PC: 34 ms against 260 to 1,050, the same bytes). If it fails, the old way.
let pngW = null, pngNo = false, pngId = 0; const pngWait = new Map();
function pngWorker() {
  if (pngW || pngNo) return pngW;
  try {
    const src = 'onmessage = async (e) => { const { id, bmp } = e.data; try { const o = new OffscreenCanvas(bmp.width, bmp.height); o.getContext("2d").drawImage(bmp, 0, 0); bmp.close(); const b = await (await o.convertToBlob({ type: "image/png" })).arrayBuffer(); postMessage({ id, b }, [b]); } catch (x) { postMessage({ id, err: String(x) }); } }';
    pngW = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
    pngW.onmessage = (e) => { const f = pngWait.get(e.data.id); pngWait.delete(e.data.id); if (f) f(e.data.b || null); };
    pngW.onerror = () => { pngNo = true; pngW = null; for (const f of pngWait.values()) f(null); pngWait.clear(); };
  } catch (e) { pngNo = true; pngW = null; }
  return pngW;
}
async function pngOf(c) {
  const w = pngWorker();
  if (w) {
    const bmp = await createImageBitmap(c).catch(() => null), id = ++pngId;
    const b = bmp && await new Promise((res) => { const t = setTimeout(() => { pngWait.delete(id); res(null); }, 20000); pngWait.set(id, (x) => { clearTimeout(t); res(x); }); w.postMessage({ id, bmp }, [bmp]); });
    if (b && b.byteLength) return new Uint8Array(b);
  }
  return new Promise((res) => c.toBlob(async (b) => res(new Uint8Array(await b.arrayBuffer())), "image/png"));
}
const BAD_MATH = '[data-mml-node="merror"], [data-mjx-error], [data-mml-node="mtext"][fill="red"]';   // 3.23: a command MathJax does not know is printed as red code: not drawn either
async function renderMath(tex, display, size) {
  const node = window.MathJax.tex2svg(tex, { display });
  const svg = node.querySelector("svg");
  // MathJax draws TeX it can't read as a red error box: that counts as not drawn (pdfbuild tidies and tries again)
  if (!svg || svg.querySelector(BAD_MATH)) return null;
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

/** Returns the equations that would not draw, [{k, tex}], and writes nothing then; `anyway` builds without them. */
async function build(stem, anyway, only) {
  const s = await loadState(stem);
  const dir = await workDir(stem);
  const draft = await readText(dir, DRAFT), text = draft || await readText(dir, REPLIES);
  if (!text || !text.trim()) throw new Error("ما فيه ردود محفوظة");
  const named = (failed, parts) => { const flat = (t) => t.replace(/\s+/g, " ").trim(), seen = new Set(); return failed.filter((t) => !seen.has(flat(t)) && seen.add(flat(t))).map((t) => ({ k: (parts.find((p) => flat(t) && flat(p.clean || p.text || "").includes(flat(t))) || {}).index || 0, tex: t })); };
  if (!anyway) {   // 3.30: an equation that won't draw is found before the long part. Before, the book was built whole to find it, up to 4 times
    setLive(stem, "أبني الـPDF: أجرب المعادلات أول…", 0); await loadMath();
    const p0 = core.splitReplies(text), failed = await badEquations(marked, p0.map((p) => core.cleanReply(p.text, stem + ".pdf")), async (t, d) => { try { const n = window.MathJax.tex2svg(t, { display: d }); return !!n.querySelector("svg") && !n.querySelector(BAD_MATH); } catch (e) { return false; } }, (i, n) => setLive(stem, `أبني الـPDF: أجرب المعادلات أول (${i} من ${n})`, 0));
    if (failed.length) { setLive(stem, null); return named(failed, p0); }
  }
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
  const lack = parts.filter((p) => !p.clean).map((p) => p.index);
  if (lack.length && !anyway) throw new Error("ما بنيته، ناقصه الجزء " + lack.join(" و"));   // 3.39: never a PDF with a hole in it
  if (FAKE === "build" && !window.__built) { window.__built = 1; throw new Error("خطأ مقصود في البناء"); }
  const pages = new Set();
  for (const p of parts) if (p.clean) for (let q = p.start; q <= p.end; q++) if (!w.skip[q]) pages.add(q);
  const asked = new Set([...text.matchAll(/\[\s*(?:FIGURE|FIG\.?)\s*[:#]?\s*p(?:age|\.)?\s*(\d+)/gi)].map((m) => +m[1]));
  const needs = needsOf(parts);   // 3.52 (his rule, Dec 31): every figure the summary explains is in its PDF
  const figures = await findFigures(pdf, book, [...pages].sort((a, b) => a - b), { asked, needs,
    canvas: (a, b) => el("canvas", { width: a, height: b }), png: pngOf,
    onPage: (i, n) => setLive(stem, `أبني الـPDF: أدوّر على صور الكتاب (${i} من ${n} صفحة)`, 0.4 + 0.25 * i / n),
    onCut: (i, n) => setLive(stem, `أبني الـPDF: أقص صور الكتاب (${i} من ${n})`, 0.65 + 0.15 * i / n),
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
    { PDFLib: window.PDFLib, fontkit: window.fontkit, marked, fonts, renderMath,
      tick: async (n) => { if (n % 20 === 0) setLive(stem, `أبني الـPDF: أكتب الملف (${n} صورة ومعادلة)`, 0.9 + 0.09 * Math.min(1, n / (figures.length + 1500))); if (n % 4 === 0) await new Promise((r) => setTimeout(r, 0)); } },
    { title: stem + core.SHORT_SUFFIX, parts, figures, edges: core.edgeWords(book), overview, rtl, toc });
  if (report.mathFailed.length && !anyway) {
    setLive(stem, null);
    return named(report.mathFailed, parts);
  }
  // 3.52: a figure that is in the book and didn't come out stops this book before its audio and Drive; one the book itself lacks doesn't
  const absent = needs.filter((n) => n.state === "missing"), gone = needs.filter((n) => n.state === "gone"), noFig = new Set(needs.filter((n) => n.twin || ["gone", "none"].includes(n.state)).map((n) => n.raw));
  report.unknown = report.unknown.filter((u) => !noFig.has(u));
  if (absent.length && !anyway) throw Object.assign(new Error(`ناقصته ${absent.length} صورة يشرح عليها: ${absent.slice(0, 12).map((n) => n.raw + (n.at ? ` (صفحة ${n.at} في الكتاب)` : "")).join("، ")}`), { figs: true });
  const figNote = async (did) => { const l = (await kv("figBooks").catch(() => null)) || {}; l[numOf(stem)] = { ...(did === "audio" && (l[numOf(stem)] || {}).sound ? { sound: true } : {}), at: Date.now(), did, again: needs.filter((n) => n.state === "again" || n.state === "page").length, gone: gone.map((n) => n.raw).slice(0, 40) }; await kv("figBooks", l); };
  // 3.39: a new PDF that lost much of what the last one had does not take its place
  // 3.42: only figures with a number count: the scraps that used to come along by the hundred (book 41) are no loss
  const isNum = (id) => !/^p\d+-\d+$/.test(id), numbered = report.placed.filter(isNum).length, was = s.report, lostWas = +((/ما عرفت (\d+) علامة/.exec(await readText(dir, REPORT) || "") || [])[1] || 0);
  const before = was && (was.named != null ? was.named : report.unknown.length > lostWas + 10 ? numbered + report.unknown.length - lostWas : 0);   // a report from before 3.42 has no count of its own: more figures not found than last time tells
  if (!anyway && before > 5 && (numbered < 0.7 * before || was.named == null)) throw new Error(`الملخص الجديد فيه ${numbered} صورة مرقمة والقديم ${before}، فخليت القديم`);
  const name = stem + core.SHORT_SUFFIX + ".pdf"; saving = !only;
  if (only) {   // 3.46: the PDF alone; its finished audio stays and only learns where the new pages start
    setLive(stem, "ملف الـPDF بس: أطابق صفحاته مع الصوت الموجود…", 0.97);
    const fin = await sub(root, FINAL), vn = stem + core.SHORT_SUFFIX + ".vrbook", vf = await read(fin, vn), head = await rep.readHead(vf), doc = await openPdf(bytes.slice());
    const t = await tts.pdfText(doc, titleOf(stem)), m = rep.newPages(head.text, t.text, t.pages), f = await rep.follows(doc, head, m.pages, await import("../follow/map.js?v=20270101g")); await doc.destroy();
    const said = `كلام الصوت في الملف الجديد ${(m.share * 100).toFixed(1)}%، والجمل تنلقى في صفحاتها ${(f.share * 100).toFixed(1)}% من ${f.all}`;
    if (m.share < 0.97 || f.share < 0.93) throw new Error("الملف الجديد ما يمشي مع صوته، فخليت القديم. " + said + (f.bad.length ? ` [${f.bad.slice(0, 12).join(" ")}]` : ""));
    saving = true; await write(fin, name, bytes); await write(fin, vn, await rep.withPages(vf, m.pages));
    await update(stem, (x) => { x.report = { ...x.report, pages: report.pages, figures: figures.length, placed: report.placed.length, named: numbered }; x.repdf = Date.now(); });
    await driveForce(name); await driveForce(vn); syncDrive(); setLive(stem, null); await figNote("pdf");
    return { said: said + `، الصور ${numbered} مرقمة من ${report.placed.length}، وما انلقى ${report.unknown.length}` + (f.bad.length ? ` [${f.bad.slice(0, 12).join(" ")}]` : "") };
  }
  await write(await sub(root, FINAL), name, bytes);
  if (report.unknown.length) await cause(stem, "صور ما لقيتها في الكتاب", `${report.unknown.length} من ${report.unknown.length + report.placed.length}: ${report.unknown.slice(0, 12).join("، ")}`);
  if (draft) { await write(dir, REPLIES, draft); await dir.removeEntry(DRAFT).catch(() => {}); }   // the corrected replies take the old ones' place only now
  // 3.42: audio that is being made from the PDF this one replaces stops and starts over: the reading page needs the two to match page by page
  { const a = await kv("audio").catch(() => null); if (a && a.stem === stem) { stale.add(stem); if (!audioBusy) { stale.delete(stem); await dropAudio(stem); } } else await dropAudio(stem); }
  await driveForce(name);
  syncDrive(); await figNote("audio");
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
    Object.assign(x, { status: NO_AUDIO ? "done" : "built", toBuild: 0, built: Date.now(), note: missing.length ? `أجزاء ناقصة: ${missing.join("، ")}` : "",
      report: { pages: report.pages, figures: figures.length, placed: report.placed.length, named: numbered, math: report.mathOk, mathFailed: report.mathFailed.length } });
  });
  if (s.job) fire("bsum:forget", s.job);
  setLive(stem, null);
  return [];
}

// -------------------------------------------------------------- quality --
// 3.23 (his decisions, Dec 29): nothing goes to audio or Drive unless it is whole and right. When the replies
// are in: 1) a part that is missing is asked for again; 2) Gemini compares every part with its own pages in
// a chat that did not write it (review.js), and what is wrong is replaced; 3) an equation that won't draw is
// written again. What still fails after a few tries stops that book alone, with the reason, and he is told.
// A «run» is a small job for the Gemini tabs over some parts of a book: s.run = {id, kind, map: [part numbers]}.
const DRAFT = "ردود مصححة.txt", REVIEW = "مراجعة المحتوى.txt", TRIES = 3;
const joinParts = (o) => Object.keys(o).map(Number).sort((a, b) => a - b).map((k) => o[k]).join("\n\n") + "\n";
const repliesOf = async (dir) => splitByPart(await readText(dir, DRAFT) || await readText(dir, REPLIES) || "");
async function cause(stem, at, why) { const l = ((await kv("causes").catch(() => null)) || []).slice(-199); l.push({ t: Date.now(), stem, at, why: String(why).slice(0, 400) }); await kv("causes", l); }

const RUNS = 18;   // 3.39 (his word, Dec 31: 66 must not happen again, nor anything like it): repairs of one book in all, whatever they are for. A book that needs no more than its checks uses 2 to 6
async function startRun(stem, kind, ks, extra) {
  { const x = await loadState(stem); if ((x.runs || 0) >= RUNS) return hold(stem, "تكرار", `رجع لجيميناي ${RUNS} مرة وما ثبت. وقفته هو بس، وأجزاؤه محفوظة`); }
  const s = await loadState(stem), dir = await workDir(stem), got = await repliesOf(dir), texts = [];
  for (const f of s.files) texts.push(await readText(dir, f) || "");
  const pls = ks.map((k) => s.plan.find((p) => p.index === k)).filter(Boolean), id = "run-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  let msgs, files;
  if (kind === "sum") {
    msgs = core.messages(stem, pls.map((p, i) => ({ ...p, index: i + 1 })), s.total, 1, core.cfgFor(s.mode), s.mode);
    files = rev.fileFor(stem, texts, pls);
  } else {
    msgs = pls.map((p, i) => (kind === "settle" ? rev.settleAsk(i + 1, stem, p.start + 1, p.end + 1, s.check.parts[p.index].left || []) : kind === "check" ? rev.checkAsk(i + 1, stem, p.start + 1, p.end + 1, ((s.check && s.check.parts[p.index]) || {}).round || 0) : rev.mathAsk(i + 1, stem, p.start + 1, p.end + 1, extra[p.index], got[p.index] || "")));
    files = rev.fileFor(stem, texts, pls.map((p) => ({ ...p, add: kind === "math" ? "" : rev.summaryBlock(got[p.index]) })));
  }
  if (!files[0].text.trim()) throw new Error("ملفات نص الكتاب مو موجودة في «" + WORK + "»");
  await update(stem, (x) => { Object.assign(x, { status: "gemini", note: "", toBuild: 0, runs: (x.runs || 0) + 1, run: { id, kind, map: pls.map((p) => p.index), n: 0, eqs: extra || null, t: Date.now() }, gem: { state: "queued", t: Date.now() } }); });
  if (FAKE) return void setTimeout(() => fakeAnswer(stem, id, kind, pls, msgs).catch(console.error), 50);
  // a new book's own check goes before other work in Gemini; an old summary's check waits its turn, but for the two he hears next
  fire("bsum:send", { id, stem, parts: msgs, files, created: Date.now(), auto: true, front: !s.audit || numOf(stem) <= AUDIT_FIRST, kind: kind === "check" ? "check" : "write" });
}
/** News of a run from the Gemini tabs. */
async function onRun(p) {
  let ended = null;
  const kept = await update(p.stem, (s) => {
    if (!s.run || s.run.id !== p.id || s.status !== "gemini") { if (["done", "failed", "stopped"].includes(p.state) && (!s.run || s.run.id !== p.id)) fire("bsum:forget", p.id); return false; }   // a run nobody waits for doesn't stay behind
    s.run.n = Object.keys(p.got || {}).length;
    s.gem = { state: p.state, k: p.k, n: p.n, until: p.until || null, note: p.note || "", t: Date.now() };
    if (p.state === "stopped") { Object.assign(s, { status: "failed", failedAt: "hold", note: "انلغى في جيميناي", run: null }); return; }
    if (["done", "failed"].includes(p.state)) { ended = s.run; }
  }).catch(() => null);
  if (ended) try { await locked(() => endRun(p, ended)); } catch (e) { console.error(e); ended = null; }
  if (!kept || (["done", "failed"].includes(p.state) && !ended)) savedSig.delete(p.stem);
  poke(); paintSoon();
}
async function endRun(p, run) {
  const stem = p.stem, s = await loadState(stem), dir = await workDir(stem); if (!s || !s.run || s.run.id !== run.id) return;
  const got = await repliesOf(dir), before = { ...got }, log = [], say1 = p.state === "failed" ? p.note || "جيميناي ما كمّل" : "";
  let touched = false; const cut = new Set();
  for (const [i, v] of Object.entries(p.got || {})) {
    const k = run.map[i - 1], t = v && v.text; if (!k || !t) continue;
    if (run.kind === "sum") {
      const pl = s.plan.find((x) => x.index === k);
      const one = splitByPart(t)[i]; if (!one) continue;
      got[k] = one.replace(/\[\[\s*PART\s+\d+/i, `[[PART ${k}`).replace(/\[\[\s*END\s+PART\s+\d+[^\]]*\]\]/i, pl.finished ? `[[END PART ${k} | BOOK FINISHED]]` : `[[END PART ${k} | NEXT PAGE ${pl.end + 2}]]`);
      if (s.check && s.check.parts[k]) { delete s.check.parts[k]; s.check.done = 0; }   // 3.35: a part written again is a new text: Gemini compares it with its pages like the others
      touched = true;
    } else if (run.kind === "check") {
      const c = s.check.parts[k] = s.check.parts[k] || { round: 0, found: 0, fixed: 0 }, r = rev.readCheck(t); c.round++;
      if (!r) { c.left = ["رد المراجعة ما انفهم"]; continue; }
      c.left = []; c.ok = r.ok;
      let text = got[k] || "", bad = 0;
      for (const e of r.errors) {
        // two looks that undo each other don't settle anything: that one is left for him
        const back = (c.done || []).some((d) => d.was === e.now && d.now === e.was), fixed = back || /^#{1,4}\s[^\n]*$/.test(e.was.trim()) ? null : rev.mend(text, e), harm = fixed != null ? rev.broken(text, fixed, k) : null, next = harm ? null : fixed;   // 3.39: a correction that would take a figure, a marker or half the part with it does not go in
        if (/^#{1,4}\s[^\n]*$/.test(e.was.trim())) continue;   // 3.50: a heading alone is no error (book 11 had six turned into the same one)
        if (next == null) { bad++; c.left.push(`صفحة ${e.p}: ${e.why}`); } else { text = next; c.fixed++; (c.done = c.done || []).push({ was: e.was, now: e.now }); touched = true; }
        log.push(`الجزء ${k}، صفحة ${e.p}، مرة ${c.round}${next == null ? (back ? " (رجع عن تصحيح قبله)" : harm ? ` (ما حطيته، ${harm})` : " (ما قدرت أحطه)") : ""}\nكان: ${e.was}\nصار: ${e.now}\nالسبب: ${e.why}\n`);
      }
      const heads = r.errors.filter((e) => /^#{1,4}\s[^\n]*$/.test(e.was.trim())).length; c.found += r.errors.length - heads; c.last = r.errors.length - heads; c.bad = bad; if (!c.last) c.ok = true;
      const past = bad > 2 && got[k + 1] && rev.overrun(text, r.errors);   // 3.48: the part ran on into the next one's pages: that end goes, the next part tells it
      if (past) { text = past.text; c.last -= past.n; c.bad -= past.n; c.fixed += past.n; c.left = c.bad > 0 ? c.left.slice(0, c.bad) : []; cut.add(String(k)); touched = true; log.push(`الجزء ${k}: شلت آخره، لأنه كان يحكي عن صفحات الجزء ${k + 1} وهي مشروحة هناك\n`); }
      got[k] = text;
    } else if (run.kind === "settle") {
      // 3.30: the whole part comes back written right; it is taken only when it is still the same summary
      const c = s.check.parts[k], pl = s.plan.find((x) => x.index === k), one = splitByPart(t)[i], why = one ? rev.sameSummary(got[k] || "", one) : "الرد ناقص";
      c.settled = why ? 2 : 1;
      if (why) { log.push(`الجزء ${k}: كتبه جيميناي من جديد وما أخذته، ${why}\n`); continue; }
      got[k] = `[[PART ${k} | PAGES ${pl.start + 1}-${pl.end + 1}]]\n\n${rev.bare(one)}\n\n` + (pl.finished ? `[[END PART ${k} | BOOK FINISHED]]` : `[[END PART ${k} | NEXT PAGE ${pl.end + 2}]]`);
      log.push(`الجزء ${k}: كتبه جيميناي من جديد عشان هالنقاط ما ثبتت: ${(c.left || []).join("، ") || "كل مرة تلقى غلط جديد"}\n`);
      Object.assign(c, { round: rev.ROUNDS - 1, left: [], bad: 0, ok: false, done: [] }); touched = true;
    } else {
      const ans = rev.readMath(t); await loadMath();
      for (const [n, tex] of (run.eqs[k] || []).entries()) {
        const now = ans[n + 1], none = rev.blankEq(tex) != null && /^NONE\b/i.test(now || ""); if (!now || !none && !(await drawsMath(now))) continue;
        const next = rev.swapEq(got[k] || "", tex, now); if (next != null) { got[k] = next; touched = true; log.push(`الجزء ${k}: معادلة ما كانت تنرسم\nكان: ${tex}\nصار: ${now}\n`); }
      }
    }
  }
  // 3.35: a correction that broke its part is taken back, so no slip of this tool can send a part to be written again
  if (run.kind !== "sum") for (const k of Object.keys(got)) {
    const why = before[k] && got[k] !== before[k] && !cut.has(k) && rev.broken(before[k], got[k], k); if (!why) continue;
    got[k] = before[k]; log.push(`الجزء ${k}: رجّعته مثل ما كان، لأن التصحيح خربه (${why})\n`); await cause(stem, "تصحيح خرب جزء، رجّعته", `الجزء ${k}: ${why}`);
  }
  if (FAKE === "lose" && !window.__lost) { window.__lost = 1; delete got[2]; touched = true; }
  if (touched) await write(dir, DRAFT, joinParts(got));
  if (log.length) await write(dir, REVIEW, ((await readText(dir, REVIEW)) || "") + log.join("\n") + "\n");
  if (run.kind === "check") s.check.ms = (s.check.ms || 0) + Date.now() - run.t;
  if (say1) s.gemWhy = say1;
  Object.assign(s, { status: "replies", run: null, lost: 0, got: Object.fromEntries(Object.keys(got).map((k) => [k, { words: core.countWords(got[k]) }])), notBefore: say1 ? Date.now() + 5 * 60000 : 0 });
  await saveState(s); fire("bsum:forget", run.id);
}
const drawsMath = async (tex) => { try { const n = window.MathJax.tex2svg(tex, { display: true }); return !!n.querySelector("svg") && !n.querySelector(BAD_MATH); } catch (e) { return false; } };

/** This book stops here, before its audio and Drive; the others carry on. */
async function hold(stem, at, why) {
  await cause(stem, at, why);
  await update(stem, (s) => { Object.assign(s, { status: "failed", failedAt: "hold", note: why, run: null, toBuild: 0 }); });
  setLive(stem, null); tellHim(stem, why); poke(); paintSoon();
}
/** The replies are in: what this book still needs before its PDF. Quick: it asks Gemini for something, or marks the book ready to build. */
async function finishReplies(stem) {
  const s = await loadState(stem), dir = await workDir(stem), ready = () => update(stem, (x) => { x.toBuild = Date.now(); });
  if (s.mode === "audio" || s.force || s.noCheck) return void await ready();
  const got = await repliesOf(dir); let missing = s.plan.map((p) => p.index).filter((k) => !got[k] || !got[k].trim());
  if (missing.length && await exists(dir, DRAFT)) {   // 3.39: a part lost from the corrected copy comes back from the first one, and is only checked again. Nothing is written twice
    const first = splitByPart(await readText(dir, REPLIES) || ""), back = missing.filter((k) => first[k] && first[k].trim());
    if (back.length) {
      for (const k of back) got[k] = first[k];
      await write(dir, DRAFT, joinParts(got)); await cause(stem, "جزء طاح، رجّعته من نسخته الأولى", back.join("، "));
      await update(stem, (x) => { if (x.check) { for (const k of back) delete x.check.parts[k]; x.check.done = 0; } }); if (s.check) { for (const k of back) delete s.check.parts[k]; s.check.done = 0; }
      missing = missing.filter((k) => !back.includes(k));
    }
  }
  if (missing.length) {
    const n = (s.missTry || 0) + 1, why = `ناقصه ${missing.length === 1 ? "الجزء" : "الأجزاء"} ${missing.join("، ")}` + (s.gemWhy ? ` (${s.gemWhy.slice(0, 120)})` : "");
    if (n > TRIES) return hold(stem, "جزء ناقص", why);
    await cause(stem, "جزء ناقص، أعيده", why); await update(stem, (x) => { x.missTry = n; });
    return startRun(stem, "sum", missing);
  }
  if (!s.check) { s.check = { t: Date.now(), parts: {}, ms: 0 }; await update(stem, (x) => { x.check = s.check; }); await dir.removeEntry(REVIEW).catch(() => {}); }
  if (!s.check.done) {
    const c = s.check.parts;
    for (const [k, x] of Object.entries(c)) if (x.ok && !x.again && x.round < rev.ROUNDS && rev.REMARK.test(got[k] || "")) { x.ok = false; x.again = 1; x.left = []; }   // 3.28
    await update(stem, (x) => { x.check = s.check; });
    const open = s.plan.map((p) => p.index).filter((k) => !c[k] || !c[k].ok);
    const again = open.filter((k) => !c[k] || c[k].round < rev.ROUNDS), over = open.filter((k) => !again.includes(k));
    // at the last look a stray small correction that went in is fine; one that could not be settled is not
    // 3.30: a part written again after its looks passes when everything its last look found went in
    const stuck = over.filter((k) => c[k].bad || c[k].last > (c[k].settled === 1 ? 5 : 2) || c[k].left && c[k].left.length);
    // 3.30 (his ask, Dec 30: what is hard for the tool goes to Gemini): such a part no longer stops the book at once. Gemini writes it again with its pages, once.
    const hard = stuck.filter((k) => !c[k].settled);
    if (hard.length && !(s.gemWhy && (s.checkTry || 0) >= TRIES)) { await update(stem, (x) => { x.checkTry = s.gemWhy ? (s.checkTry || 0) + 1 : 0; x.gemWhy = ""; }); return startRun(stem, "settle", hard); }
    if (stuck.length) return hold(stem, "المحتوى", `المراجعة ما ثبتت على الجزء ${stuck.join(" و")}: ${stuck.flatMap((k) => c[k].left).slice(0, 2).join("، ") || "كل مرة تلقى غلط جديد"}`);
    if (s.gemWhy && again.length && (s.checkTry || 0) >= TRIES) return hold(stem, "المراجعة", s.gemWhy);
    if (again.length) { await update(stem, (x) => { x.checkTry = s.gemWhy ? (s.checkTry || 0) + 1 : 0; x.gemWhy = ""; }); return startRun(stem, "check", again); }
    const sum = (f) => Object.values(c).reduce((a, x) => a + (x[f] || 0), 0), st = (await kv("checkStats").catch(() => null)) || {};
    st[stem] = { parts: s.plan.length, found: sum("found"), fixed: sum("fixed"), looks: sum("round"), min: Math.round(s.check.ms / 60000), old: !!s.audit, at: Date.now() }; await kv("checkStats", st);
    await update(stem, (x) => { x.check.done = Date.now(); });
    if (s.audit && numOf(stem) <= AUDIT_FIRST) tellHim(stem, sum("fixed") ? `راجعته كله وصلّحت ${sum("fixed")}. أجهّز نسخته المصححة، والتفاصيل في صفحة المصنع.` : "راجعته كله وما فيه غلط. ملفاته مثل ما هي.", "كتاب خلصت مراجعته");
    if (s.audit && !sum("fixed")) { await update(stem, (x) => { Object.assign(x, { status: "done", audit: false }); }); return; }   // an old summary with nothing wrong stays as it is
  }
  if (s.audit) await dropAudio(stem);
  await ready();
}
/** The PDF itself. 3.30: in a lane of its own, so a big book being built never keeps Gemini waiting. */
async function buildNow(stem) {
  const s = await loadState(stem);
  if (s.mode === "audio" || s.force || s.noCheck) return void await build(stem, true);
  let bad; try { bad = await build(stem); } catch (e) { if (e && e.figs) return hold(stem, "صورة ناقصة", e.message); throw e; }
  if (!bad.length) return;
  const n = (s.mathTry || 0) + 1, by = {}; for (const b of bad) if (b.k) (by[b.k] = by[b.k] || []).push(b.tex);
  const say = (b) => { const no = rev.blankEq(b.tex); return no != null ? `معادلة رقم ${no} فاضية في الملخص` : b.tex.replace(/\s+/g, " "); };
  const why = `${bad.length} معادلة ما انرسمت: ${bad.map((b) => say(b).slice(0, 60)).slice(0, 2).join(" ، ")}`;
  if (n > TRIES || !Object.keys(by).length) return hold(stem, "معادلة", why);
  await cause(stem, "معادلة، أعيد كتابتها", bad.map((b) => say(b).slice(0, 120)).join(" | "));
  await update(stem, (x) => { x.mathTry = n; });
  return startRun(stem, "math", Object.keys(by).map(Number), by);
}
// Old summaries made before the check (his pick, Dec 29: 21 to 44). They go one at a time beside the new books;
// the old files stay as they are until the corrected ones take their place. kv «audit» = {from, to, then}: off when absent.
// 3.25: «then» is the next range. It starts by itself once every book of the first one came out checked and finished;
// a book that stopped there keeps it waiting, with the line at the top of the page.
const AUDIT_FIRST = 22;
/** 3.35: {list: [16, 17]} = these numbers in this order; {from, to} = a range. */
const auditOf = (a, books) => (a.list ? a.list.map((n) => books.find((b) => b.num === n)).filter(Boolean) : books.filter((b) => b.num >= a.from && b.num <= a.to));
async function auditNext(books) {
  const a = await kv("audit").catch(() => null); if (!a || books.some((x) => x.s && x.s.audit && !x.s.toBuild && x.s.status !== "failed" && x.s.status !== "done" && x.s.status !== "built")) return null;
  for (const b of auditOf(a, books)) {
    if (!b.s || b.s.status !== "done" || b.s.mode === "audio" || b.s.check || b.s.auditNo) continue;
    const s = await loadState(b.stem), dir = await workDir(b.stem), got = await repliesOf(dir);
    const texts = []; for (const f of (s && s.files) || []) texts.push(await readText(dir, f)); const ok = s && Array.isArray(s.plan) && s.plan.every((p) => got[p.index] && p.end >= p.start) && texts.length && texts.every(Boolean);
    if (!ok) { await update(b.stem, (x) => { x.auditNo = "ردوده أو نص كتابه مو محفوظة"; }); continue; }
    return b;
  }
  const first = a.then ? auditOf(a, books) : [];
  if (first.length && first.every((b) => b.s && b.s.status === "done" && (b.s.check || b.s.auditNo)) && first.some((b) => b.s.check)) { await kv("audit", a.then); poke(); paintSoon(); }
  return null;
}
// What he sees when a book stops: a line at the top of the page, the tab's title, and Chrome's own notice if he allowed it.
function tellHim(stem, why, title = "كتاب وقف") { try { if (window.Notification && Notification.permission === "granted") new Notification("مصنع الكتب: " + title, { body: `${stem}\n${why}`, tag: stem, requireInteraction: true }); } catch (e) { /* the line at the top is enough */ } }
const TITLE = document.title;
async function paintHeld(books) {
  const l = books.filter((b) => b.s && b.s.status === "failed"), box = $("held"), quiet = [["جيميناي", noGem], ["باحث الكتب", noFinder]].filter(([, t]) => t && Date.now() - t > 4 * 60000);   // 3.26: a page that went silent (closed, or put to sleep by Chrome) is said here; keepOpen opens it again
  const few = fewGem && !noGem && gemTabs && Date.now() - fewGem > 3 * 60000;
  box.classList.toggle("hide", !l.length && !quiet.length && !few); document.title = (l.length ? `⚠ ${l.length} وقف، ` : "") + TITLE;
  box.replaceChildren(...(l.length ? [el("b", { textContent: l.length === 1 ? "كتاب واحد وقف ويحتاجك. الباقي ماشي." : `${l.length} كتب وقفت وتحتاجك. الباقي ماشي.` }), ...l.map((b) => el("div", { textContent: `${b.stem}: ${b.s.note || "خطأ"}` }))] : []), ...quiet.map(([k, t]) => el("div", { textContent: `صفحة ${k} ساكتة من ${Math.round((Date.now() - t) / 60000)} دقيقة. أفتح لك وحدة جديدة لحالي، ولو ما فتحت افتحها أنت.` })));
  if (few) {   // 3.33
    const x = el("button", { textContent: "افتح نافذة جيميناي" }); x.onclick = openGemini;
    box.append(el("div", { textContent: `جيميناي شغال في ${gemTabs} من ${wantTabs()} نوافذ.` + (resting ? " فيه نافذة ما رفعت ملفاتها، ترتاح 20 دقيقة وترجع لحالها." : " افتح الباقي من هنا، وتقدر تصغّرها.") }), x);
  }
  if (l.length && window.Notification && Notification.permission === "default") { const x = el("button", { textContent: "نبهني من المتصفح لو وقف كتاب" }); x.onclick = () => Notification.requestPermission().then(() => paintSoon()); box.append(x); }
  const all = (await kv("checkStats").catch(() => null)) || {}; await paintReviewed(books, all).catch((e) => console.warn(e));
  const st = Object.values(all), sum = (f) => st.reduce((a, x) => a + (x[f] || 0), 0), cs = (await kv("causes").catch(() => null)) || [];
  $("checked").textContent = st.length ? `راجعت محتوى ${st.length} كتاب مع صفحاته: لقيت ${sum("found")} غلط وصلّحت ${sum("fixed")}. متوسط المراجعة ${Math.round(sum("min") / st.length)} دقيقة للكتاب.` : "";
  {   // 3.52: where the figures stand
    const f = (await kv("figBooks").catch(() => null)) || {}, e = Object.entries(f), l = (d, t) => { const g = e.filter(([n, x]) => d(x, n)).map(([n]) => n); return g.length ? `${t}: ${g.join("، ")}.` : ""; };
    const lines = e.length ? [`صور الكتب: تأكدت من ${e.length} كتاب إن كل صورة يشرح عليها موجودة.`, l((x) => ["pdf", "audio"].includes(x.did) && x.again, "رجعت لها صور كانت ناقصة"), l((x, n) => x.sound && books.some((b) => b.num === +n && b.s && b.s.status !== "done"), "صوتها ينعاد مع صورها"), ...e.filter(([, x]) => x.did === "missing").map(([n, x]) => `كتاب ${n} للحين ناقصه: ${(x.out || []).join("، ") || x.why}`), l((x) => (x.gone || []).length, "فيها أرقام صور الكتاب الأصلي نفسه ما فيه رسمتها")].filter(Boolean) : [];
    $("figSaid").classList.toggle("hide", !lines.length); $("figSaid").replaceChildren(...lines.map((t) => el("div", { className: /للحين ناقصه/.test(t) ? "bad" : "muted", textContent: t })));
  }
  $("causesBox").classList.toggle("hide", !cs.length); $("causesN").textContent = `(${cs.length})`;
  $("causes").replaceChildren(...cs.slice(-40).reverse().map((c) => el("div", { className: "muted", textContent: `${new Date(c.t).toLocaleString("ar", { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" })}، ${c.stem}، ${c.at}: ${c.why}` })));
}

/** 3.25: every checked book on a line of its own (how many mistakes, how many fixed, where its files are), and what was wrong opens under it. */
const openRev = new Set(); let revSig = "";
// 3.39 (his ask, Dec 31): the panel folds under a small arrow, and stays the way he left it
{ const d = $("reviewFold"); d.open = localStorage.getItem("bsum_rev_open") === "1"; d.ontoggle = () => localStorage.setItem("bsum_rev_open", d.open ? "1" : "0"); }
async function paintReviewed(books, all) {
  const a = await kv("audit").catch(() => null), g = a && (a.then || a), in44 = g ? auditOf(g, books) : [];
  const checked = in44.filter((b) => all[b.stem]), now = books.find((b) => b.s && b.s.audit && ["replies", "gemini"].includes(b.s.status)), rows = Object.entries(all).sort((x, y) => numOf(x[0]) - numOf(y[0]));
  const state = (stem, x) => {
    const b = books.find((k) => k.stem === stem), s = b && b.s;
    if (!x.fixed) return x.old ? "ما فيه غلط، وملفاته مثل ما هي" : "ما فيه غلط";
    if (s && s.status === "failed") return "وقف: " + (s.note || "");
    return !s || s.status === "done" ? "نسخته المصححة جاهزة" : "أجهّز نسخته المصححة";
  };
  const lines = rows.map(([stem, x]) => [stem, `${titleNum(stem)}: لقيت ${x.found} غلط وصلّحت ${x.fixed}. ${state(stem, x)}.`, x.min]);
  const top = [];
  if (in44.length) top.push(`ملخصاتك القديمة ${g.list ? g.list.join("، ") : `من ${g.from} إلى ${g.to}`}: راجعت ${checked.length} من ${in44.length}.` + (a.then ? ` تبدأ لحالها أول ما تخلص مراجعة الكتاب ${a.from}.` : ""));
  const skipped = in44.filter((b) => b.s && b.s.auditNo && !all[b.stem]); if (skipped.length) top.push(`ما قدرت أراجع ${skipped.map((b) => b.num).join("، ")}: نصها مو محفوظ.`);
  if (now) top.push(`الحين أراجع ${titleNum(now.stem)}.`);
  const sig = JSON.stringify([top, lines]); if (sig === revSig) return; revSig = sig;
  $("reviewPanel").classList.toggle("hide", !top.length && !lines.length);
  $("reviewSum").textContent = `راجعت ${lines.length} كتاب` + (now ? `، والحين أراجع ${now.num}` : "") + (in44.length > checked.length ? `، وباقي ${in44.length - checked.length} من القديمة` : "");
  $("reviewed").replaceChildren(...top.map((t) => el("div", { className: "muted", textContent: t })), ...lines.map(([stem, t, min]) => {
    const d = el("details"), pre = el("div", { className: "muted" }); pre.style.cssText = "white-space:pre-wrap;overflow-wrap:anywhere;max-height:420px;overflow:auto"; pre.dir = "auto";
    const fill = async () => { const dir = await workDir(stem, false).catch(() => null); pre.textContent = `أخذت المراجعة ${min} دقيقة.\n\n` + ((dir && (await readText(dir, REVIEW))) || "ما فيه شي تغيّر."); };
    d.append(el("summary", { textContent: t }), pre); d.open = openRev.has(stem); if (d.open) fill();
    d.ontoggle = () => { if (d.open) { openRev.add(stem); fill(); } else openRev.delete(stem); }; return d;
  }));
}
const titleNum = (stem) => (Number.isFinite(numOf(stem)) ? numOf(stem) + ". " : "") + titleOf(stem);

// ---------------------------------------------------------------- audio --
const audioMode = () => (tts.superMode() ? "super" : tts.lightMode() ? "light" + tts.lightPower() : tts.gameMode() ? "game" : "normal");
// 3.57: a short rest for the audio while a faster engine is timed on his card (a time in localStorage «bsum.holdAudio»,
// at most 20 minutes ahead, so a forgotten one ends by itself): it stops after its sentence and carries on from there
const audioHeld = () => { try { const d = +localStorage.getItem("bsum.holdAudio") - Date.now(); return d > 0 && d < 20 * 60000; } catch (e) { return false; } };
let audioBusy = false;
async function makeAudio(stem) {
  audioBusy = true;
  try {
    return await makeAudio0(stem).catch(async (e) => { if (!/^audio piece \d+ missing/.test((e && e.message) || "")) throw e; await dropAudio(stem); return makeAudio0(stem); });   // 3.34: a piece that is gone means this audio starts over, not that the book stops
  } finally { audioBusy = false; }
}
const stale = new Set();
async function makeAudio0(stem) {
  const short = stem + core.SHORT_SUFFIX;
  let j = await kv("audio").catch(() => null);
  if (j && j.stem !== stem) {   // 3.50: another book's audio is put aside with its pieces and goes on later from the same sentence
    const aside = (await kv("audioAside").catch(() => null)) || {};
    if (j.next > 0) { aside[j.stem] = j; await kv("audioAside", aside); await kv("audio", null); } else await dropAudio(j.stem);
    j = null;
  }
  if (!j) {
    const aside = (await kv("audioAside").catch(() => null)) || {};
    if (aside[stem]) { j = aside[stem]; await kv("audio", j); delete aside[stem]; await kv("audioAside", aside); }
  }
  if (!j) {
    setLive(stem, "أجهّز نص الصوت…", 0);
    const data = new Uint8Array(await (await read(await sub(root, FINAL), short + ".pdf")).arrayBuffer());
    const pdf = await openPdf(data);
    const { text, pages } = await tts.pdfText(pdf, titleOf(stem));
    await pdf.destroy();
    if (tts.isArabic(text)) {
      await update(stem, (s) => { s.status = "done"; s.note = "بدون صوت: الملخص عربي والصوت الطبيعي إنجليزي بس"; });
      return setLive(stem, null);
    }
    await dropAudio(stem);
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
    shouldStop: () => !factoryOn || audioHeld() || audioMode() !== mode || !!selfUpd || stale.has(stem) || giveWay === stem,
  });
  if (stale.delete(stem)) { await dropAudio(stem); return setLive(stem, null); }
  if (!blob) { giveWay = ""; return setLive(stem, null); }       // factory stopped, or it gave way; carries on later
  await write(await sub(root, FINAL), short + ".vrbook", blob);
  await driveForce(short + ".vrbook");
  await dropAudio(stem);
  await update(stem, (s) => { s.status = "done"; s.audioMB = +(blob.size / 1048576).toFixed(1); });
  setLive(stem, null);
  syncDrive().catch((e) => console.error(e));
}

// ------------------------------------------------------------ delivery --
// Finished books go to one place more, names untouched: a copy in Google Drive,
// <picked folder>/«ملخص الكتب»/«الكتب النهائية»/.
const DRIVE_TOP = "ملخص الكتب", finished = (n) => / Short\.(pdf|vrbook)$/i.test(n);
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
async function doing(tag, p) { tts.stats.doing.add(tag); try { return await p; } finally { tts.stats.doing.delete(tag); if (tag === "pdf") saving = false; } }
/** 3.23 (his ask, Dec 29): a book's PDF and audio go up together, so a book still being made sends nothing yet. One without audio is «done» when its PDF is. */
async function making() { return new Set((await queue().catch(() => [])).filter((b) => b.s && b.s.status !== "done").map((b) => b.stem)); }
/** Finished files that have not arrived, PDF before its audio, in number order. */
async function driveLeft() {
  const wait = await making(), fin = await sub(root, FINAL), sent = await sentRec(), force = new Set((await kv("driveForce").catch(() => null)) || []), out = [];
  for await (const [name, h] of fin.entries()) if (h.kind === "file" && finished(name) && !wait.has(name.replace(/ Short\.(pdf|vrbook)$/i, ""))) { const f = await h.getFile(); if (f.size && (!sent[name] || sent[name].size !== f.size || force.has(name))) out.push({ name, size: f.size, force: force.has(name) }); }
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

// 3.51 (his ask, Dec 31): nothing goes on the voice reader's shelf on this computer any more; he opens there only what he picks himself.
if (TEST) window.__bsumDeliver = { syncDrive };

// -------------------------------------------------------------- factory --
let factoryOn = false, lanes = 0, waiters = [];
function poke() { const w = waiters; waiters = []; for (const f of w) f(); }
const nap = (ms) => new Promise((r) => { const go = () => { clearTimeout(t); r(); }; const t = setTimeout(() => { waiters = waiters.filter((x) => x !== go); r(); }, ms); waiters.push(go); });

async function fail(stem, at, e) {
  console.error(e);
  await update(stem, (s) => { s.status = "failed"; s.toBuild = 0; s.failedAt = at; s.note = (e && e.message) || String(e); });
  setLive(stem, null);
}

async function directNext(books) {
  const modes = (await kv("modes").catch(() => null)) || {}, sugg = (await kv("suggest").catch(() => null)) || {};
  return books.find((x) => !x.s && (modes[x.stem] || (sugg[x.stem] || {}).mode) === "audio") || null;
}
// 3.30 (his report, Dec 30): one lane did it all in turn: it read the next book, handed work to Gemini, started the
// checks and built the PDFs, so while book 47 was built (94 minutes) Gemini had nothing to do. Now each has its own
// lane: planLane reads one book ahead, handLane only hands over and takes back (seconds), buildLane builds.
const OUT = () => (FAKE || !bridge || older(bridge, "3.6.0") ? 1 : older(bridge, "3.8.0") ? 2 : 3);   // books being written at once; the third only gets what the first two leave
const writing = (books) => books.filter((x) => x.s && x.s.status === "gemini" && !x.s.run).length;
async function planLane() {
  while (factoryOn) {
    if (selfUpd) { await nap(5000); continue; }
    const books = await queue().catch(() => []), ahead = books.filter((x) => x.s && x.s.status === "planned").length;
    const b = (!ahead && books.find((x) => !x.s)) || await directNext(books);
    if (!b) { await nap(30000); continue; }
    try { await doing("plan", plan(b)); poke(); } catch (e) { await fail(b.stem, "plan", e); }
  }
}
/** A step that shows no movement for 20 minutes is given up, so the books behind it go on. */
function notStuck(stem, p) {
  moved[stem] = Date.now(); let t = 0;
  const watch = new Promise((_, no) => { t = setInterval2(() => { if (Date.now() - moved[stem] > 20 * 60000) no(new Error("بناء الـPDF وقف وما عاد يتحرك 20 دقيقة")); }, 30000); });
  return Promise.race([p, watch]).finally(() => clearInterval2(t));
}
const setInterval2 = window.setInterval.bind(window), clearInterval2 = window.clearInterval.bind(window);
/** 3.46: finished books whose PDF alone is made again: kv «repdf» = their numbers; what came of each stays in «repdfSaid». A book that can't be is left as it is. */
async function onlyPdf() {
  const l = (await kv("repdf").catch(() => null)) || []; if (!l.length) return false;
  const next = (await kv("audioFirst").catch(() => null)) || []; if (next.length && (await queue().catch(() => [])).some((x) => next.includes(x.num) && x.s && !["done", "failed"].includes(x.s.status))) return false;   // 3.49: what he reads next comes first
  const b = (await queue().catch(() => [])).find((x) => x.num === l[0]), said = (await kv("repdfSaid").catch(() => null)) || {};
  if (!b || !b.s || b.s.status !== "done") said[l[0]] = "ما هو كتاب مخلّص الحين";
  else try { const o = await doing("pdf", notStuck(b.stem, build(b.stem, false, true))); said[l[0]] = Array.isArray(o) ? "معادلة ما انرسمت، فخليته مثل ما هو: " + o.map((x) => x.tex.slice(0, 60)).join(" | ").slice(0, 200) : "تم. " + o.said; } catch (e) { setLive(b.stem, null); said[l[0]] = "ما تغيّر: " + ((e && e.message) || e); }
  await kv("repdfSaid", said); await kv("repdf", ((await kv("repdf").catch(() => null)) || []).filter((n) => n !== l[0])); poke(); return true;
}
/**
 * 3.52 (his rule, Dec 31: a picture the author explains on must be there): finished books are gone through once, by number, when
 * nothing else is being built. Only the figures their PDF lacks are looked for; when the book has them the PDF is made again, and
 * its audio too when the old one doesn't fit any more. What came out stands in kv «figBooks» = {number: {did, again, gone}}.
 */
async function figLack(b) {
  const dir = await workDir(b.stem, false).catch(() => null), text = dir && (await readText(dir, DRAFT) || await readText(dir, REPLIES)); if (!text) return null;
  const has = new Set(), old = (/ما عرفت \d+ علامة: ([^\n]*)/.exec(await readText(dir, REPORT) || "") || [])[1] || "", unk = new Set(old.split("، "));
  const done = await openPdf(new Uint8Array(await (await read(await sub(root, FINAL), b.stem + core.SHORT_SUFFIX + ".pdf")).arrayBuffer()));
  for (let p = 1; p <= done.numPages; p++) { const g = await done.getPage(p); for (const l of textLines((await g.getTextContent()).items, 842, g.view)) { const m = l.size > 8.6 && l.size < 10.4 && /^\s*[\[(]?\s*(?:Figure|FIGURE|Fig\.?|FIG\.?|Plate|PLATE)?\s*((?:[A-Z]{1,2}[.\-–]?)?\d+[A-Z]?(?:\s?[.\-–]\s?(?:\d+[A-Z]?|[A-Z]\d*(?![A-Za-z]))|\.[a-z](?![A-Za-z0-9]))*[a-h]?)/.exec(l.text); if (m) has.add(m[1].replace(/\s/g, "").replace(/[–-]/g, ".")); } g.cleanup(); }
  await done.destroy();
  const pdf = await openPdf(await bookData(b.s.book || b.stem + ".pdf")); try {
    const book = await readBook(pdf), needs = needsOf(core.resolvePages(core.splitReplies(text), book).map((p) => ({ ...p, clean: p.clean || core.cleanReply(p.text, b.stem + ".pdf") })));
    const lack = needs.filter((n) => (n.id ? ![...has].some((h) => sameFig(n.id, h)) : unk.has(n.raw))); if (!lack.length) return [];
    await rescue(lack, [], book, { look: pageLook(pdf, (a, c) => el("canvas", { width: a, height: c })) }); return lack;
  } finally { await pdf.destroy(); }
}
const FIG_V = "3.53";   // goes up when the search for figures gets better: books it stopped, or that still lacked one, get one more try by themselves
async function figHeld(books) {
  const all = (books || await queue().catch(() => [])).filter((x) => x.s && x.s.status === "failed"), small = (l) => l.sort((a, b) => (a.s.pages || 0) - (b.s.pages || 0))[0];   // the small ones first
  const held = small(all.filter((x) => x.s.failedAt === "hold" && /^ناقصته \d+ صورة/.test(x.s.note || "") && x.s.figTry !== FIG_V));
  // 3.56: a build that hung (58: its pictures filled the memory) tries once more with the version that fixed it
  const hung = held ? null : small(all.filter((x) => x.s.failedAt === "build" && /وما عاد يتحرك 20 دقيقة/.test(x.s.note || "") && !x.s.hungTry));
  const b = held || hung; if (!b) return false;
  await update(b.stem, (x) => { Object.assign(x, { status: "replies", note: "", failedAt: null, toBuild: Date.now() }, held ? { figTry: FIG_V } : { hungTry: 1 }); }); poke(); return true;
}
async function figNext() {
  const seen = (await kv("figBooks").catch(() => null)) || {}, first = (await kv("audioFirst").catch(() => null)) || []; await ticks.load();
  const books = await queue().catch(() => []); if (first.length && books.some((x) => first.includes(x.num) && x.s && !["done", "failed"].includes(x.s.status))) return false;
  if (await figHeld(books)) return true;
  for (const k of Object.keys(seen)) if (seen[k].did === "missing" && seen[k].v !== FIG_V) delete seen[k];
  const titles = new Map((((await kv("chainList").catch(() => null)) || {}).rows || []).map((r) => [r.n, r.t]));
  const now = await kv("audio").catch(() => null);   // the book being read out now is left alone; its turn comes when its audio is whole
  const b = books.find((x) => x.s && !(now && now.stem === x.stem) && ["built", "done"].includes(x.s.status) && x.s.mode !== "audio" && x.num !== Infinity && !seen[x.num] && !ticks.isRead(x.num, titles.get(x.num) || titleOf(x.stem))); if (!b) return false;
  const note = async (o) => { const l = (await kv("figBooks").catch(() => null)) || {}; l[b.num] = { at: Date.now(), v: FIG_V, ...o }; await kv("figBooks", l); };
  try {
    const lack = await doing("pdf", notStuck(b.stem, figLack(b))); if (!lack) { await note({ did: "none" }); return true; }
    const can = lack.filter((n) => n.state === "again" || n.state === "page"), out = lack.filter((n) => n.state === "missing").map((n) => n.raw + (n.at ? ` (صفحة ${n.at})` : "")), gone = lack.filter((n) => n.state === "gone").map((n) => n.raw).slice(0, 40);
    if (!can.length) { await note({ did: out.length ? "missing" : "ok", out, gone }); return true; }
    if (b.s.status === "built") { await update(b.stem, (x) => { x.status = "replies"; x.toBuild = Date.now(); }); await note({ did: "audio", again: can.length, gone }); return true; }   // its audio isn't made yet: the PDF first
    const o = await doing("pdf", notStuck(b.stem, build(b.stem, false, true))).catch((e) => e);
    if (o instanceof Error && /ما يمشي مع صوته/.test(o.message)) { setLive(b.stem, null); await update(b.stem, (x) => { x.status = "replies"; x.toBuild = Date.now(); }); await note({ did: "audio", again: can.length, gone, sound: true }); }
    else if (o instanceof Error || Array.isArray(o)) { setLive(b.stem, null); await note({ did: "missing", out: o.figs ? out.length ? out : [o.message.slice(0, 200)] : can.map((n) => n.raw), why: Array.isArray(o) ? "معادلة ما انرسمت" : o.message.slice(0, 200) }); }
  } catch (e) { console.warn("figNext:", e); setLive(b.stem, null); await note({ did: "missing", out: [], why: String((e && e.message) || e).slice(0, 200) }); }
  poke(); return true;
}
let building = null;
async function buildLane() {
  while (factoryOn) {
    if (selfUpd || updSoon) { await nap(5000); continue; }
    const wait = (await queue().catch(() => [])).filter((x) => x.s && x.s.status === "replies" && x.s.toBuild), cut = localStorage.getItem(CUT_KEY); let b = wait.find((x) => x.stem !== cut);
    if (!b && wait.length) { if (await figHeld().catch(() => false)) continue; b = wait[0]; }   // the slow one waits for the small ones that stopped
    if (!b) { if (!await onlyPdf() && !await figNext()) await nap(30000); continue; }
    building = b.stem;
    try { await doing("pdf", notStuck(b.stem, buildNow(b.stem))); } catch (e) { await fail(b.stem, "build", e); }
    building = null; if (cut === b.stem) localStorage.removeItem(CUT_KEY);
    poke();
  }
}
/** Books that stopped only because a part's check would not settle, before 3.30 had Gemini write such a part again. */
const unsettled = (x) => x.s && x.s.status === "failed" && x.s.failedAt === "hold" && /^المراجعة ما ثبتت/.test(x.s.note || "") && x.s.check && Object.values(x.s.check.parts).some((c) => !c.ok && c.round >= rev.ROUNDS && !c.settled);
async function handLane() {
  while (factoryOn) {
    if (selfUpd) { await nap(5000); continue; }   // 3.9: nothing new starts while the page waits to update itself
    const books = await queue().catch(() => []);
    const old = await auditNext(books).catch((e) => { console.error(e); return null; });   // 3.23: old summaries are checked beside the new books, one at a time
    if (old) { await update(old.stem, (x) => { Object.assign(x, { audit: true, status: "replies", note: "" }); }); continue; }
    const again = books.find(unsettled); if (again) { await update(again.stem, (x) => { Object.assign(x, { status: "replies", note: "", failedAt: null, notBefore: 0 }); }); continue; }
    const b = books.find((x) => x.s && x.s.status === "replies" && !x.s.toBuild && !(x.s.notBefore > Date.now())) || (writing(books) < OUT() && books.find((x) => x.s && x.s.status === "planned"));
    if (!b) { await nap(20000); continue; }   // the Gemini tabs report back
    const stem = b.stem, s = b.s;
    try {
      if (s.status === "planned") {
        if (FAKE) { await fakeRun(stem); poke(); continue; }
        if (!bridge || older(bridge, US_VERSION)) { paintBridge(); await nap(15000); continue; }
        await doing("hand", sendToGemini(stem));
      } else await doing("hand", finishReplies(stem));
      poke();
    } catch (e) { await fail(stem, s.status === "planned" ? "gemini" : "build", e); }
  }
}

/** The books he is about to read whose audio can be made now, in his order. */
async function firstBooks(books) { const l = (await kv("audioFirst").catch(() => null)) || []; return l.map((n) => books.find((x) => x.num === n)).filter((x) => x && x.s && x.s.status === "built"); }
/** One of them became ready while another book's audio runs: that one stops after its sentence. */
let giveWay = "";
setInterval(async () => { try { const a = audioBusy && await kv("audio"); if (!a) return; const l = (await kv("audioFirst")) || []; if (!l.length) return; const f = (await firstBooks(await queue()))[0], at = l.indexOf(numOf(a.stem)); if (f && f.stem !== a.stem && (at < 0 || l.indexOf(f.num) < at)) giveWay = a.stem; } catch (e) { /* next time */ } }, 30000);
async function audioLane() {
  while (factoryOn) {
    if (selfUpd || audioHeld()) { await nap(5000); continue; }
    const books = await queue().catch(() => []);
    const saved = await kv("audio").catch(() => null);             // a book whose audio was half done goes first
    // 3.49 (his ask, Dec 31: the ones he reads next are to be ready when he gets to them): kv «audioFirst» = numbers whose audio comes before all others, in that order
    const b = (await firstBooks(books))[0] || books.find((x) => saved && x.stem === saved.stem && x.s && x.s.status === "built") || books.find((x) => x.s && x.s.status === "built");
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
  lanes = NO_AUDIO ? 3 : 4;
  for (const l of [planLane, handLane, buildLane]) l().finally(done);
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
  m.classList.remove("hide"); $("oldEngines").classList.toggle("hide", !tts.superMode() || !!st.fast);
  const r = st.rates, last = r.slice(-6), avg = last.length ? Math.round(last.reduce((a, b) => a + b, 0) / last.length) : 0;
  const top = Math.max(1, ...r), bars = "▁▂▃▄▅▆▇█";
  const spark = r.map((x) => bars[Math.min(7, Math.floor(x / top * 7.999))]).join("");
  const lo = last.length ? Math.min(...last) : 0, hi = last.length ? Math.max(...last) : 0;
  const mem = performance.memory ? ` · ذاكرة الصفحة ${Math.round(performance.memory.usedJSHeapSize / 1048576)} ميقا` : "";
  const idle = st.idle && st.idle.length >= 10 ? Math.round(100 * st.idle.reduce((x, y) => x + y, 0) / st.idle.length) : null;
  const eng = (st.fast ? "المحرك السريع على كرت الشاشة" : st.dev === "gpu" ? `${st.engines} ${st.engines === 1 ? "محرك" : "محركات"} على كرت الشاشة` : "على المعالج") + (idle != null ? ` (فاضية بدون شغل ${idle}% من الوقت)` : "");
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
  const cols = ["time", "engines", "jobs", "chars", "charsPerSec", "gpuBusyPct", "idlePct", "waitMsPerSec", "inflight", "buffered", "encBacklog", "renews", "heapMB", "jobsPerEngine", "msPerChar", "lagMs", "engMB", "gpuBufMB", "gpuBufs", "pageTotalMB", "audioHeldMB", "bufCap", "wasmMB", "splitOn", "fast", "hidden", "doing", "backoff", "ease", "easeOns", "easedS", "lenMs"];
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
const audioModes = () => { $("game").checked = tts.gameMode(); $("superCharge").checked = tts.superMode(); $("superGame").checked = tts.lightMode(); $("lightPower").value = tts.lightPower(); };
audioModes();
// a change takes effect at once: the audio in hand stops at the sentence it is on and goes on in the new mode
$("game").onchange = () => { tts.setGameMode($("game").checked); audioModes(); };
$("superGame").onchange = () => { tts.setLightMode($("superGame").checked); audioModes(); };
$("lightPower").onchange = () => { tts.setLightPower($("lightPower").value); audioModes(); };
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
const fakeSeen = {};
/** Test answers for a run: the first look finds one error, the next none. */
async function fakeAnswer(stem, id, kind, pls, msgs) {
  (window.__runs = window.__runs || []).push(kind + ":" + pls.map((p) => p.index).join(","));
  if (FAKE === "lost" && kind === "check") return;   // this job never arrives
  const got = {}, all = await repliesOf(await workDir(stem));
  for (const [i, p] of pls.entries()) {
    const n = fakeSeen[stem + kind + p.index] = (fakeSeen[stem + kind + p.index] || 0) + 1, head = `[[PART ${i + 1} | PAGES ${p.start + 1}-${p.end + 1}]]\n`, tail = `\n[[END PART ${i + 1} | CHECKED]]`;
    const line = (all[p.index] || "").split("\n").find((l) => l.length > 60 && !/[$#[]/.test(l)) || "";
    got[i + 1] = { text: kind === "sum" ? `[[PART ${i + 1} | PAGES ${p.start + 1}-${p.end + 1}]]\n\n# Part again ${p.index}\n\nThe text of a part that was missing and came back when it was asked for again.\n\n[[END PART ${i + 1} | NEXT PAGE ${p.end + 2}]]` : head + (kind === "math" ? (FAKE === "nodraw" ? "EQ 1: \\nosuchcommand{" : FAKE === "blank" ? "EQ 1: NONE" : "EQ 1: \\frac{a}{b}") : FAKE === "harm" && p.index === 1 && /\[FIGURE/.test(all[1] || "") ? `ERROR page ${p.start + 1}\nWAS: ${/[^\n]*\n+\[FIGURE[^\]]*\]/.exec(all[1])[0]}\nNOW: a line without its figure\nWHY: seeded` : FAKE === "bad" && p.index === 2 ? `ERROR page ${p.start + 1}\nWAS: words that are not in the summary\nNOW: other words\nWHY: test ${n}` : n > 1 || !line ? "OK" : `ERROR page ${p.start + 1}\nWAS: ${line.slice(0, 50)}\nNOW: CORRECTED ${line.slice(0, 50)}\nWHY: test`) + tail };
  }
  await onProgress({ id, stem, got, state: "done", k: pls.length, n: pls.length, note: "" });
}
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
  if (FAKE === "miss") delete got[s.plan.length];
  if (FAKE === "blank") got[1].text = got[1].text.replace(/\$\$[^$]*?(\\tag\{[^}]*\})\s*\$\$/, "$$$$ $1 $$$$");
  if (FAKE === "nodraw") got[1].text = got[1].text.replace("\\frac{d^2 r}{d\\tau^2}", "\\nosuchcommand{x}");
  if (FAKE === "math") got[1].text = got[1].text.replace("\\frac{d^2 r}{d\\tau^2}", "\\begin{foo}x\\end{foo} \\undefinedmacro{x}");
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
async function calm(quiet) { for (;;) { await sleep(2000); if (!(audioBusy || saving || [...tts.stats.doing].some((t) => t !== "pdf" || !updSoon || Date.now() - updSoon < UPD_WAIT) || pendingUpd || Date.now() - lastInput < quiet)) return; } }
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
  if (tts.stats.doing.has("pdf") && (!updSoon || Date.now() - updSoon < UPD_WAIT)) { if (!updSoon) { updSoon = Date.now(); setTimeout(lookMyVersion, UPD_WAIT + 5000); } return; }
  selfUpd = v; poke();
  updNote(`فيه نسخة جديدة للمصنع (${v}): أحدّث الصفحة أول ما يخلص اللي شغال عليه الحين، والصوت يكمل من نفس الجملة.`);
  await calm(60000);
  if (root && !TEST) {
    try { if ((await root.queryPermission({ mode: "readwrite" })) !== "granted") { localStorage.setItem(NOAUTO_KEY, "1"); selfUpd = null; updSoon = 0; poke(); return updNote(`فيه نسخة جديدة للمصنع (${v}): حدّث هالصفحة بنفسك لما يناسبك.`); } } catch (e) { /* ask nothing now */ }
  }
  localStorage.setItem(UPD_KEY, JSON.stringify({ from: MY_VER, to: v, n: t && t.to === v ? t.n + 1 : 1, t: Date.now() }));
  if (TEST) sessionStorage.setItem("bsum_t_rl", "1");
  if (tts.stats.doing.has("pdf") && building) localStorage.setItem(CUT_KEY, building);   // this one goes last next time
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
setInterval(() => { if (bridge && factoryOn && lanes) fire("bsum:pull", ""); }, 120000);   // 3.23: news from Gemini that was missed once is taken again
keepAwake("bsum-factory");   // Chrome doesn't freeze the factory while it sits behind other tabs
window.__bsumOK = true;
