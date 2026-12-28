// Puts a book that was published as chapter files into one PDF, in reading order, with a bookmark
// for each chapter (the factory reads the bookmarks to find the chapters).
const { chapterLinks, decode, isPdf, pageText, open } = await import("./check.js" + new URL(import.meta.url).search);
let lib = null;
async function pdfLib() {
  if (lib) return lib;
  if (!window.PDFLib) await new Promise((ok, no) => { const s = document.createElement("script"); s.src = new URL("./vendor/pdf-lib.min.js", import.meta.url).href; s.onload = ok; s.onerror = () => no(new Error("مكتبة الدمج ما تحملت")); document.head.append(s); });
  return (lib = window.PDFLib);
}
/** What a page offers: its title and its chapter files. */
export async function lookAt(url, get) {
  const r = await open(url, get);
  if (!(r.status === 200 || r.status === 206) || !r.buf) return { err: "الصفحة ما انفتحت للأداة (" + (r.status || r.err) + ")" };
  if (isPdf(r.buf)) return { err: "هذا الرابط ملف PDF جاهز، ما يحتاج دمج" };
  const html = decode(r.buf, r.headers), doc = new DOMParser().parseFromString(html, "text/html");
  const h = doc.querySelector("h1"); const t = (doc.querySelector("meta[property='og:title']") || {}).content || (h && h.textContent.trim()) || doc.title || "كتاب";
  const base = r.url || url; let parts = chapterLinks(html, base);
  if (parts.length < 4) {   // many books keep their chapter files one page further: "PDF chapters", "Download"
    const next = [...new Map([...doc.querySelectorAll("a[href]")].map((a) => { try { const u = new URL(a.getAttribute("href"), base); u.hash = ""; return [u.href, { u, t: a.textContent || "" }]; } catch (e) { return ["", null]; } })).values()].filter((x) => x && x.u.origin === new URL(base).origin && x.u.href !== base && !/\.\w{3,4}$/.test(x.u.pathname) && /\bpdfs?\b|chapters|download|read (?:the book|online)/i.test(x.t + " " + x.u.pathname)).slice(0, 4);
    for (const x of next) { const q = await open(x.u.href, get); if (q.status === 200 && q.buf && !isPdf(q.buf)) { const p = chapterLinks(decode(q.buf, q.headers), q.url || x.u.href); if (p.length > parts.length) parts = p; } if (parts.length >= 4) break; }
  }
  return { url: base, title: t.replace(/\s+/g, " ").trim().slice(0, 120), parts, text: pageText(html).slice(0, 4000) };
}
/** parts: [{u,t}] -> {bytes, pages, missing:[…]} */
export async function merge(parts, title, author, get, onStep, stopped) {
  const L = await pdfLib(), out = await L.PDFDocument.create(), marks = [], missing = [];
  let size = 0;
  for (let i = 0; i < parts.length; i++) {
    if (stopped && stopped()) return null;
    onStep && onStep(i + 1, parts.length, parts[i].t);
    let r = null; for (let k = 0; k < 2 && !(r && (r.status === 404 || (r.status === 200 && r.buf))) && !(stopped && stopped()); k++) r = await get(parts[i].u, { timeout: 420000, max: 400e6 });   // one chapter can be 240 MB
    if (stopped && stopped()) return null;
    if (!(r.status === 200 || r.status === 206) || !r.buf || !isPdf(r.buf)) { missing.push(parts[i].t + (r.status === 404 ? " (رابطه ميت في موقع الكاتب)" : " (ما نزل)")); continue; }
    size += r.buf.byteLength; if (size > 900e6) throw new Error("الفصول أكبر من 900 ميقا");
    try {
      const d = await L.PDFDocument.load(new Uint8Array(r.buf), { ignoreEncryption: true, updateMetadata: false });
      const at = out.getPageCount(); for (const p of await out.copyPages(d, d.getPageIndices())) out.addPage(p);
      marks.push({ t: parts[i].t, at });
    } catch (e) { missing.push(parts[i].t); }
  }
  if (!marks.length) throw new Error("ولا فصل انفتح");
  out.setTitle(title); if (author) out.setAuthor(author);
  // bookmarks
  const c = out.context, root = c.nextRef(), refs = marks.map(() => c.nextRef());
  marks.forEach((m, i) => { const o = { Title: L.PDFHexString.fromText(m.t), Parent: root, Dest: [out.getPage(m.at).ref, "Fit"] }; if (i) o.Prev = refs[i - 1]; if (i < marks.length - 1) o.Next = refs[i + 1]; c.assign(refs[i], c.obj(o)); });
  c.assign(root, c.obj({ Type: "Outlines", First: refs[0], Last: refs[refs.length - 1], Count: refs.length }));
  out.catalog.set(L.PDFName.of("Outlines"), root);
  return { bytes: await out.save(), pages: out.getPageCount(), missing, files: marks.length };
}

// ------------------------------------------------------------ the folder --
const db = () => new Promise((ok, no) => { const r = indexedDB.open("bookfinder", 1); r.onupgradeneeded = () => r.result.createObjectStore("kv"); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const kv = async (k, v) => { const d = await db(); try { return await new Promise((ok, no) => { const t = d.transaction("kv", v === undefined ? "readonly" : "readwrite").objectStore("kv"); const q = v === undefined ? t.get(k) : t.put(v, k); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); }); } finally { d.close(); } };
export async function folder(ask) {   // the saved folder when Chrome still allows it; `ask` may show Chrome's own question
  let h = await kv("dir").catch(() => null);
  if (h) { const o = { mode: "readwrite" }; let p = await h.queryPermission(o); if (p !== "granted" && ask) p = await h.requestPermission(o); if (p === "granted") return h; if (!ask) return null; }
  return null;
}
export async function pickFolder() { const h = await showDirectoryPicker({ id: "bookfinder", mode: "readwrite" }); await kv("dir", h); return h; }
export async function saveTo(dir, name, bytes) { const safe = name.replace(/[\\/:*?"<>|\n\r]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 150) + ".pdf"; const f = await dir.getFileHandle(safe, { create: true }); const w = await f.createWritable(); await w.write(bytes); await w.close(); return safe; }
