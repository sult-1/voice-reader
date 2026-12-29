// Hands a finished file to Google Drive through Drive's own web page, in a background tab the
// installed helper (drive/drive.user.js) opens and closes. This side feeds the file in pieces and
// says what became of it. One file at a time; nothing is ever deleted or renamed over there.
import { setTimeout, clearTimeout, sleep } from "./timers.js?v=20261229i";

const PIECE = 3 * 1024 * 1024, SLOTS = 3;
let helper = null, beat = null, onHello = () => {}, onPeek = () => {};
const jobs = new Map();
addEventListener("message", (e) => {
  const d = e.data;
  if (e.origin !== location.origin || !d || typeof d !== "object" || !d.fd) return;
  if (d.fd === "hello") { const was = helper; helper = d.v; if (!was) onHello(d.v); }
  if (d.fd === "beat") beat = { ...d.v, at: Date.now() };
  if (d.fd === "peeked") onPeek(d.v);
  if (d.fd === "ack") { const [id, i] = String(d.v).split("|"), j = jobs.get(id); if (j) j.ack(+i); }
  if (d.fd === "st" && d.v) { const j = jobs.get(d.v.id); if (j) j.st(d.v); }
});
const post = (m, move) => postMessage(m, location.origin, move || []);
export const linked = () => helper;
export async function find(fn) { onHello = fn; for (let i = 0; i < 20 && !helper; i++) { post({ fd: "ping" }); await sleep(i < 6 ? 400 : 1500); } return helper; }
export const openTab = (what) => post({ fd: "tab", what });
const peek = () => new Promise((r) => { const t = setTimeout(() => r({}), 4000); onPeek = (v) => { clearTimeout(t); r(v || {}); }; post({ fd: "peek" }); });
let opened = false;
export function close() { if (opened) { opened = false; beat = null; post({ fd: "close" }); } }

export const WHY = {
  out: "حسابك في الدرايف ما هو مسجل دخول على كروم هنا. افتح الدرايف وسجّل دخولك، والباقي يرتفع لحاله",
  notab: "صفحة الدرايف ما فتحت. تأكد من النت ومن إن حسابك مسجل دخول في الدرايف",
  slow: "صفحة الدرايف طولت وما فتحت المجلد", wait: "صفحة الدرايف طولت وما فتحت المجلد", wrong: "الدرايف ما فتح مجلد الكتب النهائية",
  refused: "الدرايف ما استقبل الملف", broke: "الرفع انقطع في نصه", lost: "الرفع انقطع في نصه", closed: "تبويب الدرايف تسكر قبل يكمل الرفع", still: "الرفع وقف وما عاد يتحرك", stuck: "سؤال من الدرايف ما قدرت أسكره", feed: "الملف ما وصل كامل لصفحة الدرايف", size: "الملف ما وصل كامل لصفحة الدرايف",
};
const say = (w) => WHY[w] || w || "ما ارتفع";

/** One file. -> "done" | "have" (it was there already), or throws an Error with a plain reason. */
export async function send(folder, name, file, { replace = false, on = () => {} } = {}) {
  if (!helper) throw new Error("وصلة الدرايف مو مركبة");
  if (!opened || !beat || Date.now() - beat.at > 90000) {
    // the page may have been reloaded while its Drive tab was still sending: that one finishes, and what it sent isn't sent again
    let p = await peek(), waited = 0;
    while (p.beat && p.beat.busy && p.now - p.beat.t < 20000 && waited < 20 * 60) { on(`يكمل رفع بدأ قبل (${p.beat.busy})`); await sleep(3000); waited += 3; p = await peek(); }
    if (p.last && p.last.name === name && p.last.size === file.size && p.last.s === "done" && p.now - p.last.t < 30 * 60000 && !replace) return "done";
    if (p.beat && p.now - p.beat.t < 20000) { post({ fd: "close" }); await sleep(4000); }
    beat = null; opened = true; on("أفتح صفحة الدرايف"); post({ fd: "clean" }); post({ fd: "open", folder });
  }
  let first = Date.now(), sure = 0;
  while (!(beat && beat.s === "ready" && ++sure >= 3)) {      // ready three looks in a row: the page has settled
    await sleep(700); if (!beat || beat.s !== "ready") sure = 0;
    if (beat && beat.s === "out" && Date.now() - first > 40000) { close(); throw new Error(say("out")); }
    if (Date.now() - first > 120000) { const w = beat ? beat.s : "notab"; close(); throw new Error(say(w)); }
  }
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6), n = Math.max(1, Math.ceil(file.size / PIECE));
  let end, timer = null; const over = new Promise((r) => { end = r; });
  const alive = (ms, why) => { clearTimeout(timer); timer = setTimeout(() => end({ s: "err", why }), ms); };
  let next = 0, finished = false; const acked = new Set();
  const feed = async () => { if (finished || next >= n) return; const i = next++; const buf = await file.slice(i * PIECE, (i + 1) * PIECE).arrayBuffer(); post({ fd: "piece", id, i, buf }, [buf]); };
  jobs.set(id, {
    ack: (i) => { if (acked.has(i)) return; acked.add(i); alive(120000, "feed"); on(`أجهّزه للرفع: ${Math.round(100 * acked.size / n)}%`); feed(); },
    st: (m) => {
      if (m.s === "go") { alive(120000, "feed"); for (let k = 0; k < Math.min(SLOTS, n); k++) feed(); }
      else if (m.s === "up") { alive(6 * 60000, "still"); on(`يرتفع للدرايف: ${m.p}%`); }
      else end(m);
    },
  });
  alive(60000, "notab");
  const watch = async () => { while (!finished) { await sleep(5000); if (!finished && beat && Date.now() - beat.at > 75000) end({ s: "err", why: "closed" }); } }; watch();
  post({ fd: "job", id, name, size: file.size, replace, folder, n });
  const r = await over; finished = true; clearTimeout(timer); jobs.delete(id);
  if (r.s === "done" || r.s === "have") return r.s;
  close(); throw new Error(say(r.why));                       // a fresh tab next time
}
