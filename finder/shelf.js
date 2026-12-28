// His books as files. In Drive, beside the list, there are two folders: «الجاهز» holds only books that
// were opened and found whole, one PDF each with its number first, and the factory takes from it;
// «تحت الشغل» holds what still needs something, and any PDF he puts there himself is checked and
// moves to «الجاهز» with its number. A number that already has a file is never fetched again.
const Q = new URL(import.meta.url).search;
const C = await import("./check.js" + Q), J = await import("./merge.js" + Q), W = await import("./web.js" + Q);
export const TOP = "ملخص الكتب", FINAL = "الكتب النهائية", HOME = "البحث عن الكتب", READY = "الجاهز", WORK = "تحت الشغل", FACTORY = "الكتب";
const TEST = /[?&]shelf=test\b/.test(location.search), KEY = TEST ? "home-test" : "home", RW = { mode: "readwrite" };
const sub = (d, n, create = false) => d.getDirectoryHandle(n, { create });
const has = async (d, n) => { try { return await sub(d, n); } catch (e) { return null; } };

// ------------------------------------------------------------- folders --
/** The factory's own folder on this computer (read only here, never written). */
async function factoryRoot() {
  try {
    if (TEST) return await navigator.storage.getDirectory();
    if (!(await indexedDB.databases()).some((d) => d.name === "bsum")) return null;
    const db = await new Promise((ok, no) => { const r = indexedDB.open("bsum"); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
    const h = await new Promise((ok) => { const q = db.transaction("kv").objectStore("kv").get("root"); q.onsuccess = () => ok(q.result); q.onerror = () => ok(null); }); db.close();
    return h && (await h.queryPermission({ mode: "read" })) === "granted" ? h : null;
  } catch (e) { return null; }
}
/** From the folder he picked to «البحث عن الكتب», wherever above it he pointed. */
async function homeOf(h) {
  if (h.name === HOME) return h;
  if (h.name === READY || h.name === WORK) throw new Error(`هذا «${h.name}» نفسه. اختر «${TOP}» اللي فوقه.`);
  let top = h.name === TOP ? h : await has(h, TOP); if (!top) throw new Error(`اختر مجلد «${TOP}» من قرص Google Drive.`);
  const home = await has(top, HOME); if (home) return home;
  const mine = await factoryRoot();
  if ((mine && !TEST && (await mine.isSameEntry(top))) || (await has(top, FACTORY)) || !(await has(top, FINAL))) throw new Error(`هذا «${TOP}» اللي على الكمبيوتر. المطلوب اللي بنفس الاسم داخل قرص Google Drive، وفيه «${HOME}».`);
  return sub(top, HOME, true);
}
export async function pick() {
  const h = TEST ? await sub(await navigator.storage.getDirectory(), TOP, true) : await showDirectoryPicker({ id: "bookshelf", mode: "readwrite" });
  if (TEST) await sub(h, HOME, true);
  const home = await homeOf(h); await sub(home, READY, true); await sub(home, WORK, true);
  await J.kv(KEY, home); return where(false);
}
/** {st: "none" | "ask" | "gone" | "ok", ready, work} */
export async function where(ask) {
  const home = await J.kv(KEY).catch(() => null); if (!home) return { st: "none" };
  if (!TEST) { let p = await home.queryPermission(RW); if (p !== "granted" && ask) p = await home.requestPermission(RW); if (p !== "granted") return { st: "ask" }; }
  try { return { st: "ok", ready: await sub(home, READY, true), work: await sub(home, WORK, true) }; } catch (e) { return { st: "gone" }; }
}
export const HUGE = 2500;   // the factory takes books by number, so one giant would hold up all that follow it
const numOf = (n) => { const m = /^\s*(\d{1,4})/.exec(n); return m ? +m[1] : null; };
async function files(d) { const out = []; if (!d) return out; try { for await (const [name, h] of d.entries()) if (h.kind === "file" && /\.pdf$/i.test(name) && !/ Short\.pdf$/i.test(name)) { const f = await h.getFile(); out.push({ name, n: numOf(name), h, size: f.size }); } } catch (e) { /* the disk went away */ } return out; }
/** Every PDF there is: in «الجاهز», in «تحت الشغل», and in the factory's «الكتب». */
export async function scan() {
  const w = await where(false), root = await factoryRoot();
  const [ready, work, factory] = await Promise.all([files(w.ready), files(w.work), files(root && await has(root, FACTORY))]);
  return { ...w, files: { ready, work, factory }, sees: !!root };
}

// ------------------------------------------------------------ one file --
export const fileName = (e) => (e.n + " " + e.t).replace(/[\\/:*?"<>|\n\r]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 150) + ".pdf";
/** Opens a file by pieces and says what it is: {pages, why} — why is empty when the book is whole. */
export async function check(file, e, pdfjs, own) {
  const tail = new Uint8Array(await file.slice(Math.max(0, file.size - 4096)).arrayBuffer());
  if (!C.isPdf(await file.slice(0, 1024).arrayBuffer())) return { why: "مو ملف PDF" };
  if (!new TextDecoder("latin1").decode(tail).includes("%%EOF")) return { why: "الملف مقطوع، ما نزل كامل" };
  const part = async (u, o) => ({ status: 206, buf: await file.slice(o.range[0], o.range[1] + 1).arrayBuffer() });
  const end = Math.min(file.size, 1572864), x = await C.pdfOpener(pdfjs, part)("file", { status: 206, headers: `content-range: bytes 0-${end - 1}/${file.size}`, buf: await file.slice(0, end).arrayBuffer() });
  if (x.err) return { why: "الملف ما ينفتح (" + x.err + ")" };
  const out = { pages: x.pages, why: "", first: x.first, meta: x.metaTitle };
  if (x.first.replace(/\s/g, "").length < 200) out.why = "صفحاته صور بدون نص، والمصنع ما يقدر يقرأها";
  else if (x.pages < 40) out.why = `فيه ${x.pages} صفحة بس`;
  else if (x.toc && x.toc > x.pages * 1.12 + 40) out.why = `ناقص: فهرسه يوصل صفحة ${x.toc} وهو ${x.pages}`;
  else if (e && !own && C.titleIn(e.t, x.first + " " + x.metaTitle) < 0.6 && !C.authorIn(e.a, x.first + " " + x.metaAuthor)) out.why = "اسمه ومؤلفه ما طابقوا الكتاب";
  return out;
}
async function put(dir, name, data) {
  const h = await dir.getFileHandle(name, { create: true }), w = await h.createWritable();
  try { if (data.stream) await data.stream().pipeTo(w); else { await w.write(data); await w.close(); } } catch (e) { try { await w.abort(); } catch (x) { /* closed */ } throw new Error(/quota|space/i.test(e.name + e.message) ? "ما فيه مساحة كافية" : "ما قدرت أكتب في المجلد (" + e.message + ")"); }
  const size = data.size != null ? data.size : data.byteLength, now = (await h.getFile()).size; if (now !== size) throw new Error("الملف انكتب ناقص"); return size;
}
const gone = async (dir, name) => { try { await dir.removeEntry(name); } catch (e) { /* not there */ } };

// ------------------------------------------------------- fetching one --
const REFUSED = (s) => (s === 404 || s === 410 ? "رابط ملفه ميت" : [401, 403, 429, 503].includes(s) ? "موقعه ما يعطي الملف للأداة" : s ? "موقعه رد بخطأ " + s : "موقعه ما رد");
async function whole(u, get, stop) {   // the whole file, three tries when the line breaks
  const p = await get(u, { range: [0, 2047], timeout: 45000, max: 4e6 }); if (p.status >= 400 && p.status !== 416) return p;   // a site that refuses says so at once
  if (!p.status && p.err !== "big") { const again = await get(u, { range: [0, 2047], timeout: 45000, max: 4e6 }); if (!again.status && again.err !== "big") return again; }
  let r = null; for (let i = 0; i < 3 && !stop(); i++) { r = await get(u, { timeout: 600000, max: 900e6 }); if (r.status || r.err === "big") break; } return r || { status: 0 };
}
/**
 * One book from its source to his folders.
 * src: {files: [{u, t}], page} | {web: address, page}; deps: {get, pdfjs, say(text, share), stop()}
 * -> {st: "ready" | "work" | "miss", name, pages, mb, why}
 */
export async function bring(e, src, dirs, deps) {
  const { get, say, stop } = deps, name = fileName(e); let file, pages = 0, gap = "", own = false;
  if (src.web) {
    const T = await import("./typeset.js" + Q); say("أقرأ فهرسه", 0);
    const r = await get(src.web, { timeout: 120000, max: 60e6 }); if (r.status !== 200 || !r.buf) return { st: "miss", why: REFUSED(r.status) };
    let list = W.branch(W.pagesOf(C.decode(r.buf, r.headers), r.url || src.web)); const one = list.length < 3 && r.buf.byteLength > 3e5; if (one) list = [{ u: r.url || src.web, t: e.t }]; else if (list.length < 3) return { st: "miss", why: "ما لقيت فهرس لصفحات الموقع" };
    const P = await T.paper(get); let got = 0, i = 0; const lost = [], seen = new Set(list.map((x) => x.u)), queue = [...list], ahead = new Map();
    const page = (u) => { let p = ahead.get(u); if (!p) ahead.set(u, p = (async () => { let q = null; for (let k = 0; k < 2 && !stop(); k++) { q = await get(u, { timeout: 60000 }); if (q.status) break; } return q || {}; })()); return p; };
    while (queue.length && i < 1500) {   // a page is followed at once by the pages under it, so the book keeps its order
      const x = queue.shift(); i++; if (stop()) return null; say(`صفحة ${i} من ${i + queue.length}: ${x.t}`, i / (i + queue.length));
      let q = r; if (!one) { const p = page(x.u); queue.slice(0, 2).forEach((n) => page(n.u)); q = await p; ahead.delete(x.u); }
      const ok = q.status === 200 && q.buf, b = ok ? W.clean(q.buf, q.headers, q.url || x.u, one ? "" : x.t) : null;
      if (!b) { lost.push(x.t); continue; }
      if (!one) { const kids = W.under(C.decode(q.buf, q.headers), q.url || x.u).filter((k) => !seen.has(k.u)); kids.forEach((k) => seen.add(k.u)); queue.unshift(...kids); }
      await P.add(one ? "" : x.t, b, one); got++;   // at most three of its pages are asked for at a time
    }
    if (!got) return { st: "miss", why: "ولا صفحة انفتحت" };
    say("أكتب الملف", 1); const o = await P.save(e.t, (e.a || []).join(", ")); file = new File([o.bytes], name, { type: "application/pdf" }); own = true;
    if (lost.length > i * 0.03) gap = `ناقصه ${lost.length} من ${i} صفحة ما انفتحت`;
  } else if (src.files.length === 1) {
    say("أنزّل ملفه", 0.1); const r = await whole(src.files[0].u, get, stop); if (stop()) return null;
    if (r.err === "big") return { st: "miss", why: "ملفه أكبر من 900 ميقا" };
    if (r.status !== 200 || !r.buf) return { st: "miss", why: REFUSED(r.status) };
    if (!C.isPdf(r.buf)) return { st: "miss", why: "موقعه يفتح صفحة بدل الملف" };
    file = new File([r.buf], name, { type: "application/pdf" }); own = !!src.sure;
  } else {
    const r = await J.merge(src.files, e.t, (e.a || []).join(", "), get, (i, n, t) => say(`فصل ${i} من ${n} (${t})`, i / n), stop); if (!r) return null;
    file = new File([r.bytes], name, { type: "application/pdf" }); own = true; if (r.missing.length) gap = "ناقصه " + r.missing.join("، ");
  }
  say("أفتحه وأتأكد منه", 1);
  const x = await check(file, e, deps.pdfjs, own); pages = x.pages || 0; const why = x.why || gap || (pages > HUGE ? `كامل، بس ضخم: ${pages.toLocaleString("en")} صفحة، يعني أيام في المصنع. اضغط الزر لو تبيه` : ""); if (stop()) return null;
  say("أحفظه", 1); const size = await put(why ? dirs.work : dirs.ready, name, file); await gone(why ? dirs.ready : dirs.work, name);
  return { st: why ? "work" : "ready", name, pages, mb: Math.round(size / 1e5) / 10, why };
}
/** Files he put in «تحت الشغل» himself: matched to a number, checked, and moved when whole. */
export async function sort(dirs, list, known, deps) {
  const out = [];
  for (const f of await files(dirs.work)) {
    if (deps.stop()) break; const old = known.find((k) => k.name === f.name && k.st === "work"); if (old && old.size === f.size) continue;   // said already what it lacks
    deps.say(`أفحص «${f.name}»`, 0); const file = await f.h.getFile();
    let e = f.n ? list.find((x) => x.n === f.n) : null, x = await check(file, e, deps.pdfjs, false);
    if (!e && x.first) { const T = C.norm(f.name + " " + x.meta + " " + x.first.slice(0, 3000)); e = list.find((y) => C.norm(C.mainTitle(y.t)).length > 6 && (" " + T + " ").includes(" " + C.norm(C.mainTitle(y.t)) + " ")); }
    if (!e) { out.push({ n: null, st: "work", name: f.name, size: f.size, why: "ما عرفت أي كتاب هو. اكتب رقمه في أول اسمه" }); continue; }
    if (x.why) { out.push({ n: e.n, st: "work", name: f.name, size: f.size, pages: x.pages, why: x.why }); continue; }
    const name = fileName(e), size = await put(dirs.ready, name, file); await gone(dirs.work, f.name); out.push({ n: e.n, st: "ready", name, pages: x.pages, mb: Math.round(size / 1e5) / 10, why: "" });
  }
  return out;
}
/** He says a book with a small gap is fine as it is. */
export async function accept(dirs, rec) { const f = await (await dirs.work.getFileHandle(rec.name)).getFile(); await put(dirs.ready, rec.name, f); await gone(dirs.work, rec.name); }
