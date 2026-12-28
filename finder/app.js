// The finder's page. One run: free candidates from the open catalogues go to Gemini with his list
// and the rules; Gemini proposes; every proposal is checked (check.js) on its own page and PDF;
// a science that is still short goes back to Gemini with the reasons. Nothing is shown as sure
// unless the check passed.
const Q = new URL(import.meta.url).search;
const { SCIENCES, START_OFF } = await import("./sciences.js" + Q);
const C = await import("./check.js" + Q);
export const VERSION = "1.2", NEED_CORE = "1.0";
const $ = (id) => document.getElementById(id);
const KEY = "bf.v1";
const S = Object.assign({ list: "", doc: "", next: 0, sci: SCIENCES.map((s) => s.id).filter((x) => !START_OFF.includes(x)), per: 2, minYear: 2015, swaps: "", books: [], run: null }, JSON.parse(localStorage.getItem(KEY) || "{}"));
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* full */ } };
const vnum = (v) => String(v || 0).split(".").reduce((a, x, i) => a + +x * [1e6, 1e3, 1][i], 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIN_PAGES = 150, GOOD_YEAR = 2018, ROUNDS = 3, BATCH = 4;

// -------------------------------------------------------------- bridge --
let link = null, seq = 0; const wait = new Map();
let onNote = () => {};
addEventListener("message", (e) => {
  const d = e.data; if (e.origin !== location.origin || !d || typeof d !== "object") return;
  if (d.bf === "hello") { link = d.v; paintLink(); }
  if (d.bf === "res" || d.bf === "reply") { const f = wait.get(d.id); if (f) { wait.delete(d.id); f(d); } }
  if (d.bf === "note") onNote(d.text);
});
const post = (m) => new Promise((r) => { const id = Date.now().toString(36) + "-" + (++seq); wait.set(id, r); postMessage({ ...m, id }, location.origin); });
let slots = 6; const line = [];
async function limited(fn) { if (slots <= 0) await new Promise((r) => line.push(r)); slots--; try { return await fn(); } finally { slots++; const n = line.shift(); if (n) n(); } }
const get = (url, o) => limited(() => post({ bf: "get", url, ...o }));
const DIRECT = /^https:\/\/(api\.openalex\.org|openlibrary\.org|open\.umn\.edu|openstax\.org\/apps)\b/;
async function json(url) {
  try {
    if (DIRECT.test(url)) { const r = await fetch(url, { signal: AbortSignal.timeout(25000) }); return r.ok ? await r.json() : null; }
    const r = await get(url, { accept: "application/json" }); return r.status === 200 ? JSON.parse(C.decode(r.buf, r.headers)) : null;
  } catch (e) { return null; }
}
let pdfjs = null;
async function openPdf(url, r) {
  if (!pdfjs) { pdfjs = await import("./vendor/pdf.min.mjs"); pdfjs.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdf.worker.min.mjs", import.meta.url).href; }
  return C.pdfOpener(pdfjs, get)(url, r);
}

// ---------------------------------------------------------- candidates --
const CORE = /introduction|principles|fundamentals?|foundations?|theory|theoretical|methods|mathematic|lectures?|course|textbook|primer|analysis|modell?ing|dynamics|mechanics|physics|chemistry|biology|statistic|econom|engineering|comput|algorithm|learning|systems|geology|climate/i;
const SKIP = /proceedings|conference|congress|\breport\b|guidelines?|yearbook|statistics 20|global .* 20\d\d|workshop|selected papers|abstracts|festschrift/i;
async function candidates(s) {
  const out = [];
  const add = (t, a, y, p, u) => { if (t && !SKIP.test(t) && !C.onList({ t, a }, known()) && !out.some((x) => C.norm(x.t) === C.norm(t))) out.push({ t, a: a.slice(0, 3), y, p, u }); };
  const [oa, otl] = await Promise.all([
    s.oa && json(`https://api.openalex.org/works?filter=type:book,is_oa:true,language:en,from_publication_date:${Math.max(S.minYear, GOOD_YEAR)}-01-01,${s.oa}&sort=cited_by_count:desc&per-page=100&select=display_name,publication_year,open_access,best_oa_location,primary_location,authorships`),
    s.otl && json(`https://open.umn.edu/opentextbooks/textbooks.json?q=${encodeURIComponent(s.otl)}`),
  ]);
  for (const w of (oa && oa.results) || []) {
    const src = (w.primary_location || {}).source || {}, p = src.host_organization_name || src.display_name || "";
    if (/intech/i.test(p + src.display_name) || !["gold", "hybrid", "diamond"].includes(w.open_access.oa_status) || !w.authorships.length || w.authorships.length > 5 || !CORE.test(w.display_name)) continue;
    add(w.display_name, w.authorships.map((a) => a.author.display_name), w.publication_year, p, (w.best_oa_location || {}).landing_page_url);
    if (out.length >= 9) break;
  }
  for (const w of ((otl && otl.data) || []).filter((w) => (w.copyright_year || 0) >= S.minYear).slice(0, 6)) add(w.title, (w.contributors || []).map((c) => [c.first_name, c.last_name].filter(Boolean).join(" ")), w.copyright_year, ((w.publishers || [])[0] || {}).name, w.url);
  return out;
}

// -------------------------------------------------------------- gemini --
const titlesOf = (list) => {   // his list as short lines: only the lines that name a book in Latin letters
  const out = [];
  for (const l of String(list).split("\n")) { if (/^\s*(?:\*\*)?(?:الرابط|التوفر|الشرح|السنة|السعر|https?:)/.test(l)) continue; const m = l.match(/[A-Za-z][A-Za-z0-9'’:,.&+\- ]{5,}/g); if (m && (/\d/.test(l) || /\(/.test(l))) out.push(m.join(" | ").replace(/\s+/g, " ").slice(0, 110)); }
  return [...new Set(out)].slice(0, 220);
};
const known = () => S.list;
function prompt(group, cands, round) {
  const L = [];
  L.push("You are helping one reader extend a personal list of deep science books. Every book must be FREE and LEGAL: the author, a university or the publisher offers the COMPLETE book as one PDF file. Search the web to confirm each book and its address before you list it.");
  L.push("", "Rules:");
  L.push(`- Edition or last update in ${S.minYear} or later, ${GOOD_YEAR} or later preferred. Give the newest free edition and its true year.`);
  L.push("- University level or above; prefer advanced undergraduate and graduate textbooks or monographs with real mathematics, methods or evidence. No popular science, no school level, no thin introductions.");
  L.push("- Choose the core of the field first: a full course textbook a professor would assign, or a broad reference. Start from the well-known free textbooks that authors and universities put online themselves. Avoid narrow topics (one species, one drug, one instrument, one country) and edited collections of chapters.");
  L.push("- The complete book, at least 200 pages, in one PDF. Not a sample, a single chapter, slides, a journal issue, conference proceedings or an edited pile of unrelated papers.");
  L.push("- No psychology, self-help, philosophy or anything speculative or unproven.");
  L.push("- Never a pirated copy or a shop page. Good places: authors' own pages, university sites, Springer Open, Cambridge/MIT/Princeton open access, OAPEN/DOAB, LibreTexts, Open Book Publishers, arXiv books.");
  L.push("- Never a book on the reader's list below, in any edition.");
  L.push("- Fill every field with the full number of books asked. If you know the book is free but not the PDF's address, give its page in \"u\" and leave \"d\" empty; every book is checked afterwards.");
  L.push("", "Fields to fill:");
  for (const g of group) {
    L.push(`[${g.id}] ${g.en}. Give exactly ${Math.min(8, g.need * 2 + 2)} different books, the best and deepest first, on different topics${g.swap ? " if possible" : " within the field"}.`);
    const c = cands[g.id] || [];
    if (c.length) L.push("  Hints only, free books seen in open catalogues (most are too narrow; take one only if it meets every rule): " + c.map((x) => `"${x.t}" (${x.a.join(", ")}, ${x.y || "?"}${x.p ? ", " + x.p : ""})`).join("; "));
    if (g.fails && g.fails.length) L.push("  Already checked and rejected, do not repeat: " + g.fails.slice(-14).map((x) => `"${x.t}" (${x.why})`).join("; "));
    const have = S.books.filter((b) => b.s === g.id && b.state === "ok").map((b) => b.t); if (have.length) L.push("  Already accepted, do not repeat: " + have.join("; "));
  }
  L.push("", "Reader's list (do not repeat):", titlesOf(known()).join("\n"));
  L.push("", 'Reply with ONE code block and nothing else: one JSON object per line, no array, no comments. Keys: "s" field id from the brackets above; "t" exact title in English; "a" array of authors; "e" edition or version, "" if none; "y" year of that edition; "p" publisher or university; "u" the book\'s official page; "d" direct address of the complete PDF, "" if unknown; "lv" one of "grad","advanced","undergrad"; "ar" the title in Arabic; "x" what the book teaches and why it is worth reading, in 2 short simple Arabic sentences.');
  L.push("Do not write anything about copyright, licences, permissions or terms of use, not in the fields and not around the code block. The list is for one person's private study.");
  if (round > 1) L.push("The earlier proposals failed the check, so verify each address with a search this time.");
  return L.join("\n");
}
function parse(text, group) {
  const out = [], ids = group.map((g) => g.id);
  const take = (o) => { if (Array.isArray(o)) return o.forEach(take); if (!o || typeof o !== "object" || !o.t) return; const a = Array.isArray(o.a) ? o.a : String(o.a || "").split(/\s*(?:,|;| and )\s*/); const s = String(o.s || "").replace(/[[\]]/g, ""); out.push({ s: ids.includes(s) ? s : ids.length === 1 ? ids[0] : null, t: String(o.t).trim(), a: a.map(String).filter(Boolean), e: String(o.e || ""), gy: +o.y || null, p: String(o.p || ""), u: clean(o.u), d: clean(o.d), lv: String(o.lv || ""), ar: String(o.ar || ""), x: String(o.x || "") }); };
  const clean = (u) => { const m = /https?:\/\/[^\s)\]"'<>]+/.exec(String(u || "")); return m ? m[0] : ""; };
  try { take(JSON.parse(text)); } catch (e) {
    let depth = 0, from = -1, str = false, esc = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (str) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') str = false; continue; }
      if (c === '"' && depth) str = true; else if (c === "{") { if (!depth++) from = i; } else if (c === "}" && depth && !--depth) { try { take(JSON.parse(text.slice(from, i + 1))); } catch (x) { /* a broken line is dropped */ } }
    }
  }
  return out.filter((b) => b.s);
}

// ----------------------------------------------------------------- run --
let running = false, stopped = false;
const say = (t) => { $("status").textContent = t; };
const setBar = (x) => { $("bar").classList.toggle("hide", x == null); if (x != null) $("bar").firstElementChild.style.width = Math.round(x * 100) + "%"; };
async function askGemini(text) {
  for (let i = 0; i < 4 && !stopped; i++) {
    const r = await post({ bf: "ask", text });
    if (stopped) return null;
    if (r.text) return r.text;
    if (r.err === "limit") { const at = r.until || Date.now() + 1800e3; while (Date.now() < at && !stopped) { say("خلص حد Neon وHelium. أكمّل لحالي الساعة " + new Date(at).toLocaleTimeString("ar-SA-u-nu-latn", { hour: "numeric", minute: "2-digit" })); await sleep(5000); } i--; continue; }
    say("جيميناي: " + r.err + ". أعيد المحاولة"); await sleep(8000);
    if (i === 2) throw new Error(r.err);
  }
  return null;
}
const score = (b) => (b.f.year >= GOOD_YEAR ? 4 : 0) + ({ grad: 3, advanced: 2 }[b.lv] || 0) + (b.f.pages >= 250 ? 2 : 0) + Math.min(2, (b.f.how || []).length) + (b.f.unread ? -3 : 0) + Math.max(0, (b.f.year || 0) - 2020) * 0.2;
const pool = (id) => S.books.filter((b) => b.s === id && b.state === "ok" && !b.off).sort((a, b) => score(b) - score(a));
const enough = (g) => g.need - pool(g.id).length;
async function go() {
  const groups = SCIENCES.filter((s) => S.sci.includes(s.id)).map((s) => ({ ...s, need: S.per, fails: [] }));
  S.swaps.split("\n").map((x) => x.trim()).filter(Boolean).forEach((x) => groups.push({ id: "swap" + C.norm(x).replace(/ /g, "").slice(0, 24), ar: "بديل مجاني لـ " + x, en: `a free replacement for the paid book "${x}": same subject, same depth or deeper`, need: 1, swap: x, fails: [] }));
  if (!groups.length) return say("اختر علم واحد على الأقل.");
  running = true; stopped = false;
  S.books = [];   // a new run starts clean; what he copied is in his list text already
  S.run = { t: Date.now(), groups: groups.map((g) => ({ id: g.id, ar: g.ar, need: g.need })), asked: 0, proposed: 0 };
  save(); paint(); $("go").classList.add("hide"); $("stop").classList.remove("hide"); setBar(0.02);
  try {
    say("أجمع الكتب المفتوحة من الفهارس العلمية");
    const cands = {}; await Promise.all(groups.map(async (g) => { cands[g.id] = g.oa || g.otl ? await candidates(g) : []; }));
    const batches = []; for (let i = 0; i < groups.length; i += BATCH) batches.push(groups.slice(i, i + BATCH));
    let step = 0; const steps = batches.length * ROUNDS;
    for (const batch of batches) {
      for (let round = 1; round <= ROUNDS && !stopped; round++, step++) {
        const short = batch.filter((g) => enough(g) > 0); if (!short.length) { step += ROUNDS - round; break; }
        const names = short.map((g) => g.ar).join("، ");
        const tag = `المجموعة ${batches.indexOf(batch) + 1} من ${batches.length}`;
        onNote = (t) => { if (running) say(`${tag}: ${t} (${names})`); };
        say(`${tag}: أسأل جيميناي عن ${names}`);
        const text = await askGemini(prompt(short.map((g) => ({ ...g, need: enough(g) })), cands, round));
        onNote = () => {};
        if (!text) break;
        S.run.asked++;
        const list = parse(text, short).filter((b) => !S.books.some((x) => C.norm(C.mainTitle(x.t)) === C.norm(C.mainTitle(b.t))));
        S.run.proposed += list.length; let left = list.length;
        const doing = () => { say(`${tag}: أتأكد من ${left} كتاب، كل واحد في صفحته`); setBar((step + 1 - left / Math.max(1, list.length) * 0.8) / steps); };
        doing();
        const q = [...list];
        await Promise.all([0, 1, 2].map(async () => { while (q.length && !stopped) {
          const b = q.shift(); let r;
          try { r = await C.checkBook(b, { get, json, openPdf }, { minYear: S.minYear, minPages: MIN_PAGES, list: known() }); } catch (e) { r = { state: "maybe", why: "التأكد وقف: " + e.message, f: {} }; }
          Object.assign(b, r); S.books.push(b); const g = short.find((x) => x.id === b.s);
          if (r.state !== "ok") g.fails.push({ t: b.t, why: WHY(r) });
          left--; doing(); save(); paint();
        } }));
      }
      if (stopped) break;
    }
    const n = groups.reduce((a, g) => a + Math.min(g.need, pool(g.id).length), 0), want = groups.reduce((a, g) => a + g.need, 0);
    say(stopped ? "وقفت. اللي تأكدت منه تحت." : n >= want ? `خلصت: ${n} كتاب مجاني متأكد منها.` : `خلصت: لقيت ${n} من ${want}. الناقص ما لقيت له كتاب مجاني يجتاز التأكد.`);
  } catch (e) { say("وقف الشغل: " + e.message + ". اضغط «ابحث» مرة ثانية."); }
  running = false; postMessage({ bf: "stop" }, location.origin); setBar(null);
  S.run.end = Date.now(); save(); paint(); $("go").classList.remove("hide"); $("stop").classList.add("hide");
}
const WHY = (r) => { const w = r.why || ""; return /لستتك/.test(w) ? "already on the list" : /قديم/.test(w) ? "too old: " + w.replace(/\D/g, "") : /صفحة بس|عينة|ناقص/.test(w) ? "free file is not the complete book" : /ما فيها نسخة PDF/.test(w) ? "no free PDF on its page" : /ما انفتحت|شغال|ما يوصل|مو نفس/.test(w) ? "address wrong or does not open" : /متاجر/.test(w) ? "shop or unofficial address" : "could not be confirmed as a legal complete free PDF"; };

// --------------------------------------------------------------- paint --
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const LV = { grad: "دراسات عليا", advanced: "بكالوريوس متقدم", undergrad: "بكالوريوس" };
const chosen = () => { const out = []; if (!S.run) return out; for (const g of S.run.groups) out.push({ g, list: pool(g.id).slice(0, g.need), more: pool(g.id).slice(g.need) }); return out; };
const EDW = (b) => (b.e && !/^\d{4}$/.test(b.e) ? "، " + b.e : "");
function facts(b) { const f = b.f || {}; return [(b.a || []).slice(0, 4).join(", "), (f.year || b.gy || "") + (f.firstYear ? ` (أول طبعة ${f.firstYear})` : ""), b.p || (f.cat || {}).publisher, f.pages ? f.pages + " صفحة" : "", LV[b.lv]].filter(Boolean).join(" · "); }
function card(b, n) {
  const d = el("div", "book"), f = b.f || {};
  d.append(el("b", "", (n ? n + ". " : "") + (b.ar || "")), " ", el("span", "en", b.t + EDW(b)), el("div", "facts", facts(b)));
  if (b.x) d.append(el("div", "", b.x));
  if (b.state === "ok") d.append(el("div", "facts ok", f.unread ? (f.how || []).join("، ") + ". موقعه ما فتح ملفه للأداة، فافتحه أنت قبل تعتمده." : "تأكدت: فتحت الملف ولقيته كامل، " + (f.how || []).join("، ") + ". السنة " + (f.yearFrom || "")));
  else d.append(el("div", "facts " + (b.state === "no" ? "bad" : "warn"), b.why));
  const r = el("div", "row");
  const a = (u, t) => { if (!u || !/^https?:/.test(u)) return; const x = el("a", "", t); x.href = u; x.target = "_blank"; x.rel = "noopener noreferrer"; r.append(x); };
  a(f.page || (b.state === "maybe" ? b.u : ""), "صفحة الكتاب"); a(f.pdf, "ملف PDF");
  if (b.state === "ok") { const x = el("button", "", "ما أبيه"); x.onclick = () => { b.off = true; save(); paint(); }; r.append(x); }
  if (b.state === "maybe") { const x = el("button", "", "شفته وتمام، ضيفه"); x.onclick = () => { b.state = "ok"; b.f.how = ["أنت تأكدت منه"]; b.f.yearFrom = b.f.year ? b.f.yearFrom : "حسب جيميناي"; save(); paint(); }; r.append(x); }
  if (r.childNodes.length) d.append(r);
  return d;
}
function paint() {
  $("out").classList.toggle("hide", !S.run);
  if (!S.run) return;
  const ch = chosen(), box = $("books"); box.textContent = ""; let n = S.next || 1, total = 0;
  for (const { g, list, more } of ch) {
    if (!list.length && running) continue;
    box.append(el("h3", "", g.ar));
    for (const b of list) { box.append(card(b, n++)); total++; }
    if (!list.length) box.append(el("div", "muted", "ما لقيت له كتاب مجاني يجتاز التأكد."));
    if (more.length) { const x = el("details"); x.append(el("summary", "", `احتياط (${more.length})`)); more.forEach((b) => x.append(card(b))); box.append(x); }
  }
  const M = S.books.filter((b) => b.state === "maybe"), N = S.books.filter((b) => b.state === "no" || b.off);
  $("tally").textContent = `${total} في اللستة، من ${S.run.proposed} مقترح`;
  $("maybeN").textContent = `(${M.length})`; $("noN").textContent = `(${N.length})`;
  $("maybes").replaceChildren(...M.map((b) => card(b))); $("nos").replaceChildren(...N.map((b) => { const d = el("div", "facts"); d.style.marginTop = "6px"; d.append(el("span", "en", b.t), " — " + (b.off ? "شلته أنت" : b.why)); return d; }));
  $("maybeBox").classList.toggle("hide", !M.length); $("noBox").classList.toggle("hide", !N.length);
  $("copy").disabled = !total;
}
function paintLink() { $("linkPanel").classList.toggle("hide", !!link); $("allowPanel").classList.toggle("hide", !link || !!S.allowed); $("go").disabled = !link || !S.allowed || running; if (link && vnum(link) < vnum(NEED_CORE)) say("حدّث الصفحة عشان تجي نسخة الوصلة الجديدة."); }
function paintList() { const n = C.lastNumber(S.list); $("listInfo").textContent = S.list ? `(آخر رقم ${n})` : "(فاضية)"; }

// ---------------------------------------------------------------- copy --
const esc = (t) => String(t || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function build() {
  let n = S.next || 1, html = "", text = ""; const day = new Date().toLocaleDateString("ar-u-nu-latn-ca-gregory", { day: "numeric", month: "long", year: "numeric" }); const used = [];
  for (const { g, list } of chosen()) {
    if (!list.length) continue;
    html += `<h2 dir="rtl">${esc(g.ar)}</h2>`; text += `\n${g.ar}\n`;
    for (const b of list) {
      const f = b.f, rows = [["المؤلف", (b.a || []).join(", ")], ["السنة والناشر", [f.year || b.gy, b.p || (f.cat || {}).publisher, f.pages && f.pages + " صفحة"].filter(Boolean).join("، ")], ["الشرح", b.x], ["السعر", "مجاني"], ["التوفر ومكان الوجود", (f.unread ? `${(f.how || []).join("، ")}. ملفه ما انفتح للأداة (${day}).` : `الكتاب كامل ملف PDF مجاني. ${(f.how || []).join("، ")}. تأكدت منه الأداة في ${day}.`)]];
      const title = `${n}. ${b.ar ? b.ar + " " : ""}(${b.t}${EDW(b)})`;
      html += `<h3 dir="rtl">${esc(title)}</h3>` + rows.filter((r) => r[1]).map(([k, v]) => `<p dir="rtl"><b>${k}:</b> ${esc(v)}</p>`).join("");
      text += `\n${title}\n` + rows.filter((r) => r[1]).map(([k, v]) => `${k}: ${v}`).join("\n");
      for (const [k, u] of [["الرابط", f.page || f.pdf], ["ملف PDF", f.page && f.pdf]]) if (u) { html += `<p dir="rtl"><b>${k}:</b> <a href="${esc(u)}">${esc(u)}</a></p>`; text += `\n${k}: ${u}`; }
      text += "\n"; used.push({ b, n }); n++;
    }
  }
  return { html, text: text.trim() + "\n", used, next: n };
}
async function copy() {
  const o = build(); if (!o.used.length) return;
  try { await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([o.html], { type: "text/html" }), "text/plain": new Blob([o.text], { type: "text/plain" }) })]); }
  catch (e) { await navigator.clipboard.writeText(o.text); }
  const marker = "\n\n— من باحث الكتب —\n";
  const base = S.list.split(marker).filter((x) => x !== S.run.block).join(marker);
  S.run.block = o.text; S.list = base + marker + o.text; save();   // copying twice replaces the same block
  $("list").value = S.list; paintList();
  $("copied").textContent = `نسختها (${o.used.length}). الصقها في آخر المستند.`;
}

// ---------------------------------------------------------------- start --
$("ver").textContent = "نسخة " + VERSION;
for (const s of SCIENCES) { const b = el("button", "", s.ar); b.type = "button"; b.dataset.id = s.id; b.onclick = () => { S.sci = S.sci.includes(s.id) ? S.sci.filter((x) => x !== s.id) : [...S.sci, s.id]; save(); chips(); }; $("chips").append(b); }
const chips = () => { for (const b of $("chips").children) b.setAttribute("aria-pressed", String(S.sci.includes(b.dataset.id))); };
chips();
$("all").onclick = () => { S.sci = SCIENCES.map((s) => s.id); save(); chips(); };
$("none").onclick = () => { S.sci = []; save(); chips(); };
for (const [id, k] of [["per", "per"], ["minYear", "minYear"], ["next", "next"]]) { $(id).value = S[k] || ""; $(id).oninput = () => { S[k] = +$(id).value || S[k]; save(); if (k === "next") paint(); }; }
$("swaps").value = S.swaps; $("swaps").oninput = () => { S.swaps = $("swaps").value; save(); };
$("list").value = S.list; $("list").oninput = () => { S.list = $("list").value; S.next = C.lastNumber(S.list) + 1; $("next").value = S.next; save(); paintList(); paint(); };
if (!S.next) { S.next = C.lastNumber(S.list) + 1; $("next").value = S.next; }
paintList();
if (S.doc) { $("doc").href = S.doc; $("doc").classList.remove("hide"); }
$("go").onclick = () => { S.next = C.lastNumber(S.list) + 1; $("next").value = S.next; go(); };
$("stop").onclick = () => { stopped = true; for (const [, f] of wait) f({ status: 0, err: "stop" }); wait.clear(); say("أوقف"); };
$("copy").onclick = () => copy().catch((e) => { $("copied").textContent = "النسخ ما ضبط: " + e.message; });
// Tampermonkey asks once whether the helper may read any site. A small neutral page tells whether he allowed it.
// "Allow once" covers one request, so two sites must answer, and quickly.
async function probe() {
  const one = (u) => Promise.race([post({ bf: "get", url: u, timeout: 60000 }), sleep(12000).then(() => ({ status: 0 }))]);
  S.allowed = (await one("https://example.com/")).status === 200 && (await one("https://www.iana.org/")).status === 200; save(); paintLink(); return S.allowed;
}
$("allow").onclick = async () => { $("allow").disabled = true; $("allowSaid").textContent = "أجرب…"; const ok = await probe(); $("allow").disabled = false; $("allowSaid").textContent = ok ? "" : "للحين ما انفتح السماح. تأكد إن النجمة * انضافت وانحفظت، وحدّث الصفحة."; if (ok) say("تمام، كل شيء جاهز. اختر العلوم واضغط «ابحث»."); };
let sent = false;
$("install").onclick = () => { sent = true; open("finder.user.js", "_blank"); };
document.addEventListener("visibilitychange", () => { if (!document.hidden && sent && !link) location.reload(); });
addEventListener("beforeunload", (e) => { if (running) e.preventDefault(); });
if (S.run && !S.run.end) say("البحث وقف قبل يكمل. اللي تأكدت منه تحت.");
paint();
window.bfOK = true;
for (let i = 0; i < 12 && !link; i++) { postMessage({ bf: "ping" }, location.origin); await sleep(i < 4 ? 250 : 700); }
paintLink();
if (/[?&]test\b/.test(location.search)) window.__bf = { S, C, get, json, openPdf, candidates, prompt, parse, go, build, SCIENCES };
