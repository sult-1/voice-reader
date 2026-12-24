// Where each spoken sentence sits on its PDF page.
//
// The factory makes the spoken text from the PDF's own text layer (tts.js pdfText): every
// item joined with a space, spaces squeezed, "co- operate" rejoined. Doing the same here while
// remembering which item each letter came from gives the exact place. When a page doesn't come
// out the same (another PDF version, page 1 where only the title is spoken) the sentences are
// looked up by their words instead.

/** The page's spoken string, and for each of its letters the item and the letter in that item. */
export function pageString(items) {
  let raw = ""; const it = [], ch = [];
  items.forEach((x, i) => {
    const s = x.str || "";
    if (i) { raw += " "; it.push(-1); ch.push(0); }
    for (let k = 0; k < s.length; k++) { it.push(i); ch.push(k); }
    raw += s;
  });
  let s1 = ""; let m1 = [];
  for (let i = 0; i < raw.length; i++) {
    if (/\s/.test(raw[i])) { if (!s1.endsWith(" ")) { s1 += " "; m1.push(i); } }
    else { s1 += raw[i]; m1.push(i); }
  }
  let s2 = ""; const m2 = []; let last = 0;
  for (const m of s1.matchAll(/(\w)- (\w)/g)) {
    for (let k = last; k <= m.index; k++) { s2 += s1[k]; m2.push(m1[k]); }
    last = m.index + 3;
  }
  for (let k = last; k < s1.length; k++) { s2 += s1[k]; m2.push(m1[k]); }
  const a = s2.length - s2.trimStart().length, z = s2.trimEnd().length;
  const map = m2.slice(a, z);
  return { s: s2.slice(a, z), item: map.map((r) => it[r]), ch: map.map((r) => ch[r]) };
}

/** Words as lower-case letters and digits only, with where each starts and ends. */
function words(s) {
  const out = [];
  for (const m of s.normalize ? s.matchAll(/[\p{L}\p{N}]+/gu) : []) out.push({ w: m[0].toLowerCase(), a: m.index, z: m.index + m[0].length });
  return out;
}

/** spans: [[start, end], ...] inside `spoken` (the book's text for this page), in order.
 *  Returns for each the [start, end] in the page string, or null when it isn't on the page. */
export function place(spoken, spans, page) {
  if (spoken === page) return { exact: true, at: spans.map((x) => x.slice()) };
  const P = words(page), at = [];
  const where = new Map();
  P.forEach((w, i) => { if (!where.has(w.w)) where.set(w.w, []); where.get(w.w).push(i); });
  let from = 0;
  for (const [a, z] of spans) {
    const S = words(spoken.slice(a, z));
    if (!S.length) { at.push(null); continue; }
    // best run of the sentence's words on the page, near where the last one ended
    let best = null;
    for (let lead = 0; lead < Math.min(3, S.length); lead++) {
      for (const p0 of where.get(S[lead].w) || []) {
        const start = p0 - lead;
        let i = 0, j = Math.max(0, start), hit = 0, first = -1, end = -1;
        i = j - start;
        while (i < S.length && j < P.length) {
          if (S[i].w === P[j].w) { hit++; if (first < 0) first = j; end = j; i++; j++; continue; }
          // one side has a few extra words
          let jump = false;
          for (let d = 1; d <= 4 && !jump; d++) {
            if (P[j + d] && P[j + d].w === S[i].w) { j += d; jump = true; }
            else if (S[i + d] && S[i + d].w === P[j].w) { i += d; jump = true; }
          }
          if (!jump) { i++; j++; }
        }
        const score = hit / S.length - Math.min(0.3, Math.abs((first < 0 ? start : first) - from) / 2000);
        if (hit && (!best || score > best.score)) best = { score, share: hit / S.length, first, end };
      }
      if (best && best.share > 0.95) break;
    }
    if (best && best.share >= 0.6) { at.push([P[best.first].a, P[best.end].z]); from = best.end + 1; }
    else at.push(null);
  }
  return { exact: false, at };
}

/** One box per printed line for the letters [a, z) of the page string.
 *  Boxes are in the page's own points, top left origin: {x0, y0, x1, y1}. An equation drawn
 *  between two words of a line is covered, since the box runs from the first word to the last;
 *  `gap` marks an equation (or a break) of its own between two lines of the same sentence. */
export function boxes(page, items, a, z, H) {
  const lines = []; let L = null, prev = -1;
  z = Math.min(z, page.item.length);        // a page's last sentence runs on to the blank line after it
  for (let k = a; k < z; k++) {
    const i = page.item[k];
    if (i < 0 || i === prev || !(items[i].str || "").trim()) continue;
    prev = i;
    const it = items[i], t = it.transform, size = Math.hypot(t[2], t[3]) || it.height || 10;
    const n = it.str.length || 1;
    let c0 = 0, c1 = n;                       // a sentence can start or end inside an item
    if (k === a) c0 = page.ch[k];
    let q = k; while (q + 1 < z && page.item[q + 1] === i) q++;
    if (q === z - 1) c1 = page.ch[q] + 1;
    const x0 = t[4] + it.width * c0 / n, x1 = t[4] + it.width * c1 / n, base = H - t[5];
    if (L && Math.abs(base - L.base) < size * 0.5 && x0 > L.x0 - size) { L.x1 = Math.max(L.x1, x1); L.y0 = Math.min(L.y0, base - size * 0.92); L.y1 = Math.max(L.y1, base + size * 0.28); }
    else { L = { x0, x1, y0: base - size * 0.92, y1: base + size * 0.28, base, size }; lines.push(L); }
  }
  const out = lines.map(({ x0, y0, x1, y1 }) => ({ x0, y0, x1, y1 }));
  for (let i = 1; i < lines.length; i++) {
    const g = lines[i].y0 - lines[i - 1].y1, sz = lines[i].size;
    if (g > sz * 1.1 && g < 170) out.push({ x0: Math.min(...lines.map((l) => l.x0)), x1: Math.max(...lines.map((l) => l.x1)), y0: lines[i - 1].y1 + 2, y1: lines[i].y0 - 2, gap: true });
  }
  return out;
}

/** The letter of the page string nearest to a tap at (x, y), or -1. */
export function letterAt(page, items, x, y, H) {
  let best = -1, bd = Infinity;
  const seen = new Set();
  for (let k = 0; k < page.item.length; k++) {
    const i = page.item[k];
    if (i < 0 || seen.has(i) || !(items[i].str || "").trim()) continue;
    seen.add(i);
    const it = items[i], t = it.transform, size = Math.hypot(t[2], t[3]) || 10;
    const cx = Math.max(t[4], Math.min(x, t[4] + it.width)), by = H - t[5], cy = Math.max(by - size, Math.min(y, by + size * 0.3));
    const d = Math.hypot((x - cx) * 0.6, (y - cy) * 1.4);
    if (d < bd) { bd = d; best = k; }
  }
  return bd < 40 ? best : -1;
}
