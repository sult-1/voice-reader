// Find the book's figures (drawings and pictures) and cut them out of the
// original pages, sharp. Works on the rendered page: everything that is ink
// but not text is grouped into figures, matched to their "Figure 1.2" caption.
// Same rules as book_pdf.py's find_figures.

// 3.40: also [FIGURE 1], FIG. 2.1, and the numbers of books with letters in them: 1A.3, A.2, 1-2A, Q3-1
const CAPTION = /^\s*[\[(]?\s*(?:Figure|FIGURE|Fig\.?|FIG\.?|Plate|PLATE|الشكل|شكل)\s*((?:[A-Z]{1,2}\s?)?[0-9]+[A-Z]?(?:\s?[.\-–]\s?(?:[0-9]+[A-Z]?|[A-Z](?![A-Za-z])))*[a-z]?(?![A-Za-z])|[A-Z]{1,2}[.\-–][0-9]+(?:[.\-–][0-9]+)*[a-z]?)/;
// a sentence that begins with a figure's name ("Figure 2.24 illustrates how") is not its caption
const SENTENCE = /^\.?\)|^\s*,?\s*(?:illustrates?|shows?|showed|is|are|was|were|gives?|depicts?|and|in|has|have|presents?|displays?|plots?|compares?|we|for|can|could|to|below|above|on|of|which|that|summari[sz]es|demonstrates?|describes?|contains?|represents?|provides?|indicates?|also|does|would|will|may|lists?|explains?|sketches|reports?)\b/;
const DETECT = 1.25;        // render scale for finding figures
const CELL = 2;             // grid cell, in PDF points
const OUT = 200 / 72;       // figures come out at 200 dpi

const normId = (raw) => raw.trim().replace(/\s/g, "").replace(/[–-]/g, ".").replace(/\.+$/, "");
const inter = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const union = (a, b) => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });
const grow = (r, d) => ({ x0: r.x0 - d, y0: r.y0 - d, x1: r.x1 + d, y1: r.y1 + d });
const W = (r) => r.x1 - r.x0, H = (r) => r.y1 - r.y0;
const contains = (a, b) => b.x0 >= a.x0 && b.x1 <= a.x1 && b.y0 >= a.y0 && b.y1 <= a.y1;

/** Ink regions of a page that aren't text: [{x0,y0,x1,y1, cells, lineish, frame, shade}] in points. */
function inkRegions(img, pw, ph, textBoxes, down = 1e9) {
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
  for (let py = 0; py < Math.min(height, down * s); py++) {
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
    if (!m || SENTENCE.test(l.text.slice(m[0].length))) return;
    // a line in the middle of a paragraph that happens to begin with a figure's name is not its caption either
    if (boxes.some((p) => p !== l && p.text.length > 30 && Math.abs(p.size - l.size) < 0.3 && l.y0 - p.y1 < 0.3 * l.size && l.y0 - p.y0 > 0.6 * l.size && l.y0 - p.y0 < 1.6 * l.size && p.x0 < l.x1 && p.x1 > l.x0 && Math.abs(p.x0 - l.x0) < 4 * l.size && !CAPTION.test(p.text) && W(p) > 0.8 * W(l))) return;
    const own = /^\s*[\]:.|—–-]|^\s+[A-Z(“"]/.test(l.text.slice(m[0].length)) || !l.text.slice(m[0].length).trim();
    let rect = { x0: l.x0, y0: l.y0, x1: l.x1, y1: l.y1 }, text = l.text;
    for (let j = i + 1; j < Math.min(boxes.length, i + (W(l) < 200 ? 45 : 5)); j++) {
      const n = boxes[j];
      if (n.y0 - rect.y1 > n.size * 0.5 || n.y0 < rect.y0 || CAPTION.test(n.text) || Math.abs(n.size - l.size) > 0.6) break;
      rect = union(rect, n); text += " " + n.text;
    }
    caps.push({ own, rect, id: normId(m[1]), text: text.replace(/\s+/g, " ").trim() });
  });
  return caps;
}

/** 3.39: the block that belongs to a caption when no single drawing does: lines of a listing or table, thin rules, small shapes, up to the running text. */
function gather(cap, caps, boxes, inks, taken, pw, ph) {
  const cr = cap.rect, long = boxes.filter((b) => b.text.length > 45), at = (l, q) => { const v = [...l].sort((x, y) => x - y); return v[Math.min(v.length - 1, Math.floor(q * v.length))]; };
  if (!cap.own) return null;
  const left = long.length ? at(long.map((b) => b.x0), 0.15) : Math.min(...boxes.map((b) => b.x0)), right = long.length ? at(long.map((b) => b.x1), 0.85) : Math.max(...boxes.map((b) => b.x1)), tw = right - left;
  // running text: lines at the margin (or in the column beside a drawing) made of words, set as close as the page's other lines
  const ratio = (b) => W(b) / b.text.length / b.size, usual = long.length ? at(long.map(ratio), 0.5) : 0.5, texty = (b) => (b.text.match(/(?:^|[\s("“])[a-z’'-]{2,}(?=[\s,.;:)”]|$)/gi) || []).length >= (W(b) > 0.6 * tw ? 7 : 4) && ratio(b) < 1.3 * usual;
  const prose = new Set(); let block = [];
  const even = () => { const x = Math.max(...block.map((b) => b.x1)); return block.filter((b) => x - b.x1 < 4).length >= Math.max(2, 0.5 * block.length); };   // narrow lines are running text only when they end together; the cells of a table don't
  const end = () => { const n = block.filter(texty), edge = block.some((b) => b.x0 < left + 0.08 * tw || b.x0 > left + 0.4 * tw); if (n.length && edge && (n.length > 1 || W(n[0]) > 0.72 * tw) && (n.some((b) => W(b) > 0.6 * tw) || even())) for (const b of block) prose.add(b); block = []; };
  for (const b of boxes) { const l = block[block.length - 1]; if (l && (b.y0 - l.y1 > 0.55 * b.size || b.y0 < l.y0 || b.x1 < l.x0 || b.x0 > l.x1 || Math.abs(b.size - l.size) > 0.8)) end(); block.push(b); }
  end();
  const inCap = (b) => caps.some((c) => contains(grow(c.rect, 1), b));
  const go = (up) => {
    const items = [...boxes.filter((b) => !inCap(b)).map((b) => ({ x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, t: b.text, size: b.size, no: prose.has(b) || /^(?:\d+\.)+\d*\s+[A-Z]/.test(b.text) || /^(?:Exercise|Remark|Theorem|Definition)\b/.test(b.text) })), ...inks.map((k) => ({ x0: k.x0, y0: k.y0, x1: k.x1, y1: k.y1, ink: true }))]
      .filter((i) => (up ? i.y1 <= cr.y0 + 5 : i.y0 >= cr.y1 - 5)).sort((a, b) => (up ? b.y1 - a.y1 : a.y0 - b.y0));
    let r = null, lines = 0, ink = 0; const stops = [...taken, ...caps.filter((c) => c !== cap).map((c) => c.rect)];
    for (const i of items) {
      const span = r ? union(r, cr) : cr, side = i.x1 < span.x0 - 20 || i.x0 > span.x1 + 20;
      if (side && !i.ink && r && Math.max(r.x0 - i.x1, i.x0 - r.x1) > 24) continue;   // text of the column beside it
      if (side && !(i.ink && r && i.y1 > r.y0 && i.y0 < r.y1)) { if (!(r && i.y1 > r.y0 + 2 && i.y0 < r.y1 - 2) || i.no) continue; }
      const edge = up ? (r ? r.y0 : cr.y0) : (r ? r.y1 : cr.y1), gap = up ? edge - i.y1 : i.y0 - edge;
      if (gap > (i.ink ? 60 : !r ? 40 : ink && i.t.length < 30 ? 34 : 26)) break;
      if (i.no || stops.some((s) => inter(s, i))) break;
      // a short sentence of the text just before the block ("Or, putting everything together in figure 5.1.")
      if (r && !i.ink && gap > 0.5 * i.size && /[a-z]{3,} [a-z]{2,}/i.test(i.t) && /[.:]$/.test(i.t) && i.x0 < left + 4) break;
      const n = r ? union(r, i) : { x0: i.x0, y0: i.y0, x1: i.x1, y1: i.y1 };
      if (stops.some((s) => inter(s, n)) || H(n) > 0.8 * ph) break;
      r = n; if (i.ink) ink++; else lines++;
    }
    if (r && [...prose].some((b) => inter(b, r))) return null;
    return r && (lines >= 3 || ink >= 1 && W(r) >= 40) && H(r) >= 12 && W(r) >= 40 ? r : null;
  };
  return go(true) || go(false);
}

/** 3.41: the white strip between two columns of text, {x0, x1}; null on a page of one column. */
export function gutter(boxes, pw) {
  const long = boxes.filter((b) => b.text.length > 25 && W(b) > 0.22 * pw), L = long.filter((b) => W(b) < 0.5 * pw && b.x1 <= 0.57 * pw), R = long.filter((b) => W(b) < 0.5 * pw && b.x0 >= 0.43 * pw);
  if (L.length < 8 || R.length < 8 || long.length - L.length - R.length > 0.3 * long.length) return null;
  const at = (l, q) => l.sort((x, y) => x - y)[Math.min(l.length - 1, Math.floor(q * l.length))];
  const x0 = at(L.map((b) => b.x1), 0.9), x1 = at(R.map((b) => b.x0), 0.1); return x1 > x0 + 2 ? { x0, x1 } : null;
}
/** The gutters of a book by odd and even pages, for its pages with too little text to show one (a big figure in a column); null for a book of one column. */
export function bookGutter(book, pages) {
  const g = [[], []]; for (const p of pages) { const x = gutter(book.boxes[p], book.sizes[p][0]); if (x) g[p % 2].push(x); }
  if (g[0].length + g[1].length < 0.35 * pages.length) return null;
  const mid = (l) => l.sort((a, b) => a.x0 - b.x0)[Math.floor(l.length / 2)] || null; return [mid(g[0]) || mid(g[1]), mid(g[1]) || mid(g[0])];
}
/** Figures on one page: [{id, page, rect, y, caption}] (page is 1-based). */
export function pageFigures(pno, img, pw, ph, boxes, { gut = null } = {}) {
  let g = gutter(boxes, pw);
  if (!g && gut && boxes.filter((b) => b.text.length > 25 && b.x0 < gut.x0 - 40 && b.x1 > gut.x1 + 40).length < 4) g = gut;
  const top = headEnd(img, pw, ph, boxes);
  if (!g) return numbered(pno, oneArea(pno, img, pw, ph, boxes, { top }));
  // 3.41 (book 41): a page of two columns is read column by column. A drawing used to take the other column's text with it
  const mid = (g.x0 + g.x1) / 2, wide = (b) => b.x0 < g.x0 - 20 && b.x1 > g.x1 + 20, out = [];
  if (captions(boxes).some((c) => wide(c.rect))) out.push(...oneArea(pno, img, pw, ph, boxes, { top, only: (c) => wide(c.rect) }).filter((f) => f.caption && wide(f.cap)));
  const done = [...out.map((f) => f.rect), ...boxes.filter(wide)];
  for (const side of [0, 1]) out.push(...oneArea(pno, img, pw, ph, boxes.filter((b) => !wide(b) && ((b.x0 + b.x1) / 2 < mid ? 0 : 1) === side), { top, mask: [side ? { x0: 0, y0: 0, x1: mid, y1: ph } : { x0: mid, y0: 0, x1: pw, y1: ph }, ...done] }));
  return numbered(pno, out);
}
const numbered = (pno, figs) => { let k = 0;
  // 3.44: pieces without a caption that lie over each other are one drawing
  for (let i = 0; i < figs.length; i++) for (let j = 0; j < figs.length; j++) if (i !== j && !figs[i].caption && !figs[j].caption && inter(figs[i].rect, figs[j].rect)) { figs[i] = { ...figs[i], rect: union(figs[i].rect, figs[j].rect) }; figs[i].y = figs[i].rect.y0; figs.splice(j, 1); i = -1; break; }
  const cover = (o, f) => Math.max(0, Math.min(o.x1, f.x1) - Math.max(o.x0, f.x0)) * Math.max(0, Math.min(o.y1, f.y1) - Math.max(o.y0, f.y0)) / (W(o) * H(o));
  figs = figs.filter((o) => o.caption || !figs.some((f) => f.caption && cover(o.rect, f.rect) > 0.6));   // already shown inside a figure that has a caption
  return figs.sort((a, b) => a.y - b.y || a.rect.x0 - b.rect.x0).map(({ cap, ...f }) => (f.caption ? f : { ...f, id: `p${pno + 1}-${++k}` })); };
/** Where the running head ends: it and the rule under it belong to no figure. */
function headEnd(img, pw, ph, boxes) {
  const rule = (r) => W(r) > 0.4 * pw && H(r) < 8, first = boxes.reduce((a, b) => (!a || b.y0 < a.y0 ? b : a), null);
  const head = first && first.y1 < 0.17 * ph && /^(?:\d{1,4}|§)|(?:\d{1,4}|§\S*)$/.test(first.text) ? first.y1 + 2 : 0;
  return Math.max(0.09 * ph, head, ...inkRegions(img, pw, ph, boxes, 0.2 * ph).filter((r) => rule(r) && r.y0 < Math.max(0.13 * ph, head + 12)).map((r) => r.y1 + 3));
}
function oneArea(pno, img, pw, ph, boxes, { top, mask = [], only = null }) {
  const rule = (r) => W(r) > 0.4 * pw && H(r) < 8, all = inkRegions(img, pw, ph, mask.length ? [...boxes, ...mask] : boxes).filter((r) => !(rule(r) && (r.y1 <= top || r.y0 > 0.9 * ph)) && !(W(r) > 0.85 * pw && H(r) < 6));
  const caps = captions(boxes).filter((c) => !only || only(c));
  const regions = all.filter((r) => W(r) >= 50 && H(r) >= 40 && W(r) * H(r) < 0.92 * pw * ph);
  // 3.40: books that number their pictures and don't say «Figure» (book 58: "1.25 Elements, minerals, and rocks" in the middle under each one)
  if (regions.length) {
    const sizes = boxes.map((b) => b.size).sort((x, y) => x - y), mid = sizes[Math.floor(sizes.length / 2)] || 10;
    for (const b of boxes) {
      const m = /^\s*(\d+(?:\.\d+)+[a-z]?)[.:]?\s+[A-Z(“"]/.exec(b.text); if (!m || b.size > mid + 0.3 || b.text.length > 200 || caps.some((c) => inter(c.rect, b))) continue;
      if (regions.some((r) => b.y0 - r.y1 > -6 && b.y0 - r.y1 < 28 && Math.abs((r.x0 + r.x1) / 2 - (b.x0 + b.x1) / 2) < 30)) caps.push({ own: true, rect: { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 }, id: normId(m[1]), text: b.text });
    }
  }
  if (!regions.length && !caps.length) return [];
  const figs = regions.map((r) => ({ rect: { x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1 }, reg: r, cap: null }));
  // a caption beside its drawing counts as nearer than one under a drawing it does not stand below
  const gapOf = (r, cr) => { const off = r.x1 < cr.x0 || r.x0 > cr.x1 ? 60 : 0; return r.y1 <= cr.y0 + 6 ? cr.y0 - r.y1 + off : r.y0 >= cr.y1 - 6 ? r.y0 - cr.y1 + 20 + off : r.x1 <= cr.x0 + 6 || r.x0 >= cr.x1 - 6 ? 0.3 * Math.min(Math.abs(cr.x0 - r.x1), Math.abs(r.x0 - cr.x1)) : 0; };
  // 3.39: the nearest pair goes first. Captions used to choose in page order, so one whose own drawing is small took the next figure's drawing below it (book 66: 7.9 showed 7.10's)
  const pairs = []; for (const cap of caps) for (const f of figs) { const g = gapOf(f.rect, cap.rect); if (g < 140) pairs.push([g, cap, f]); }
  pairs.sort((a, b) => a[0] - b[0]);
  const far = [];
  for (const [g, cap, f] of pairs) { if (cap.fig || f.cap) continue; if (g > 45) { far.push([cap, f]); continue; } cap.fig = f; f.cap = cap; }
  // 3.39: a caption with no drawing of its own size over it: a table, a listing, a row of small boxes. What stands between it and the text is cut out as it is
  for (const cap of caps) if (!cap.fig) {
    const r = gather(cap, caps, boxes.filter((b) => b.y1 > top), all, figs.filter((f) => f.cap).map((f) => f.rect), pw, ph);
    if (!r) continue;
    const f = { rect: r, reg: { lineish: 0, inner: 99 }, cap, whole: true }; cap.fig = f;
    for (const o of figs) if (!o.cap && inter(o.rect, r)) o.merged = true;
    figs.push(f);
  }
  for (const [cap, f] of far) if (!cap.fig && !f.cap && !f.merged) { cap.fig = f; f.cap = cap; }
  // sub-figures side by side above one caption join that figure
  for (const f of figs) {
    if (!f.cap || f.whole) continue;
    for (const o of figs) {
      if (o === f || o.cap || o.merged) continue;
      const ov = Math.min(o.rect.y1, f.rect.y1) - Math.max(o.rect.y0, f.rect.y0);
      const over = f.cap.rect.x0 < o.rect.x1 - 10 && f.cap.rect.x1 > o.rect.x0 + 10;   // 3.41: a small part (b) beside a big part (a), over one caption (book 66: 8.8)
      if ((ov > 0.5 * H(o.rect) || over && ov > 0.5 * H(f.rect)) && o.rect.y1 <= f.cap.rect.y0 + 6) { f.rect = union(f.rect, o.rect); o.merged = true; }
    }
  }
  // 3.39: a row of small boxes and arrows is one figure: what stands right beside the drawing, over the same caption, comes along (book 66: 7.10 kept one box of three)
  for (const f of figs) {
    if (!f.cap || f.whole || f.merged) continue;
    for (let more = true; more;) {
      more = false;
      for (const o of all) {
        if (contains(f.rect, o) || o.y1 > f.cap.rect.y0 + 6 || figs.some((g) => g !== f && !g.merged && g.cap && inter(g.rect, o))) continue;
        const ov = Math.min(o.y1, f.rect.y1) - Math.max(o.y0, f.rect.y0), gap = Math.max(f.rect.x0 - o.x1, o.x0 - f.rect.x1);
        if (ov > 0.5 * H(o) && gap <= 60 && f.rect.y1 <= f.cap.rect.y0 + 6) { f.rect = union(f.rect, o); more = true; for (const g of figs) if (g !== f && !g.cap && inter(g.rect, o)) g.merged = true; }
      }
    }
  }
  // 3.41: a drawing in two or three pieces one over the other, with one caption under the last (book 41: 10A.7, 18E.2; book 66: 8.8 kept only its part b)
  const texts = (r) => boxes.filter((b) => b.text.length > 45 && inter(b, r)).length, wordy = (r) => boxes.filter((b) => inter(b, r)).reduce((n, b) => n + b.text.split(/\s+/).length, 0) > 60;
  for (const f of figs) {
    if (!f.cap || f.whole || f.merged || f.rect.y1 > f.cap.rect.y0 + 6) continue;
    for (let more = true; more;) {
      more = false;
      for (const o of figs) {
        if (o === f || o.cap || o.merged || o.rect.y0 >= f.rect.y0 || o.reg.lineish > 0.85 || o.reg.inner < 6 || wordy(o.rect)) continue;
        const gap = f.rect.y0 - o.rect.y1, ov = Math.min(o.rect.x1, f.rect.x1) - Math.max(o.rect.x0, f.rect.x0), r = union(f.rect, o.rect);
        if (gap > 32 || ov < 0.5 * Math.min(W(o.rect), W(f.rect)) || H(r) > 0.8 * ph) continue;
        const own = texts(f.rect) + texts(o.rect);
        if (texts(r) > own || caps.some((c) => c !== f.cap && inter(c.rect, r)) || figs.some((g) => g !== f && g.cap && !g.merged && inter(g.rect, r))) continue;
        f.rect = r; o.merged = true; more = true;
      }
    }
  }
  const out = [];
  for (const f of figs.filter((f) => !f.merged).sort((a, b) => a.rect.y0 - b.rect.y0 || a.rect.x0 - b.rect.x0)) {
    let r = f.rect;
    const wordsInside = boxes.filter((b) => inter(b, r)).reduce((s, b) => s + b.text.split(/\s+/).length, 0);
    // boxed text, shaded notes and ruled tables are text, not figures
    if (!f.cap && (wordsInside > 25 || f.reg.lineish > 0.85 || f.reg.inner < 6)) continue;
    // pull in short labels just outside the drawing (axis names, letters)
    if (!f.whole) for (let t = 0; t < 4; t++) {
      const near = grow(r, 16);
      let grew = false;
      for (const b of boxes) {
        if (f.cap && contains(f.cap.rect, b) || b.y1 <= top) continue;
        if (b.text.length < 40 && inter(near, b) && !contains(r, b)) { r = union(r, b); grew = true; }
      }
      if (!grew) break;
    }
    r = grow(r, 4);
    // 3.41: loose letters of the caption itself (a subscript stands on a line of its own) don't draw the cut into the caption
    if (f.cap && f.rect.y1 <= f.cap.rect.y0 + 6 && r.y1 > f.cap.rect.y0 - 1) r.y1 = Math.max(f.rect.y1, f.cap.rect.y0 - 1);
    else if (f.cap && f.rect.y0 >= f.cap.rect.y1 - 6 && r.y0 < f.cap.rect.y1 + 1) r.y0 = Math.min(f.rect.y0, f.cap.rect.y1 + 1);
    r = { x0: Math.max(0, r.x0), y0: Math.max(0, r.y0), x1: Math.min(pw, r.x1), y1: Math.min(ph, r.y1) };
    // never cut through a line of body text above or below
    for (const b of boxes) {
      if (b.text.length < 40 || !inter(b, r)) continue;
      if (f.cap && contains(f.cap.rect, b)) continue;
      if (b.y1 > r.y0 && b.y0 < r.y0 && b.y1 - r.y0 < H(r) / 3) r.y0 = b.y1 + 1;
      else if (b.y0 < r.y1 && b.y1 > r.y1 && r.y1 - b.y0 < H(r) / 3) r.y1 = b.y0 - 1;
    }
    // 3.44: explanations that stand inside the drawing come along whole, not cut down the middle (book 38: 16.24)
    if (f.cap) for (const b of boxes) { if (contains(f.cap.rect, b) || contains(r, b) || !inter(b, r) || (b.y0 + b.y1) / 2 < r.y0 || (b.y0 + b.y1) / 2 > r.y1) continue; const ins = Math.min(b.x1, r.x1) - Math.max(b.x0, r.x0); if (ins > 0.4 * W(b)) { r.x0 = Math.min(r.x0, b.x0 - 1); r.x1 = Math.max(r.x1, b.x1 + 1); } }
    out.push({ id: f.cap ? f.cap.id : "", page: pno + 1, rect: r, y: r.y0, caption: f.cap ? f.cap.text : "", cap: f.cap && f.cap.rect });
  }
  return out;
}

// ------------------------------------------------------------ the rule --
// 3.52 (his rule, Dec 31: "the pictures must be there; an author only puts one in to explain something on it"):
// every figure the summary names must be in its PDF. One that the finder above didn't get is looked for again from
// its caption: the caption may stand at the top of the page after its picture (books 14, 20), under a line of
// licence text (book 44), or beside it. Last resort is the whole page of the book, so the picture is there in any case.
const FWORD = "(?:Figures?|FIGURES?|Figs?\\.?|FIGS?\\.?|Plate|PLATE|الشكل|شكل)";
const tight = (s) => String(s).replace(/\s+/g, "").replace(/[–—-]/g, ".").replace(/\.+$/, "");
const NUM = "(?:[A-Z]{1,2}[.\\-–]?)?\\d+[A-Z]?(?:\\s?[.\\-–]\\s?(?:\\d+[A-Z]?|[A-Z]\\d*(?![A-Za-z]))|\\.[a-z](?![A-Za-z0-9]))*[a-h]?(?![A-Za-z0-9])";

/** A hyphen has several characters ("Fig. 2‐1" in book 13): all read as the plain one. */
const plain = (t) => String(t).replace(/[\u2010\u2011\u2012\u2212\u00ad]/g, "-");
export const plainBook = (book) => book.plain ? book : { ...book, plain: true, boxes: book.boxes.map((B) => {
  const L = B.map((b) => ({ ...b, text: plain(b.text).replace(new RegExp("^(\\s*" + FWORD + "\\s*\\d{1,2}) (\\d{1,3}[a-h]?[.:] )"), "$1-$2") })),   // 3.53: «Fig. 2 13. Scanning»: the hyphen was lost
     half = new RegExp("^\\s*" + FWORD + "\\s*[A-Z]?\\d*$");
  // "Fig. 2" + "-2. Large scale": the hyphen came from another font, so the line was read in two
  for (let i = 0; i < L.length; i++) if (half.test(L[i].text)) { const j = L.findIndex((c, k) => k !== i && Math.abs(c.y1 - L[i].y1) < 0.6 * L[i].size && c.x0 >= L[i].x1 - 2 && c.x0 - L[i].x1 < 1.2 * L[i].size && /^\s*[-–—.\d]/.test(c.text)); if (j >= 0) { const c = L[j]; L[i] = { ...L[i], ...union(L[i], c), text: L[i].text.trimEnd() + (/\d$/.test(L[i].text) ? "" : " ") + c.text.trimStart() }; L.splice(j, 1); if (j < i) i--; i--; } }
  return L;
}) };
/** One marker can name several figures ("1.7, 1.8", "12.9–12.11"): -> the markers one by one. */
export function splitMarker(raw) {
  const t = plain(raw).trim().replace(new RegExp("^" + FWORD + "\\s*(?=[A-Z]?\\d)"), ""); if (/^p(?:age|\.)?\s*\d/i.test(t)) return [t];
  const ids = [...t.matchAll(new RegExp(NUM, "g"))].map((m) => m[0].trim()); if (ids.length < 2 && !/\d\s*[–-]\s*\d/.test(t)) return [t];
  if (t.replace(new RegExp(NUM, "g"), " ").replace(/\b(?:and|to|or|figures?|figs?|panels?)\b|[\s,،;&.()–-]/gi, "")) return [t];
  // "12.9–12.11" reads as one number: both ends share what stands before the last dot
  const out = []; for (const id of ids) {
    const m = /^(.*?[.])(\d+)\s?[–-]\s?(?:\1)?(\d+)$/.exec(id), n = m && +m[3] - +m[2];
    const two = !m && /^((?:[A-Z]{1,2}\.?)?\d+[A-Z]?)\.(\d+)\s?[–-]\s?\1\.(\d+)$/.exec(id);
    if (two && +two[3] > +two[2] && +two[3] - +two[2] < 30) for (let i = +two[2]; i <= +two[3]; i++) out.push(`${two[1]}.${i}`);
    else if (m && n > 0 && n < 30 && id.includes("–")) for (let i = +m[2]; i <= +m[3]; i++) out.push(m[1] + i);
    else out.push(id);
  }
  return out;
}
/** "5.20 (again)", "13.23 (part 2)", "9.21-i" -> the number itself; "2 Ozone, O3" stays a label. */
export const coreId = (raw) => { const m = new RegExp("^\\s*(" + NUM + ")(?=\\s*\\(|\\s+[a-h]\\b|-[a-z])").exec(String(raw)); return m && /\./.test(tight(m[1])) ? tight(m[1]) : null; };
/** What a summary needs: [{raw, id | page | label, lo, hi, said}]; said = only spoken of in the text, no marker. Pages are 1-based. */
export function needsOf(parts) {
  const out = [], seen = new Set();
  const add = (n) => { const k = (n.id || n.raw) + (n.page || n.label || !/\./.test(n.id || "") ? "@" + n.lo : ""); if (!seen.has(k)) { seen.add(k); out.push(n); } };
  for (const p of parts) {
    if (!p.clean) continue; const said = plain(p.clean), lo = p.start + 1, hi = p.end + 1, mk = /\[\s*(?:FIGURE|FIG\.?|الشكل|شكل)\s*[:#]?\s*([^\]\n]{1,90}?)\s*\]/gi;
    let g = 0, at = 0; const by = [...plain(p.text || p.clean).matchAll(new RegExp(mk.source + "|^[ \\t]*=== PAGE (\\d+) ===[ \\t]*$", "gim"))].filter((x) => { if (x[2]) g = +x[2]; else x.by = g >= lo && g <= hi ? g : 0; return !x[2]; }).map((x) => x.by);   // Gemini now and then keeps the «=== PAGE 462 ===» lines: they tell the page a marker stands on
    for (const m of said.matchAll(mk)) { const here = by[at++] || 0; for (const raw of splitMarker(m[1])) {
      const pg = /^p(?:age|\.)?\s*(\d+)/i.exec(raw);
      if (pg) add({ raw, page: +pg[1], lo, hi }); else if (new RegExp("^" + NUM + "$").test(raw.trim())) add({ raw, id: tight(raw), lo, hi, by: here }); else if (coreId(raw)) add({ raw, id: coreId(raw), lo, hi, by: here }); else add({ raw, label: raw.trim(), lo, hi, by: here });
    } }
    for (const m of said.replace(mk, " ").matchAll(new RegExp(`\\b(?:Figures?|Figs?\\.?|FIGURE)\\s*(${NUM})`, "g"))) { const id = tight(m[1]); if (/\./.test(id) && !seen.has(id)) add({ raw: id, id, lo, hi, said: true }); }
  }
  return out;
}
export const sameFig = (id, k) => { const a = k.split("-")[0]; return a === id || k === id || a === id.replace(/(\d)[A-Ha-h]$/, "$1") || a.startsWith(id) && /^[A-Ha-h]$/.test(a.slice(id.length)); };

/** «1 (Box 1.1)», «1, BOX 2.3», «Box 1.14 Fig. 2», «Box 1.10.1» -> "1@1.1": which figure of which box (book 59). */
const boxOf = (t) => { const m = /\bbox\s*((?:[A-Z]?\d+)(?:[.-]\d+)*)/i.exec(t); if (!m) return null; let b = m[1].replace(/-/g, ".").split("."), n = (/\d+/.exec(t.slice(0, m.index)) || /\d+/.exec(t.slice(m.index + m[0].length)) || [])[0]; if (!n && b.length > 2) n = b.pop(); return (n || "1") + "@" + b.join("."); };
const bareLabel = (t) => String(t).replace(new RegExp("^\\s*[\\[(]?\\s*" + FWORD + "\\s*"), "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
/** Is this the caption of a figure known by a label, not a number? */
const labelled = (label, line) => { const b = boxOf(label); if (b) return new RegExp("^\\s*[\\[(]?\\s*" + FWORD).test(line) && boxOf(line.slice(0, 40)) === b; const a = bareLabel(label.split(",")[0]); return a.length > 4 && bareLabel(line).startsWith(a); };
/** Where the book writes this figure's caption: [{p (0-based), rect, text}], the part's own pages first. */
function spots(n, book) {
  const out = [], base = n.id && n.id.replace(/(\d)[A-Ha-h]$/, "$1"), lab = n.label && tight(n.label.split(",")[0]).toLowerCase(), head = new RegExp("^\\s*[\\[(]?\\s*" + FWORD + "\\s*");
  for (let p = 0; p < book.boxes.length; p++) {
    const L = book.boxes[p]; let on = 0; const here = [];
    for (let i = 0; i < L.length; i++) {
      const t = L[i].text, m = head.exec(t); if (m) on++;
      let ok = false;
      if (base && m) { const rest = t.slice(m[0].length), at = new RegExp("^" + base.replace(/\./g, "\\s?[.–-]\\s?")).exec(rest), r = at && rest.slice(at[0].length); ok = !!at && !/^(?:\d|[.–-]\d)/.test(r) && !SENTENCE.test(rest.replace(new RegExp("^\\s*" + NUM), "")); }   // 3.53: "4.15. 700 hPa" is 4.15
      else if (n.label) ok = labelled(n.label, t);
      if (!ok) continue;
      let rect = { x0: L[i].x0, y0: L[i].y0, x1: L[i].x1, y1: L[i].y1 }, text = t;
      const only = new RegExp("^\\s*" + FWORD + "\\s*" + NUM + "\\s*$").test(t);
      for (let j = i + 1; j < Math.min(L.length, i + 14); j++) { const b = L[j]; if (only && (/^[a-z]/.test(b.text) || b.x0 > rect.x1 + 20) || b.y0 - rect.y1 > b.size * 0.5 || b.y0 < rect.y0 || head.test(b.text) || Math.abs(b.size - L[i].size) > 0.6) break; rect = union(rect, b); text += " " + b.text; }
      here.push({ p, line: t, rect, text: text.replace(/\s+/g, " ").trim() });
    }
    if (on < 9 || here.length && p + 1 >= n.lo && p + 1 <= n.hi) out.push(...here);   // a list of figures at the front is not the place
  }
  const real = (s) => (/^\s*[\[(]?\s*(?:FIG|PLATE)/.test(s.line) || new RegExp("^\\s*[\\[(]?\\s*" + FWORD + "\\s*" + NUM + "(?:\\s*[.:|—–-]|\\s+[A-Z(“\"]|\\s*$)").test(s.line) ? 0 : 1); out.sort((a, b) => real(a) - real(b));   // «Figure 2 traces …» is a sentence, «FIGURE 2 Orbit» a caption
  if (out.length && !real(out[0])) while (real(out[out.length - 1])) out.pop();   // a caption anywhere beats a sentence that happens to begin with the number
  const own = out.filter((s) => s.p + 1 >= n.lo && s.p + 1 <= n.hi); return own.length ? own : n.label || !/\./.test(n.id || "") ? [] : out;
}
/**
 * Captions that don't begin their line with the word: "5.45 Double refraction by calcite" (book 58), two on one line
 * ("6.102 Granite 6.103 Granodiorite"), or a label of the drawing before it ("legs Figure 1–43 Drosophila", book 38).
 */
function inLine(n, book, loose) {
  const id = n.id && n.id.replace(/(\d)[A-Ha-h]$/, "$1"); if (!id || loose && !/\./.test(id)) return [];
  const num = id.replace(/\./g, "\\s?[.–-]\\s?"), named = new RegExp(`(?:^|[^(\\w]\\s*)(${FWORD}\\s*${num})(?=\\s*[.:|]?(?:\\s+[A-Z(“"]|\\s*$))`), bare = new RegExp(`(?:^|\\s)(${num}[a-h]?)(?=\\s+[A-Z][a-z’' -])`), lower = new RegExp(`(^\\s*)(${num})(?=\\s+[a-z]{3})`), said = new RegExp(FWORD + "\\s*" + num + "(?![\\d])"), out = [];
  let tl = null; const told = () => { if (tl === null) { tl = false; for (let q = n.lo - 1; q < n.hi && !tl; q++) tl = (book.boxes[q] || []).some((x) => said.test(x.text)); } return tl; };   // the part's text speaks of this figure
  for (let p = Math.max(0, n.lo - 1); p < Math.min(book.boxes.length, n.hi); p++) {
    const B = book.boxes[p], sizes = B.filter((b) => b.text.length > 50).map((b) => b.size).sort((a, b) => a - b), body = sizes[sizes.length >> 1] || 0;
    for (let i = 0; i < B.length; i++) {
      const b = B[i]; let m = named.exec(b.text); if (m && /(?:in|see|of|and|from|to|by|use|using|with|on|or|the)\s*$/i.test(b.text.slice(0, m.index + m[0].length - m[1].length))) m = null;
      if (!m && loose) { m = bare.exec(b.text) || (b.text.length < 70 && lower.exec(b.text)); const end = m && b.text.slice(m.index + m[0].length); if (m && (body && b.size > 1.1 * body || b.y0 > 0.92 * book.sizes[p][1] || b.y1 < 0.09 * book.sizes[p][1] || /\|\s*\d+\s*$/.test(end) || end === end.toUpperCase())) m = null; /* a heading or the line at the page's edge */ if (m && SENTENCE.test(b.text.slice(m.index + m[0].length))) m = null; if (m && !(b.size < 0.97 * body || told() || book.bare >= 3)) m = null; else if (m) book.bare = (book.bare || 0) + (tl ? 1 : 0); }
      if (!m) continue;
      const num0 = m[2] || m[1], at = m.index + m[0].length - num0.length, k = W(b) / Math.max(1, b.text.length), rest = b.text.slice(at + num0.length), next = /\s\d+\.\d+\s+[A-Z]/.exec(rest);
      const rect = { x0: b.x0 + at * k, y0: b.y0, x1: next ? b.x0 + (at + num0.length + next.index) * k : b.x1, y1: b.y1 };
      out.push({ p, rect, text: "Figure " + b.text.slice(at, next ? at + num0.length + next.index : undefined).replace(new RegExp("^" + FWORD + "\\s*"), "").trim() });
    }
  }
  return out;
}
/** Some books start their figures again in every chapter ("FIGURE 8") and the summary says 2.8: figure 8 inside this part, on a page of chapter 2. */
function inChapter(n, book) {
  const m = /^([A-Z]?\d*)\.(\d+[a-h]?)$/.exec(n.id || ""); if (!m || !m[1]) return [];
  const ch = new RegExp(`(?:^|[^\\d.])${m[1]}\\s?[-–.]\\s?\\d+(?![\\d.])`), sign = (p) => [p - 1, p, p + 1].reduce((a, q) => a + (book.boxes[q] || []).filter((b) => b.text.length < 70 && ch.test(b.text)).length, 0);
  return spots({ ...n, id: m[2] }, book).map((s) => ({ s, v: sign(s.p) })).filter((x) => x.v).map((x) => x.s);
}
/** The pictures of a page whatever is known of them: big ink, near pieces joined. */
function pictures(img, pw, ph, boxes, taken) {
  let r = inkRegions(img, pw, ph, boxes).filter((x) => W(x) >= 24 && H(x) >= 18 && !(x.y1 < 0.09 * ph) && (x.lineish < 0.97 || x.fill > 0.45) && !(W(x) > 0.85 * pw && H(x) < 8)).map((x) => ({ x0: x.x0, y0: x.y0, x1: x.x1, y1: x.y1 }));
  const wordy = (a) => boxes.some((b) => b.text.length > 55 && inter(b, a));
  for (let i = 0; i < r.length; i++) for (let j = 0; j < r.length; j++) if (i !== j && inter(grow(r[i], 14), r[j]) && !(wordy(union(r[i], r[j])) && !wordy(r[i]) && !wordy(r[j]))) { r[i] = union(r[i], r[j]); r.splice(j, 1); i = -1; break; }
  const part = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)) / (W(a) * H(a));
  const free = r.filter((x) => !taken.some((t) => part(x, t) > 0.3)), big = free.filter((x) => W(x) >= 40 && H(x) >= 30 && W(x) * H(x) > 1800);
  big.small = free.filter((x) => !big.includes(x)); return big;   // a small piece only comes along with a big one beside it
}
/**
 * Looks again for every needed figure that isn't among `found`. env.look(p) paints a page and gives its pixels.
 * Each need gets .state: "ok" (there), "again" (found now), "page" (the whole page), "gone" (the book itself has no picture there),
 * "none" (the book never shows such a figure) or "missing". Returns the new figures.
 */
export async function rescue(needs, found, book, env) {
  book = plainBook(book);
  const out = [], cache = new Map(), all = () => [...found, ...out], look = async (p) => { if (p < 0 || p >= book.boxes.length) return null; if (!cache.has(p)) { if (cache.size > 6) cache.delete(cache.keys().next().value); cache.set(p, await env.look(p)); } return cache.get(p); };
  const pics = async (p) => { const img = await look(p); if (!img) return []; const [pw, ph] = book.sizes[p]; return pictures(img, pw, ph, book.boxes[p], all().filter((f) => f.page === p + 1 && (f.caption || f.again)).map((f) => f.rect)); };
  const labels = (p, r, c) => { const r0 = r; for (let t = 0; t < 3; t++) { let more = false; for (const b of book.boxes[p]) if (b.text.length < 40 && inter(grow(r, 14), b) && !contains(r, b) && !(c && inter(b, c))) { r = union(r, b); more = true; } if (!more) break; } const [pw, ph] = book.sizes[p]; r = grow(r, 4); if (c) { if (c.y0 >= r0.y1 - 8) r.y1 = Math.max(r0.y1, Math.min(r.y1, c.y0 - 1)); if (c.y1 <= r0.y0 + 8) r.y0 = Math.min(r0.y0, Math.max(r.y0, c.y1 + 1)); } return { x0: Math.max(0, r.x0), y0: Math.max(0, r.y0), x1: Math.min(pw, r.x1), y1: Math.min(ph, r.y1) }; };
  const wholePage = (p) => { const [pw, ph] = book.sizes[p], b = book.boxes[p]; const y0 = Math.max(0, Math.min(...b.map((x) => x.y0), 0.06 * ph) - 4); return { x0: 0.03 * pw, y0, x1: 0.97 * pw, y1: Math.min(ph, 0.97 * ph) }; };
  const whole = new Set();   // pages already given whole: never twice
  const caps = (p) => captions(book.boxes[p]).map((c) => c.rect), over = (a, b) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 0;
  /** all pieces that belong with the first one: next to it, no caption or running text between */
  const chain = (p, list, first, cs) => { let r = first; const rest = [...list, ...(list.small || [])].filter((x) => x !== first); for (let more = true; more;) { more = false; for (const x of rest) { const u = union(r, x); if (contains(r, x) || Math.max(r.y0 - x.y1, x.y0 - r.y1) > (H(r) < 30 ? 80 : 30) || Math.max(r.x0 - x.x1, x.x0 - r.x1) > 60 || cs.some((c) => inter(c, u)) || book.boxes[p].some((b) => b.text.length > 60 && inter(b, u) && !inter(b, r) && !inter(b, x))) continue; r = u; more = true; } } return r; };
  /** What stands right over (or under) a caption, up to the running text, whatever it is made of: thin drawings, tables in letters. null = an empty place. */
  const LICENCE = /©|licen[cs]e|creative\s*commons|rights reserved|fair use|copyright|courtesy of|ocw\.mit/i;
  const strip = async (p, c, up, cs, far = 60) => {
    const img = await look(p), [pw, ph] = book.sizes[p], B = book.boxes[p].filter((b) => !inter(b, c));
    // a caption in the margin has its own column: the running text beside it is not over it
    let cl = 0, cr = pw; for (const b of B) if (b.text.length > 30 && b.y1 > c.y0 - 160 && b.y0 < c.y1 + 160) { if (b.x1 <= c.x0 + 4) cl = Math.max(cl, b.x1); else if (b.x0 >= c.x1 - 4) cr = Math.min(cr, b.x0); }
    const side = cl > 0 || cr < pw, wide = side ? { x0: Math.max(cl, c.x0 - 20), x1: Math.min(cr, c.x1 + 20) } : { x0: Math.min(c.x0, 0.3 * pw), x1: Math.max(c.x1, 0.7 * pw) };
    let lim = up ? 0 : ph; for (const b of B) { const cap = cs.some((o) => inter(o, b)); if (!(b.text.length > (side ? 28 : 60) || cap) || !over(b, wide)) continue; if (up ? b.y1 <= c.y0 + 3 && b.y1 > lim : b.y0 >= c.y1 - 3 && b.y0 < lim) lim = up ? b.y1 : b.y0; }
    const y0 = up ? lim : c.y1, y1 = up ? c.y0 : lim; if (y1 - y0 < 14) return null;
    const ok = (x) => x.y0 >= y0 - 3 && x.y1 <= y1 + 3 && x.y1 > 0.06 * ph && x.y0 < 0.94 * ph && x.x1 > 0.05 * pw && x.x0 < 0.95 * pw && x.x0 >= cl - 2 && x.x1 <= cr + 2;
    const ink = inkRegions(img, pw, ph, book.boxes[p]).filter((x) => ok(x) && W(x) >= 10 && H(x) >= 2 && !(H(x) < 8 && W(x) > 0.6 * pw)), txt = B.filter((b) => ok(b) && !LICENCE.test(b.text));
    // from the caption outward, as long as the pieces follow one another
    const L = [...ink.map((x) => ({ x, i: 1 })), ...txt.map((x) => ({ x, i: 0 }))].sort((a, b) => up ? b.x.y1 - a.x.y1 : a.x.y0 - b.x.y0); let rect = null, e = up ? c.y0 : c.y1, n = 0, k = 0, thin = 0;
    for (const { x, i } of L) { if ((up ? e - x.y1 : x.y0 - e) > (rect ? H(rect) < 30 ? 80 : 30 : far)) break; const u = { x0: x.x0, y0: x.y0, x1: x.x1, y1: x.y1 }; rect = rect ? union(rect, u) : u; e = up ? Math.min(e, x.y0) : Math.max(e, x.y1); if (!i) n++; else if (H(x) >= 8) k++; else thin++; }
    return rect && (k || n >= 4 || thin && n >= 2) && H(rect) >= 10 && W(rect) >= 40 ? rect : null;
  };
  /** A table or listing between ruled lines over (or under) the caption, whatever the length of its rows. */
  const ruled = async (p, c, up) => {
    const img = await look(p), [pw, ph] = book.sizes[p], R = inkRegions(img, pw, ph, book.boxes[p]).filter((x) => W(x) > 0.35 * pw && (x.lineish > 0.6 || H(x) < 8) && x.y0 > 0.09 * ph && x.y1 < 0.95 * ph && over(x, c) && (up ? x.y1 <= c.y0 + 3 : x.y0 >= c.y1 - 3)).sort((a, b) => up ? b.y1 - a.y1 : a.y0 - b.y0);
    if (!R.length || (up ? c.y0 - R[0].y1 : R[0].y0 - c.y1) > 40) return null; let u = null; for (const x of R) { if (u && (up ? u.y0 - x.y1 : x.y0 - u.y1) > 260) break; u = u ? union(u, x) : { x0: x.x0, y0: x.y0, x1: x.x1, y1: x.y1 }; }
    for (const b of book.boxes[p]) if (inter(b, u) && b.x0 > 0.05 * pw && b.x1 < 0.95 * pw) u = { ...u, x0: Math.min(u.x0, b.x0), x1: Math.max(u.x1, b.x1) };
    return H(u) > 24 ? u : null;
  };
  /** Is there an empty place by the caption where a picture stood? (a book that lost its pictures) */
  const empty = async (p, c) => {
    const img = await look(p), [pw, ph] = book.sizes[p], all = [...inkRegions(img, pw, ph, book.boxes[p]).filter((x) => H(x) < 0.8 * ph), ...book.boxes[p].filter((b) => !LICENCE.test(b.text))].filter((x) => !inter(x, c) && over(x, c));
    const a = Math.max(0.09 * ph, ...all.filter((x) => x.y1 <= c.y0 + 3).map((x) => x.y1)), z = Math.min(0.93 * ph, ...all.filter((x) => x.y0 >= c.y1 - 3).map((x) => x.y0)); return c.y0 - a > 40 || z - c.y1 > 40 && c.y0 < 0.13 * ph || c.y0 < 0.13 * ph && !book.boxes[p].some((b) => inter(b, { x0: 0, x1: pw, y0: 0, y1: c.y0 - 2 }) && b.y1 > 0.09 * ph);
  };
  for (let round = 0; round < 2; round++) for (const n of needs) {   // twice: how this book writes its captions is known better after the first round
    if (round && !(n.state === "missing" && book.bare >= 3)) continue;
    if (n.page) {
      if (all().some((f) => f.page === n.page || f.forPage === n.page)) { n.state = "ok"; continue; }
      const p = n.page - 1, l = await pics(p); if (!l.length) {   // the text about a picture that fills the page beside it (book 39)
        n.state = "none"; for (const q of [p - 1, p + 1]) { const big = (await pics(q)).filter((x) => W(x) * H(x) > 0.12 * book.sizes[q][0] * book.sizes[q][1] && !caps(q).some((o) => over(o, x) && o.y0 >= x.y1 - 6 && o.y0 - x.y1 < 90)); if (!big.length) continue; big.sort((a, b) => W(b) * H(b) - W(a) * H(a)); const r = labels(q, chain(q, big, big[0], [])); out.push({ id: `p${n.page}-1`, page: q + 1, forPage: n.page, rect: r, y: r.y0, caption: "", again: true }); n.state = "again"; break; }
        if (n.state === "none" && p < book.boxes.length) { const img = await look(p), [pw, ph] = book.sizes[p]; if (inkRegions(img, pw, ph, book.boxes[p]).some((x) => W(x) >= 8 && H(x) >= 4 && H(x) < 0.8 * ph && x.y0 > 0.09 * ph)) { n.state = "page"; n.at = n.page; if (!whole.has(p)) { whole.add(p); out.push({ id: `p${n.page}-1`, page: n.page, rect: wholePage(p), y: 0, caption: "", again: true }); } } }   // 3.53: a small diagram among the lines (book 84)
        continue; }
      l.sort((a, b) => W(b) * H(b) - W(a) * H(a)); const r = labels(p, chain(p, l, l[0], [])); out.push({ id: `p${n.page}-1`, page: n.page, rect: r, y: r.y0, caption: "", again: true }); n.state = "again"; continue;
    }
    const key = n.id || tight(n.label);
    if (n.label) { const i = found.findIndex((f) => f.caption && labelled(n.label, f.caption) && f.page >= n.lo && f.page <= n.hi); if (i >= 0) { const f = found.splice(i, 1)[0]; if (H(f.rect) < 0.55 * book.sizes[f.page - 1][1]) { out.push({ ...f, id: key, again: true }); n.state = "ok"; n.at = f.page; continue; } } }   // it was found under its bare number
    if (all().some((f) => sameFig(key, f.id))) { n.state = "ok"; continue; }
    let at = spots(n, book); if (!at.length) at = inLine(n, book); if (!at.length) at = inChapter(n, book); if (!at.length) at = inLine(n, book, true); if (!at.length) {
      n.state = n.said || n.label ? "none" : "missing";
      if (n.label && n.by && n.by <= book.boxes.length) { const q = n.by - 1, im = await look(q), [pw, ph] = book.sizes[q]; if (pictures(im, pw, ph, book.boxes[q], []).length) { n.state = "page"; n.at = n.by; if (whole.has(q)) n.twin = true; else { whole.add(q); out.push({ id: key, page: n.by, rect: wholePage(q), y: 0, caption: "", again: true }); } } }
      if (n.state !== "missing" || !n.id) continue;
      // its caption can't be read (letters inside the picture): the part's page that names it and holds pictures
      const num = new RegExp("(?:^|[^\\d.])" + n.id.replace(/(\d)[A-Ha-h]$/, "$1").replace(/\./g, "\\s?[.–-]\\s?") + "(?!\\d|[.–-]\\d)"), on = []; for (let q = n.lo - 1; q < Math.min(n.hi, book.boxes.length); q++) { const h = book.boxes[q].filter((b) => num.test(b.text)); if (h.length) on.push({ q, v: Math.min(...h.map((b) => b.text.search(num) + b.text.length / 100)) }); }
      // 3.53: a page whose pictures went to other captions counts too; then the line that begins with the number («Definition 5.3.31»), then the marker's own page
      const anyPic = async (q) => { const img = await look(q), [pw, ph] = book.sizes[q]; return !!img && pictures(img, pw, ph, book.boxes[q], []).length > 0; }, told = on.sort((a, b) => a.v - b.v).slice(0, 4).map((x) => x.q); let to = -1;
      for (const q of told) if ((await pics(q)).length) { to = q; break; }
      if (to < 0) for (const q of told) if (await anyPic(q)) { to = q; break; }
      if (to < 0) { const q = told.find((q) => book.boxes[q].some((b) => new RegExp("^\\s*[A-Z][a-z]+\\s+" + n.id.replace(/\./g, "\\.") + "(?![\\d.]*\\d)").test(b.text))); if (q != null) to = q; }
      if (to < 0 && n.by && n.by <= book.boxes.length) to = n.by - 1;
      if (to >= 0) { n.state = "page"; n.at = to + 1; if (whole.has(to)) n.twin = true; else { whole.add(to); out.push({ id: n.id.replace(/(\d)[A-Ha-h]$/, "$1"), page: to + 1, rect: wholePage(to), y: 0, caption: `Figure ${n.id}`, again: true }); } }
      if (n.state === "missing" && on.length) n.at = on[0].q + 1;
      if (n.state === "missing" && !on.length && !book.boxes.some((B) => B.some((b) => num.test(b.text)))) n.state = "none";   // the book has no such number anywhere: a slip of the summary
      continue; }
    let best = null, ink = false; const head = new RegExp("^\\s*" + FWORD + "\\s*\\d");
    for (const s of at.slice(0, 3)) {
      const { p, rect: c } = s, [, ph] = book.sizes[p], cs = caps(p).filter((x) => !inter(x, c)), l = await pics(p), put = (q, r, how) => { best = { s, p: q, r: labels(q, r, q === p ? c : null), how }; };
      if (l.some((x) => !cs.some((o) => over(o, x) && o.y0 >= x.y1 - 6 && o.y0 - x.y1 < 70))) ink = true;
      const up = l.filter((x) => x.y1 <= c.y0 + 8 && over(x, c) && !cs.some((o) => over(o, x) && o.y0 >= x.y1 - 6 && o.y1 <= c.y0 + 4)).sort((a, b) => b.y1 - a.y1)[0]; if (up) { put(p, chain(p, l, up, cs), "again"); break; }
      const sUp = await strip(p, c, true, cs); if (sUp) { put(p, sUp, "again"); break; }
      const rUp = await ruled(p, c, true); if (rUp) { put(p, rUp, "again"); break; }
      const nothingOver = !book.boxes[p].some((b) => b.text.length > 45 && b.y1 < c.y0 - 2 && b.y0 > 0.09 * ph);
      if (nothingOver) { const q = p - 1, lp = await pics(q), cq = q >= 0 ? caps(q) : []; const last = lp.filter((x) => !cq.some((o) => over(o, x) && o.y0 >= x.y1 - 6)).sort((a, b) => b.y1 - a.y1)[0]; if (last) { put(q, chain(q, lp, last, cq), "again"); break; } if (q >= 0) { const [qw, qh] = book.sizes[q], foot = await strip(q, { x0: 0.2 * qw, x1: 0.8 * qw, y0: 0.94 * qh, y1: 0.95 * qh }, true, cq, 0.8 * qh); if (foot && H(foot) > 14) { put(q, foot, "again"); break; } } }
      const beside = l.filter((x) => x.y0 < c.y1 && x.y1 > c.y0 && !over(x, c)).sort((a, b) => W(b) * H(b) - W(a) * H(a))[0]; if (beside) { put(p, chain(p, l, beside, cs), "again"); break; }
      const down = l.filter((x) => book.boxes[p].filter((b) => b.text.length > 45 && inter(b, x)).length < 4 && x.y0 >= c.y1 - 8 && over(x, c) && !cs.some((o) => over(o, x) && (o.y0 >= x.y1 - 6 && o.y0 - x.y1 < 70 || o.y0 >= c.y1 - 4 && o.y1 <= x.y0 + 6))).sort((a, b) => a.y0 - b.y0)[0]; if (down) { put(p, chain(p, l, down, cs), "again"); break; }
      if (c.y1 > 0.75 * ph && p + 1 < book.boxes.length) { const q = p + 1, ln = await pics(q), cq = caps(q), first = ln.filter((x) => x.y0 < 0.4 * book.sizes[q][1] && !cq.some((o) => over(o, x) && o.y0 >= x.y1 - 6 && o.y0 - x.y1 < 70)).sort((a, b) => a.y0 - b.y0)[0]; if (first) { put(q, chain(q, ln, first, cq), "again"); break; } }
      // a table or listing set in letters: many short lines right over or under the caption
      const sDown = await strip(p, c, false, cs); if (sDown) { put(p, sDown, "again"); break; }
      const rDown = await ruled(p, c, false); if (rDown) { put(p, rDown, "again"); break; }
      if (l.some((x) => !cs.some((o) => over(o, x) && o.y0 >= x.y1 - 6 && o.y0 - x.y1 < 70)) || !await empty(p, c)) { best = { s, p, r: wholePage(p), how: "page" }; break; }   // something is there: the page itself, so it is never missed
    }
    if (!best) { n.state = ink ? "missing" : "gone"; n.at = at[0].p + 1; continue; }
    n.state = best.how; n.at = best.p + 1;
    if (best.how === "page") { if (whole.has(best.p)) { n.twin = true; continue; } whole.add(best.p); }
    if (best.how === "again") for (let i = found.length - 1; i >= 0; i--) { const f = found[i]; if (f.page === best.p + 1 && !f.caption && inter(f.rect, best.r)) found.splice(i, 1); }   // it was there without its name: now it has one
    out.push({ id: n.id ? key.replace(/(\d)[A-Ha-h]$/, "$1") : key, page: best.p + 1, rect: best.r, y: best.r.y0, caption: best.s.text, again: true });
  }
  return out;
}
/** Paints a page of the book small and gives its pixels. */
export const pageLook = (pdf, canvas) => async (p) => {
  const page = await pdf.getPage(p + 1), vp = page.getViewport({ scale: DETECT }), cv = canvas(Math.ceil(vp.width), Math.ceil(vp.height)), ctx = cv.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height); await page.render({ canvasContext: ctx, viewport: vp, intent: "print" }).promise; page.cleanup(); const img = ctx.getImageData(0, 0, cv.width, cv.height), d = img.data, seen = new Map();
  // 3.53: an even light tint over much of the page (the grey boxes of book 59) is paper, not a drawing
  for (let i = 0; i < d.length; i += 4 * 37) { const k = (d[i] >> 2) << 12 | (d[i + 1] >> 2) << 6 | d[i + 2] >> 2; seen.set(k, (seen.get(k) || 0) + 1); }
  for (const [k, n] of seen) { if (n * 37 * 4 < 0.08 * d.length) continue; const r = (k >> 12 & 63) * 4 + 2, g = (k >> 6 & 63) * 4 + 2, b = (k & 63) * 4 + 2; if (Math.min(r, g, b) < 200 || Math.min(r, g, b) > 249) continue;
    const w = cv.width, h = cv.height, rows = new Uint32Array(h), cols = new Uint32Array(w);
    for (let i = 0, k = 0; i < d.length; i += 4, k++) if (Math.abs(d[i] - r) < 7 && Math.abs(d[i + 1] - g) < 7 && Math.abs(d[i + 2] - b) < 7) { d[i] = d[i + 1] = d[i + 2] = 255; rows[k / w | 0]++; cols[k % w]++; }
    // the line around the box goes with it: else the box reads as one big drawing
    const ends = (a, min) => { const on = []; for (let i = 0; i < a.length; i++) if (a[i] > min) on.push(i); return on.length ? [on[0], on[on.length - 1]] : [0, 0]; }, [y0, y1] = ends(rows, 0.1 * w), [x0, x1] = ends(cols, 0.03 * h), wipe = (x, y) => { if (x < 0 || y < 0 || x >= w || y >= h) return; const i = (y * w + x) * 4; d[i] = d[i + 1] = d[i + 2] = 255; };
    for (let e = -4; e <= 3; e++) { for (let y = y0 - 4; y <= y1 + 4; y++) { wipe(x0 + e, y); wipe(x1 - e, y); } for (let x = x0 - 4; x <= x1 + 4; x++) { wipe(x, y0 + e); wipe(x, y1 - e); } } }
  return img;
};

/** Find every figure on the given pages and cut it out as PNG.
 *  env: { canvas(w, h) -> canvas, png(canvas) -> Promise<Uint8Array>, onPage(i, n) } */
export async function findFigures(pdf, book, pages, env) {
  book = plainBook(book);
  let found = [];
  let i = 0; const guts = bookGutter(book, pages);
  for (const p of pages) {
    const page = await pdf.getPage(p + 1);
    const vp = page.getViewport({ scale: DETECT });
    const cv = env.canvas(Math.ceil(vp.width), Math.ceil(vp.height));
    const ctx = cv.getContext("2d", { willReadFrequently: true });   // 3.30: read back right away, so it stays off the graphics card (a game and the audio are on it)
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height);
    await page.render({ canvasContext: ctx, viewport: vp, intent: "print" }).promise;
    const img = ctx.getImageData(0, 0, cv.width, cv.height);
    const [pw, ph] = book.sizes[p];
    for (const f of pageFigures(p, img, pw, ph, book.boxes[p], { gut: guts && guts[p % 2] })) found.push(f);
    page.cleanup();
    if (env.onPage) await env.onPage(++i, pages.length);
  }
  // 3.41: a book that numbers its figures: what has no caption is mostly a piece of an equation or of coloured text (book 41 got 3,000 of them), so it stays only where the summary asks for that page's picture
  const named = found.filter((f) => f.caption).length;
  if (env.asked && named >= Math.max(10, 0.03 * pages.length)) {
    // 3.44: a real drawing without a number of its own stays too: big, and no running text in it (book 38: the second half of 5.17)
    const real = (f) => { const [w, h] = book.sizes[f.page - 1]; return W(f.rect) * H(f.rect) > 0.03 * w * h && H(f.rect) > 60 && !book.boxes[f.page - 1].some((b) => b.text.length > 45 && inter(b, f.rect)); };
    found = found.filter((f) => f.caption || env.asked.has(f.page) || real(f));
  }
  if (env.needs) {   // 3.52: what the summary names and isn't here is looked for once more, from its caption
    found.push(...await rescue(env.needs, found, book, { look: pageLook(pdf, env.canvas) }));
  }
  // the same drawing in the same place on many pages is decoration (logo, border)
  const key = (f) => [f.rect.x0, f.rect.y0, f.rect.x1, f.rect.y1].map((v) => Math.round(v / 10)).join(",");
  const freq = new Map();
  for (const f of found) if (!f.caption) freq.set(key(f), (freq.get(key(f)) || 0) + 1);
  const limit = Math.max(3, 0.3 * pages.length);
  const kept = found.filter((f) => f.caption || f.again || freq.get(key(f)) <= limit).sort((a, b) => a.page - b.page || a.y - b.y);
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
