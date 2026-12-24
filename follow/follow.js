// Plays a book of the voice reader's shelf over its real PDF pages: colours the spoken sentence and
// scrolls with it. Shares the shelf, the place and the speed with the reader through the same storage
// (IndexedDB "vr2", localStorage "vr2.books"); the PDFs are kept in a database of its own ("vrf").
import { pageString, place, boxes, letterAt } from "./map.js?v=1.4";
import * as drive from "./drive.js?v=1.4";
const VERSION = "1.4";
const PDFJS = "./vendor/pdf.min.mjs", WORKER = new URL("./vendor/pdf.worker.min.mjs", import.meta.url).href;
const SPEEDS = [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3];
const BASE = 1.55;      // the reader's own: its 1x plays the raw audio 1.55 times faster (index.html 2.2)
const MAX = 30;         // the reader's shelf size

const $ = (id) => document.getElementById(id);
const ar = (n) => Number(n).toLocaleString("ar");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const hms = (s) => { s = Math.max(60, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h ? `${ar(h)} س ${ar(m)} د` : `${ar(m)} د`; };
const mb = (n) => ar(Math.max(1, Math.round(n / 1048576))) + " م.ب";
let toastT;
function toast(m, ms = 4000, act) {
  document.querySelector(".toast")?.remove();
  const t = document.createElement("div"); t.className = "toast"; t.setAttribute("role", "status"); t.textContent = m;
  if (act) { const b = document.createElement("button"); b.textContent = act[0]; b.onclick = () => { t.remove(); act[1](); }; t.append(b); }
  document.body.append(t); clearTimeout(toastT); toastT = setTimeout(() => t.remove(), ms);
}
$("ver").textContent = "نسخة " + VERSION;

// ------------------------------------------------------------ storage --
const open = (name, store) => new Promise((res, rej) => { const r = indexedDB.open(name, 1); r.onupgradeneeded = () => r.result.createObjectStore(store); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const DB = {};
const tx = async (name, store, mode, fn) => { const d = await (DB[name] ||= open(name, store)); return new Promise((res, rej) => { const t = d.transaction(store, mode), q = fn(t.objectStore(store)); t.oncomplete = () => res(q.result); t.onerror = t.onabort = () => rej(t.error || q.error); }); };
const recGet = (id) => tx("vr2", "b", "readonly", (s) => s.get(id));
const recPut = (id, v) => tx("vr2", "b", "readwrite", (s) => s.put(v, id));
const pdfGet = (id) => tx("vrf", "pdf", "readonly", (s) => s.get(id));
const pdfPut = (id, v) => tx("vrf", "pdf", "readwrite", (s) => s.put(v, id));
const pdfDel = (id) => tx("vrf", "pdf", "readwrite", (s) => s.delete(id));
const readJson = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || "null") ?? d; } catch (e) { return d; } };
const writeJson = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* full: the place stays in memory */ } };
const shelf = () => readJson("vr2.books", []);
try { navigator.storage?.persist?.(); } catch (e) { /* ignore */ }

/* The place. The reader keeps the whole shelf in memory and writes all of it back when its tab is
 * hidden, so a reader tab left open can put an old place over ours. We keep our own copy with the
 * reader's last place: if the shelf still says that, ours is the newer one. */
const own = () => readJson("vrf.pos", {});
function placeOf(b) { const o = own()[b.id]; return o && (b.pos === o.pos || b.pos === o.seen) ? o.pos : b.pos || 0; }

// --------------------------------------------------------------- PDF --
let pdfjs = null;
async function lib() { if (!pdfjs) { pdfjs = await import(PDFJS); pdfjs.GlobalWorkerOptions.workerSrc = WORKER; } return pdfjs; }
/** Opens a PDF piece by piece, from the phone's storage (a Blob) or straight from Drive ({id, size}), so a
 *  140 MB book is never read whole. */
async function openPdf(src) {
  const L = await lib(); let on = true;
  const read = src.id ? (a, z) => drive.bytes(src.id, a, z, () => on) : async (a, z) => new Uint8Array(await src.slice(a, z).arrayBuffer());
  class R extends L.PDFDataRangeTransport { requestDataRange(a, z) { read(a, z).then((x) => { if (on) this.onDataRange(a, x); }, (e) => { if (on) { console.error(e); toast(e.message, 6000); } }); } abort() { on = false; } }
  const task = L.getDocument({ range: new R(src.size, null), rangeChunkSize: 262144, disableAutoFetch: true, disableStream: true, isEvalSupported: false, verbosity: 0 });
  return task.promise;
}
const pagesOf = (r) => (r.pages && r.pages.length > 1 ? r.pages : null);
const spokenOf = (r, p) => { const P = r.pages; return r.text.slice(P[p], p + 1 < P.length ? P[p + 1] : r.text.length).trimEnd(); };
/** Is this PDF the one the audio was made from? Same page count, and the words of a few pages. */
async function fits(doc, r) {
  if (!pagesOf(r) || doc.numPages !== r.pages.length) return false;
  let seen = 0, good = 0;
  for (const p of [1, Math.floor(doc.numPages / 2), doc.numPages - 1, 0]) {
    if (seen >= 3 || p >= doc.numPages) continue;
    const sp = spokenOf(r, p); if (sp.length < 60 && p) continue;
    const pg = await doc.getPage(p + 1), s = pageString((await pg.getTextContent()).items).s; pg.cleanup();
    seen++;
    if (s === sp || place(sp, [[0, Math.min(sp.length, 300)]], s).at[0]) good++;
  }
  return good > 0 && good >= seen - 1;
}

/** The quick form for Drive, from pages that are read anyway. */
async function pair(doc, r) {
  if (!pagesOf(r) || doc.numPages !== r.pages.length) return false;
  for (const p of [1, 2]) {
    if (p >= doc.numPages) break; const sp = spokenOf(r, p); if (sp.length < 60) continue;
    const s = pageString((await (await doc.getPage(p + 1)).getTextContent()).items).s;
    return s === sp || !!place(sp, [[0, Math.min(sp.length, 300)]], s).at[0];
  }
  return true;
}

// ------------------------------------------------------------- shelf --
const stem = (n) => String(n || "").replace(/\.(pdf|vrbook)$/i, "").replace(/\s*\(\d+\)$/, "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const numOf = (t) => { const m = /^\s*(\d+)/.exec(t || ""); return m ? +m[1] : Infinity; };
const pct = (b) => (b.len ? Math.min(100, Math.round(placeOf(b) / b.len * 100)) : 0);
async function drawShelf() {
  const B = shelf(), D = drive.known(), have = new Map();
  for (const k of await tx("vrf", "pdf", "readonly", (s) => s.getAllKeys())) {
    if (B.length && !B.some((b) => b.id === k)) { await pdfDel(k); continue; }   // removed from the reader's shelf: its PDF goes too
    have.set(k, (await pdfGet(k))?.blob.size || 0);
  }
  // one list: the reader's shelf, and the Drive books that aren't on it
  const mine = new Set(B.map((b) => stem(b.title))), dkey = new Set(D.map((d) => d.key)), drv = readJson("vrf.drv", {});
  const all = [...B, ...D.filter((d) => !mine.has(d.key)).map((d) => ({ id: "d:" + d.key, title: d.title, dur: d.aud.size / 4000, len: 0, pos: 0, ...drv["d:" + d.key] }))]
    .sort((a, b) => numOf(a.title) - numOf(b.title) || a.title.localeCompare(b.title));
  const ready = (b) => have.has(b.id) || dkey.has(stem(b.title));
  $("bDrive").classList.toggle("hide", !drive.on()); $("bDrive").textContent = D.length ? "↻ حدّث كتب Drive" : "افتح كتبي من Drive"; $("bDrive").classList.toggle("primary", !D.length); $("bAdd").classList.toggle("primary", !drive.on());
  $("list").innerHTML = all.map((b) => `<div class="bkrow"><button class="bk" data-id="${esc(b.id)}"><b>${esc(b.title)}</b><small>${ar(pct(b))}٪${b.dur ? " · " + hms(b.dur / BASE) : ""}</small>${have.has(b.id) ? '<small class="ok">الـPDF على الجهاز</small>' : ready(b) ? '<small class="ok">من Drive</small>' : '<small class="no">+ اختر الـPDF</small>'}<span class="bar"><i style="width:${pct(b)}%"></i></span></button>${have.has(b.id) ? `<button class="x" data-del="${esc(b.id)}">احذف الـPDF<br>${mb(have.get(b.id))}</button>` : ""}</div>`).join("");
  $("hint").textContent = D.length ? "اضغط أي كتاب ويفتح من Drive على طول. ما ينحفظ شي على الجهاز." : B.length
    ? "اضغط الكتاب، واختر ملفه من Drive (ملخص الكتب ثم الكتب النهائية). مرة وحدة لكل كتاب."
    : "ما فيه كتب على هذا الجهاز. اضغط الزر واختر ملف الصوت (.vrbook) وملف الـPDF لنفس الكتاب.";
  $("list").querySelectorAll("[data-id]").forEach((el) => el.onclick = () => {
    const id = el.dataset.id;
    if (ready(all.find((b) => b.id === id))) return openBook(id);
    want = id; $("fOne").click();
  });
  $("list").querySelectorAll("[data-del]").forEach((el) => el.onclick = async () => {
    if (!el.dataset.sure) { el.dataset.sure = 1; el.textContent = "متأكد؟"; setTimeout(drawShelf, 4000); return; }
    await pdfDel(el.dataset.del); drawShelf();
  });
}
let want = null;
async function fetchList() {
  if (drive.minutesLeft() < 1) return drive.signIn("list");
  toast("أجيب قائمة كتبك من Drive…", 60000);
  try { const n = (await drive.list(stem)).length; await drawShelf(); toast(n ? `${ar(n)} كتاب من Drive ✓` : "المجلد ما فيه كتب كاملة (صوت وPDF)", 3000); } catch (e) { console.error(e); toast(e.message, 9000); }
}
$("bDrive").onclick = fetchList;
$("bAdd").onclick = () => $("fMany").click();
$("fOne").onchange = async (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) await take([f], want); };
$("fMany").onchange = async (e) => { const f = [...e.target.files]; e.target.value = ""; if (f.length) await take(f, null); };

async function take(files, target) {
  let last = null, added = 0; const bad = [];
  // audio first, so its PDF picked along with it finds the book
  const kinds = await Promise.all(files.map(async (f) => { const h = new Uint8Array(await f.slice(0, 1024).arrayBuffer()); const s = String.fromCharCode(...h); return s.startsWith("VRB1") ? "a" : s.includes("%PDF-") ? "p" : ""; }));
  for (const k of ["a", "p"]) for (let i = 0; i < files.length; i++) {
    if (kinds[i] !== k) continue;
    toast(`أحفظ ${files[i].name}…`, 120000);
    try { const id = k === "a" ? await addAudio(files[i]) : await addPdf(files[i], target); last = id; added++; }
    catch (x) { bad.push(x.message || "ما قدرت أحفظ الملف"); console.error(x); }
  }
  kinds.forEach((k, i) => { if (!k) bad.push(`${files[i].name}: مو PDF ولا ملف صوت .vrbook`); });
  await drawShelf();
  if (bad.length) toast(bad[0], 9000); else toast(added > 1 ? `جاهز ✓ ${ar(added)} ملفات` : "جاهز ✓", 2000);
  if (last && !bad.length && files.length <= 2 && await pdfGet(last)) openBook(last);
}
/** The same record the reader and the factory write. */
async function addAudio(f) {
  const h = await f.slice(0, 8).arrayBuffer(), n = new DataView(h).getUint32(4, true);
  const j = JSON.parse(await f.slice(8, 8 + n).text()), B = shelf();
  const fp = j.text.length + ":" + j.pairs.length + ":" + j.title, old = B.find((b) => b.fp === fp);
  if (old) return old.id;
  if (B.length >= MAX) throw new Error(`الرف مليان (${ar(MAX)} كتاب). احذف كتاب من القارئ الصوتي أول.`);
  const id = "b" + Date.now().toString(36);
  await recPut(id, { text: j.text, pages: j.pages, pairs: j.pairs, audio: new Blob([f.slice(8 + n)], { type: "audio/mpeg" }) });
  const name = f.name.replace(/\.vrbook$/i, ""), now = shelf();
  now.push({ id, title: /^\s*\d/.test(name) ? name : j.title || name, fp, len: j.text.length, pos: 0, rate: 1, dur: (f.size - 8 - n) * 8 / ((j.kbps || 32) * 1000), updated: Date.now() });
  writeJson("vr2.books", now);
  return id;
}
async function addPdf(f, target) {
  const B = shelf(); if (!B.length) throw new Error("أضف ملف الصوت (.vrbook) لهذا الكتاب أول");
  let doc; try { doc = await openPdf(f); } catch (e) { throw new Error(`ما قدرت أفتح ${f.name}`); }
  try {
    const s = stem(f.name), order = target ? B.filter((b) => b.id === target) : [...B.filter((b) => stem(b.title) === s), ...B.filter((b) => stem(b.title) !== s)];
    for (const b of order) {
      const r = await recGet(b.id).catch(() => null);
      if (r && await fits(doc, r)) { await pdfPut(b.id, { blob: new Blob([f], { type: "application/pdf" }), name: f.name }); return b.id; }
    }
  } finally { doc.loadingTask.destroy(); }
  throw new Error(target ? "هذا الـPDF مو نفس نسخة الصوت. اختر الملف اللي اسمه نفس اسم الكتاب وينتهي بـ Short.pdf" : `ما لقيت كتاب صوتي يطابق ${f.name}`);
}

// -------------------------------------------------------------- book --
const AU = new Audio(); AU.preload = "auto"; AU.preservesPitch = true;
let book = null, rec = null, doc = null, chunks = [], cur = 0, url = null, opening = 0, seekingAudio = false, lastSave = 0, seen = null, playedAt = 0;
let sizes = [], crop = { l: 0, r: 0, t: 0 }, zoom = 1, following = true;
const info = new Map();        // page -> what's on it and where each sentence sits
const drawn = new Map();       // page -> {canvas, w, task}
const bs = (a, v, get) => { let lo = 0, hi = a.length - 1, r = 0; while (lo <= hi) { const m = (lo + hi) >> 1; if (get(a[m]) <= v) { r = m; lo = m + 1; } else hi = m - 1; } return r; };
const idxAt = (off) => bs(chunks, off, (c) => c[0]);
const pageAt = (off) => bs(rec.pages, off, (x) => x);
const say = (m) => { $("msg").textContent = m || ""; $("msg").classList.toggle("hide", !m); };

let stream = null, pdfDrive = false;
async function openBook(id) {
  const me = ++opening, D = drive.known(), dk = id.startsWith("d:") ? D.find((x) => "d:" + x.key === id) : null;
  const b = dk ? { id, title: dk.title, pos: 0, rate: 1, ...readJson("vrf.drv", {})[id], drive: true } : shelf().find((x) => x.id === id); if (!b) return drawShelf();
  const p = dk ? null : await pdfGet(id), dp = dk || (!p && D.find((x) => x.key === stem(b.title))) || null;
  if (dp && drive.minutesLeft() < 5) { toast("أفتح الكتاب…", 9000); return drive.signIn(id); }      // a short trip to Google and back here
  $("shelfView").classList.add("hide"); $("bookView").classList.remove("hide");
  if (history.state?.b !== id) history.pushState({ b: id }, "");
  $("title").textContent = b.title; $("pages").textContent = ""; say("أفتح الكتاب…");
  try {
    if (!p && !dp) throw new Error("الـPDF مو موجود. ارجع واختره مرة ثانية");
    const [h, d] = await Promise.all([dk ? drive.head(dk.aud) : recGet(id).then((rec) => ({ rec })), openPdf(p ? p.blob : dp.pdf)]);
    const r = h.rec;
    if (me !== opening) { d.loadingTask.destroy(); return; }
    if (!r) throw new Error("ملف الصوت انحذف من هذا الجهاز. أضفه مرة ثانية من ملف .vrbook");
    if (dp && !await pair(d, r)) {
      d.loadingTask.destroy(); if (dk) throw new Error("الـPDF اللي في Drive مو نفس نسخة الصوت");
      if (me !== opening) return;
      history.replaceState({ b: "d:" + dp.key }, ""); await openBook("d:" + dp.key);      // the book was made again since its audio was put on this device
      return toast("نسخة الصوت اللي على جهازك أقدم من الـPDF، فشغلت الاثنين من Drive", 7000);
    }
    stream?.close(); stream = dk ? await drive.audio(dk.aud, h.from) : null; pdfDrive = !p; readTo = -1;
    if (dk) { b.len = r.text.length; b.dur = (dk.aud.size - h.from) / 4000; }
    book = b; rec = r; doc = d; info.clear(); drawn.clear(); following = true; $("back").classList.add("hide");
    const P = r.pairs; chunks = P.map((x, i) => [x[0], i + 1 < P.length ? P[i + 1][0] : r.text.length]);
    seen = b.pos || 0; const o = own()[id]; if (o && b.pos === o.pos) seen = o.seen;
    cur = idxAt(placeOf(b));
    zoom = readJson("vrf.zoom", 1);
    await layout();
    if (me !== opening) return;
    if (url) URL.revokeObjectURL(url); url = null;
    if (!stream) url = URL.createObjectURL(r.audio);
    setAudio(P[cur] ? P[cur][1] : 0); feed(true);
    setRate(b.rate || 1); say("");
    if ("mediaSession" in navigator) try { navigator.mediaSession.metadata = new MediaMetadata({ title: b.title, artist: "القارئ مع الـPDF" }); } catch (e) { /* ignore */ }
    await show(true); draw();
  } catch (x) { console.error(x); if (me === opening) say(x.message || "ما قدرت أفتح الكتاب"); }
}
function setAudio(at) {
  seekingAudio = true; AU.src = stream ? stream.url : url;
  AU.addEventListener("loadedmetadata", () => { try { AU.currentTime = at; } catch (e) { /* ignore */ } setTimeout(() => { seekingAudio = false; }, 1500); meta(); }, { once: true });
}
/** Drive books: keeps the next stretch ready, sound and pages. Ten minutes of listening usually; about an hour when
 *  the hour's permission is nearly over, so the listening goes on until it's renewed. */
let fedAt = 0, readTo = -1, reading = 0;
async function feed(now) {
  if (!book || (!stream && !pdfDrive) || (!now && Date.now() - fedAt < 5000)) return; fedAt = Date.now();
  const left = drive.minutesLeft(), long = left < 15; if (left < 10) drive.silent();
  if (left > 0) stream?.ahead(AU.currentTime, Math.min(80e6, (long ? 3600 : 600) * AU.playbackRate * 4000));
  if (!pdfDrive || left <= 0) return;
  const d = doc, me = ++reading, p0 = pageAt(chunks[cur][0]), z = Math.min(d.numPages - 1, p0 + (long ? 80 : 6));
  if (readTo < p0 || readTo > p0 + 90) readTo = p0;
  while (readTo < z && me === reading && doc === d) { const k = readTo + 1; try { const pg = await d.getPage(k + 1); await pg.getOperatorList(); if (!drawn.has(k)) pg.cleanup(); } catch (e) { return; } readTo = Math.max(readTo, k); }
}
drive.onNeeded((yes) => {
  $("renew").classList.toggle("hide", !(yes && book)); if (yes) { drive.silent(); return; }
  if (book && AU.error) { const at = rec.pairs[cur][1], go = playing; setAudio(at); setRate(book.rate || 1); if (go) AU.play().catch(() => {}); }
});
$("renew").onclick = () => { if (!drive.renew()) drive.signIn(book.id); };
function closeBook() {
  save(true); opening++; AU.pause(); playing = false; AU.removeAttribute("src"); if (url) URL.revokeObjectURL(url); url = null; stream?.close(); stream = null; $("renew").classList.add("hide");
  for (const p of [...drawn.keys()]) drop(p);
  doc?.loadingTask.destroy(); doc = book = rec = null; info.clear(); $("pages").textContent = "";
  $("bookView").classList.add("hide"); $("shelfView").classList.remove("hide"); drawShelf();
}
$("bBack").onclick = () => history.back();
addEventListener("popstate", (e) => { if (e.state?.b) openBook(e.state.b); else if (!$("bookView").classList.contains("hide")) closeBook(); });

// ------------------------------------------------------------- pages --
async function layout() {
  // the factory's pages are all one size; another PDF's odd pages are corrected as they're read
  const vp = (await doc.getPage(1)).getViewport({ scale: 1 });
  let l = 44, r = 44, t = 44;
  for (const p of pdfDrive ? [2, 3] : [2, 3, Math.ceil(doc.numPages / 2)]) {
    if (p > doc.numPages) continue;
    const pg = await doc.getPage(p), v = pg.getViewport({ scale: 1 });
    for (const x of (await pg.getTextContent()).items) if ((x.str || "").trim()) { l = Math.min(l, x.transform[4] - 10); r = Math.min(r, v.width - x.transform[4] - x.width - 10); t = Math.min(t, v.height - x.transform[5] - x.height - 8); }
  }
  crop = { l: Math.max(0, l), r: Math.max(0, r), t: Math.max(0, t) };
  sizes = Array.from({ length: doc.numPages }, () => [vp.width, vp.height]);
  $("pages").innerHTML = sizes.map((_, i) => `<div class="pg" data-p="${i}"></div>`).join("");
  sizes.forEach((_, i) => ratio(i)); applyZoom();
}
const el = (p) => $("pages").children[p];
const inner = (p) => [sizes[p][0] - crop.l - crop.r, sizes[p][1] - crop.t];
function ratio(p) { const [w, h] = inner(p); el(p).style.aspectRatio = `${w} / ${h}`; }
function applyZoom() { $("pages").style.setProperty("--w", Math.floor($("doc").clientWidth * zoom)); }
async function pageInfo(p) {
  if (info.has(p)) return info.get(p);
  const job = (async () => {
    const d = doc, pg = await d.getPage(p + 1), vp = pg.getViewport({ scale: 1 }), items = (await pg.getTextContent()).items, P = pageString(items);
    if (Math.abs(vp.width - sizes[p][0]) > 1 || Math.abs(vp.height - sizes[p][1]) > 1) { sizes[p] = [vp.width, vp.height]; ratio(p); }
    const a = rec.pages[p], z = p + 1 < rec.pages.length ? rec.pages[p + 1] : rec.text.length;
    let i = idxAt(a); if (chunks[i][0] < a) i++;
    const first = i, spans = [];
    for (; i < chunks.length && chunks[i][0] < z; i++) spans.push([chunks[i][0] - a, Math.min(chunks[i][1], z) - a]);
    const sp = spokenOf(rec, p), at = place(sp, spans, P.s).at;
    spans.forEach((s, k) => { if (/^\d+$/.test(sp.slice(s[0], s[1]).trim()) && k === spans.length - 1) at[k] = "foot"; });   // the page number
    if (p === 0 && at.length && !at[0] && P.item.length) {      // the overview page: only its title is spoken, not always word for word
      const y = items[P.item[0]].transform[5]; let q = 0; while (q + 1 < P.item.length && (P.item[q + 1] < 0 || Math.abs(items[P.item[q + 1]].transform[5] - y) < 4)) q++;
      at[0] = [0, q + 1];
    }
    return { pg, vp, items, P, first, at };
  })();
  info.set(p, job);
  if (info.size > 14) for (const k of info.keys()) if (Math.abs(k - p) > 6) { info.delete(k); break; }
  return job.catch((e) => { info.delete(p); throw e; });
}

/** Draws the pages in view and one on each side; lets go of the rest. */
let drawT = 0;
const drawSoon = (ms = 80) => { clearTimeout(drawT); drawT = setTimeout(draw, ms); };
async function draw() {
  if (!doc || document.hidden) return;
  const D = $("doc"), top = D.scrollTop, h = D.clientHeight, need = [];
  const n = sizes.length;
  let a = bs([...Array(n).keys()], top, (i) => el(i).offsetTop);
  let z = a; while (z + 1 < n && el(z + 1).offsetTop < top + h) z++;
  for (let p = a; p <= z; p++) need.push(p);
  if (z + 1 < n) need.push(z + 1); if (a > 0) need.push(a - 1);
  for (const p of [...drawn.keys()]) if (!need.includes(p)) drop(p);
  const width = Math.min(Math.round(D.clientWidth * zoom * Math.min(devicePixelRatio || 1, 3)), 2200);
  for (const p of need) {
    const old = drawn.get(p); if (old && Math.abs(old.w - width) < 3) continue;
    try { await drawPage(p, width); } catch (e) { if (e?.name !== "RenderingCancelledException") console.error(e); }
    if (!doc) return;
  }
}
async function drawPage(p, width) {
  const d = doc, old = drawn.get(p); old?.task?.cancel();
  const e = { w: width, canvas: old?.canvas || null, task: null }; drawn.set(p, e);
  const I = await pageInfo(p); if (d !== doc || drawn.get(p) !== e) return;
  const [w, h] = inner(p), s = width / w, c = document.createElement("canvas");
  c.width = Math.round(w * s); c.height = Math.round(h * s);
  e.task = I.pg.render({ canvasContext: c.getContext("2d", { alpha: false }), viewport: I.pg.getViewport({ scale: s, offsetX: -crop.l * s, offsetY: -crop.t * s }), intent: "display" });
  try { await e.task.promise; } catch (x) { c.width = c.height = 0; if (drawn.get(p) === e) drawn.delete(p); throw x; } finally { e.task = null; }
  if (d !== doc || drawn.get(p) !== e) { c.width = c.height = 0; return; }
  if (e.canvas) { e.canvas.remove(); e.canvas.width = e.canvas.height = 0; }
  e.canvas = c; el(p).prepend(c);
}
function drop(p) {
  const e = drawn.get(p); drawn.delete(p); if (!e) return;
  e.task?.cancel(); if (e.canvas) { e.canvas.remove(); e.canvas.width = e.canvas.height = 0; }
  info.get(p)?.then((I) => { if (!drawn.has(p)) try { I.pg.cleanup(); } catch (x) { /* still drawing */ } }, () => {});
}
$("doc").addEventListener("scroll", () => drawSoon(), { passive: true });

// ------------------------------------------------------ follow the voice --
let marked = null, showN = 0;      // {p, k, at, rects}
async function show(jump) {
  if (!rec || !chunks[cur]) return;
  meta();
  const n = ++showN, i = cur, p = pageAt(chunks[i][0]); let I;
  try { I = await pageInfo(p); } catch (e) { return; }
  if (n !== showN || !rec) return;
  let k = i - I.first, at = I.at[k], near = false;
  if (at === "foot") { if (!jump) return; at = null; }
  if (!at) { near = true; for (let q = k - 1; q >= 0 && !at; q--) if (I.at[q] && I.at[q] !== "foot") at = I.at[q]; }
  document.querySelectorAll(".hl").forEach((x) => x.remove());
  const H = I.vp.height, R = at ? boxes(I.P, I.items, at[0], at[1], H) : [];
  const [w, h] = inner(p);
  for (const r of R) {
    if (near && r !== R[R.length - 1]) continue;
    const m = document.createElement("div"); m.className = "hl" + (r.gap ? " gap" : "") + (near ? " near" : "");
    m.style.cssText = `left:${(r.x0 - 2 - crop.l) / w * 100}%;top:${(r.y0 - crop.t) / h * 100}%;width:${(r.x1 - r.x0 + 4) / w * 100}%;height:${(r.y1 - r.y0) / h * 100}%`;
    el(p).append(m);
  }
  marked = { p, i, at: near ? null : at, I, R };
  follow(jump);
}
/** Where the voice is now, guessed inside the sentence by time: a box in the page's points. */
function spot() {
  const { at, I, R, i } = marked; if (!R.length) return { x0: 0, x1: 1, y0: 0, y1: 1 };
  if (!at) return R[R.length - 1];
  const a = rec.pairs[i][1], z = rec.pairs[i + 1]?.[1] ?? AU.duration, f = z > a ? Math.max(0, Math.min(0.999, (AU.currentTime - a) / (z - a))) : 0;
  const k = Math.floor(at[0] + f * (at[1] - at[0]));
  let q = Math.min(k, I.P.item.length - 1); while (q > at[0] && I.P.item[q] < 0) q--;
  return boxes(I.P, I.items, q, q + 1, I.vp.height)[0] || R[0];
}
let moving = 0;                    // a smooth scroll under way isn't started over ten times a second
function follow(jump) {
  if (!following || !marked || !doc || document.hidden || (!jump && Date.now() < moving)) return;
  const D = $("doc"), { p, R } = marked, e = el(p), [w] = inner(p), s = e.clientWidth / w, S = spot();
  const y = (v) => e.offsetTop + (v - crop.t) * s, x = (v) => e.offsetLeft + (v - crop.l) * s, vh = D.clientHeight, vw = D.clientWidth;
  let top = R.length ? y(Math.min(...R.map((r) => r.y0))) : e.offsetTop, bot = R.length ? y(Math.max(...R.map((r) => r.y1))) : top + 20;
  if (bot - top > vh * 0.5) { top = y(S.y0); bot = y(S.y1); }          // a long one: follow the line inside it
  const o = {}, st = D.scrollTop;
  if (top < st + vh * 0.06 || bot > st + vh * 0.78 || jump) o.top = Math.max(0, top - vh * 0.25);
  if (D.scrollWidth > vw + 4) { const a = x(S.x0), z = x(S.x1); if (a < D.scrollLeft + 6 || z > D.scrollLeft + vw - 10) o.left = Math.max(0, a - vw * 0.12); }
  if (o.top === undefined && o.left === undefined) return;
  if (o.top !== undefined && Math.abs(o.top - st) < 3 && o.left === undefined) return;
  const far = o.top !== undefined && Math.abs(o.top - st) > vh * 2;
  moving = Date.now() + 500;
  D.scrollTo({ ...o, behavior: jump || far || matchMedia("(prefers-reduced-motion:reduce)").matches ? "auto" : "smooth" });
}
function letGo() { if (!following || !doc) return; following = false; $("back").classList.remove("hide"); }
function comeBack() { following = true; $("back").classList.add("hide"); follow(true); }
$("back").onclick = comeBack;

// touch: one finger looks around (the page stops following), two fingers zoom, a tap plays from there
let pinch = null;
const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
$("doc").addEventListener("touchstart", (e) => { if (e.touches.length === 2) pinch = { d: dist(e.touches), z: zoom }; }, { passive: true });
$("doc").addEventListener("touchmove", (e) => {
  if (pinch && e.touches.length === 2) { if (e.cancelable) e.preventDefault(); const r = $("doc").getBoundingClientRect(), t = e.touches; setZoom(pinch.z * dist(t) / pinch.d, (t[0].clientX + t[1].clientX) / 2 - r.left, (t[0].clientY + t[1].clientY) / 2 - r.top); }
  else letGo();
}, { passive: false });
$("doc").addEventListener("touchend", (e) => { if (e.touches.length < 2) pinch = null; }, { passive: true });
$("doc").addEventListener("wheel", (e) => { if (e.ctrlKey) { e.preventDefault(); const r = $("doc").getBoundingClientRect(); setZoom(zoom * Math.exp(-e.deltaY / 300), e.clientX - r.left, e.clientY - r.top); } else letGo(); }, { passive: false });
$("doc").addEventListener("pointerdown", (e) => { if (e.pointerType === "mouse" && e.offsetX > $("doc").clientWidth) letGo(); });
function setZoom(z, fx, fy) {
  if (!doc) return; const D = $("doc"); fx ??= D.clientWidth / 2; fy ??= D.clientHeight * 0.3;
  z = Math.max(D.clientWidth > 900 ? 0.4 : 1, Math.min(4, z)); if (Math.abs(z - zoom) < 0.004) return;
  const Y = D.scrollTop + fy, X = D.scrollLeft + fx, p = bs(sizes.map((_, i) => i), Y, (i) => el(i).offsetTop), e = el(p);
  const yy = (Y - e.offsetTop) / e.clientHeight, xx = (X - e.offsetLeft) / e.clientWidth;
  zoom = z; applyZoom();
  D.scrollTop = e.offsetTop + yy * e.clientHeight - fy; D.scrollLeft = e.offsetLeft + xx * e.clientWidth - fx;
  writeJson("vrf.zoom", Math.round(zoom * 100) / 100); drawSoon(250);
}
$("bIn").onclick = () => { setZoom(zoom * 1.2); follow(); }; $("bOut").onclick = () => { setZoom(zoom / 1.2); follow(); };
let wasW = 0; new ResizeObserver(() => { if (!doc || $("doc").clientWidth === wasW) { follow(); return; } wasW = $("doc").clientWidth; if (wasW <= 900 && zoom < 1) zoom = 1; applyZoom(); follow(true); drawSoon(200); }).observe($("doc"));

$("pages").onclick = async (e) => {
  const g = e.target.closest(".pg"); if (!g || !rec) return;
  const p = +g.dataset.p, r = g.getBoundingClientRect(), [w] = inner(p), s = r.width / w, I = await pageInfo(p);
  const k = letterAt(I.P, I.items, (e.clientX - r.left) / s + crop.l, (e.clientY - r.top) / s + crop.t, I.vp.height); if (k < 0) return;
  let hit = -1, bd = Infinity;
  I.at.forEach((a, n) => { if (!a || a === "foot") return; const d = k < a[0] ? a[0] - k : k >= a[1] ? k - a[1] + 1 : 0; if (d < bd) { bd = d; hit = n; } });
  if (hit < 0 || bd > 200) return;
  const from = cur, to = I.first + hit; following = true; $("back").classList.add("hide");
  if (to === from) return;
  seekTo(to);
  toast("الصوت من هنا", 6000, ["رجّعني", () => { comeBack(); seekTo(from); }]);
};

// ------------------------------------------------------------- audio --
function meta() {
  if (!book) return; const pos = chunks[cur]?.[0] || 0, d = AU.duration;
  if (!sliding) { $("seek").value = Math.round(pos / book.len * 1000); $("sNow").textContent = ar(Math.min(100, Math.round(pos / book.len * 100))) + "٪"; $("sPage").textContent = "ص " + ar(pageAt(pos) + 1) + " من " + ar(rec.pages.length); }
  $("sLeft").textContent = d && isFinite(d) ? "باقي " + hms((d - AU.currentTime) / (AU.playbackRate || 1)) : "";
}
/** Changes only this book's place and speed, on the shelf as it is now. */
function save(now) {
  if (!book || !chunks[cur]) return; const t = Date.now(); if (!now && t - lastSave < 2000) return; lastSave = t;
  if (book.drive) { const D = readJson("vrf.drv", {}); D[book.id] = { pos: chunks[cur][0], rate: book.rate || 1, len: book.len, dur: book.dur }; writeJson("vrf.drv", D); return; }
  const pos = chunks[cur][0], B = shelf(), b = B.find((x) => x.id === book.id), o = own(); if (!b) return;
  o[book.id] = { pos, seen }; for (const k in o) if (!B.some((x) => x.id === k)) delete o[k];
  writeJson("vrf.pos", o);
  if (b.pos === pos && b.rate === book.rate) return;
  b.pos = pos; b.rate = book.rate || 1; b.updated = t; if (AU.duration && isFinite(AU.duration)) b.dur = AU.duration;
  writeJson("vr2.books", B);
}
function tick() {
  if (!rec || seekingAudio) return;
  const i = bs(rec.pairs, AU.currentTime + 0.06, (p) => p[1]);
  if (i !== cur) { cur = i; if (document.hidden) meta(); else show(); save(); } else if (!document.hidden) follow();
}
let tickT = 0;
let playing = false;
AU.ontimeupdate = () => { feed(); if (document.hidden) tick(); else meta(); };
AU.onseeked = () => { seekingAudio = false; feed(true); };
AU.onplay = () => { playing = true; playedAt = Date.now(); clearInterval(tickT); tickT = setInterval(tick, 100); icon(); awake(); };
AU.onpause = () => { if (!AU.error) playing = false; clearInterval(tickT); icon(); save(true); lock?.release?.().catch(() => {}); lock = null; };
AU.onended = () => toast("خلص الكتاب 🎉");
let tries = 0;
AU.onerror = () => {
  if (!book || !AU.getAttribute("src")) return;
  if (stream) {        // a read that failed on the way: pick it up from the same sentence
    if (drive.minutesLeft() <= 0) return $("renew").classList.remove("hide");
    if (++tries > 5) return toast("ما قدر يكمّل الصوت من Drive. تأكد من النت واضغط تشغيل", 8000);
    const go = playing, id = book.id; return void setTimeout(() => { if (book?.id !== id) return; setAudio(rec.pairs[cur][1]); setRate(book.rate || 1); if (go) AU.play().catch(() => {}); }, 1500 * tries);
  }
  toast("ما قدر يشغّل الصوت. أضف ملف الصوت مرة ثانية", 6000);
};
AU.onplaying = () => { tries = 0; };
function icon() { const on = !AU.paused; $("playIco").innerHTML = on ? '<path d="M6 5h4v14H6zm8 0h4v14h-4z"/>' : '<path d="M7 5v14l12-7z"/>'; $("bPlay").setAttribute("aria-label", on ? "إيقاف مؤقت" : "تشغيل"); }
function seekTo(i) { if (!rec) return; cur = Math.max(0, Math.min(chunks.length - 1, i)); seekingAudio = true; try { AU.currentTime = rec.pairs[cur][1]; } catch (e) { seekingAudio = false; } show(); save(true); }
function setRate(r) { book.rate = r; AU.playbackRate = AU.defaultPlaybackRate = r * BASE; $("bSpd").textContent = Math.round(r * 100) / 100 + "x"; }
const toggle = () => { if (!book) return; if (AU.error) { tries = 0; setAudio(rec.pairs[cur][1]); setRate(book.rate || 1); } if (AU.paused) { if (!following) comeBack(); AU.play().catch(() => toast("اضغط تشغيل مرة ثانية")); } else AU.pause(); };
$("bPlay").onclick = toggle;
$("bPrev").onclick = () => { if (rec) seekTo(AU.currentTime - rec.pairs[cur][1] > 1.2 ? cur : cur - 1); };
$("bNext").onclick = () => seekTo(cur + 1);
$("bSpd").onclick = () => { if (!book) return; setRate(SPEEDS.find((x) => x > (book.rate || 1) + 0.01) || SPEEDS[0]); save(true); meta(); };
let sliding = false;
$("seek").oninput = () => { if (!book) return; sliding = true; const off = book.len * $("seek").value / 1000; $("sNow").textContent = ar(Math.round($("seek").value / 10)) + "٪"; $("sPage").textContent = "ص " + ar(pageAt(off) + 1); };
$("seek").onchange = () => { sliding = false; if (!book) return; following = true; $("back").classList.add("hide"); seekTo(idxAt(Math.round(book.len * $("seek").value / 1000))); };
if ("mediaSession" in navigator) for (const [k, f] of Object.entries({ play: () => AU.play(), pause: () => AU.pause(), previoustrack: () => $("bPrev").click(), nexttrack: () => $("bNext").click() })) try { navigator.mediaSession.setActionHandler(k, f); } catch (e) { /* ignore */ }
let lock = null; async function awake() { try { if (!document.hidden && !AU.paused) lock = await navigator.wakeLock?.request("screen"); } catch (e) { /* low battery */ } }
document.addEventListener("visibilitychange", () => { if (document.hidden) save(true); else if (book) { awake(); show(true); drawSoon(0); } });
addEventListener("pagehide", () => save(true));
document.addEventListener("keydown", (e) => { if (!book || e.target.closest("input,button")) return; if (e.code === "Space") { e.preventDefault(); toggle(); } else if (e.key === "ArrowLeft") $("bPrev").click(); else if (e.key === "ArrowRight") $("bNext").click(); else if (["ArrowUp", "ArrowDown", "PageUp", "PageDown"].includes(e.key)) letGo(); });

/* The reader open on the same book in another tab or beside this one: it saves its place every couple of
 * seconds while it plays. Two voices at once would be a mess, so ours stops and the page follows the reader's. */
addEventListener("storage", (e) => {
  if (e.key !== "vr2.books") return; if (!book) { drawShelf(); return; }
  const b = shelf().find((x) => x.id === book.id); if (!b || b.pos === seen || b.pos === chunks[cur]?.[0]) return;
  seen = b.pos;
  if (Date.now() - playedAt < 3000 && !AU.paused) return;      // it's the reader stopping because we started
  if (!AU.paused) { AU.pause(); toast("القارئ الصوتي يشتغل على نفس الكتاب، فوقفت الصوت هنا وصرت أتبعه", 6000); }
  const i = idxAt(b.pos); if (i === cur) return;
  cur = i; seekingAudio = true; try { AU.currentTime = rec.pairs[cur][1]; } catch (x) { seekingAudio = false; } show();
});

const from = drive.back();
if (from?.tab) document.body.innerHTML = '<p style="padding:40px;text-align:center">تجدد الإذن ✓ ارجع لتبويب الكتاب.</p>';
else {
  history.replaceState(null, "", location.pathname);
  drawShelf().then(() => { if (from?.error) toast(from.error, 9000); else if (from?.go === "list") fetchList(); else if (from?.go) openBook(from.go); },
    (e) => { console.error(e); $("list").textContent = "المتصفح ما سمح بالتخزين. جرّب بدون الوضع الخفي."; });
}
