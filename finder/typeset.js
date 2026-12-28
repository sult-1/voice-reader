// Sets a book that lives only as web pages into a real PDF: headings, paragraphs, lists, tables and
// pictures, page by page, with a bookmark for each web page. The text stays text, so the factory
// can read it. Nothing here opens Chrome's print window.
const V = new URL(import.meta.url), W = 595, H = 842, MX = 56, MY = 60, WIDE = W - 2 * MX;
const script = (src) => new Promise((ok, no) => { const s = document.createElement("script"); s.src = new URL(src, V).href; s.onload = ok; s.onerror = () => no(new Error("مكتبة الملفات ما تحملت")); document.head.append(s); });
const BLOCK = /^(?:P|DIV|SECTION|ARTICLE|MAIN|BLOCKQUOTE|UL|OL|LI|DL|DT|DD|H[1-6]|FIGURE|FIGCAPTION|PRE|TABLE|HR|CENTER|ADDRESS|DETAILS|SUMMARY)$/;
export async function paper(get) {
  if (!window.PDFLib) await script("./vendor/pdf-lib.min.js"); if (!window.fontkit) await script("./vendor/fontkit.umd.min.js");
  const L = window.PDFLib, doc = await L.PDFDocument.create(); doc.registerFontkit(window.fontkit);
  const F = {}, has = {};
  for (const [k, f] of [["r", "LiberationSerif-Regular"], ["b", "LiberationSerif-Bold"], ["i", "LiberationSerif-Italic"], ["bi", "LiberationSerif-BoldItalic"], ["m", "LiberationMono-Regular"], ["s", "DejaVuSans"]]) {
    const r = await fetch(new URL("./fonts/" + f + ".ttf", V)); if (!r.ok) throw new Error("خط الكتاب ما تحمّل");
    const bytes = new Uint8Array(await r.arrayBuffer()); F[k] = await doc.embedFont(bytes, { subset: true, features: { liga: false, clig: false } }); has[k] = new Set(F[k].getCharacterSet());
  }
  let page = null, y = 0, inner = false; const marks = [], pics = new Map(), wide = new Map();
  const newPage = () => { page = doc.addPage([W, H]); y = H - MY; };
  const need = (h) => { if (!page || y - h < MY) newPage(); };
  const width = (t, f, z) => { const k = f + t; let w = wide.get(k); if (w == null) { w = F[f].widthOfTextAtSize(t, 100); if (wide.size > 60000) wide.clear(); wide.set(k, w); } return w * z / 100; };
  // one word -> pieces, each in a font that has its letters
  function pieces(word, f) { const out = []; for (const ch of word) { const c = ch.codePointAt(0), k = has[f].has(c) ? f : has.s.has(c) ? "s" : null; if (!k) continue; const l = out[out.length - 1]; if (l && l.f === k) l.t += ch; else out.push({ f: k, t: ch }); } return out; }
  async function picture(u) {
    if (pics.has(u)) return pics.get(u);
    const job = (async () => {
      let blob;
      if (/^data:/.test(u)) blob = await (await fetch(u)).blob();
      else { const r = await get(u, { timeout: 60000, max: 40e6 }); if (r.status !== 200 || !r.buf) return null; const b = new Uint8Array(r.buf), t = b[0] === 0xff ? "image/jpeg" : b[0] === 0x89 ? "image/png" : b[0] === 0x47 ? "image/gif" : b[0] === 0x52 ? "image/webp" : "image/svg+xml"; blob = new Blob([r.buf], { type: t }); }
      let w, h, src;
      if (blob.type.includes("svg")) { const i = new Image(), o = URL.createObjectURL(blob); try { await new Promise((ok, no) => { i.onload = ok; i.onerror = no; i.src = o; setTimeout(no, 15000); }); w = i.naturalWidth || 600; h = i.naturalHeight || 400; const c = new OffscreenCanvas(w * 2, h * 2); c.getContext("2d").drawImage(i, 0, 0, w * 2, h * 2); src = c; } finally { URL.revokeObjectURL(o); } }
      else { const bm = await createImageBitmap(blob); w = bm.width; h = bm.height; if (blob.type === "image/jpeg" && w <= 1500) return { w, h, img: await doc.embedJpg(await blob.arrayBuffer()) }; const k = Math.min(1, 1400 / w, 1800 / h); src = new OffscreenCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))); src.getContext("2d").drawImage(bm, 0, 0, src.width, src.height); bm.close(); }
      const big = src.width * src.height > 60000, x = src.getContext("2d");   // a large PNG takes this library a second to unpack
      if (big) { x.globalCompositeOperation = "destination-over"; x.fillStyle = "#fff"; x.fillRect(0, 0, src.width, src.height); }
      const out = await (await src.convertToBlob(big ? { type: "image/jpeg", quality: 0.86 } : { type: "image/png" })).arrayBuffer();
      return { w, h, img: big ? await doc.embedJpg(out) : await doc.embedPng(out) };
    })().catch(() => null);
    pics.set(u, job); return job;
  }
  // ------------------------------------------------ a paragraph's words --
  async function words(node, st, out) {
    for (const n of node.childNodes) {
      if (n.nodeType === 3) { for (const m of n.nodeValue.replace(/[\u200b\ufeff\u00ad]/g, "").matchAll(/(\s+)|([^\s]+)/g)) { if (m[1]) { if (out.length) out[out.length - 1].sp = true; } else out.push({ p: pieces(m[2], st.f), z: st.z, up: st.up }); } continue; }
      if (n.nodeType !== 1) continue;
      const T = n.tagName;
      if (T === "BR") { out.push({ br: true }); continue; }
      if (T === "IMG") { const s = n.getAttribute("src"), pic = s && await picture(s); if (pic) { const aw = parseFloat(n.getAttribute("width")) || pic.w, k = 0.75 * aw / pic.w; let w = pic.w * k, h = pic.h * k; out.push({ pic, w, h, big: h > 45 || w > WIDE * 0.7, mid: /middle|center/i.test(n.getAttribute("align") || "") || h > 14 }); } continue; }
      if (T === "MATH") { const a = n.querySelector("annotation"); const t = document.createElement("span"); t.textContent = a ? a.textContent : n.textContent; await words(t, st, out); continue; }
      const s = { ...st };
      if (/^(?:B|STRONG|TH)$/.test(T)) s.f = st.f === "i" || st.f === "bi" ? "bi" : "b"; else if (/^(?:I|EM|VAR|CITE|DFN)$/.test(T)) s.f = st.f === "b" || st.f === "bi" ? "bi" : "i"; else if (/^(?:CODE|KBD|TT|SAMP)$/.test(T)) s.f = "m";
      if (T === "SUP") { s.z = st.z * 0.7; s.up = (st.up || 0) + st.z * 0.35; } if (T === "SUB") { s.z = st.z * 0.7; s.up = (st.up || 0) - st.z * 0.15; }
      await words(n, s, out);
    }
    return out;
  }
  const wOf = (o) => (o.pic ? o.w : o.p.reduce((a, q) => a + width(q.t, q.f, o.z), 0));
  /** Breaks words into lines no wider than `room`. */
  function lines(ws, room, z) {
    const out = []; let cur = [], x = 0; const end = () => { if (cur.length) out.push(cur); cur = []; x = 0; };
    for (const o of ws) {
      if (o.br) { end(); continue; }
      if (o.pic && o.w > room) { o.h *= room / o.w; o.w = room; }
      let w = wOf(o);
      if (!o.pic && w > room) {   // an address longer than the line is cut
        let t = [...o.p.map((q) => q.t).join("")]; const f = o.p[0] ? o.p[0].f : "r"; end();
        while (t.length) { let n = 1, s = 0; while (n <= t.length && (s += width(t[n - 1], has[f].has(t[n - 1].codePointAt(0)) ? f : "s", o.z)) < room) n++; const part = t.splice(0, Math.max(1, n - 1)).join(""); const q = { p: pieces(part, f), z: o.z, up: o.up, sp: !t.length && o.sp, w0: 0 }; cur.push(q); x = wOf(q) + (q.sp ? z * 0.25 : 0); if (t.length) end(); }
        continue;
      }
      if (x + w > room && cur.length && cur[cur.length - 1].sp !== undefined) end(); else if (x + w > room + 6 && cur.length) end();
      cur.push(o); x += w + (o.sp ? z * 0.25 : 0);
    }
    end(); return out;
  }
  const lineH = (l, z) => Math.max(z * 1.32, ...l.map((o) => (o.pic ? o.h + 4 : 0)));
  function drawLine(l, x, base, z) {
    let run = null; const flush = () => { if (run && run.t.trim()) page.drawText(run.t, { x: run.x, y: base + (run.up || 0), size: run.z, font: F[run.f] }); run = null; };
    for (const o of l) {
      if (o.pic) { flush(); page.drawImage(o.pic.img, { x, y: o.mid && o.h > z ? base + z * 0.3 - o.h / 2 : base - 1, width: o.w, height: o.h }); x += o.w + (o.sp ? z * 0.25 : 0); continue; }
      for (const q of o.p) { const w = width(q.t, q.f, o.z); if (run && run.f === q.f && run.z === o.z && run.up === o.up && Math.abs(run.end - x) < 0.6) { run.t += q.t; run.end = x + w; } else { flush(); run = { t: q.t, f: q.f, z: o.z, up: o.up, x, end: x + w }; } x += w; }
      if (o.sp) { const s = z * 0.25; if (run && Math.abs(width(" ", run.f, run.z) - s) < 0.01 + s) { run.t += " "; const k = width(" ", run.f, run.z); x += k; run.end = x; } else { flush(); x += s; } }
    }
    flush();
  }
  function para(ws, { x = 0, z = 10.5, after = 6, mark = "", center = false, keep = 0 } = {}) {
    const room = WIDE - x, L0 = lines(ws, room, z); if (!L0.length) return;
    let first = true;
    for (const l of L0) {
      const h = lineH(l, z); need(h + (first ? keep : 0));
      if (y - h < MY && h > H - 2 * MY) { const k = (H - 2 * MY - 6) / h; for (const o of l) if (o.pic) { o.w *= k; o.h *= k; } }
      const tall = l.reduce((a, o) => Math.max(a, o.pic ? o.h : 0), 0), base = tall > z ? (l.length === 1 || l.every((o) => !o.pic || !o.mid) ? y - h + 4 : y - h / 2 - z * 0.3) : y - z;
      if (first && mark) page.drawText(mark, { x: MX + x - 5 - width(mark, has.r.has(mark.codePointAt(0)) ? "r" : "s", z), y: base, size: z, font: F[has.r.has(mark.codePointAt(0)) ? "r" : "s"] });
      const w = center ? l.reduce((a, o) => a + wOf(o) + (o.sp ? z * 0.25 : 0), 0) : 0;
      drawLine(l, MX + x + (center ? Math.max(0, (room - w) / 2) : 0), base, z); y -= h; first = false;
    }
    y -= after;
  }
  async function table(t) {
    const rows = [...t.rows].filter((r) => r.cells.length); if (!rows.length) return;
    const cols = Math.max(...rows.map((r) => r.cells.length));
    if (cols === 1 || t.querySelector("table")) { for (const r of rows) for (const c of r.cells) await flow(c, { x: 0 }); return; }
    const z = cols > 6 ? 7 : cols > 4 ? 8 : 9, cw = WIDE / cols;
    for (const r of rows) {
      const cells = []; let k = 0;
      for (const c of r.cells) { const span = Math.min(cols - k, +c.colSpan || 1); if (span < 1) break; const ws = await words(c, { f: c.tagName === "TH" ? "b" : "r", z }, []); cells.push({ k, L: lines(ws, cw * span - 6, z) }); k += span; }
      const h = Math.max(...cells.map((c) => c.L.reduce((a, l) => a + lineH(l, z), 0)), z) + 5;
      if (h > H - 2 * MY) { for (const c of cells) for (const l of c.L) { const q = lineH(l, z); need(q); drawLine(l, MX, y - z, z); y -= q; } continue; }
      need(h);
      for (const c of cells) { let yy = y - 2; for (const l of c.L) { const q = lineH(l, z), pic = l.some((o) => o.pic && o.h > z); drawLine(l, MX + c.k * cw + 3, pic ? yy - q + 3 : yy - z, z); yy -= q; } }
      y -= h; page.drawLine({ start: { x: MX, y }, end: { x: W - MX, y }, thickness: 0.4, color: L.rgb(0.7, 0.7, 0.7) });
    }
    y -= 8;
  }
  async function flow(node, st) {
    let loose = document.createElement("span"); const x = st.x || 0;
    const out = async () => { if (loose.childNodes.length) { const ws = await words(loose, { f: st.f || "r", z: st.z || 10.5 }, []); if (ws.some((o) => o.pic || o.p)) { const only = ws.every((o) => o.pic || o.br); para(ws, { x, mark: st.mark, center: only || st.center, z: st.z, after: st.after }); st.mark = ""; } loose = document.createElement("span"); } };
    for (const n of [...node.childNodes]) {
      if (n.nodeType === 1 && (BLOCK.test(n.tagName) || n.querySelector("p,div,table,ul,ol,h1,h2,h3,h4,figure"))) {
        await out(); const T = n.tagName, h = /^H([1-6])$/.exec(T);
        if (h) { const z = [17, 15, 13.5, 12, 11, 10.5][h[1] - 1], ws = await words(n, { f: "b", z }, []); if (page) y -= 5; para(ws, { x, z, after: 5, keep: 40 }); const t = (n.textContent || "").replace(/\s+/g, " ").trim(); if (inner && h[1] <= 2 && t && page) marks.push({ t: t.slice(0, 100), at: doc.getPageCount() - 1 }); }
        else if (T === "TABLE") await table(n);
        else if (T === "HR") { need(10); y -= 6; }
        else if (T === "PRE") { for (const l of (n.textContent || "").split("\n")) { const s = document.createElement("code"); s.textContent = l.replace(/ /g, "\u00a0") || "\u00a0"; const w = document.createElement("span"); w.append(s); para(await words(w, { f: "r", z: 8.5 }, []), { x, z: 8.5, after: 0 }); } y -= 6; }
        else if (T === "UL" || T === "OL") { let i = +n.getAttribute("start") || 1; for (const c of n.children) await flow(c, { ...st, x: Math.min(x + 16, 120), mark: c.tagName === "LI" ? (T === "OL" ? i++ + "." : "•") : "", after: 3 }); y -= 3; }
        else if (T === "FIGCAPTION") await flow(n, { ...st, z: 9.5 });
        else if (T === "BLOCKQUOTE" || T === "DD") await flow(n, { ...st, x: Math.min(x + 16, 120) });
        else await flow(n, st);
      } else loose.append(n);
    }
    await out();
  }
  return {
    async add(title, body, one) {
      inner = !!one;
      const src = [...new Set([...body.querySelectorAll("img[src]")].map((i) => i.getAttribute("src")))]; await Promise.all([1, 2, 3, 4, 5, 6].map(async () => { while (src.length) await picture(src.shift()); }));   // pictures come together, not one after another
      newPage(); marks.push({ t: title, at: doc.getPageCount() - 1 }); if (title) { const h = document.createElement("h1"); h.textContent = title; const s = document.createElement("div"); s.append(h); await flow(s, {}); } await flow(body, {}); },
    async save(title, author) {
      doc.setTitle(title); if (author) doc.setAuthor(author);
      const c = doc.context, root = c.nextRef(), refs = marks.map(() => c.nextRef());
      marks.forEach((m, i) => { const o = { Title: L.PDFHexString.fromText(m.t), Parent: root, Dest: [doc.getPage(m.at).ref, "Fit"] }; if (i) o.Prev = refs[i - 1]; if (i < marks.length - 1) o.Next = refs[i + 1]; c.assign(refs[i], c.obj(o)); });
      if (marks.length) { c.assign(root, c.obj({ Type: "Outlines", First: refs[0], Last: refs[refs.length - 1], Count: refs.length })); doc.catalog.set(L.PDFName.of("Outlines"), root); }
      let lost = 0; for (const p of pics.values()) if (!(await p)) lost++;
      return { bytes: await doc.save(), pages: doc.getPageCount(), pics: pics.size - lost, lost };
    },
  };
}
