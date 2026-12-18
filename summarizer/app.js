// ملخّص الكتب: the whole tool in the browser. Nothing is uploaded anywhere;
// the book stays on this computer, in the one folder the user picked:
//   <folder>/الملخصات/<book> Short.pdf        finished summaries, nothing else
//   <folder>/الأجزاء/<book>/                    work files of one book:
//        <book>.pdf (copy of the book), <book> - N.txt (text parts for Gemini),
//        الحالة.json, ردود جيميناي.txt, تقرير.txt
// Gemini is reached only through the user's own Gemini tab and the
// Tampermonkey script, which passes the plan there and the replies back.
import * as pdfjs from "./vendor/pdf.min.mjs";
import { marked } from "./vendor/marked.esm.js";
import * as core from "./core.js";
import { readBook } from "./pdftext.js";
import { findFigures } from "./figures.js";
import { buildPdf } from "./pdfbuild.js";
import { svgToPng } from "./mathsvg.js";

const HERE = new URL("./", import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = HERE + "vendor/pdf.worker.min.mjs";
const PDF_OPTS = { standardFontDataUrl: HERE + "vendor/standard_fonts/", cMapUrl: HERE + "vendor/cmaps/", cMapPacked: true, verbosity: 0 };
const TEST = new URLSearchParams(location.search).has("test");
const OUT = "الملخصات", WORK = "الأجزاء", STATE = "الحالة.json", REPLIES = "ردود جيميناي.txt", REPORT = "تقرير.txt";
const GEMINI = "https://gemini.google.com/app";
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null)); return e; };

// ------------------------------------------------------------- storage --
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open("bsum", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function kv(key, value) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction("kv", value === undefined ? "readonly" : "readwrite");
    const st = tx.objectStore("kv");
    const r = value === undefined ? st.get(key) : st.put(value, key);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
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
async function workDir(stem, create = true) { return sub(await sub(root, WORK, create), stem, create); }
async function loadState(stem) { const t = await readText(await workDir(stem, false), STATE); return t ? JSON.parse(t) : null; }
async function saveState(s) { await write(await workDir(s.stem), STATE, JSON.stringify(s, null, 1)); }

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
  $("newPanel").classList.toggle("hide", s !== "ok");
  if (s === "unsupported") {
    txt.className = "bad";
    txt.textContent = "هالمتصفح ما يقدر يحفظ في مجلد على جهازك. افتح الصفحة في Chrome أو Edge على الكمبيوتر.";
  } else if (s === "none") {
    txt.className = "muted";
    txt.textContent = "اختر مجلد واحد للأداة (مثلاً سوّ مجلد جديد في المستندات اسمه «ملخصات الكتب»). الأداة تحط فيه مجلدين بس: «الملخصات» و«الأجزاء»، وما تلمس التنزيلات.";
    $("pickFolder").classList.remove("hide");
  } else if (s === "ask") {
    txt.className = "muted";
    txt.textContent = `المتصفح يبي إذنك مرة ثانية للمجلد «${root.name}».`;
    $("allowFolder").classList.remove("hide");
    $("changeFolder").classList.remove("hide");
  } else {
    txt.className = "ok";
    txt.textContent = TEST ? "مجلد التجربة جاهز." : `المجلد: «${root.name}» ✓`;
    if (!TEST) $("changeFolder").classList.remove("hide");
    await sub(root, OUT); await sub(root, WORK);
    await paintLibrary();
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
  await paintFolder();
}
$("pickFolder").onclick = pickFolder;
$("changeFolder").onclick = pickFolder;
$("allowFolder").onclick = async () => { await root.requestPermission({ mode: "readwrite" }); await paintFolder(); };

// ----------------------------------------------------------------- log --
function say(t, bad = false) { const l = $("log"); l.textContent = t; l.className = bad ? "bad" : "muted"; }
function bar(frac) {
  const b = $("bar");
  if (frac == null) return b.classList.add("hide");
  b.classList.remove("hide");
  b.firstElementChild.style.width = Math.round(frac * 100) + "%";
}
let busy = false;
async function job(fn) {
  if (busy) { say("انتظر، فيه شغل ماشي."); return; }
  busy = true;
  try { await fn(); } catch (e) { console.error(e); say("صار خطأ: " + (e && e.message || e), true); } finally { busy = false; bar(null); }
}

// ------------------------------------------------------------ new book --
const drop = $("drop"), input = $("bookInput");
drop.onclick = () => { input.value = ""; input.click(); };
input.onchange = () => input.files[0] && job(() => addBook(input.files[0]));
drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
drop.ondragleave = () => drop.classList.remove("over");
drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); const f = e.dataTransfer.files[0]; if (f) job(() => addBook(f)); };

const stemOf = (name) => name.replace(/\.pdf$/i, "").replace(/ Short$/, "").replace(/[\\/:*?"<>|]/g, "-").trim();

async function openPdf(data) { return pdfjs.getDocument({ ...PDF_OPTS, data }).promise; }

async function addBook(file) {
  if (!/\.pdf$/i.test(file.name)) return say("اختر ملف PDF.", true);
  const stem = stemOf(file.name);
  const old = await loadState(stem).catch(() => null);
  if (old && !confirm(`«${stem}» موجود في مكتبتك. أبدأ له خطة جديدة من الصفر؟ (ملفات الشغل القديمة حقته تنحذف، والملخص الجاهز يبقى)`)) return;
  if (old) await (await sub(root, WORK)).removeEntry(stem, { recursive: true });
  say("أقرأ الكتاب…");
  const data = new Uint8Array(await file.arrayBuffer());
  const pdf = await openPdf(data.slice());
  const book = await readBook(pdf, (i, n) => { bar(i / n); say(`أقرأ الكتاب: صفحة ${i} من ${n}`); });
  const toc = core.tocHeadings(book);
  const w = core.pageRatios(book, toc);
  const words = w.counts.reduce((a, b) => a + b, 0);
  if (words < 300) return say("هالكتاب صور بدون نص (مسحوب سكانر)، والأداة تحتاج نص. جرّب نسخة ثانية منه.", true);
  const { plan, total } = core.makePlan(book, toc, w);
  const files = core.textFiles(book, toc, w.skip, stem);
  const msgs = core.messages(stem, plan, total, files.length);
  const dir = await workDir(stem);
  say("أحفظ ملفات الشغل…");
  await write(dir, stem + ".pdf", data);
  for (const f of files) await write(dir, f.name, f.text);
  const state = {
    v: 1, stem, pages: book.n, total, created: Date.now(), status: "planned",
    plan, msgs, files: files.map((f) => f.name),
    skipped: core.skippedRanges(w.skip).map(([a, b, why]) => [a + 1, b + 1, why]),
    job: null, got: {}, note: "",
  };
  await saveState(state);
  say(`جاهز: «${stem}»، ${book.n} صفحة، ${plan.length} ردود من جيميناي، والملخص حوالي ${core.fmt(total)} كلمة. اضغط «ابدأ في جيميناي» تحت.`);
  await paintLibrary();
}

// -------------------------------------------------------------- library --
const STATUS = {
  planned: "جاهز يبدأ في جيميناي",
  gemini: "يشتغل في جيميناي",
  replies: "الردود وصلت، باقي بناء الملخص",
  built: "الملخص جاهز ✓",
};

async function listBooks() {
  const out = [];
  const w = await sub(root, WORK);
  for await (const [name, h] of w.entries()) {
    if (h.kind !== "directory") continue;
    const t = await readText(h, STATE);
    if (!t) continue;
    try { out.push(JSON.parse(t)); } catch (e) { /* skip */ }
  }
  return out.sort((a, b) => b.created - a.created);
}

async function hasSummary(stem) { try { await (await sub(root, OUT)).getFileHandle(stem + core.SHORT_SUFFIX + ".pdf"); return true; } catch (e) { return false; } }

async function paintLibrary() {
  if (!root) return;
  const lib = $("library");
  const books = await listBooks();
  lib.replaceChildren();
  if (!books.length) { lib.textContent = "ما فيه كتب للحين."; return; }
  lib.className = "";
  for (const s of books) {
    const n = s.plan.length, got = Object.keys(s.got || {}).length;
    const card = el("div", { className: "book" });
    card.append(el("b", { textContent: s.stem }),
      el("div", { className: "muted", textContent: `${s.pages} صفحة، ${n} ردود، الملخص حوالي ${core.fmt(s.total)} كلمة` }),
      el("div", { textContent: (STATUS[s.status] || s.status) + (s.status === "gemini" ? `: ${got} من ${n}` : "") + (s.note ? ` — ${s.note}` : "") }));
    if (s.status === "gemini" || s.status === "replies") {
      const b = el("div", { className: "bar" }, el("i"));
      b.firstChild.style.width = Math.round(100 * got / n) + "%";
      card.append(b);
    }
    const row = el("div", { className: "row" });
    const btn = (t, fn, primary) => { const b = el("button", { textContent: t, className: primary ? "primary" : "" }); b.onclick = fn; row.append(b); return b; };
    if (s.status !== "built") btn(s.status === "planned" ? "ابدأ في جيميناي" : "افتح جيميناي مرة ثانية", () => startGemini(s.stem), s.status === "planned");
    if (got) btn(s.status === "built" ? "ابنِ الملخص من جديد" : "ابنِ الملخص باللي وصل", () => job(() => build(s.stem)), s.status === "replies");
    if (await hasSummary(s.stem)) btn("افتح الملخص", () => openSummary(s.stem), s.status === "built");
    btn("الصق الردود يدوياً", () => showPaste(s.stem));
    if (TEST) btn("جرّب بدون جيميناي", () => job(() => fakeRun(s.stem)));
    card.append(row);
    lib.append(card);
  }
}

async function openSummary(stem) {
  const f = await read(await sub(root, OUT), stem + core.SHORT_SUFFIX + ".pdf");
  window.open(URL.createObjectURL(new Blob([await f.arrayBuffer()], { type: "application/pdf" })), "_blank");
}

// --------------------------------------------------------------- bridge --
// The Tampermonkey script marks the page and talks through DOM events.
let bridge = null;
function paintBridge() {
  const v = document.documentElement.dataset.bsumBridge;
  if (v) bridge = v;
  $("bridgeState").className = bridge ? "ok" : "muted";
  $("bridgeState").textContent = bridge
    ? `الأداة متصلة ✓ (نسخة ${bridge})، وتتحدث لحالها.`
    : "الأداة مو مثبتة أو Tampermonkey طافي. اضغط الزر تحت، وفي صفحة Tampermonkey اضغط «Install» (أو «Reinstall»)، بعدين حدّث هالصفحة.";
  $("bridgeInstall").classList.toggle("hide", !!bridge);
}
const fire = (name, detail) => document.dispatchEvent(new CustomEvent(name, { detail: typeof detail === "string" ? detail : JSON.stringify(detail) }));
document.addEventListener("bsum:ready", (e) => { bridge = e.detail || "2"; paintBridge(); fire("bsum:pull", ""); });
document.addEventListener("bsum:progress", (e) => { try { onProgress(JSON.parse(e.detail)); } catch (err) { console.error(err); } });

async function startGemini(stem) {
  if (!bridge) { paintBridge(); return say("ثبّت أداة جيميناي أول (الخطوة اللي فوق)، بعدين حدّث الصفحة.", true); }
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  // open the tab while the click still counts, then hand over the job
  const tab = window.open(GEMINI + "#bsum=" + id, "_blank");
  const s = await loadState(stem);
  const dir = await workDir(stem);
  const files = [];
  for (const name of s.files) files.push({ name, text: await readText(dir, name) });
  fire("bsum:send", { id, stem, parts: s.msgs, files, created: Date.now() });
  Object.assign(s, { job: id, status: "gemini", got: {}, note: tab ? "" : "افتح جيميناي بنفسك" });
  await saveState(s);
  say(tab ? "فتحت جيميناي في تبويب جديد. الأداة ترفق ملفات الكتاب وترسل الرسائل لحالها. خلّ هالصفحة مفتوحة، والملخص ينبني لحاله أول ما يخلص."
    : "المتصفح منع فتح تبويب جديد. افتح gemini.google.com بنفسك، والأداة تبدأ لحالها.");
  await paintLibrary();
}

const savedSig = new Map();
async function onProgress(p) {
  if (!root || !p || !p.stem) return;
  const s = await loadState(p.stem).catch(() => null);
  if (!s) return;
  const collected = String(p.id || "").startsWith("collect-");
  if (!collected && p.id !== s.job) return;               // an older run of this book
  if (collected && (p.t || 0) < s.created) return;
  const got = p.got || {};
  const sig = p.id + "|" + Object.entries(got).map(([k, v]) => k + ":" + (v.text || "").length).join(",") + "|" + p.state + "|" + p.note;
  if (savedSig.get(p.stem) === sig) return;
  savedSig.set(p.stem, sig);
  // keep earlier parts we already have unless this copy has them too
  const old = splitByPart(await readText(await workDir(s.stem), REPLIES) || "");
  for (const [k, v] of Object.entries(got)) if (v && v.text) old[k] = v.text.trim();
  await write(await workDir(s.stem), REPLIES, Object.keys(old).map(Number).sort((a, b) => a - b).map((k) => old[k]).join("\n\n") + "\n");
  s.got = Object.fromEntries(Object.keys(old).map((k) => [k, { words: core.countWords(old[k]) }]));
  s.note = p.note || "";
  const all = Object.keys(s.got).length >= s.plan.length;
  if (s.status !== "built") s.status = (p.state === "done" || collected) && all ? "replies" : (s.status === "planned" ? "gemini" : s.status);
  if (p.state === "done" && !all) s.note = "خلص جيميناي بس فيه أجزاء ناقصة";
  await saveState(s);
  await paintLibrary();
  if (s.status === "replies" && p.state === "done" && !busy) await job(() => build(s.stem, true));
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
$("pasteSave").onclick = () => job(async () => {
  const text = $("pasteBox").value;
  const raw = splitByPart(text);
  const parts = Object.keys(raw);
  if (!parts.length) return say("ما لقيت ردود فيها سطر [[PART ...]] في اللي لصقته.", true);
  const got = Object.fromEntries(parts.map((k) => [k, { text: raw[k] }]));
  const s = await loadState(pasteStem);
  $("pastePanel").classList.add("hide");
  busy = false;
  await onProgress({ id: "collect-paste", stem: pasteStem, got, state: "collected", t: Date.now() + 1, note: "" });
  if (Object.keys(got).length < s.plan.length) say(`حفظت ${parts.length} أجزاء. الناقص يطلع في الملخص كسطر «ناقص».`);
  busy = true;
  await build(pasteStem);
});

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
    img.src = url;
    await img.decode();
    const c = el("canvas", { width: pw, height: ph });
    c.getContext("2d").drawImage(img, 0, 0, pw, ph);
    return await pngOf(c);
  } finally { URL.revokeObjectURL(url); }
}
const pngOf = (c) => new Promise((res) => c.toBlob(async (b) => res(new Uint8Array(await b.arrayBuffer())), "image/png"));
async function renderMath(tex, display, size) {
  const node = window.MathJax.tex2svg(tex, { display });
  const svg = node.querySelector("svg");
  if (!svg) return null;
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

async function build(stem, auto = false) {
  const s = await loadState(stem);
  const dir = await workDir(stem);
  const text = await readText(dir, REPLIES);
  if (!text || !text.trim()) return say("ما فيه ردود محفوظة لهالكتاب للحين.", true);
  say(`أبني ملخص «${stem}»: أقرأ الكتاب…`);
  const data = new Uint8Array(await (await read(dir, stem + ".pdf")).arrayBuffer());
  const pdf = await openPdf(data);
  const book = await readBook(pdf, (i, n) => { bar(i / n * 0.4); });
  const toc = core.tocHeadings(book);
  const w = core.pageRatios(book, toc);
  const found = core.resolvePages(core.splitReplies(text), book);
  const notes = core.checkParts(found, book, toc, w, stem + ".pdf");
  // one entry per planned part, missing ones say so in the PDF
  const byIndex = new Map(found.map((p) => [p.index, p]));
  const parts = s.plan.map((pl) => byIndex.get(pl.index) || { index: pl.index, start: pl.start, end: pl.end, clean: "" });
  for (const p of found) if (!s.plan.some((pl) => pl.index === p.index)) parts.push(p);
  parts.sort((a, b) => a.index - b.index);
  const pages = new Set();
  for (const p of parts) if (p.clean) for (let q = p.start; q <= p.end; q++) if (!w.skip[q]) pages.add(q);
  say("أدوّر على صور الكتاب…");
  const figures = await findFigures(pdf, book, [...pages].sort((a, b) => a - b), {
    canvas: (a, b) => el("canvas", { width: a, height: b }), png: pngOf,
    onPage: (i, n) => { bar(0.4 + 0.4 * i / n); if (i % 5 === 0 || i === n) say(`أدوّر على صور الكتاب: ${i} من ${n} صفحة`); },
  });
  say("أجهّز المعادلات والخطوط…");
  await Promise.all([loadMath(), loadFonts()]);
  const heads = parts.flatMap((p) => [...(p.clean || "").matchAll(/^#\s+(.+)$/gm)].map((m) => m[1].trim()));
  const overview = core.overviewRows(core.chapterList(book, w.skip, heads), parts.filter((p) => p.clean));
  const rtl = (book.texts.join(" ").match(/[\u0600-\u06FF]/g) || []).length > (book.texts.join(" ").match(/[A-Za-z]/g) || []).length;
  say("أكتب ملف الملخص…");
  bar(0.85);
  const { bytes, report } = await buildPdf(
    { PDFLib: window.PDFLib, fontkit: window.fontkit, marked, fonts, renderMath },
    { title: stem + core.SHORT_SUFFIX, parts, figures, edges: core.edgeWords(book), overview, rtl, toc });
  const name = stem + core.SHORT_SUFFIX + ".pdf";
  await write(await sub(root, OUT), name, bytes);
  const missing = parts.filter((p) => !p.clean).map((p) => p.index);
  const lines = [
    `الملخص: ${OUT}/${name}`, `الصفحات: ${report.pages}`,
    `الصور: ${figures.length} لقيتها، ${report.placed.length} حطيتها` + (report.unknown.length ? `، وما عرفت ${report.unknown.length} علامة: ${report.unknown.join("، ")}` : ""),
    `المعادلات: ${report.mathOk} تمام` + (report.mathFailed ? `، ${report.mathFailed} ما انرسمت (طلعت كنص)` : ""),
    missing.length ? `أجزاء ناقصة: ${missing.join("، ")}` : "كل الأجزاء موجودة",
    ...notes, "",
    ...parts.filter((p) => p.clean).map((p) => `الجزء ${p.index}: ${core.fmt(p.words || 0)} كلمة من ${core.fmt(p.targetWords || 0)}` + (p.problems && p.problems.length ? ` (${p.problems.join("، ")})` : "")),
  ];
  await write(dir, REPORT, lines.join("\n") + "\n");
  Object.assign(s, { status: missing.length ? "replies" : "built", built: Date.now(), note: missing.length ? `أجزاء ناقصة: ${missing.join("، ")}` : "",
    report: { pages: report.pages, figures: figures.length, placed: report.placed.length, math: report.mathOk, mathFailed: report.mathFailed } });
  await saveState(s);
  if (s.job && !missing.length) fire("bsum:forget", s.job);
  bar(1);
  say(`خلص: «${name}» في مجلد «${OUT}». ${report.pages} صفحة، ${report.placed.length} صورة، ${report.mathOk} معادلة.` + (missing.length ? ` ناقص الأجزاء ${missing.join("، ")}.` : ""));
  await paintLibrary();
  if (auto) document.title = "✓ " + stem;
}

// ----------------------------------------------------------- test mode --
// Makes replies from the book's own text so the whole page can be tried
// without Gemini. Only with ?test=1.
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
    let words = 0;
    for (let q = p.start + 1; q <= p.end + 1 && pages[q] != null; q++) {
      const t = pages[q];
      const head = /^(\d+(?:\.\d+)*)\s+([A-Z][^\n]{2,60})$/m.exec(t);
      if (head) out.push(`${head[1].includes(".") ? "##" : "#"} ${head[1]} ${head[2]}`);
      const take = t.replace(/\s+/g, " ").split(" ").slice(0, Math.max(20, Math.round(p.words / (p.end - p.start + 1)))).join(" ");
      out.push(take);
      words += take.split(" ").length;
      for (const f of t.matchAll(/^(?:Figure|Fig\.)\s+(\d+(?:\.\d+)*)/gm)) out.push(`[FIGURE ${f[1]}]`);
      if (q === p.start + 1) out.push(`$$ \\frac{d^2 r}{d\\tau^2} = -\\frac{GM}{r^2} \\tag{${p.index}.1} $$`);
    }
    out.push(p.finished ? `[[END PART ${p.index} | BOOK FINISHED]]` : `[[END PART ${p.index} | NEXT PAGE ${p.end + 2}]]`);
    got[p.index] = { text: out.join("\n\n") };
  }
  s.job = "fake-" + Date.now();
  await saveState(s);
  busy = false;
  await onProgress({ id: s.job, stem, got, state: "done", note: "" });
  busy = true;
}

// ---------------------------------------------------------------- start --
if (TEST) $("testNote").classList.remove("hide");
paintBridge();
await paintFolder();
setTimeout(paintBridge, 1500);
if (bridge) fire("bsum:pull", "");
