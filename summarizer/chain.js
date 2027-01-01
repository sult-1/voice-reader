// «سير الكتب»: one line per number, from the finder's list (its file in «تحت الشغل») and the
// factory's own books. It only shows; the round tick beside a number is his own («قريته») and changes only itself.
import * as ticks from "./ticks.js?v=20270101a";
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const STEPS = ["الملف", "التلخيص", "الصوت", "الدرايف"];

/** -> rows {n, t, at: 0..4 (steps finished), now: is a step under way, bad, why, group} */
export function rowsOf({ books, list, fin, left, now, err, linked, numOf, titleOf, suffix }) {
  const rows = new Map(), key = (n, stem) => (Number.isFinite(n) ? n : stem);
  for (const r of (list && list.rows) || []) rows.set(r.n, { n: r.n, t: r.t, at: r.st === "ready" ? 1 : 0, why: r.mine || r.st === "later" ? "" : r.why || "", bare: r.mine || r.st === "later", group: r.mine ? "own" : r.st === "later" ? "later" : r.st === "done" ? "done" : r.st === "ready" ? "wait" : r.next ? "next" : "need" });
  const put = (n, stem, m) => { const k = key(n, stem), old = rows.get(k) || {}; rows.set(k, { n: Number.isFinite(n) ? n : null, t: titleOf(stem), ...old, why: "", bare: false, ...m }); };
  const over = (stem) => {                       // the summary is made: where its two files are
    const names = [stem + suffix + ".pdf", stem + suffix + ".vrbook"].filter((x) => fin[x]), wait = names.filter((x) => left.has(x));
    if (!names.length) return { at: 4, group: "done" };                        // moved off this computer after it was finished
    if (!wait.length) return { at: 4, group: "done" };
    const mine = now && wait.includes(now.name), bad = err && wait.includes(err.name);
    return { at: 3, now: !!mine, bad: !!bad, group: "now", why: mine ? now.text : bad ? err.why : linked ? "ينتظر دوره في الرفع للدرايف" : "ينتظر وصلة الدرايف" };
  };
  const seen = new Set();
  for (const b of books) {
    seen.add(b.stem); const s = b.s, st = b.st || {}, text = (st.text || "") + (st.until ? new Date(st.until).toLocaleTimeString("ar", { hour: "numeric", minute: "2-digit" }) : "");
    if (!s) put(b.num, b.stem, { at: 1, group: "wait", why: b.num === Infinity ? "ما له رقم في أول اسمه، فيجي آخر واحد" : "" });
    else if (s.status === "failed") put(b.num, b.stem, { at: s.failedAt === "audio" ? 2 : 1, bad: true, group: "need", why: text });
    else if (s.status === "done") put(b.num, b.stem, over(b.stem));
    else if (s.status === "built") { const o = over(b.stem); put(b.num, b.stem, { at: 2, now: st.frac != null, group: "now", why: text, up: o.at === 4 }); }
    else put(b.num, b.stem, { at: 1, now: s.status !== "planned", group: s.status === "planned" ? "wait" : "now", why: text });
  }
  for (const name of Object.keys(fin)) { const stem = name.slice(0, name.lastIndexOf(suffix)); if (!seen.has(stem)) { seen.add(stem); put(numOf(stem), stem, over(stem)); } }
  return [...rows.values()].sort((a, b) => (a.n == null) - (b.n == null) || a.n - b.n);
}

function line(r) {
  const d = el("div", "crow"), s = el("div", "s");
  if (r.n != null) d.append(ticks.button(r.n, r.t)); d.append(el("div", "t", (r.n != null ? r.n + ". " : "") + r.t));
  if (!r.bare) STEPS.forEach((x, i) => s.append(el("span", i < r.at ? "y" : i === r.at ? (r.bad ? "x" : r.now ? "n" : "") : "", x + (i < r.at ? " ✓" : i === r.at && r.bad ? " !" : i === r.at && r.now ? " …" : ""))));
  if (!r.bare) d.append(s); if (r.why) d.append(el("div", "w " + (r.bad ? "bad" : "muted"), r.why));
  return d;
}
const GROUPS = [["now", "شغالة الحين", true], ["need", "تحتاج منك شي", false], ["wait", "ملفها جاهز وتنتظر دورها", true], ["next", "ينزل ملفها لحاله بالدور", false], ["done", "وصلت الدرايف", false], ["own", "خلصتها قبل المصنع", false], ["later", "مؤجلة", false]];
const PLACES = [["«الكتب»:", "الكتب الأصلية كاملة، ومنها ياخذ المصنع."], ["«الأجزاء»:", "الملخص وهو ينكتب جزء جزء، ومجلد لكل كتاب."], ["«الكتب النهائية»:", "الملخص PDF والصوت، وهي نفسها اللي تطلع في الدرايف."], ["«تحت الشغل»:", "كتاب ينتظر باقي فصوله، أو كتاب نزّلته أنت وتبيه يدخل. فاضي أغلب الوقت."]];
const openNow = {};
export function paintChain(box, data) {
  const rows = rowsOf(data), by = (g) => rows.filter((r) => r.group === g);
  const top = el("div", "", `${rows.length - by("own").length - by("later").length} كتاب: ${by("done").length} وصلت الدرايف، ${by("now").length} شغالة، ${by("wait").length} تنتظر دورها، ${by("next").length} ينزل ملفها لحاله، ${by("need").length} تحتاج منك شي.`);
  const out = [top, el("div", "ok", `✓ قريت ${rows.filter((r) => r.n != null && ticks.isRead(r.n, r.t)).length} من ${rows.length}. الدائرة الخضراء جنب الرقم لك أنت: اضغطها إذا خلصت قراءة الكتاب.`)];
  if (data.list && data.list.auto && !data.finder && by("next").length) { const p = el("div", "muted", "صفحة باحث الكتب مو مفتوحة، وهي اللي تنزّل ملفات الكتب الجاية. "), a = el("a", "", "افتحها"); a.href = "../finder/"; a.target = "_blank"; p.append(a); out.push(p); }
  for (const [g, title, open] of GROUPS) {
    const l = by(g); if (!l.length) continue;
    const d = el("details"); d.open = openNow[g] ?? open; d.append(el("summary", "", `${title} (${l.length})`), ...l.map(line)); d.ontoggle = () => { openNow[g] = d.open; }; out.push(d);
  }
  const m = el("details"); m.open = !!openNow.map; m.ontoggle = () => { openNow.map = m.open; };
  m.append(el("summary", "", "وين ملفاتي؟ كلها داخل «ملخص الكتب»"), ...PLACES.map(([k, t]) => { const d = el("div", "crow"); d.append(el("b", "", k), " " + t); return d; })); out.push(m);
  box.replaceChildren(...out);
}
