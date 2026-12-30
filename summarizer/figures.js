// Find the book's figures (drawings and pictures) and cut them out of the
// original pages, sharp. Works on the rendered page: everything that is ink
// but not text is grouped into figures, matched to their "Figure 1.2" caption.
// Same rules as book_pdf.py's find_figures.

const CAPTION = /^\s*(?:Figure|FIGURE|Fig\.?|Plate|الشكل|شكل)\s*([0-9]+(?:[.\-–][0-9]+)*[a-z]?)/;
const DETECT = 1.25;        // render scale for finding figures
const CELL = 2;             // grid cell, in PDF points
const OUT = 200 / 72;       // figures come out at 200 dpi

const normId = (raw) => raw.trim().replace(/[–-]/g, ".").replace(/\.+$/, "");
const inter = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const union = (a, b) => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });
const grow = (r, d) => ({ x0: r.x0 - d, y0: r.y0 - d, x1: r.x1 + d, y1: r.y1 + d });
const W = (r) => r.x1 - r.x0, H = (r) => r.y1 - r.y0;
const contains = (a, b) => b.x0 >= a.x0 && b.x1 <= a.x1 && b.y0 >= a.y0 && b.y1 <= a.y1;

/** Ink regions of a page that aren't text: [{x0,y0,x1,y1, cells, lineish, frame, shade}] in points. */
function inkRegions(img, pw, ph, textBoxes) {
  const { data, width, height } = img;
  const gw = Math.ceil(pw / CELL), gh = Math.ceil(ph / CELL);
  const grid = new Uint8Array(gw * gh);           // 1 = ink that isn't text
  const tmask = new Uint8Array(gw * gh);
  for (const b of textBoxes) {
    const x0 = Math.max(0, Math.floor((b.x0 - 0.5) / CELL)), x1 = Math.min(gw - 1, Math.floor((b.x1 + 0.5) / CELL));
    const y0 = Math.max(0, Math.floor((b.y0 + 0.5) / CELL)), y1 = Math.min(gh - 1, Math.floor((b.y1 - 0.5) / CELL));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) tmask[y * gw + x] = 1;
  }
  const s = DETECT;
  for (let py = 0; py < height; py++) {
    const gy = Math.floor(py / s / CELL);
    for (let px = 0; px < width; px++) {
      const i = (py * width + px) * 4;
      const r = data[i], g = data[i + 1], bl = data[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * bl;
      const sat = Math.max(r, g, bl) - Math.min(r, g, bl);
      if (lum < 235 || sat > 30) {
        const k = gy * gw + Math.floor(px / s / CELL);
        if (!tmask[k]) grid[k] = 1;
      }
    }
  }
  // connected regions, joining ink up to ~10pt apart
  const R = 5, seen = new Uint8Array(gw * gh), out = [];
  for (let k = 0; k < grid.length; k++) {
    if (!grid[k] || seen[k]) continue;
    const stack = [k]; seen[k] = 1;
    let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, cells = 0;
    while (stack.length) {
      const c = stack.pop(), cx = c % gw, cy = (c - cx) / gw;
      cells++;
      if (cx < x0) x0 = cx; if (cx > x1) x1 = cx; if (cy < y0) y0 = cy; if (cy > y1) y1 = cy;
      for (let dy = -R; dy <= R; dy++) {
        const ny = cy + dy; if (ny < 0 || ny >= gh) continue;
        for (let dx = -R; dx <= R; dx++) {
          const nx = cx + dx; if (nx < 0 || nx >= gw) continue;
          const nk = ny * gw + nx;
          if (grid[nk] && !seen[nk]) { seen[nk] = 1; stack.push(nk); }
        }
      }
    }
    const rect = { x0: x0 * CELL, y0: y0 * CELL, x1: (x1 + 1) * CELL, y1: (y1 + 1) * CELL, cells };
    // How much of the ink sits on long straight rows/columns (frames, rules, tables)?
    let line = 0;
    const rw = x1 - x0 + 1, rh = y1 - y0 + 1;
    const rowFull = [], colFull = [];
    for (let y = y0; y <= y1; y++) { let n = 0; for (let x = x0; x <= x1; x++) n += grid[y * gw + x]; rowFull.push(n >= 0.6 * rw); }
    for (let x = x0; x <= x1; x++) { let n = 0; for (let y = y0; y <= y1; y++) n += grid[y * gw + x]; colFull.push(n >= 0.6 * rh); }
    let inner = 0;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      if (!grid[y * gw + x]) continue;
      if (rowFull[y - y0] || colFull[x - x0]) line++;
      if (x > x0 + 2 && x < x1 - 2 && y > y0 + 2 && y < y1 - 2) inner++;
    }
    rect.lineish = cells ? line / cells : 0;
    rect.fill = cells / (rw * rh);
    rect.inner = inner;
    out.push(rect);
  }
  return out;
}

/** Captions: a "Figure 1.2 ..." line and the lines of the same paragraph under it. */
function captions(boxes) {
  const caps = [];
  boxes.forEach((l, i) => {
    const m = CAPTION.exec(l.text);
    if (!m) return;
    let rect = { x0: l.x0, y0: l.y0, x1: l.x1, y1: l.y1 }, text = l.text;
    for (let j = i + 1; j < Math.min(boxes.length, i + 5); j++) {
      const n = boxes[j];
      if (n.y0 - rect.y1 > n.size * 0.5 || n.y0 < rect.y0 || CAPTION.test(n.text) || Math.abs(n.size - l.size) > 0.6) break;
      rect = union(rect, n); text += " " + n.text;
    }
    caps.push({ rect, id: normId(m[1]), text: text.replace(/\s+/g, " ").trim() });
  });
  return caps;
}

/** Figures on one page: [{id, page, rect, y, caption}] (page is 1-based). */
export function pageFigures(pno, img, pw, ph, boxes, opts = {}) {
  const page = { x0: 0, y0: 0, x1: pw, y1: ph };
  const regions = inkRegions(img, pw, ph, boxes)
    .filter((r) => !(W(r) > 0.85 * pw && H(r) < 6))                 // header and footer rules
    .filter((r) => W(r) >= 50 && H(r) >= 40 && W(r) * H(r) < 0.92 * pw * ph);
  if (!regions.length) return [];
  const caps = captions(boxes);
  const figs = regions.map((r) => ({ rect: { x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1 }, reg: r, cap: null }));
  for (const cap of caps) {
    let best = null, gap = 1e9;
    const cr = cap.rect;
    for (const f of figs) {
      if (f.cap) continue;
      const r = f.rect;
      let g;
      if (r.y1 <= cr.y0 + 6) g = cr.y0 - r.y1;
      else if (r.y0 >= cr.y1 - 6) g = r.y0 - cr.y1 + 20;
      else if (r.x1 <= cr.x0 + 6 || r.x0 >= cr.x1 - 6) g = Math.min(Math.abs(cr.x0 - r.x1), Math.abs(r.x0 - cr.x1));
      else g = 0;
      if (g < gap) { best = f; gap = g; }
    }
    if (best && gap < 140) best.cap = cap;
  }
  // sub-figures side by side above one caption join that figure
  for (const f of figs) {
    if (!f.cap) continue;
    for (const o of figs) {
      if (o === f || o.cap || o.merged) continue;
      const ov = Math.min(o.rect.y1, f.rect.y1) - Math.max(o.rect.y0, f.rect.y0);
      if (ov > 0.5 * H(o.rect) && o.rect.y1 <= f.cap.rect.y0 + 6) { f.rect = union(f.rect, o.rect); o.merged = true; }
    }
  }
  const out = [];
  let k = 0;
  for (const f of figs.filter((f) => !f.merged).sort((a, b) => a.rect.y0 - b.rect.y0 || a.rect.x0 - b.rect.x0)) {
    let r = f.rect;
    const wordsInside = boxes.filter((b) => inter(b, r)).reduce((s, b) => s + b.text.split(/\s+/).length, 0);
    // boxed text, shaded notes and ruled tables are text, not figures
    if (!f.cap && (wordsInside > 60 || f.reg.lineish > 0.85 || f.reg.inner < 6)) continue;
    // pull in short labels just outside the drawing (axis names, letters)
    for (let t = 0; t < 4; t++) {
      const near = grow(r, 16);
      let grew = false;
      for (const b of boxes) {
        if (f.cap && contains(f.cap.rect, b)) continue;
        if (b.text.length < 40 && inter(near, b) && !contains(r, b)) { r = union(r, b); grew = true; }
      }
      if (!grew) break;
    }
    r = grow(r, 4);
    r = { x0: Math.max(0, r.x0), y0: Math.max(0, r.y0), x1: Math.min(pw, r.x1), y1: Math.min(ph, r.y1) };
    // never cut through a line of body text above or below
    for (const b of boxes) {
      if (b.text.length < 40 || !inter(b, r)) continue;
      if (f.cap && contains(f.cap.rect, b)) continue;
      if (b.y1 > r.y0 && b.y0 < r.y0 && b.y1 - r.y0 < H(r) / 3) r.y0 = b.y1 + 1;
      else if (b.y0 < r.y1 && b.y1 > r.y1 && r.y1 - b.y0 < H(r) / 3) r.y1 = b.y0 - 1;
    }
    let id, caption;
    if (f.cap) { id = f.cap.id; caption = f.cap.text; } else { k++; id = `p${pno + 1}-${k}`; caption = ""; }
    out.push({ id, page: pno + 1, rect: r, y: r.y0, caption });
  }
  return out;
}

/** Find every figure on the given pages and cut it out as PNG.
 *  env: { canvas(w, h) -> canvas, png(canvas) -> Promise<Uint8Array>, onPage(i, n) } */
export async function findFigures(pdf, book, pages, env) {
  const found = [];
  let i = 0;
  for (const p of pages) {
    const page = await pdf.getPage(p + 1);
    const vp = page.getViewport({ scale: DETECT });
    const cv = env.canvas(Math.ceil(vp.width), Math.ceil(vp.height));
    const ctx = cv.getContext("2d", { willReadFrequently: true });   // 3.30: read back right away, so it stays off the graphics card (a game and the audio are on it)
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height);
    await page.render({ canvasContext: ctx, viewport: vp, intent: "print" }).promise;
    const img = ctx.getImageData(0, 0, cv.width, cv.height);
    const [pw, ph] = book.sizes[p];
    for (const f of pageFigures(p, img, pw, ph, book.boxes[p])) found.push(f);
    page.cleanup();
    if (env.onPage) await env.onPage(++i, pages.length);
  }
  // the same drawing in the same place on many pages is decoration (logo, border)
  const key = (f) => [f.rect.x0, f.rect.y0, f.rect.x1, f.rect.y1].map((v) => Math.round(v / 10)).join(",");
  const freq = new Map();
  for (const f of found) if (!f.caption) freq.set(key(f), (freq.get(key(f)) || 0) + 1);
  const limit = Math.max(3, 0.3 * pages.length);
  const kept = found.filter((f) => f.caption || freq.get(key(f)) <= limit).sort((a, b) => a.page - b.page || a.y - b.y);
  // one id per figure (a figure number can repeat if a caption is split)
  const used = new Set();
  for (const f of kept) {
    let id = f.id, n = 2;
    while (used.has(id)) id = `${f.id}-${n++}`;
    used.add(id); f.id = id;
  }
  // cut them out at 200 dpi
  const byPage = new Map();
  for (const f of kept) { if (!byPage.has(f.page)) byPage.set(f.page, []); byPage.get(f.page).push(f); }
  let cut = 0;
  for (const [pg, list] of byPage) {
    const page = await pdf.getPage(pg);
    // 3.30: a page with several drawings is painted once and they are cut from it (book 47 has 4,614 on 1,155 pages; each used to paint its whole page again)
    let whole = null;
    if (list.length > 1) {
      const vp = page.getViewport({ scale: OUT }); whole = env.canvas(Math.ceil(vp.width), Math.ceil(vp.height));
      const c = whole.getContext("2d", { willReadFrequently: true }); c.fillStyle = "#fff"; c.fillRect(0, 0, whole.width, whole.height);
      await page.render({ canvasContext: c, viewport: vp, intent: "print" }).promise;
    }
    for (const f of list) {
      const vp = page.getViewport({ scale: OUT, offsetX: -f.rect.x0 * OUT, offsetY: -f.rect.y0 * OUT });
      const w = Math.max(1, Math.round(W(f.rect) * OUT)), h = Math.max(1, Math.round(H(f.rect) * OUT));
      const cv = env.canvas(w, h);
      const ctx = cv.getContext("2d", { willReadFrequently: true });
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
      if (whole) ctx.drawImage(whole, -Math.round(f.rect.x0 * OUT), -Math.round(f.rect.y0 * OUT));
      else await page.render({ canvasContext: ctx, viewport: vp, intent: "print" }).promise;
      f.png = await env.png(cv);
      f.w = W(f.rect); f.h = H(f.rect);
      if (++cut % 10 === 0 && env.onCut) env.onCut(cut, kept.length);
    }
    page.cleanup();
  }
  return kept;
}
