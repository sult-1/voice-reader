// 3.23 (his ask, Dec 29): quality before speed. Before a book's PDF is built, every part of its summary is
// compared by Gemini with that part's own pages, in a temporary chat of its own that did not write it; what
// is wrong is replaced in place and the part is looked at again. The same small question form mends an
// equation that won't draw. This file only words the questions and reads the answers.
export const ROUNDS = 4;              // looks at one part at most; past it the book stops and he is told
const body = (t) => String(t || "").replace(/\[\[\s*(?:END\s+)?PART\s+\d+\s*\|[^\]]*\]\]/gi, "").replace(/^```[a-z]*\s*$/gim, "").trim();
const askFor = (i, a, z, text) => { const x = { index: i, target: 0, pct: 0, pages: [a, z], chatParts: 1, fresh: text, message: text }; x.redo = `Your reply lacked its first or last line. Send it again whole: first line [[PART ${i} | PAGES ${a}-${z}]], last line [[END PART ${i} | CHECKED]].`; return x; };

/** One file for all parts of a run: each part's pages, and after its last page what goes with them. */
export function fileFor(stem, texts, parts) {
  const pages = new Map();
  for (const t of texts) for (const p of String(t).split(/(?==== PAGE \d+ ===)/)) { const m = /^=== PAGE (\d+) ===/.exec(p); if (m) pages.set(+m[1], p.trimEnd()); }
  const out = [];
  for (const x of parts) {
    const own = []; for (let p = x.start + 1; p <= x.end + 1; p++) if (pages.has(p)) own.push(p);
    own.forEach((p, i) => out.push(pages.get(p) + (i === own.length - 1 && x.add ? `\n\n${x.add}` : "") + "\n"));
  }
  return [{ name: `${stem} - 1.txt`, text: out.join("") }];
}
export const summaryBlock = (reply) => "##### SUMMARY #####\n" + body(reply);

// 3.29: something missing is asked for in the first look only. Later looks kept finding one more skipped detail each, which cost a look and no accuracy.
export function checkAsk(i, stem, a, z, looks = 0) {
  return askFor(i, a, z, [
    `The attached file holds pages ${a}-${z} of "${stem}" (each begins with === PAGE n ===) and, after the line ##### SUMMARY #####, a summary of those pages. The reader will study from the summary alone, so find every place where it is wrong.`,
    "Take it statement by statement and equation by equation, and compare each with its page: numbers, units, signs, indices, exponents, limits, conditions, definitions, names, cause and effect, steps of a derivation, claims the pages do not make. Work an equation or example out again yourself. The page text comes from a PDF, so its own equations can be garbled: call one wrong only when the science or the text around it shows that it is.",
    looks ? "This summary was corrected once already: report only statements and equations that are wrong. Something missing is not an error now." : "Also report a main result, definition or final formula that a reader of these pages can not do without and the summary lacks, three at most.",
    "Also an error: a remark about the PDF, its garbled text or a misprint of the book. NOW is then the sentence stated right, without the remark.",
    "Not errors: wording, synonyms, order, shortening, skipped detail, a misprint in the book that the summary states right, exercises, references, headings, [FIGURE n] lines.",
    "", `First line of your reply: [[PART ${i} | PAGES ${a}-${z}]]`,
    "Then for each error these four lines:",
    "ERROR page n",
    "WAS: the wrong words copied exactly from the summary, long enough to occur only once (for something missing: the sentence it belongs after)",
    "NOW: what takes their place, in the same language, equations in the same LaTeX (for something missing: that sentence, then the addition). It is read as the summary itself, so it says nothing about pages, the PDF or this check",
    "WHY: the reason, in one line",
    "If nothing is wrong, write only OK.",
    `Last line: [[END PART ${i} | CHECKED]]`].join("\n"));
}
// 3.30: a part whose looks never settle is written again whole by Gemini, once, with its pages and the open points.
export const bare = body;
export function settleAsk(i, stem, a, z, left) {
  const x = askFor(i, a, z, [
    `The attached file holds pages ${a}-${z} of "${stem}" (each begins with === PAGE n ===) and, after the line ##### SUMMARY #####, a summary of those pages. The reader will study from the summary alone. Several checks corrected it and still disagree.`,
    ...(left.length ? ["Open points of the last check:", ...left.slice(0, 12).map((t) => "- " + String(t).replace(/^صفحة/, "page").slice(0, 300)), "Decide each one from the pages and from the science itself."] : []),
    "Then go through the summary once more, statement by statement and equation by equation, and settle whatever is wrong: numbers, units, signs, indices, exponents, conditions, definitions, names, steps of a derivation. The page text comes from a PDF, so its own equations can be garbled: trust the science.",
    "Write the whole summary out again. What is right stays word for word, in the same order: every heading, sentence, equation with its LaTeX, table and [FIGURE n] line. Only what is wrong changes. Shorten nothing, add no remark about the pages, the PDF or this check, and put no backticks around sentences.",
    "", `First line of your reply: [[PART ${i} | PAGES ${a}-${z}]]`, "Then the summary.", `Last line: [[END PART ${i} | CHECKED]]`].join("\n"));
  x.redo = `Your reply was cut. Write the whole summary again, first line [[PART ${i} | PAGES ${a}-${z}]], last line [[END PART ${i} | CHECKED]].`; return x;
}
/** Null when `now` is still the same summary as `was`, with small changes only; else what is off, in plain words. */
export function sameSummary(was, now) {
  const a = body(was), b = body(now), bag = (t) => { const m = new Map(); for (const w of t.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []) m.set(w, (m.get(w) || 0) + 1); return m; };
  const n = (t, rx) => (t.match(rx) || []).length, A = bag(a), B = bag(b), size = (m) => [...m.values()].reduce((x, y) => x + y, 0);
  let both = 0; for (const [w, c] of A) both += Math.min(c, B.get(w) || 0);
  if (both < 0.85 * size(A) || size(B) > 1.25 * size(A)) return "لأنه غيّر أكثر من اللازم";
  if (n(a, /^#{1,4}\s/gm) !== n(b, /^#{1,4}\s/gm)) return "لأن عناوينه تغيّرت";
  if (n(b, /\[FIGURE/gi) < n(a, /\[FIGURE/gi)) return "لأن فيه صور طاحت";
  return odd(b) !== odd(a) ? "لأن فيه معادلة ناقصة" : null;
}
/** Remarks that don't belong in a summary he listens to: such a part is looked at once more. */
export const REMARK = /\bPDF\b|\bgarbled\b|\bmisprint|\btypo\b|\btypographic|\bmisnomer\b/i;
/** {ok, errors:[{p, was, now, why}]}; null when the answer is neither. */
export function readCheck(text) {
  const t = body(text), errors = [];
  for (const b of t.split(/^\s*[*#]*\s*ERROR\b/m).slice(1)) {
    const m = /^([^\n]*)\n\s*WAS:\s*([\s\S]*?)\n\s*NOW:\s*([\s\S]*?)\n\s*WHY:\s*([^\n]*)/.exec(b);
    if (m && m[2].trim()) errors.push({ p: +(/\d+/.exec(m[1]) || [0])[0], was: m[2].trim(), now: m[3].trim(), why: m[4].trim() });
  }
  if (errors.length) return { ok: false, errors };
  return /^\s*OK\b/im.test(t) ? { ok: true, errors } : null;
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Where `was` stands in the text: exactly, or with other spacing; null when it is not there or is there twice. */
function spot(text, was) {
  const forms = [was, was.replace(/^["“”'`]+|["“”'`]+$/g, "")];
  for (const w of forms) { if (!w) continue; const i = text.indexOf(w); if (i >= 0) return text.indexOf(w, i + 1) < 0 ? [i, i + w.length] : null; }
  const rx = new RegExp(esc(forms[1]).replace(/\s+/g, "\\s+"), "g"), all = forms[1].length > 11 ? [...text.matchAll(rx)] : [];
  return all.length === 1 ? [all[0].index, all[0].index + all[0][0].length] : null;
}
const odd = (s) => (s.replace(/\\\$/g, "").match(/\$/g) || []).length % 2;
/** Puts one correction in. Nothing is taken out without something in its place, and no equation is left half open. */
export function mend(text, e) {
  const at = spot(text, e.was);
  if (!at || !e.now || odd(e.now) !== odd(e.was) || e.now.length > e.was.length + 2500) return null;
  return text.slice(0, at[0]) + e.now + text.slice(at[1]);
}

export function mathAsk(i, stem, a, z, eqs, text = "") {
  // what stands just before a blank: often the table that the number belongs to (book 66), and then nothing is missing
  const before = (t) => { const at = text.search(new RegExp("(?:\\$\\$|\\\\\\[)\\s*" + esc(t.trim()))); return at > 0 ? body(text.slice(0, at)).slice(-700).trim() : ""; };
  return askFor(i, a, z, [
    `These equations of a summary of the attached pages of "${stem}" do not draw in MathJax 3:`,
    ...eqs.map((t, n) => { const no = blankEq(t); return no != null ? `EQ ${n + 1}: left blank in the summary, only its number (${no}) is there. Write what the pages number (${no}): an equation, or, when it is a small table or a list of values, a LaTeX array with its column heads in \\text{}. If what stands just before the blank already is what the pages number (${no}), or (${no}) is nowhere in the pages, write NONE.` + (before(t) ? ` Just before the blank the summary has:\n<<<\n${before(t)}\n>>>` : "") : `EQ ${n + 1}: ${t.replace(/\s+/g, " ").trim()}`; }),
    "Write each one again so that it is right by the pages and draws: plain LaTeX and amsmath only, no \\label, no \\ref, no own commands, braces closed, no $ signs around it.",
    `First line of your reply: [[PART ${i} | PAGES ${a}-${z}]]. Then one line for each, as EQ n: the LaTeX. Last line: [[END PART ${i} | CHECKED]]`].join("\n"));
}
export const readMath = (text) => { const out = {}; for (const m of body(text).matchAll(/^\s*EQ\s+(\d+)\s*:\s*(.+)$/gm)) out[+m[1]] = m[2].trim().replace(/^\$+|\$+$/g, "").trim(); return out; };
/** 3.35: the number of an equation that holds nothing but its number; null for any other. */
export const blankEq = (t) => { const m = /^(?:\s*\\tag\*?\{([^}]*)\}\s*)+$/.exec(t); return m ? m[1].trim() : null; };
const untag = (t) => t.replace(/\\tag\*?\{[^}]*\}/g, "").trim();
/** The same equation everywhere in the text. A blank one is filled in its own place; NONE takes it out. */
export function swapEq(text, was, now) {
  // 3.35 (book 66, Dec 30): an empty `was` fits between every two letters, so the answer went in thousands of times and the part was lost
  if (!was.trim()) return null;
  if (blankEq(was) != null) {
    const none = /^NONE\b/i.test(now), eq = untag(now);
    if (!none && !/[\p{L}\p{N}]/u.test(eq.replace(/\\text\{[^}]*\}/g, "").replace(/\\[a-z]+/gi, ""))) return null;
    let hit = 0; const put = (m, x) => (x.trim() !== was.trim() ? m : (hit++, none ? "" : `$$${eq} ${was.trim()}$$`));
    const out = text.replace(/\$\$([\s\S]+?)\$\$/g, put).replace(/\\\[([\s\S]+?)\\\]/g, put);
    return hit ? out : null;
  }
  now = untag(now); if (!now) return null;
  const rx = new RegExp(esc(was.trim()).replace(/\s+/g, "\\s+"), "g"); if (rx.test(text)) return text.replace(rx, () => now);
  // 3.35: a block whose lines carry numbers of their own reads without them in `was`
  const flat = (t) => untag(t).replace(/\s+/g, " "), w = flat(was); let hit = 0;
  const out = text.replace(/\$\$([\s\S]+?)\$\$/g, (m, x) => (flat(x) !== w ? m : (hit++, `$$${now} ${(x.match(/\\tag\*?\{[^}]*\}/g) || []).slice(0, 1).join("")}$$`)));
  return hit ? out : null;
}
/**
 * 3.48 (book 11, part 5): a reply can run on past its own pages into what the next part tells. The check then calls
 * every sentence of that end unsupported and has nothing to put in its place. When those sentences are the part's own
 * end, nearly all of it, the end goes; anything else stays for his eye. -> {text, n: how many of `errors` it settles} or null
 */
export function overrun(text, errors) {
  const own = errors.filter((e) => !e.now).map((e) => spot(text, e.was)).filter(Boolean).sort((a, b) => a[0] - b[0]); if (own.length < 3) return null;
  const m = /\[\[\s*END\s+PART\b[^\]]*\]\]\s*$/i.exec(text), end = m ? m.index : text.length, plain = (a, z) => text.slice(a, z).replace(/^#{1,4}\s.*$/gm, "").replace(/\s+/g, "").length;
  for (let i = 0; i <= own.length - 3; i++) {
    const from = own[i][0], hit = own.slice(i).reduce((n, [a, z]) => n + plain(a, z), 0), all = plain(from, end);
    if (hit < 0.85 * all || end - from > 0.4 * end) continue;
    let before = text.slice(0, from).trimEnd(); while (/(?:^|\n)#{1,4}\s[^\n]*$/.test(before)) before = before.replace(/(?:^|\n)#{1,4}\s[^\n]*$/, "").trimEnd(); if (/\[FIGURE/i.test(text.slice(before.length, end))) return null;
    return odd(before) !== odd(text) ? null : { text: before + "\n\n" + text.slice(end), n: own.length - i };
  }
  return null;
}
/** 3.35: null when a part is still whole after its corrections; else what broke. Then the part stays as it was, so a slip here never costs a part. */
export function broken(was, now, k) {
  const head = (t) => new RegExp(`\\[\\[\\s*PART\\s+${k}\\b[^\\]]*\\]\\]`, "i").test(t), tail = (t) => /\[\[\s*END\s+PART\b[^\]]*\]\]/i.test(t), len = (t) => body(t).length;
  if (head(was) && !head(now)) return "طاح سطر بدايته";
  if (tail(was) && !tail(now)) return "طاح سطر نهايته";
  if (len(now) < 0.8 * len(was)) return "قصر أكثر من اللازم";
  if ((now.match(/\[FIGURE/gi) || []).length < (was.match(/\[FIGURE/gi) || []).length) return "طاحت منه صورة";
  if (odd(now) !== odd(was)) return "انفتحت فيه معادلة وما تسكرت";
  return len(now) > 1.5 * len(was) + 4000 ? "طال أكثر من اللازم" : null;
}
