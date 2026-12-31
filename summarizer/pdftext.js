// Read a PDF with pdf.js: the text of every page (lines, like PyMuPDF's
// get_text), the outline, and each line's box for finding figures.

/** Group pdf.js text items into lines: [{text, x0, y0, x1, y1, size}] in
 *  page coordinates with the origin at the top left (PDF points). */
export function textLines(items, pageHeight, view = [0, 0]) {
  const [vx, vy] = view;                        // 3.41: a page whose visible part doesn't start at 0,0 (books 9, 38, 41 have a cut margin): its text used to sit beside its drawings
  const out = [];
  let cur = null, prev = null;
  for (const it of items) {
    if (!("str" in it)) continue;
    const [, , c, d, e, f] = it.transform;
    const size = Math.hypot(c0(c), c0(d)) || it.height || 10;
    const x0 = e - vx, x1 = x0 + (it.width || 0), yb = pageHeight + vy - f;
    const top = yb - size, bot = yb + size * 0.25;
    const newLine = !cur || (prev && prev.hasEOL) || Math.abs(yb - cur.base) > size * 0.5 || x0 < cur.x1 - size * 2;
    if (newLine) {
      if (cur && cur.text.trim()) out.push(cur);
      cur = { text: it.str, x0, y0: top, x1, y1: bot, base: yb, size };
    } else {
      const gap = x0 - cur.x1;
      if (gap > size * 0.15 && !/\s$/.test(cur.text) && !/^\s/.test(it.str)) cur.text += " ";
      cur.text += it.str;
      cur.x0 = Math.min(cur.x0, x0); cur.x1 = Math.max(cur.x1, x1);
      cur.y0 = Math.min(cur.y0, top); cur.y1 = Math.max(cur.y1, bot);
    }
    if (it.hasEOL && cur) { if (cur.text.trim()) out.push(cur); cur = null; }
    prev = it;
  }
  if (cur && cur.text.trim()) out.push(cur);
  for (const l of out) l.text = l.text.replace(/\s+/g, " ").trim();
  return out;
}
const c0 = (v) => v || 0;

async function outlineOf(pdf) {
  const out = [];
  let items;
  try { items = await pdf.getOutline(); } catch (e) { items = null; }
  if (!items) return out;
  async function pageOf(dest) {
    try {
      if (typeof dest === "string") dest = await pdf.getDestination(dest);
      if (!Array.isArray(dest) || !dest[0]) return -1;
      if (typeof dest[0] === "number") return dest[0];
      return await pdf.getPageIndex(dest[0]);
    } catch (e) { return -1; }
  }
  async function walk(list, lvl) {
    for (const it of list) {
      const p = it.dest ? await pageOf(it.dest) : -1;
      if (p >= 0 && (it.title || "").trim()) out.push([lvl, it.title.trim(), p]);
      if (it.items && it.items.length) await walk(it.items, lvl + 1);
    }
  }
  await walk(items, 1);
  return out;
}

/** Read the whole book. onPage(i, n) reports progress. */
export async function readBook(pdf, onPage, { textOnly = false } = {}) {
  const n = pdf.numPages;
  const texts = [], boxes = [], sizes = [];
  for (let i = 1; i <= n; i++) {
    const page = await pdf.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const ls = textLines(tc.items, vp.height, page.view);
    texts.push(ls.map((l) => l.text).join("\n"));
    boxes.push(textOnly ? [] : ls);   // the queue's suggestion needs the words only, not where each line sits
    sizes.push([vp.width, vp.height]);
    page.cleanup();
    if (onPage && (i % 5 === 0 || i === n)) await onPage(i, n);
    if (textOnly && i % 10 === 0) await new Promise((r) => setTimeout(r, 30));   // in the background: leave room for the rest of the page
  }
  return { n, texts, boxes, sizes, outline: await outlineOf(pdf) };
}
