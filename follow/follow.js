// Plays a book of the voice reader's shelf over its real PDF pages: colours the spoken sentence and
// scrolls with it. Shares the shelf, the place and the speed with the reader through the same storage
// (IndexedDB "vr2", localStorage "vr2.books"). The book opened last is kept in a database of its own ("vrf"):
// its PDF, and its audio when the reader doesn't have it. Opening another one replaces it.
import { pageString, place, boxes } from "./map.js?v=1.9";
const VERSION = "1.12";
const PDFJS = "./vendor/pdf.min.mjs", WORKER = new URL("./vendor/pdf.worker.min.mjs", import.meta.url).href;
const SPEEDS = [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.5, 4, 4.5, 5];
// 1.10, same as the reader 2.4 (his ask, Dec 30): the speed label is the recording's own speed, like YouTube (it was the label x 1.55 since 2.2).
// A speed saved under the old scale is carried over once, to the nearest label, so what he hears stays about the same.
(()=>{try{if(localStorage.getItem('vr2.trueRate'))return;localStorage.setItem('vr2.trueRate','1');
  const S=[1,1.25,1.5,1.75,2,2.25,2.5,2.75,3,3.5,4,4.5,5],near=r=>S.reduce((a,b)=>Math.abs(b-r*1.55)<Math.abs(a-r*1.55)?b:a);
  const B=JSON.parse(localStorage.getItem('vr2.books')||'null');if(Array.isArray(B)){for(const b of B)b.rate=near(b.rate||1);localStorage.setItem('vr2.books',JSON.stringify(B))}
  const M=JSON.parse(localStorage.getItem('vrf.mine')||'null');if(M&&typeof M==='object'){for(const k in M)M[k].rate=near(M[k].rate||1);localStorage.setItem('vrf.mine',JSON.stringify(M))}
}catch(e){}})();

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
const pdfGet = (id) => tx("vrf", "pdf", "readonly", (s) => s.get(id));
const pdfKeep = async (id, v) => { await tx("vrf", "pdf", "readwrite", (s) => s.clear()); await tx("vrf", "pdf", "readwrite", (s) => s.put(v, id)); };
const pdfDel = (id) => tx("vrf", "pdf", "readwrite", (s) => s.delete(id));
const mine = () => readJson("vrf.mine", {});      // books that aren't on the reader's shelf: {id: {title, pos, rate, len, dur, at}}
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
/** Opens a PDF from the phone's storage piece by piece, so a 140 MB book never sits in memory whole. */
async function openPdf(blob) {
  const L = await lib();
  class R extends L.PDFDataRangeTransport { requestDataRange(a, z) { blob.slice(a, z).arrayBuffer().then((x) => this.onDataRange(a, new Uint8Array(x)), () => this.abort()); } }
  const task = L.getDocument({ range: new R(blob.size, null), rangeChunkSize: 262144, disableAutoFetch: true, disableStream: true, isEvalSupported: false, verbosity: 0 });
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

/* 1.11, same as the reader 2.6 (his ask, Dec 31): a corrected copy of a book takes the old one's place, so there's never two of one book.
 * Same book = same number and name (a "(1)" a download adds doesn't count). His place moves to the same sentence in
 * the new text, or the nearest one before it that's still there; if none is found, the same percentage. */
const bookKey=t=>String(t||'').replace(/\.(pdf|vrbook)$/i,'').replace(/\s*\(\d+\)$/,'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
function carryPlace(oldRec,pos,newRec){
  const N=newRec.text,S=newRec.pairs.map(p=>p[0]),at=v=>{let j=0;for(let q=0;q<S.length;q++){if(S[q]<=v)j=q;else break}return S[j]||0};
  if(!oldRec)return {pos:null,found:false};if(!pos)return {pos:0,found:'same'};
  const P=oldRec.pairs,T=oldRec.text,guess=pos/Math.max(1,T.length)*N.length;
  let i=0;for(let k=0;k<P.length;k++){if(P[k][0]<=pos)i=k;else break}
  for(let k=i,n=0;k>=0&&n<40;k--,n++){
    const s=T.slice(P[k][0],k+1<P.length?P[k+1][0]:T.length).trim();if(!s||(s.length<12&&k!==i))continue;
    let best=-1,bd=Infinity,x=N.indexOf(s);while(x>=0){const d=Math.abs(x-guess);if(d<bd){bd=d;best=x}x=N.indexOf(s,x+1)}
    if(best>=0)return {pos:at(best+1),found:k===i?'same':'before'};
  }
  return {pos:at(guess),found:false};
}
const placeNote=f=>f==='same'?'وصلت نسخة مصححة وأخذت مكان القديمة، وتكمّل من نفس الجملة':f==='before'?'وصلت نسخة مصححة وأخذت مكان القديمة. جملتك تغيّرت، فتكمّل من أقرب جملة قبلها':'وصلت نسخة مصححة وأخذت مكان القديمة. ما لقيت جملتك فيها، فحطيتك على نفس النسبة من الكتاب';
// ------------------------------------------------------------- shelf --
const stem = (n) => String(n || "").replace(/\.(pdf|vrbook)$/i, "").replace(/\s*\(\d+\)$/, "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const numOf = (t) => { const m = /^\s*(\d+)/.exec(t || ""); return m ? +m[1] : Infinity; };
const pct = (b) => (b.len ? Math.min(100, Math.round(placeOf(b) / b.len * 100)) : 0);
async function drawShelf() {
  const B = shelf(), keys = await tx("vrf", "pdf", "readonly", (s) => s.getAllKeys());
  const kept = new Set();
  for (const k of keys) { if (B.length && k[0] !== "x" && !B.some((b) => b.id === k)) await pdfDel(k); else kept.add(k); }      // gone from the reader's shelf
  const M = mine(), all = B.sort((a, b) => numOf(a.title) - numOf(b.title) || a.title.localeCompare(b.title));
  for (const k of kept) if (k[0] === "x" && M[k]) all.push({ id: k, ...M[k] });
  all.sort((a, b) => kept.has(b.id) - kept.has(a.id));       // the open book first
  $("list").innerHTML = all.map((b) => `<div class="bkrow"><button class="bk" data-id="${esc(b.id)}"><b>${esc(b.title)}</b><small>${ar(pct(b))}٪${b.dur ? " · " + hms(b.dur) : ""}</small>${kept.has(b.id) ? '<small class="ok">كمّل ◂</small>' : '<small class="no">+ الـPDF</small>'}<span class="bar"><i style="width:${pct(b)}%"></i></span></button></div>`).join("");
  $("list").querySelectorAll("[data-id]").forEach((el) => el.onclick = () => { const id = el.dataset.id; if (kept.has(id)) return openBook(id); want = id; $("fPdf").click(); });
  $("bAdd").textContent = hand.pdf ? "باقي ملف الصوت. اضغط واختره" : hand.aud ? "باقي ملف الـPDF. اضغط واختره" : "افتح كتاب: اختر ملف الصوت";
  $("hint").textContent = hand.pdf ? stem2(hand.pdf.name) + ".vrbook" : hand.aud ? hand.aud.title + ".pdf" : "بعد ملف الصوت يطلب منك الـPDF. تلقى Drive في قائمة ☰ إذا ما طلع قدامك.";
}
const stem2 = (n) => n.replace(/\.(pdf|vrbook)$/i, "");
let want = null, hand = { aud: null, pdf: null };      // picked one of the two, the other still to come
// 1.12 (his ask, Dec 31): one press for the audio (its own picker, our file type named so Chrome on Android doesn't offer
// the camera and the recorder first), one for the PDF; «كل الملفات» opens the picker as before, both files at once allowed
$("bAdd").onclick = () => (hand.aud ? $("fPdf") : $("fAud")).click();
$("bAll").onclick = () => $("fMany").click();
$("fAud").onchange = async (e) => { const f = [...e.target.files]; e.target.value = ""; if (f.length) await take(f, null); };
$("fPdf").onchange = async (e) => { const f = [...e.target.files], w = want; want = null; e.target.value = ""; if (f.length) await take(f, w); };
$("fMany").onchange = async (e) => { const f = [...e.target.files]; e.target.value = ""; if (f.length) await take(f, null); };

/** One pick: finds the audio and the PDF of a book in it and opens it. Says true once a book is open. */
async function take(files, target) {
  toast("أفتح الكتاب…", 120000);
  try {
    const pdfs = [];
    for (const f of files) {
      const s = String.fromCharCode(...new Uint8Array(await f.slice(0, 1024).arrayBuffer()));
      if (s.startsWith("VRB1")) hand.aud = await readAudio(f); else if (s.includes("%PDF-")) pdfs.push(f); else throw new Error(`${f.name}: مو ملف كتاب (‎.vrbook أو PDF)`);
    }
    if (!pdfs.length && hand.pdf) pdfs.push(hand.pdf);
    if (hand.aud && !pdfs.length) {
      const k = await pdfGet(hand.aud.id); if (k) { const id = hand.aud.id; hand = { aud: null, pdf: null }; document.querySelector(".toast")?.remove(); await openBook(id); return true; }
      await drawShelf(); toast("تمام، باقي الـPDF", 3000); return false;
    }
    for (const f of pdfs) {
      const hit = await match(f, target); if (!hit) continue;
      hand = { aud: null, pdf: null }; document.querySelector(".toast")?.remove();
      await openBook(hit.id, { rec: hit.rec, pdf: f, title: hit.title });
      if (hit.note) toast(hit.note, 6000);
      // it's playing from the picked files already; the copy for next time is made behind it
      pdfKeep(hit.id, { blob: new Blob([f], { type: "application/pdf" }), name: f.name, ...(hit.id[0] === "x" && { rec: hit.rec }) })
        .then(() => { if (hit.replaces) { const M = mine(); delete M[hit.replaces]; writeJson("vrf.mine", M); } })
        .catch((e) => { console.error(e); toast("الكتاب شغال، بس ما كفت المساحة أحفظه للمرة الجاية", 6000); });
      return true;
    }
    if (target) throw new Error("هذا الـPDF مو لنفس الكتاب. اختر اللي اسمه نفس اسمه");
    if (hand.aud) { hand = { aud: null, pdf: null }; throw new Error("الملفين مو لنفس الكتاب. اختر الصوت والـPDF بنفس الاسم"); }
    hand.pdf = pdfs[0]; await drawShelf(); toast("تمام، باقي ملف الصوت", 3000); return false;
  } catch (x) { console.error(x); await drawShelf(); toast(x.message || "ما قدرت أفتح الملف", 9000); return false; }
}
/** A .vrbook as a book: the reader's own copy when it's on the shelf, else straight from the file. */
async function readAudio(f) {
  const n = new DataView(await f.slice(0, 8).arrayBuffer()).getUint32(4, true), j = JSON.parse(await f.slice(8, 8 + n).text());
  const fp = j.text.length + ":" + j.pairs.length + ":" + j.title, old = shelf().find((b) => b.fp === fp), name = stem2(f.name);
  if (old) { const rec = await recGet(old.id).catch(() => null); if (rec) return { id: old.id, title: old.title, rec }; }
  const title = /^\s*\d/.test(name) ? name : j.title || name, nrec = { text: j.text, pages: j.pages, pairs: j.pairs, audio: f.slice(8 + n, f.size, "audio/mpeg") };
  // 1.11: a corrected copy of a book on the reader's shelf takes its place there (saved whole first, then the old one goes)
  const prev = shelf().filter((b) => bookKey(b.title) === bookKey(title)).sort((a, b) => (b.updated || 0) - (a.updated || 0))[0];
  if (prev) return await swapShelf(prev, title, fp, f.size - 8 - n, j.kbps, nrec);
  let h = 5381; for (const c of fp) h = (h * 33 ^ c.charCodeAt(0)) >>> 0;
  const id = "x" + h.toString(36), M = mine();
  // a corrected copy of a book opened here only: the place and speed carry over; the old one goes once the new one is kept
  const oid = Object.keys(M).filter((k) => k !== id && bookKey(M[k].title) === bookKey(title)).sort((a, b) => (M[b].at || 0) - (M[a].at || 0))[0];
  if (oid && !M[id]) {
    const o = M[oid], k = await pdfGet(oid).catch(() => null), c = carryPlace(k?.rec, o.pos || 0, nrec);
    if (c.pos == null) { c.pos = Math.round((o.len ? (o.pos || 0) / o.len : 0) * j.text.length); c.found = false; }
    M[id] = { title: o.title || title, pos: c.pos, rate: o.rate || 1, len: j.text.length, dur: o.dur, at: Date.now() }; writeJson("vrf.mine", M);
    return { id, title: o.title || title, rec: nrec, replaces: oid, note: placeNote(c.found) };
  }
  return { id, title, rec: nrec };
}
/** 1.11: the reader's copy of a book swapped for its corrected one: same spot on the shelf, speed kept, place carried over. */
async function swapShelf(prev, title, fp, bytes, kbps, nrec) {
  if (book && book.id === prev.id) closeBook();
  const id = "b" + Date.now().toString(36);
  await tx("vr2", "b", "readwrite", (s) => s.put(nrec, id));
  const orec = await recGet(prev.id).catch(() => null), c = carryPlace(orec, placeOf(prev), nrec);
  if (c.pos == null) { c.pos = Math.round((prev.len ? placeOf(prev) / prev.len : 0) * nrec.text.length); c.found = false; }
  const B = shelf(), k = B.findIndex((b) => b.id === prev.id), nb = { ...prev, id, title: prev.title, fp, len: nrec.text.length, pos: c.pos, dur: bytes * 8 / ((kbps || 32) * 1000), updated: Date.now() };
  if (k >= 0) B[k] = nb; else B.push(nb);
  writeJson("vr2.books", B);
  const o = own(); delete o[prev.id]; writeJson("vrf.pos", o);
  await tx("vr2", "b", "readwrite", (s) => s.delete(prev.id)).catch(() => {}); await pdfDel(prev.id).catch(() => {});
  return { id, title: prev.title, rec: nrec, note: placeNote(c.found) };
}
/** The book this PDF belongs to: the audio just picked, the row pressed, or one on the shelf. */
async function match(f, target) {
  let doc; try { doc = await openPdf(f); } catch (e) { throw new Error(`ما قدرت أفتح ${f.name}`); }
  try {
    if (hand.aud) return await fits(doc, hand.aud.rec) ? hand.aud : null;
    const s = stem(f.name), B = shelf(), order = target ? B.filter((b) => b.id === target) : [...B.filter((b) => stem(b.title) === s), ...B.filter((b) => stem(b.title) !== s)];
    for (const b of order) { const rec = await recGet(b.id).catch(() => null); if (rec && await fits(doc, rec)) return { id: b.id, title: b.title, rec }; }
    return null;
  } finally { doc.loadingTask.destroy(); }
}

// -------------------------------------------------------------- book --
const AU = new Audio(); AU.preload = "auto"; AU.preservesPitch = true;
/* 1.10, same as the reader 2.4 (his ask, Dec 30: too quiet in the car): the voice goes through a compressor and a limiter, about 8 dB louder
 * (his books: speech -22 dB with peaks near 0, after it -14 dB with peaks under -1.4 dB). Built on the first tap on
 * play, since the browser allows sound processing only after a tap. He can switch it off with the speaker button. */
const loudOn=()=>{try{return localStorage.getItem('vr2.loud')!=='0'}catch(e){return true}};
let LX=null;
function loudWire(){if(!LX)return;try{LX.src.disconnect()}catch(e){}LX.src.connect(loudOn()?LX.inp:LX.ctx.destination)}
function loudUp(){
  if(LX){if(LX.ctx.state!=='running')LX.ctx.resume().catch(()=>{});return}
  if(!loudOn())return;
  try{const C=window.AudioContext||window.webkitAudioContext;if(!C)return;const ctx=new C(),src=ctx.createMediaElementSource(AU);
    const g=ctx.createGain();g.gain.value=2;
    const c=ctx.createDynamicsCompressor();c.threshold.value=-30;c.knee.value=6;c.ratio.value=3;c.attack.value=0.003;c.release.value=0.15;
    const L=ctx.createDynamicsCompressor();L.threshold.value=-8;L.knee.value=0;L.ratio.value=20;L.attack.value=0.001;L.release.value=0.05;
    g.connect(c);c.connect(L);L.connect(ctx.destination);LX={ctx,src,inp:g};loudWire();
    ctx.onstatechange=()=>{if(ctx.state!=='running'&&!AU.paused)ctx.resume().catch(()=>{})};
  }catch(e){LX=null}}

let book = null, rec = null, doc = null, chunks = [], cur = 0, url = null, opening = 0, seekingAudio = false, lastSave = 0, seen = null, playedAt = 0;
let sizes = [], crop = { l: 0, r: 0, t: 0 }, zoom = 1, following = true;
const info = new Map();        // page -> what's on it and where each sentence sits
const drawn = new Map();       // page -> {canvas, w, task}
const bs = (a, v, get) => { let lo = 0, hi = a.length - 1, r = 0; while (lo <= hi) { const m = (lo + hi) >> 1; if (get(a[m]) <= v) { r = m; lo = m + 1; } else hi = m - 1; } return r; };
const idxAt = (off) => bs(chunks, off, (c) => c[0]);
const pageAt = (off) => bs(rec.pages, off, (x) => x);
const say = (m) => { $("msg").textContent = m || ""; $("msg").classList.toggle("hide", !m); };

async function openBook(id, now) {
  const me = ++opening, own1 = id[0] === "x", b = own1 ? { pos: 0, rate: 1, title: now?.title, ...mine()[id], id } : shelf().find((x) => x.id === id); if (!b || !b.title) return drawShelf();
  $("shelfView").classList.add("hide"); $("bookView").classList.remove("hide");
  if (history.state?.b !== id) history.pushState({ b: id }, "");
  $("title").textContent = b.title; $("pages").textContent = ""; say("أفتح الكتاب…");
  try {
    const k = now ? null : await pdfGet(id), r = now ? now.rec : own1 ? k?.rec : await recGet(id), p = now ? { blob: now.pdf } : k;
    if (!r) throw new Error("ملف الصوت انحذف من هذا الجهاز. أضفه مرة ثانية من ملف .vrbook");
    if (!p) throw new Error("الـPDF مو موجود. ارجع واختره مرة ثانية");
    const d = await openPdf(p.blob);
    if (me !== opening) { d.loadingTask.destroy(); return; }
    if (own1) b.len = r.text.length;
    book = b; rec = r; doc = d; info.clear(); drawn.clear(); following = true; stopLooking();
    const P = r.pairs; chunks = P.map((x, i) => [x[0], i + 1 < P.length ? P[i + 1][0] : r.text.length]);
    seen = b.pos || 0; const o = own()[id]; if (o && b.pos === o.pos) seen = o.seen;
    cur = idxAt(placeOf(b));
    zoom = readJson("vrf.zoom", 1);
    await layout();
    if (me !== opening) return;
    if (url) URL.revokeObjectURL(url);
    seekingAudio = true; url = URL.createObjectURL(r.audio); AU.src = url;
    const at = P[cur] ? P[cur][1] : 0;
    AU.addEventListener("loadedmetadata", () => { try { AU.currentTime = at; } catch (e) { /* ignore */ } setTimeout(() => { seekingAudio = false; }, 1500); meta(); }, { once: true });
    setRate(b.rate || 1); say("");
    if ("mediaSession" in navigator) try { navigator.mediaSession.metadata = new MediaMetadata({ title: b.title, artist: "القارئ مع الـPDF" }); } catch (e) { /* ignore */ }
    await show(true); draw();
  } catch (x) { console.error(x); if (me === opening) say(x.message || "ما قدرت أفتح الكتاب"); }
}
function closeBook() {
  save(true); opening++; AU.pause(); AU.removeAttribute("src"); if (url) URL.revokeObjectURL(url); url = null;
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
  for (const p of [2, 3, Math.ceil(doc.numPages / 2)]) {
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
$("doc").addEventListener("scroll", () => { drawSoon(); if (lookT) { clearTimeout(lookT); lookT = setTimeout(settle, 500); } }, { passive: true });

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
  if (!following && !lookT && inView(0.12, 0.7)) following = true;      // the voice reached the part he's looking at
  if (following ? !$("bReturn").classList.contains("hide") : true) bar();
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
  if (!following || lookT || !marked || !doc || document.hidden || (!jump && Date.now() < moving)) return;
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
/* The reading place moves with the voice only (his ask, Dec 25). Scrolling and the slider just look around, and the
 * bar at the bottom brings the page back. Starting from another sentence takes three steps on purpose, so a touch in
 * the pocket can't do it: pause, tap the sentence, press «ابدأ من هنا». While it plays a tap does nothing. */
let lookT = 0, lookFrom = 0, held = false, here = null, hereT = 0;      // here: the sentence he pointed at
function bar() {
  const away = !following && !!doc, start = here !== null && AU.paused;
  $("bReturn").classList.toggle("hide", !away); $("bHere").classList.toggle("hide", !start); $("bar").classList.toggle("hide", !away && !start);
  if (away && marked) $("bReturn").textContent = `↧ ارجع للصوت (ص ${ar(marked.p + 1)})`;
}
function stopLooking() { clearTimeout(lookT); lookT = 0; clearTimeout(hereT); here = null; document.querySelectorAll(".pt").forEach((x) => x.remove()); bar(); }
/** Is the sentence being read inside this part of the screen? */
function inView(a, z) {
  if (!marked?.R.length) return false; const D = $("doc"), e = el(marked.p), k = e.clientWidth / inner(marked.p)[0], S = spot(), y = e.offsetTop + (S.y0 - crop.t) * k - D.scrollTop;
  return y > D.clientHeight * a && y < D.clientHeight * z;
}
function look() {
  if (!doc) return; if (!lookT) lookFrom = $("doc").scrollTop;
  if (here !== null && !lookT) { here = null; document.querySelectorAll(".pt").forEach((x) => x.remove()); }
  clearTimeout(lookT); lookT = setTimeout(settle, 500);
}
/** The finger is up and the page stopped: a small slip with the sentence still on screen changes nothing. */
function settle() {
  if (held) { lookT = setTimeout(settle, 300); return; } lookT = 0; if (!doc) return;
  if (following) following = Math.abs($("doc").scrollTop - lookFrom) < $("doc").clientHeight * 0.25 && inView(0, 0.95); else if (inView(0.12, 0.7)) following = true;
  bar(); follow();
}
function comeBack() { following = true; stopLooking(); follow(true); }
$("bReturn").onclick = comeBack;
$("bHere").onclick = () => {
  if (here === null || !AU.paused) return; const from = cur, to = here;
  following = true; stopLooking(); seekTo(to); AU.play().catch(() => {});
  toast("الصوت من هنا", 12000, ["رجّعني", () => { following = true; stopLooking(); seekTo(from); }]);
};
/** Shows a sentence without moving the voice. */
async function viewAt(i) {
  const p = pageAt(chunks[i][0]); let I; try { I = await pageInfo(p); } catch (e) { return; }
  following = false; clearTimeout(lookT); lookT = 0; const at = I.at[i - I.first], b = at && at !== "foot" ? boxes(I.P, I.items, at[0], at[1], I.vp.height) : [];
  const e = el(p), k = e.clientWidth / inner(p)[0];
  $("doc").scrollTo({ top: Math.max(0, e.offsetTop + (b.length ? (b[0].y0 - crop.t) * k : 0) - $("doc").clientHeight * 0.25) }); bar(); drawSoon(0);
}
function point(i, p, R) {
  document.querySelectorAll(".pt").forEach((x) => x.remove()); here = i; const [w, h] = inner(p);
  for (const r of R) { if (r.gap) continue; const m = document.createElement("div"); m.className = "pt"; m.style.cssText = `left:${(r.x0 - 2 - crop.l) / w * 100}%;top:${(r.y0 - crop.t) / h * 100}%;width:${(r.x1 - r.x0 + 4) / w * 100}%;height:${(r.y1 - r.y0) / h * 100}%`; el(p).append(m); }
}
/** The sentence printed at this point of the screen, or null. */
async function sentenceAt(cx, cy) {
  const g = document.elementsFromPoint(cx, cy).find((x) => x.classList?.contains("pg")); if (!g || !rec) return null;
  const p = +g.dataset.p, r = g.getBoundingClientRect(), k = r.width / inner(p)[0], I = await pageInfo(p);
  let hit = null, bd = Infinity;
  I.at.forEach((a, n) => { if (!a || a === "foot") return; for (const b of boxes(I.P, I.items, a[0], a[1], I.vp.height)) { const x = (cx - r.left) / k + crop.l, y = (cy - r.top) / k + crop.t, d = Math.hypot(Math.max(b.x0 - x, 0, x - b.x1) * 0.3, Math.max(b.y0 - y, 0, y - b.y1)); if (d < bd) { bd = d; hit = I.first + n; } } });
  return hit;
}

// touch: one finger looks around, two fingers zoom, a tap points at a sentence and offers to read from it
let pinch = null;
const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
$("doc").addEventListener("touchstart", (e) => { held = true; if (e.touches.length === 2) pinch = { d: dist(e.touches), z: zoom }; }, { passive: true });
$("doc").addEventListener("touchmove", (e) => {
  if (pinch && e.touches.length === 2) { if (e.cancelable) e.preventDefault(); const r = $("doc").getBoundingClientRect(), t = e.touches; setZoom(pinch.z * dist(t) / pinch.d, (t[0].clientX + t[1].clientX) / 2 - r.left, (t[0].clientY + t[1].clientY) / 2 - r.top); }
  else look();
}, { passive: false });
for (const k of ["touchend", "touchcancel"]) $("doc").addEventListener(k, (e) => { if (e.touches.length < 2) pinch = null; held = e.touches.length > 0; }, { passive: true });
$("doc").addEventListener("wheel", (e) => { if (e.ctrlKey) { e.preventDefault(); const r = $("doc").getBoundingClientRect(); setZoom(zoom * Math.exp(-e.deltaY / 300), e.clientX - r.left, e.clientY - r.top); } else look(); }, { passive: false });
$("doc").addEventListener("pointerdown", (e) => { if (e.pointerType === "mouse" && e.offsetX > $("doc").clientWidth) look(); });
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
let wasW = 0; new ResizeObserver(() => { if (!doc || $("doc").clientWidth === wasW) { follow(); return; } wasW = $("doc").clientWidth; if (wasW <= 900 && zoom < 1) zoom = 1;
  const D = $("doc"), p = bs(sizes.map((_, i) => i), D.scrollTop, (i) => el(i).offsetTop), y = (D.scrollTop - el(p).offsetTop) / el(p).clientHeight;      // the phone was turned: the same spot stays on top
  applyZoom(); if (!following) D.scrollTop = el(p).offsetTop + y * el(p).clientHeight; follow(true); drawSoon(200); }).observe($("doc"));

$("pages").onclick = async (e) => {
  if (!AU.paused) return;
  const i = await sentenceAt(e.clientX, e.clientY); if (i === null || !doc || !AU.paused) return;
  if (i === cur) { if (!following) comeBack(); return; }
  const p = pageAt(chunks[i][0]), I = await pageInfo(p), at = I.at[i - I.first]; point(i, p, boxes(I.P, I.items, at[0], at[1], I.vp.height)); bar();
  clearTimeout(hereT); hereT = setTimeout(() => { here = null; document.querySelectorAll(".pt").forEach((x) => x.remove()); bar(); }, 10000);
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
  if (book.id[0] === "x") {
    const M = mine(); M[book.id] = { title: book.title, pos: chunks[cur][0], rate: book.rate || 1, len: book.len, dur: isFinite(AU.duration) && AU.duration || book.dur, at: t };
    for (const k of Object.keys(M).sort((x, y) => M[y].at - M[x].at).slice(60)) delete M[k];
    writeJson("vrf.mine", M); return;
  }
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
AU.ontimeupdate = () => { if (document.hidden) tick(); else meta(); };
AU.onseeked = () => { seekingAudio = false; };
AU.onplay = () => { if (LX && LX.ctx.state !== "running") LX.ctx.resume().catch(() => {}); stopLooking(); playedAt = Date.now(); clearInterval(tickT); tickT = setInterval(tick, 100); icon(); awake(); };
AU.onpause = () => { clearInterval(tickT); icon(); save(true); lock?.release?.().catch(() => {}); lock = null; };
AU.onended = () => toast("خلص الكتاب 🎉");
AU.onerror = () => { if (book && AU.src) toast("ما قدر يشغّل الصوت. أضف ملف الصوت مرة ثانية", 6000); };
function icon() { const on = !AU.paused; $("playIco").innerHTML = on ? '<path d="M6 5h4v14H6zm8 0h4v14h-4z"/>' : '<path d="M7 5v14l12-7z"/>'; $("bPlay").setAttribute("aria-label", on ? "إيقاف مؤقت" : "تشغيل"); }
function seekTo(i) { if (!rec) return; cur = Math.max(0, Math.min(chunks.length - 1, i)); seekingAudio = true; try { AU.currentTime = rec.pairs[cur][1]; } catch (e) { seekingAudio = false; } show(); save(true); }
function setRate(r) { book.rate = r; AU.playbackRate = AU.defaultPlaybackRate = r; $("bSpd").textContent = Math.round(r * 100) / 100 + "x"; }
const toggle = () => { if (!book) return; if (AU.paused) { if (!following) comeBack(); loudUp(); AU.play().catch(() => toast("اضغط تشغيل مرة ثانية")); } else AU.pause(); };
$("bPlay").onclick = toggle;
$("bPrev").onclick = () => { if (rec) seekTo(AU.currentTime - rec.pairs[cur][1] > 1.2 ? cur : cur - 1); };
$("bNext").onclick = () => seekTo(cur + 1);
function showLoud() { const on = loudOn(); $("bLoud").textContent = on ? "🔊 عالي" : "🔈 عادي"; $("bLoud").setAttribute("aria-pressed", on); }
$("bLoud").onclick = () => { try { localStorage.setItem("vr2.loud", loudOn() ? "0" : "1"); } catch (e) { /* ignore */ } if (loudOn()) loudUp(); loudWire(); showLoud(); }; showLoud();
$("bSpd").onclick = () => { if (!book) return; setRate(SPEEDS.find((x) => x > (book.rate || 1) + 0.01) || SPEEDS[0]); save(true); meta(); };
let sliding = false;
$("seek").oninput = () => { if (!book) return; sliding = true; const off = book.len * $("seek").value / 1000; $("sNow").textContent = ar(Math.round($("seek").value / 10)) + "٪"; $("sPage").textContent = "ص " + ar(pageAt(off) + 1); };
$("seek").onchange = () => { sliding = false; if (!book) return; const i = idxAt(Math.round(book.len * $("seek").value / 1000)); meta(); viewAt(i); };
if ("mediaSession" in navigator) for (const [k, f] of Object.entries({ play: () => AU.play(), pause: () => AU.pause(), previoustrack: () => $("bPrev").click(), nexttrack: () => $("bNext").click() })) try { navigator.mediaSession.setActionHandler(k, f); } catch (e) { /* ignore */ }
let lock = null; async function awake() { try { if (!document.hidden && !AU.paused) lock = await navigator.wakeLock?.request("screen"); } catch (e) { /* low battery */ } }
document.addEventListener("visibilitychange", () => { if (document.hidden) save(true); else if (book) { awake(); show(true); drawSoon(0); } });
addEventListener("pagehide", () => save(true));
document.addEventListener("keydown", (e) => { if (!book || e.target.closest("input,button")) return; if (e.code === "Space") { e.preventDefault(); toggle(); } else if (e.key === "ArrowLeft") $("bPrev").click(); else if (e.key === "ArrowRight") $("bNext").click(); else if (["ArrowUp", "ArrowDown", "PageUp", "PageDown"].includes(e.key)) look(); });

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

history.replaceState(null, "", location.pathname);
drawShelf().catch((e) => { console.error(e); $("list").textContent = "المتصفح ما سمح بالتخزين. جرّب بدون الوضع الخفي."; });
// 1.3 to 1.5 left a helper behind in browsers that opened them
navigator.serviceWorker?.getRegistrations().then((R) => R.forEach((r) => r.scope.endsWith("/follow/") && r.unregister())).catch(() => {});
