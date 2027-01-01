// Turn the summary (Markdown with LaTeX math and [FIGURE ...] markers) into a
// PDF: real text (so the voice reader can read it), the book's own figures at
// their markers, equations as pictures, chapter bookmarks and page numbers.
//
// env = { PDFLib, fontkit, marked, fonts: {regular, bold, italic, bolditalic, mono, sans, sansbold},
//         renderMath(tex, display, sizePt) -> Promise<{png, w, h, depth} | null> }

import { splitMarker, sameFig, coreId } from "./figures.js?v=20270101e";
const MARKER = /\[\s*(?:FIGURE|FIG\.?|الشكل|شكل)\s*[:#]?\s*([^\]\n]{1,90}?)\s*\]/gi;
const ARABIC = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;
const RTL_CHAR = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
const LATIN = /[A-Za-z]/;

const A4 = [595.28, 841.89];
const normTitle = (s) => (s || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const M = { left: 56, right: 56, top: 58, bottom: 64 };
const BODY = 11, LEAD = 1.42;
const ACCENT = [0.478, 0.09, 0.188];

// ------------------------------------------------------------ figure ids --
/** Turn what Gemini wrote inside [FIGURE ...] into one of our figure ids. */
export function resolveMarker(raw, figs, lo, hi, edges, placed) {
  let s = raw.trim().replace(/^[.:#\s]+|[.:#\s]+$/g, "");
  s = s.replace(/^(?:figure|fig\.?|الشكل|شكل)\s*/i, "");
  const m = /^p\.?\s*([0-9]+(?:[-–][0-9]+)?)\s*(?:#\s*(\d+)|([a-h]))?$/i.exec(s);   // 3.53: p.314b = the second picture of page 314
  if (m) {
    const token = m[1].replace("–", "-");
    let k = m[3] ? m[3].toLowerCase().charCodeAt(0) - 96 : +(m[2] || 1), page = null;
    if (token.includes("-") && edges) {
      const hits = edges.map((w, i) => (w.has(token) ? i + 1 : 0)).filter(Boolean);
      const inside = hits.filter((pg) => lo == null || (pg >= lo && pg <= hi));
      page = (inside.length ? inside : hits.length ? hits : [null])[0];
    }
    if (page === null) { const [a, b] = token.split("-"); page = +a; if (b) k = +b; }
    const on = [...figs.values()].filter((f) => (f.forPage || f.page) === page).sort((a, b) => a.y - b.y);
    return on.length ? on[Math.min(k, on.length) - 1].id : null;
  }
  s = s.replace(/[–-]/g, ".").replace(/\s/g, "");
  let c = [...figs.keys()].filter((id) => id === s || id.split("-")[0] === s);
  if (!c.length && s) c = [...figs.keys()].filter((id) => sameFig(coreId(raw) || s, id));   // 3.52: "31.2a" is part of 31.2
  if (lo != null) { const inside = c.filter((id) => figs.get(id).page >= lo && figs.get(id).page <= hi); if (inside.length) c = inside; }
  const fresh = c.filter((id) => !placed.includes(id));
  return (fresh.length ? fresh : c.length ? c : [null])[0];
}

// ------------------------------------------------------------------ TeX --
/** Numbering an equation picture can't hold, and environments that need a numbered page. */
export function tidyTex(t, display) {
  t = String(t).replace(/\\(?:label|eqref|ref)\{[^}]*\}/g, (m) => (/^\\eqref/.test(m) ? "(" + /\{([^}]*)\}/.exec(m)[1] + ")" : /^\\ref/.test(m) ? /\{([^}]*)\}/.exec(m)[1] : ""))
    .replace(/\\(?:nonumber|notag)\b/g, "");
  t = t.replace(/\\text\{\s*\\AA\s*\}|\\AA(?![A-Za-z])/g, "\\text{Å}");   // 3.30: book 60 stopped three times on it
  if (!display) t = t.replace(/\\tag\*?\{[^}]*\}/g, "");
  return t.replace(/\\begin\{(align|gather|multline|eqnarray|flalign)\*?\}/g, "\\begin{aligned}").replace(/\\end\{(align|gather|multline|eqnarray|flalign)\*?\}/g, "\\end{aligned}").trim();
}
const triesOf = (tex, display) => [tidyTex(tex, display), deepTidy(tidyTex(tex, display))].filter((t, i, a) => t.trim() && a.indexOf(t) === i);
/** 3.30: the equations of these texts that will not draw, each as mathItem would try it. */
export async function badEquations(marked, texts, draws, on) {
  const all = new Map(); for (const t of texts) if (t) for (const [kind, x] of markdownBlocks(marked, t).store) { if (kind === "F") continue; const tex = kind === "D" ? x.replace(/\\tag\*?\{[^}]*\}/g, "").trim() : x; all.set(kind + (tex || x.trim()), [tex || x.trim(), kind === "D", !tex]); }
  const bad = []; let i = 0;
  for (const [tex, display, blank] of all.values()) {
    let ok = false;
    // 3.35: only a number and no equation ("$$ \tag{3.38} $$", book 66): nothing to try, Gemini is asked for it
    if (!blank) for (const t of triesOf(tex, display)) if (await draws(t, display)) { ok = true; break; }
    if (!ok) bad.push(tex);
    if (++i % 100 === 0) { if (on) on(i, all.size); await new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); }); }
  }
  return bad;
}
/** A second try for TeX that didn't draw: unpaired \left / \right, braces left open,
 *  a stray & or \\ outside an environment, and a trailing \\. */
export function deepTidy(t) {
  t = t.replace(/\\tag\*?\{[^}]*\}/g, "").replace(/\\(left|right)\s*(\\[{}|]|[()[\]|.]|\\[a-zA-Z]+)/g, (m, lr, d) => (d === "." ? "" : d === "\\{" ? "\\{" : d === "\\}" ? "\\}" : d));
  if (!/\\begin\{/.test(t)) t = t.replace(/(?<!\\)&/g, " ").replace(/\\\\/g, " \\quad ");
  t = t.replace(/(\\\\\s*)+$/, "");
  let depth = 0;
  for (let i = 0; i < t.length; i++) { if (t[i] === "\\") { i++; continue; } if (t[i] === "{") depth++; else if (t[i] === "}") depth--; }
  if (depth > 0) t += "}".repeat(depth);
  else if (depth < 0) for (let k = depth; k < 0; k++) t = t.replace(/\}(?=[^}]*$)/, "");
  return t.trim();
}

// ---------------------------------------------------------- markdown → blocks --
/** A very long line of math set in rows, broken at its wide gaps where no brace is open. */
function inRows(t) {
  const rows = []; let depth = 0, from = 0;
  for (let i = 0; i < t.length; i++) {
    if (t[i] === "{") depth++; else if (t[i] === "}") depth--;
    const m = !depth && i - from > 30 && /^(?:\\\\|\\qquad|\\quad\s*\\quad|\\quad)/.exec(t.slice(i, i + 14)); if (!m) continue;
    rows.push(t.slice(from, i)); from = i + (m[0] === "\\\\" ? 2 : 0); i += m[0].length - 1;
  }
  rows.push(t.slice(from));
  return depth || rows.length < 2 || /\\begin\{|&|\\left(?![a-z])/.test(t) ? t : `\\begin{aligned} & ${rows.map((r) => r.trim()).filter(Boolean).join(" \\\\ & ")} \\end{aligned}`;
}
export const BARE = /(?:^[ \t]*\\(?:langle|text|quad|qquad|mathbf|mathrm|frac|sum|int|partial|left|nabla)(?![a-zA-Z])[^\n$#%&`]*(?:\n|$)){2,}/gm;
function protect(text, store) {
  const keep = (kind, payload) => { if (kind !== "F" && !payload.trim()) return ""; store.push([kind, payload]); return `ZZ${kind}${store.length - 1}QQ`; };
  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_, t) => `\n\n${keep("D", t)}\n\n`);
  text = text.replace(/\\\[([\s\S]+?)\\\]/g, (_, t) => `\n\n${keep("D", t)}\n\n`);
  // a number Gemini wrote just after the equation's closing $$ ("$$ ... $$ \tag{3.54}") belongs to it
  text = text.replace(/ZZD(\d+)QQ(\n\n)?[ \t]*\\tag\*?\{([^}\n]*)\}/g, (_, i, nl, t) => { store[+i][1] += ` \\tag{${t}}`; return `ZZD${i}QQ${nl || ""}`; });
  text = text.replace(/\\begin\{(equation|align|gather|multline)\*?\}([\s\S]+?)\\end\{\1\*?\}/g, (_, e, t) => `\n\n${keep("D", e === "equation" ? t : `\\begin{aligned}${t}\\end{aligned}`)}\n\n`);
  text = text.replace(/\\\(([\s\S]+?)\\\)/g, (_, t) => keep("I", t));
  text = text.replace(/(?<![\\$\w])\$(?!\s)([^$\n]{1,300}?)(?<![\s\\])\$(?![\w$])/g, (_, t) => keep("I", t));
  // 3.40: a long one on one line (a whole algorithm) counts when it holds LaTeX; it used to be printed as code
  text = text.replace(/(?<![\\$\w])\$(?!\s)([^$\n]{301,2500}?)(?<![\s\\])\$(?![\w$])/g, (m, t) => ((t.match(/\\[a-zA-Z]+/g) || []).length > 3 ? `\n\n${keep("D", inRows(t))}\n\n` : m));
  // 3.45: lines of LaTeX that stand in the text with no dollar signs at all (book 66: the LU algorithm) are one block, a row each
  text = text.replace(BARE, (m) => { const rows = m.trim().split(/\n/).map((r) => r.trim()); return rows.every((r) => { let d = 0; for (const c of r.replace(/\\[{}]/g, "")) { if (c === "{") d++; else if (c === "}" && --d < 0) return false; } return !d; }) ? `\n\n${keep("D", rows.length > 1 ? `\\begin{array}{l}${rows.join(" \\\\ ")}\\end{array}` : rows[0])}\n\n` : m; });
  text = text.replace(MARKER, (_, t) => `\n\n${splitMarker(t).map((x) => keep("F", x)).join("\n\n")}\n\n`);   // 3.52: a marker can name several
  // what's left of equation numbering outside any math would print as code (and be read aloud)
  text = text.replace(/\\eqref\{([^}\n]*)\}/g, "($1)").replace(/\\ref\{([^}\n]*)\}/g, "$1")
    .replace(/[ \t]*\\(?:tag\*?|label)\{[^}\n]*\}/g, "").replace(/[ \t]*\\(?:nonumber|notag)\b/g, "");
  return text;
}

const PH = /ZZ([DIF])(\d+)QQ/g;

function inlineRuns(tokens, style, store, out) {
  for (const t of tokens || []) {
    const st = { ...style };
    switch (t.type) {
      case "strong": inlineRuns(t.tokens, { ...st, b: true }, store, out); break;
      case "em": inlineRuns(t.tokens, { ...st, i: true }, store, out); break;
      case "del": inlineRuns(t.tokens, st, store, out); break;
      case "link": inlineRuns(t.tokens, st, store, out); break;
      case "codespan": out.push({ text: unesc(t.text), ...st, code: true }); break;
      case "br": out.push({ br: true }); break;
      case "text": case "escape": case "html":
        if (t.tokens && t.tokens.length && t.type === "text") inlineRuns(t.tokens, st, store, out);
        else pushText(unesc(t.text ?? t.raw ?? ""), st, store, out);
        break;
      case "image": pushText(t.text || "", st, store, out); break;
      default: if (t.tokens) inlineRuns(t.tokens, st, store, out); else if (t.text) pushText(unesc(t.text), st, store, out);
    }
  }
  return out;
}
function unesc(s) { return s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'"); }
function pushText(s, st, store, out) {
  let last = 0;
  for (const m of s.matchAll(PH)) {
    if (m.index > last) out.push({ text: s.slice(last, m.index), ...st });
    const [kind, payload] = store[+m[2]];
    if (kind === "F") out.push({ fig: payload });
    else out.push({ math: payload, display: kind === "D" });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ text: s.slice(last), ...st });
}

function toBlocks(tokens, store) {
  const out = [];
  for (const t of tokens) {
    if (t.type === "space") continue;
    if (t.type === "heading") out.push({ type: "h", level: t.depth, runs: inlineRuns(t.tokens, {}, store, []) });
    else if (t.type === "paragraph" || (t.type === "text" && t.tokens)) {
      const only = /^\s*ZZ([DF])(\d+)QQ\s*$/.exec(t.text || t.raw);
      if (only) {
        const [kind, payload] = store[+only[2]];
        out.push(kind === "D" ? { type: "math", tex: payload } : { type: "fig", raw: payload });
      } else {
        const runs = inlineRuns(t.tokens, {}, store, []);
        const figs = runs.filter((r) => r.fig);
        const keep = runs.filter((r) => !r.fig);
        if (keep.some((r) => r.math !== undefined || r.br || /[\p{L}\p{N}]/u.test(r.text || ""))) out.push({ type: "p", runs: keep });
        for (const f of figs) out.push({ type: "fig", raw: f.fig });
      }
    } else if (t.type === "text") { const o = []; pushText(t.text || "", {}, store, o); out.push({ type: "p", runs: o }); }
    else if (t.type === "list") {
      out.push({ type: "list", ordered: t.ordered, start: t.start || 1,
        items: t.items.map((it) => toBlocks(it.tokens, store)) });
    } else if (t.type === "table") {
      out.push({ type: "table", header: t.header.map((c) => inlineRuns(c.tokens, { b: true }, store, [])),
        rows: t.rows.map((r) => r.map((c) => inlineRuns(c.tokens, {}, store, []))) });
    } else if (t.type === "blockquote") out.push({ type: "quote", blocks: toBlocks(t.tokens, store) });
    else if (t.type === "code") out.push({ type: "code", text: t.text });
    else if (t.type === "hr") out.push({ type: "hr" });
    else if (t.type === "html") { const s = (t.text || "").replace(/<[^>]+>/g, " ").trim(); if (s) out.push({ type: "p", runs: [{ text: s }] }); }
  }
  return out;
}

export function markdownBlocks(marked, text) {
  const store = [];
  const tokens = marked.lexer(protect(text, store));
  return { blocks: toBlocks(tokens, store), store };
}

// ------------------------------------------------------------------ layout --
export async function buildPdf(env, doc) {
  // doc = { title, parts: [{index, start, end, clean}], missing: [index], figures: [..], edges, overview, rtl }
  const { PDFLib, fontkit } = env;
  const { PDFDocument, rgb, PDFName, PDFString, PDFHexString, PDFNumber, PDFNull } = PDFLib;
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const embed = async (bytes) => pdf.embedFont(bytes, { subset: true });
  const F = {
    r: await embed(env.fonts.regular), b: await embed(env.fonts.bold), i: await embed(env.fonts.italic),
    bi: await embed(env.fonts.bolditalic), mono: await embed(env.fonts.mono),
    sans: await embed(env.fonts.sans), sansb: await embed(env.fonts.sansbold),
  };
  const charsets = new Map();
  const has = (font, cp) => {
    if (!charsets.has(font)) charsets.set(font, new Set(font.getCharacterSet()));
    return charsets.get(font).has(cp);
  };
  pdf.setTitle(doc.title);
  pdf.setProducer("Book summarizer");

  const report = { placed: [], unknown: [], mathOk: 0, mathFailed: [] };
  const figMap = new Map(doc.figures.map((f) => [f.id, f]));
  const imgCache = new Map(), drawn = new Map();
  // 3.56: pdf-lib keeps every picture unpacked until the file is saved: 1,326 pictures (book 58) were gigabytes, and the page froze for 20 minutes.
  // embed() packs it at once; env.tick lets the page breathe and shows it is moving.
  let packed = 0;
  const embedPng = async (bytes) => { if (!imgCache.has(bytes)) { const im = await pdf.embedPng(bytes); await im.embed(); imgCache.set(bytes, im); if (env.tick) await env.tick(++packed); } return imgCache.get(bytes); };

  const pages = [];
  let page, y;
  const W = A4[0] - M.left - M.right;
  const newPage = () => { page = pdf.addPage(A4); pages.push(page); y = A4[1] - M.top; };
  newPage();
  const room = () => y - M.bottom;
  const need = (h) => { if (room() < h) newPage(); };
  const outline = [];

  // --- text pieces → words
  const fontFor = (st) => (st.code ? F.mono : st.b && st.i ? F.bi : st.b ? F.b : st.i ? F.i : F.r);
  const fallbackFor = (st) => (st.b ? F.sansb : F.sans);
  function segments(text, st, size) {
    const segs = [];
    const primary = fontFor(st), fb = fallbackFor(st);
    for (const ch of text) {
      const cp = ch.codePointAt(0);
      let f = has(primary, cp) ? primary : has(fb, cp) ? fb : has(F.sans, cp) ? F.sans : null;
      let c = ch;
      if (!f) { if (/\s/.test(ch)) continue; f = primary; c = "?"; }
      const last = segs[segs.length - 1];
      if (last && last.font === f) last.text += c; else segs.push({ text: c, font: f, size, color: st.color });
    }
    for (const s of segs) s.w = s.font.widthOfTextAtSize(s.text, size);
    return segs;
  }
  /** An equation as a picture. Gemini's TeX sometimes won't draw (Dec 21: the Blau summary
   *  printed its code, "\tag{3.54}" and all, 64 times, and the voice could read it out). So a
   *  failed equation is tidied and drawn again, and one that still fails is left out rather
   *  than shown as code (it goes in the report). */
  async function mathItem(tex, display, size) {
    const key = display + "|" + size + "|" + tex; if (drawn.has(key)) { report.mathOk++; return drawn.get(key); }   // 3.30: the same symbol comes hundreds of times in a book: drawn once
    const tries = triesOf(tex, display);
    let r = null;
    for (const t of tries) {
      try { r = await env.renderMath(t, display, size); } catch (e) { r = null; }
      if (r) break;
    }
    if (!r) { report.mathFailed.push(tex); return null; }
    report.mathOk++;
    const it = { img: await embedPng(r.png), w: r.w, h: r.h, depth: r.depth }; drawn.set(key, it); return it;
  }
  /** runs → words: [{parts:[seg|img], w, rtl}] ; words separated by spaces */
  async function words(runs, size, base = {}) {
    const out = [];
    let cur = null;
    const flush = () => { if (cur && cur.parts.length) out.push(cur); cur = null; };
    for (const r of runs) {
      if (r.br) { flush(); out.push({ br: true }); continue; }
      if (r.math !== undefined) {
        const it = await mathItem(r.math, false, size);
        if (!cur) cur = { parts: [], w: 0 };
        if (it) { cur.parts.push(it); cur.w += it.w; }   // one that won't draw is left out, never shown as code
        continue;
      }
      const st = { ...base, ...r };
      const pieces = (r.text || "").split(/(\s+)/);
      for (const piece of pieces) {
        if (!piece) continue;
        if (/^\s+$/.test(piece)) { flush(); continue; }
        if (!cur) cur = { parts: [], w: 0 };
        for (const s of segments(piece, st, size)) { cur.parts.push(s); cur.w += s.w; }
      }
    }
    flush();
    for (const w of out) if (!w.br) w.rtl = w.parts.some((p) => p.text && RTL_CHAR.test(p.text)) && !w.parts.some((p) => p.text && LATIN.test(p.text));
    return out;
  }
  const isRtl = (runs) => {
    const s = runs.map((r) => r.text || "").join("");
    const ar = (s.match(new RegExp(ARABIC.source, "g")) || []).length, la = (s.match(/[A-Za-z]/g) || []).length;
    return ar > la;
  };

  function drawWord(wd, x, base) {
    // x = left edge of the word box
    let cx = x;
    const parts = wd.rtl ? [...wd.parts].reverse() : wd.parts;
    for (const p of parts) {
      if (p.img) { page.drawImage(p.img, { x: cx, y: base - p.depth, width: p.w, height: p.h }); cx += p.w; }
      else {
        const c = p.color || [0, 0, 0];
        page.drawText(p.text, { x: cx, y: base, size: p.size, font: p.font, color: rgb(c[0], c[1], c[2]) });
        cx += p.w;
      }
    }
  }

  /** Lay out a paragraph of words in [x0, x0+width]. */
  function paragraph(ws, x0, width, size, { rtl = false, justify = true, lead = LEAD, after = size * 0.55, keepWith = 0, firstIndent = 0 } = {}) {
    const space = F.r.widthOfTextAtSize(" ", size);
    const lines = [];
    let line = [], lw = 0;
    const push = (br) => { lines.push({ ws: line, w: lw, br }); line = []; lw = 0; };
    for (const w of ws) {
      if (w.br) { push(true); continue; }
      const add = (line.length ? space : 0) + w.w;
      if (line.length && lw + add > width) push(false);
      line.push(w); lw += (line.length > 1 ? space : 0) + w.w;
    }
    if (line.length) push(true);
    lines.forEach((l, i) => {
      const up = Math.max(size * 0.95, ...l.ws.flatMap((w) => w.parts.filter((p) => p.img).map((p) => p.h - p.depth)));
      const down = Math.max(size * (lead - 0.95), ...l.ws.flatMap((w) => w.parts.filter((p) => p.img).map((p) => p.depth + 1)));
      const lh = up + down;
      if (room() < lh + (i === 0 ? keepWith : 0)) newPage();
      const base = y - up;
      const extra = justify && !rtl && !l.br && l.ws.length > 1 && l.w > width * 0.75 ? (width - l.w) / (l.ws.length - 1) : 0;
      // directional runs (words of the other direction keep their own order)
      const runs = [];
      for (const w of l.ws) {
        const dir = w.rtl ? "r" : (/[A-Za-z0-9]/.test(w.parts.map((p) => p.text || "x").join("")) ? "l" : (runs.length ? runs[runs.length - 1].dir : rtl ? "r" : "l"));
        if (runs.length && runs[runs.length - 1].dir === dir) runs[runs.length - 1].ws.push(w); else runs.push({ dir, ws: [w] });
      }
      const runW = (r) => r.ws.reduce((s, w) => s + w.w, 0) + space * (r.ws.length - 1);
      if (!rtl) {
        let x = x0;
        for (const r of runs) {
          const seq = r.dir === "r" ? [...r.ws].reverse() : r.ws;
          for (const w of seq) { drawWord(w, x, base); x += w.w + space + extra; }
        }
      } else {
        let right = x0 + width;
        for (const r of runs) {
          const rw = runW(r);
          let x = right - rw;
          const seq = r.dir === "r" ? [...r.ws].reverse() : r.ws;
          for (const w of seq) { drawWord(w, x, base); x += w.w + space; }
          right -= rw + space;
        }
      }
      y -= lh;
    });
    y -= after;
  }

  async function heading(level, runs) {
    const size = [20, 15.5, 13, 12, 11.5, 11][Math.min(level, 6) - 1];
    const ws = await words(runs, size, { b: true, color: level <= 2 ? ACCENT : [0.1, 0.1, 0.1] });
    y -= level === 1 ? 10 : 6;
    if (room() < size * 4 + 40) newPage();
    const title = runs.map((r) => r.text || r.math || "").join("").replace(/\s+/g, " ").trim();
    if (level <= 3 && title) outline.push({ level, title, page, y });
    paragraph(ws, M.left, W, size, { rtl: isRtl(runs), justify: false, lead: 1.25, after: size * 0.45 });
  }

  async function displayMath(tex, x0, width) {
    // its number(s) go beside it; lines of an aligned block may each carry one
    const tags = [...tex.matchAll(/\\tag\*?\{([^}]*)\}/g)].map((m) => m[1].trim()).filter(Boolean);
    const tag = tags.length ? (tags.length > 2 ? tags[0] + "–" + tags[tags.length - 1] : tags.join(", ")) : null;
    const all = tex.trim(); tex = tex.replace(/\\tag\*?\{[^}]*\}/g, "");
    if (!tex.trim()) { report.mathFailed.push(all); return; }
    const it = await mathItem(tex.trim(), true, BODY + 1);
    if (!it) return;   // left out (in the report), never shown as code
    let { w, h } = it;
    const tagW = tag ? F.r.widthOfTextAtSize(`(${tag})`, BODY) + 12 : 0;
    const maxW = width - tagW * 2;
    if (w > maxW) { h *= maxW / w; w = maxW; }
    if (h > A4[1] - M.top - M.bottom - 20) { w *= (A4[1] - M.top - M.bottom - 20) / h; h = A4[1] - M.top - M.bottom - 20; }
    need(h + 10);
    y -= 4;
    page.drawImage(it.img, { x: x0 + (width - w) / 2, y: y - h, width: w, height: h });
    if (tag) page.drawText(`(${tag})`, { x: x0 + width - tagW + 12, y: y - h / 2 - BODY / 3, size: BODY, font: F.r, color: rgb(0.3, 0.3, 0.3) });
    y -= h + 8;
  }

  async function figure(fid) {
    const f = figMap.get(fid);
    report.placed.push(fid);
    const img = await embedPng(f.png);
    let w = Math.min(f.w, W * 0.92), h = f.h * (w / f.w);
    const maxH = (A4[1] - M.top - M.bottom) * 0.62;
    if (h > maxH) { w *= maxH / h; h = maxH; }
    const capWs = f.caption ? await words([{ text: f.caption, i: true, color: [0.27, 0.27, 0.27] }], BODY - 1.5) : [];
    const capH = f.caption ? Math.ceil(capWs.reduce((s, x) => s + x.w + 3, 0) / (W * 0.9) + 0.3) * (BODY - 1.5) * 1.35 + 8 : 0;
    need(h + Math.min(capH, 60) + 10);
    y -= 4;
    page.drawImage(img, { x: M.left + (W - w) / 2, y: y - h, width: w, height: h });
    report.figPages = report.figPages || {};
    report.figPages[fid] = pages.length;
    y -= h + 6;
    if (f.caption) paragraph(capWs, M.left + W * 0.05, W * 0.9, BODY - 1.5, { justify: false, lead: 1.3, after: 10 });
    else y -= 6;
  }

  async function table(header, rows, x0, width) {
    const size = BODY - 1.5, pad = 3;
    const all = [header, ...rows];
    const ncol = Math.max(...all.map((r) => r.length));
    const cellWords = [];
    for (const r of all) { const row = []; for (let c = 0; c < ncol; c++) row.push(await words(r[c] || [], size)); cellWords.push(row); }
    const natural = Array.from({ length: ncol }, (_, c) => Math.max(20, ...cellWords.map((r) => r[c].reduce((s, w) => s + w.w + 3, 0))));
    const longest = Array.from({ length: ncol }, (_, c) => Math.max(16, ...cellWords.map((r) => Math.max(0, ...r[c].map((w) => w.w)))));
    let widths = natural.map((n) => n + 2 * pad);
    const tot = widths.reduce((a, b) => a + b, 0);
    if (tot > width) {
      const min = longest.map((l) => l + 2 * pad), minTot = min.reduce((a, b) => a + b, 0);
      widths = minTot >= width ? min.map((m) => m * width / minTot)
        : min.map((m, c) => m + (widths[c] - m) * (width - minTot) / (tot - minTot));
    }
    const tw = widths.reduce((a, b) => a + b, 0);
    const rtl = isRtl(all.flat().flat());
    const left = rtl ? x0 + width - tw : x0;
    const measure = (ws, cw) => {
      const sp = F.r.widthOfTextAtSize(" ", size);
      let lines = 1, lw = 0;
      for (const w of ws) { if (w.br) { lines++; lw = 0; continue; } if (lw && lw + sp + w.w > cw) { lines++; lw = w.w; } else lw += (lw ? sp : 0) + w.w; }
      return lines * size * 1.3;
    };
    y -= 4;
    for (let ri = 0; ri < cellWords.length; ri++) {
      const row = cellWords[ri];
      const h = Math.max(...row.map((ws, c) => measure(ws, widths[c] - 2 * pad))) + 2 * pad;
      if (room() < h) newPage();
      const top = y;
      let x = left;
      const order = rtl ? [...row.keys()].reverse() : [...row.keys()];
      for (const c of order) {
        page.drawRectangle({ x, y: top - h, width: widths[c], height: h, borderColor: rgb(0.6, 0.6, 0.6), borderWidth: 0.6,
          color: ri === 0 ? rgb(0.95, 0.93, 0.93) : undefined });
        y = top - pad;
        paragraph(row[c], x + pad, widths[c] - 2 * pad, size, { rtl, justify: false, lead: 1.3, after: 0 });
        x += widths[c];
      }
      y = top - h;
    }
    y -= 8;
  }

  async function blocks(list, x0, width, range) {
    for (let bi = 0; bi < list.length; bi++) {
      const b = list[bi];
      if (b.type === "h") await heading(b.level, b.runs);
      else if (b.type === "p") {
        const ws = await words(b.runs, BODY);
        if (ws.length) paragraph(ws, x0, width, BODY, { rtl: isRtl(b.runs) });
      } else if (b.type === "math") await displayMath(b.tex, x0, width);
      else if (b.type === "fig") {
        const fid = b.exact ? b.raw : resolveMarker(b.raw, figMap, range && range[0], range && range[1], doc.edges, report.placed);
        if (!fid) report.unknown.push(b.raw);
        else if (!report.placed.includes(fid)) await figure(fid);
      } else if (b.type === "list") {
        let n = b.start;
        for (const item of b.items) {
          const label = b.ordered ? `${n++}.` : "•";
          const ind = 18;
          const rtl = item.some((x) => x.runs && isRtl(x.runs));
          const lx = rtl ? x0 + width - ind + 4 : x0 + 2;
          need(BODY * LEAD);
          page.drawText(label, { x: rtl ? x0 + width - F.r.widthOfTextAtSize(label, BODY) : lx, y: y - BODY * 0.95, size: BODY, font: F.r });
          await blocks(item.map((x) => (x.type === "p" ? { ...x, tight: true } : x)), rtl ? x0 : x0 + ind, width - ind, range);
        }
        y -= 2;
      } else if (b.type === "table") await table(b.header, b.rows, x0, width);
      else if (b.type === "quote") {
        const top = y, startPage = page;
        await blocks(b.blocks, x0 + 14, width - 14, range);
        if (page === startPage) page.drawLine({ start: { x: x0 + 4, y: top - 2 }, end: { x: x0 + 4, y: y + 6 }, thickness: 2, color: rgb(0.8, 0.75, 0.75) });
      } else if (b.type === "code") {
        for (const ln of b.text.split("\n")) {
          const ws = await words([{ text: ln || " ", code: true }], BODY - 2);
          paragraph(ws, x0 + 10, width - 10, BODY - 2, { justify: false, lead: 1.25, after: 0 });
        }
        y -= 6;
      } else if (b.type === "hr") {
        need(12); page.drawLine({ start: { x: x0, y: y - 6 }, end: { x: x0 + width, y: y - 6 }, thickness: 0.5, color: rgb(0.7, 0.7, 0.7) }); y -= 14;
      } else if (b.type === "break") newPage();
    }
  }

  // ---- title and overview page
  const titleWs = await words([{ text: doc.title, b: true, color: ACCENT }], 24);
  y -= 30;
  paragraph(titleWs, M.left, W, 24, { rtl: isRtl([{ text: doc.title }]), justify: false, lead: 1.2, after: 18 });
  outline.push({ level: 1, title: doc.title, page, y: A4[1] - M.top });
  if (doc.overview) {
    const ar = doc.rtl;
    await heading(2, [{ text: ar ? "نظرة عامة" : "Overview" }]);
    const ov = doc.overview;
    const line = ar ? `${ov.rows.length} فصول، ${ov.total} صفحة من المادة العلمية في الكتاب.`
      : `${ov.rows.length} chapters, ${ov.total} pages of material in the book.`;
    paragraph(await words([{ text: line }], BODY), M.left, W, BODY, { rtl: ar });
    const head = (ar ? ["#", "الفصل", "صفحاته في الكتاب", "نسبته", "كلماته في الملخص"] : ["#", "Chapter", "Pages in book", "Share", "Words in summary"]).map((t) => [{ text: t, b: true }]);
    await table(head, ov.rows.map((r) => r.map((t) => [{ text: t }])), M.left, W);
    newPage();
  }

  // ---- the parts
  for (const part of doc.parts) {
    if (!part.clean) {
      await heading(2, [{ text: doc.rtl ? `[الجزء ${part.index} ناقص]` : `[Part ${part.index} missing]` }]);
      continue;
    }
    const { blocks: bl } = markdownBlocks(env.marked, part.clean);
    const lo = part.start + 1, hi = part.end + 1;
    // figures of this part that Gemini didn't mark go after the nearest earlier figure
    const own = doc.figures.filter((f) => f.page >= lo && f.page <= hi).map((f) => f.id);
    const marked = new Set();
    const tmpPlaced = [...report.placed];
    for (const b of bl) if (b.type === "fig") { const id = resolveMarker(b.raw, figMap, lo, hi, doc.edges, tmpPlaced); if (id) { marked.add(id); tmpPlaced.push(id); } }
    for (const fid of own) {
      if (marked.has(fid) || report.placed.includes(fid)) continue;
      const before = own.slice(0, own.indexOf(fid)).reverse().find((x) => marked.has(x));
      let at = -1;
      const fpage = figMap.get(fid).page;
      // the section the figure's page belongs to, if the summary has its heading
      const sec = (doc.toc || []).filter(([, , pg]) => pg + 1 <= fpage && pg + 1 >= lo).map(([, t]) => normTitle(t));
      for (let k = sec.length - 1; k >= 0 && at < 0; k--) {
        const h = bl.findIndex((b) => b.type === "h" && normTitle(b.runs.map((r) => r.text || "").join("")) === sec[k]);
        if (h >= 0) { at = h; while (at + 1 < bl.length && bl[at + 1].type === "p" && at === h) at++; }
      }
      const anchor = before ? bl.findIndex((b) => b.type === "fig" && resolveMarker(b.raw, figMap, lo, hi, doc.edges, []) === before) : -1;
      if (anchor > at) at = anchor;
      if (at < 0) { const h = bl.findIndex((b) => b.type === "h"); at = h >= 0 ? Math.min(bl.length - 1, h + 1) : 0; }
      bl.splice(at + 1, 0, { type: "fig", raw: fid, exact: true });
      marked.add(fid);
    }
    await blocks(bl, M.left, W, [lo, hi]);
  }

  // ---- page numbers
  pages.forEach((p, i) => {
    const s = String(i + 1);
    p.drawText(s, { x: A4[0] / 2 - F.r.widthOfTextAtSize(s, 9) / 2, y: 30, size: 9, font: F.r, color: rgb(0.45, 0.45, 0.45) });
  });

  // ---- bookmarks
  addOutline(pdf, PDFLib, outline.filter((o) => o.title));
  const bytes = await pdf.save();
  report.pages = pages.length;
  return { bytes, report };
}

function addOutline(pdf, PDFLib, items) {
  if (!items.length) return;
  const { PDFName, PDFHexString, PDFNumber, PDFNull } = PDFLib;
  const ctx = pdf.context;
  const rootRef = ctx.nextRef();
  const nodes = items.map((it) => ({ ...it, ref: ctx.nextRef(), kids: [] }));
  const root = { ref: rootRef, kids: [], level: 0 };
  const stack = [root];
  for (const n of nodes) {
    while (stack.length > 1 && stack[stack.length - 1].level >= n.level) stack.pop();
    n.parent = stack[stack.length - 1];
    n.parent.kids.push(n);
    stack.push(n);
  }
  const count = (n) => n.kids.reduce((s, k) => s + 1 + count(k), 0);
  for (const n of nodes) {
    const d = new Map();
    d.set(PDFName.of("Title"), PDFHexString.fromText(n.title.slice(0, 120)));
    d.set(PDFName.of("Parent"), n.parent.ref);
    const sib = n.parent.kids, i = sib.indexOf(n);
    if (i > 0) d.set(PDFName.of("Prev"), sib[i - 1].ref);
    if (i < sib.length - 1) d.set(PDFName.of("Next"), sib[i + 1].ref);
    if (n.kids.length) { d.set(PDFName.of("First"), n.kids[0].ref); d.set(PDFName.of("Last"), n.kids[n.kids.length - 1].ref); d.set(PDFName.of("Count"), PDFNumber.of(-count(n))); }
    d.set(PDFName.of("Dest"), ctx.obj([n.page.ref, PDFName.of("XYZ"), PDFNull, PDFNumber.of(Math.round(n.y + 20)), PDFNull]));
    ctx.assign(n.ref, ctx.obj(Object.fromEntries([...d].map(([k, v]) => [k.asString().slice(1), v]))));
  }
  ctx.assign(rootRef, ctx.obj({ Type: "Outlines", First: root.kids[0].ref, Last: root.kids[root.kids.length - 1].ref, Count: PDFNumber.of(count(root)) }));
  pdf.catalog.set(PDFName.of("Outlines"), rootRef);
  pdf.catalog.set(PDFName.of("PageMode"), PDFName.of("UseOutlines"));
}
