// 3.46 (his ask, Dec 31): a finished book's PDF is made again (its lost figures found) and its audio stays as it is.
// The reading page wants both to turn their pages together, so the audio's list of page starts is worked out again
// for the new PDF: the same words, found one by one in the new pages. Nothing is recorded again.

const wordsOf = (s) => { const out = []; for (const m of s.matchAll(/[\p{L}\p{N}]+/gu)) out.push({ w: m[0].toLowerCase(), a: m.index }); return out; };

/** Pairs [i, j] of the same word in both lists, in order: runs of 6 words that stand once in each, grown both ways. */
export function anchors(A, B, K = 6) {
  const once = (L) => { const m = new Map(); for (let i = 0; i + K <= L.length; i++) { let k = ""; for (let q = 0; q < K; q++) k += L[i + q].w + " "; m.set(k, m.has(k) ? -1 : i); } return m; };
  const a = once(A), b = once(B), hits = []; for (const [k, i] of a) { const j = b.get(k); if (i >= 0 && j >= 0) hits.push([i, j]); }
  hits.sort((x, y) => x[0] - y[0]);
  // the longest row of hits that goes up in both
  const tail = [], prev = new Array(hits.length).fill(-1);
  hits.forEach(([, j], n) => { let lo = 0, hi = tail.length; while (lo < hi) { const m = (lo + hi) >> 1; if (hits[tail[m]][1] < j) lo = m + 1; else hi = m; } if (lo) prev[n] = tail[lo - 1]; tail[lo] = n; });
  const row = []; for (let n = tail.length ? tail[tail.length - 1] : -1; n >= 0; n = prev[n]) row.push(hits[n]); row.reverse();
  const to = new Int32Array(B.length).fill(-1); let li = 0, lj = 0;
  const pair = (i, j) => { to[j] = i; };
  row.push([A.length, B.length]);
  for (const [i, j] of row) {
    if (i < li || j < lj) continue;
    let x = li, y = lj; while (x < i && y < j && A[x].w === B[y].w) pair(x++, y++);        // on from the last one
    let p = i - 1, q = j - 1; while (p >= x && q >= y && A[p].w === B[q].w) pair(p--, q--);   // back from this one
    let n = 0; while (n < K && i + n < A.length && j + n < B.length && A[i + n].w === B[j + n].w) { pair(i + n, j + n); n++; }
    li = i + n; lj = j + n;
  }
  return to;
}

/** Where each page of the new PDF starts in the old spoken text. {pages, share} (share = how many of the old words stand in the new PDF). */
export function newPages(oldText, text, pages) {
  const A = wordsOf(oldText), B = wordsOf(text), to = anchors(A, B), out = []; let met = 0; for (const x of to) if (x >= 0) met++;
  let j = 0, last = 0;
  for (const p of pages) {
    while (j < B.length && B[j].a < p) j++;
    let q = j; while (q < B.length && to[q] < 0) q++;
    // the first word of the page that is spoken; before it stand new captions, which the audio passes over
    let at = !out.length ? 0 : q < B.length ? A[to[q]].a : oldText.length;
    if (out.length && q > j && q < B.length) {   // spoken words between the last page's end and here that the new PDF lacks stay with the page before
      let r = j - 1; while (r >= 0 && to[r] < 0) r--; if (r >= 0 && to[r] + 1 < to[q] && q - j <= 3) at = A[to[r] + 1].a;
    }
    // the old page's own number ("12"), read out between two pages, stays behind
    at = Math.max(last, Math.min(at, oldText.length)); out.push(at); last = at;
  }
  return { pages: out, share: A.length ? met / A.length : 0 };
}

/** The audio file with its list of pages changed; the sound itself is not touched. */
export async function withPages(file, pages) {
  const n = new DataView(await file.slice(0, 8).arrayBuffer()).getUint32(4, true), j = JSON.parse(await file.slice(8, 8 + n).text());
  j.pages = pages; if (!/\n$/.test(j.text)) j.text += "\n";   // one letter more: a device that holds the old copy takes this as the new one
  const head = new TextEncoder().encode(JSON.stringify(j)), len = new Uint8Array(8); len.set([86, 82, 66, 49]); new DataView(len.buffer).setUint32(4, head.length, true);
  return new Blob([len, head, file.slice(8 + n)]);
}
export async function readHead(file) {
  const s = new Uint8Array(await file.slice(0, 8).arrayBuffer()); if (String.fromCharCode(...s.slice(0, 4)) !== "VRB1") throw new Error("ملف الصوت مو مقروء");
  const n = new DataView(s.buffer).getUint32(4, true); return JSON.parse(await file.slice(8, 8 + n).text());
}

/** How many of the spoken sentences the reading page would find on their new page, looked at on up to 60 pages. */
export async function follows(pdf, head, pages, map) {
  const N = pages.length, step = Math.max(1, Math.floor(N / 60)), starts = head.pairs.map((x) => x[0]), end = (i) => (i + 1 < starts.length ? starts[i + 1] : head.text.length);
  let all = 0, ok = 0; const bad = [];
  for (let p = 1; p < N; p += step) {
    const a = pages[p], z = p + 1 < N ? pages[p + 1] : head.text.length; if (z - a < 60) continue;
    const spans = []; for (let i = 0; i < starts.length; i++) if (starts[i] >= a && starts[i] < z) spans.push([starts[i] - a, Math.min(end(i), z) - a]);
    const pg = await pdf.getPage(p + 1), s = map.pageString((await pg.getTextContent()).items).s, spoken = head.text.slice(a, z).trimEnd(), at = map.place(spoken, spans, s).at; pg.cleanup();
    let miss = 0; at.forEach((x, k) => { if (/^[\d\s]*$/.test(spoken.slice(...spans[k]))) return; all++; if (x) ok++; else miss++; }); if (miss > 2) bad.push(p + 1 + ":" + miss);
  }
  return { share: all ? ok / all : 0, all, bad };
}
