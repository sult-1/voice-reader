// Drive delivery's helper. The small loader in Tampermonkey (drive.user.js) downloads this file on
// every page load and runs it, so a fix here reaches him by itself. It runs in two places:
//  - on the factory page: takes a finished file from the page in pieces, and opens the Drive tab,
//    Gemini or the book finder when the factory asks (those addresses only);
//  - in the one Drive tab the factory opened (sessionStorage fd_tab): puts the pieces together and
//    hands the file to Drive's own page, as if he had dropped it into the folder.
// It deletes nothing, reads no other file, and never runs in a Drive tab he opened himself.
var factoryDriveCore = function (GM) {
  "use strict";
  const V = "1.2", SLOTS = 3;
  const jget = (k) => { try { return JSON.parse(GM.get(k, "null")); } catch (e) { return null; } };
  const jset = (k, v) => GM.set(k, JSON.stringify(v));
  const HOME = location.hostname !== "drive.google.com";

  // ===================================================== the factory page ==
  // 1.2 (Dec 29): the helper can be installed twice, each copy with a store of its own, and then both sent
  // every file. On the factory page the first copy takes the page and the other stays out; in the Drive
  // tab only the copy that opened it works.
  if (HOME) {
    const mark = document.documentElement; if (mark.dataset.fdTaken) return; mark.dataset.fdTaken = V;
    const say = (m) => window.postMessage(m, location.origin);
    const OPEN = { gemini: "https://gemini.google.com/app", finder: "https://sult-1.github.io/voice-reader/finder/" };
    let tab = null;
    const wipe = () => { for (const k of GM.list()) if (/^c\d$|^(job|st|ack|beat|bye)$/.test(k)) GM.del(k); };
    window.addEventListener("message", (e) => {
      const d = e.data;
      if (e.origin !== location.origin || !d || typeof d !== "object" || !d.fd) return;
      if (d.fd === "ping") return say({ fd: "hello", v: V });
      if (d.fd === "peek") return say({ fd: "peeked", v: { now: Date.now(), beat: jget("beat"), last: jget("last") } });
      if (d.fd === "clean") return wipe();
      if (d.fd === "open" && /^[\w-]{10,80}$/.test(d.folder || "")) {
        GM.del("bye"); GM.del("beat"); GM.del("st"); GM.del("job");
        GM.set("want", Date.now());
        tab = GM.open("https://drive.google.com/drive/folders/" + d.folder + "?bookfactory=1#bookfactory", { active: false, insert: true, setParent: true });
        return;
      }
      if (d.fd === "tab" && OPEN[d.what]) return void GM.open(OPEN[d.what], { active: false, insert: true });
      if (d.fd === "job") { GM.del("ack"); GM.del("st"); GM.set("want", Date.now()); return jset("job", { id: d.id, name: d.name, size: d.size, replace: !!d.replace, folder: d.folder, n: d.n }); }
      if (d.fd === "piece") {
        const r = new FileReader();
        r.onload = () => GM.set("c" + (d.i % SLOTS), d.id + "|" + d.i + "|" + String(r.result).slice(String(r.result).indexOf(",") + 1));
        r.readAsDataURL(new Blob([d.buf]));
        return;
      }
      if (d.fd === "close") {
        GM.del("job"); GM.set("bye", Date.now());
        setTimeout(() => { try { if (tab && !tab.closed) tab.close(); } catch (x) { /* it closes itself */ } tab = null; wipe(); }, 2500);
      }
    });
    for (const k of ["st", "beat"]) GM.on(k, (n, o, v) => { if (v) say({ fd: k, v: JSON.parse(v) }); });
    GM.on("ack", (n, o, v) => { if (v) say({ fd: "ack", v }); });
    say({ fd: "hello", v: V });
    return;
  }

  // ======================================================= our Drive tab ==
  if (Date.now() - (+GM.get("want", 0) || 0) > 180000) return;   // another copy's tab
  const W = GM.W || window;
  const due = new Map(); let seq = 0, worker = null;
  // The tab sits in the background, where Chrome slows a page's timers and gives it no animation
  // frames: a worker keeps the time, a held lock keeps the tab from being frozen, and frames come from the worker.
  try {
    const w = new Worker(URL.createObjectURL(new Blob(["onmessage=function(e){var d=e.data;setTimeout(function(){postMessage(d[0])},d[1])}"], { type: "text/javascript" })));
    w.onmessage = (e) => { if (e.data === 0) { worker = w; return; } const f = due.get(e.data); if (f) f(); };
    w.onerror = () => { worker = null; }; w.postMessage([0, 0]);
  } catch (e) { worker = null; }
  const later = (fn, ms) => { const id = ++seq, run = () => { if (due.delete(id)) fn(); }; due.set(id, run); window.setTimeout(run, ms); if (worker) worker.postMessage([id, ms]); };
  const sleep = (ms) => new Promise((r) => later(r, ms));
  try { navigator.locks.request("bookfactory-drive-" + Math.random().toString(36).slice(2), () => new Promise(() => {})); } catch (e) { /* older Chrome */ }
  try {
    const raf = W.requestAnimationFrame.bind(W), caf = W.cancelAnimationFrame.bind(W), off = new Set(); let fid = 1e9;
    W.requestAnimationFrame = (cb) => { if (W.document.visibilityState === "visible") return raf(cb); const id = ++fid; later(() => { if (!off.delete(id)) cb(W.performance.now()); }, 16); return id; };
    W.cancelAnimationFrame = (id) => { if (id > 1e9) off.add(id); else caf(id); };
  } catch (e) { /* the page works when it is shown */ }

  const $$ = (s, r) => [...(r || document).querySelectorAll(s)];
  const shown = (e) => { const r = e.getBoundingClientRect(), c = getComputedStyle(e); return r.width > 0 && r.height > 0 && c.visibility !== "hidden" && c.display !== "none"; };
  const label = (b) => (b.getAttribute("aria-label") || b.getAttribute("data-tooltip") || b.innerText || "").trim();
  const signedIn = () => !!document.querySelector('a[href*="SignOutOptions"]');
  const table = () => $$('[role=main] [role=grid]').find(shown);
  const here = (id) => location.pathname.includes("/folders/" + id);
  const folder0 = (location.pathname.match(/\/folders\/([\w-]+)/) || [])[1] || "";
  const born = Date.now();
  let busy = false, cur = null;
  const state = () => (!here(folder0) ? "wrong" : table() ? (signedIn() ? "ready" : "out") : Date.now() - born > 30000 && document.readyState === "complete" ? (signedIn() ? "slow" : "out") : "wait");
  const beat = () => jset("beat", { t: Date.now(), s: state(), busy: busy && cur ? cur.name : "" });
  (async () => { for (;;) { beat(); await sleep(busy ? 5000 : 2000); if (!busy && +GM.get("bye", 0) > born) return GM.close(); if (!busy && Date.now() - lastJob > 10 * 60000) return GM.close(); } })();
  let lastJob = Date.now();

  /** The upload line Drive shows for a file, and what it says. */
  const lineOf = (name, old) => $$("[role=group][aria-label]").find((g) => { const t = g.getAttribute("aria-label") || "", i = t.indexOf(name), after = t.slice(i + name.length).trim(); return !old.has(g) && i >= 0 && (!after || after[0] === "," || after[0] === "،"); });   // "File upload: X", or with ", Version 2" after it
  /** Drive's question when the folder already has a file of that name: two round choices, then Cancel and Upload. */
  const question = () => $$("[role=dialog],[role=alertdialog]").find((d) => shown(d) && $$('input[type=radio],[role=radio]', d).length === 2);
  async function answer(q, replace) {
    const b = $$("button,[role=button]", q).filter(shown), no = b.find((x) => /^(cancel|إلغاء|الغاء)$/i.test(label(x))) || b[b.length - 2], yes = b.find((x) => /^(upload|تحميل|رفع)$/i.test(label(x))) || b[b.length - 1];
    if (replace) { const r = $$('input[type=radio],[role=radio]', q)[0]; r.click(); await sleep(300); yes.click(); } else no.click();
    for (let i = 0; i < 20 && question(); i++) await sleep(300);
    return !question();
  }
  function drop(file) {
    const t = table(), r = t.getBoundingClientRect(), x = r.left + r.width / 2, y = Math.max(r.top, 0) + Math.min(120, r.height / 2);
    let el = document.elementFromPoint(x, y); if (!el || !t.contains(el)) el = $$("tbody tr td", t)[0] || t;
    const D = W.DataTransfer || DataTransfer, E = W.DragEvent || DragEvent, dt = new D(); dt.items.add(file);
    return (async () => { for (const n of ["dragenter", "dragover", "dragover", "drop"]) { el.dispatchEvent(new E(n, { bubbles: true, cancelable: true, composed: true, dataTransfer: dt, clientX: x, clientY: y })); await sleep(150); } })();
  }
  const listed = (name) => $$("[role=main] [data-tooltip]").some((e) => { const t = e.getAttribute("data-tooltip") || ""; return t === name || t.startsWith(name + " "); });

  async function upload(job, file, tell) {
    const old = new Set($$("[role=group][aria-label]"));
    if (question()) await answer(question(), false);
    await drop(file);
    let seen = false, pct = -1, moved = Date.now(), done = 0;
    for (;;) {
      await sleep(500);
      const q = question();
      if (q) { const ok = await answer(q, job.replace); if (!ok) return { s: "err", why: "stuck" }; if (!job.replace) return { s: "have" }; moved = Date.now(); continue; }
      const g = lineOf(job.name, old);
      if (!g) { if (Date.now() - moved > (seen ? 60000 : 25000)) return { s: "err", why: seen ? "lost" : "refused" }; continue; }
      seen = true;
      const b = $$("button,[role=button],[aria-label]", g).filter(shown).map(label), p = $$("[role=progressbar]", g).map((x) => +(x.getAttribute("aria-valuenow") || 0)).reduce((a, x) => Math.max(a, x), 0);
      if (b.some((x) => /^(retry|إعادة المحاولة)/i.test(x))) return { s: "err", why: "broke", text: g.closest("[role=dialog]") ? g.closest("[role=dialog]").innerText.replace(/\s+/g, " ").slice(0, 160) : "" };
      const going = b.some((x) => /cancel|إلغاء|الغاء|%/i.test(x));
      if (p !== pct) { pct = p; moved = Date.now(); tell(p); }
      if (!going && (p >= 100 || b.some((x) => /file location|موقع الملف/i.test(x)))) { if (++done >= 3) return { s: "done", listed: listed(job.name) }; } else done = 0;
      if (Date.now() - moved > 5 * 60000) return { s: "err", why: "still" };
    }
  }

  const st = (m) => jset("st", Object.assign({ id: cur && cur.id, t: Date.now() }, m));
  async function take() {
    const j = jget("job"); if (!j || !j.id || (cur && cur.id === j.id) || busy) return;
    if (j.folder !== folder0) return;
    cur = j; busy = true; lastJob = Date.now(); const got = new Array(j.n); let left = j.n, bytes = 0, fresh = Date.now();
    try {
      if (state() !== "ready") return st({ s: "err", why: state() });
      if (!j.replace && listed(j.name)) return st({ s: "have" });
      const file = await new Promise((ok, no) => {
        const ids = []; const end = (f, v) => { ids.forEach((x) => GM.off(x)); over = true; f(v); }; let over = false;
        for (let k = 0; k < SLOTS; k++) ids.push(GM.on("c" + k, (n, o, v) => {
          if (!v || over) return; const a = v.indexOf("|"), b = v.indexOf("|", a + 1); if (v.slice(0, a) !== j.id) return;
          const i = +v.slice(a + 1, b); fresh = Date.now();
          if (!got[i]) { const s = atob(v.slice(b + 1)), u = new Uint8Array(s.length); for (let x = 0; x < s.length; x++) u[x] = s.charCodeAt(x); got[i] = new Blob([u]); bytes += u.length; left--; }
          GM.set("ack", j.id + "|" + i);
          if (!left) bytes === j.size ? end(ok, new (W.File || File)(got, j.name, { type: /\.pdf$/i.test(j.name) ? "application/pdf" : "application/octet-stream" })) : end(no, new Error("size"));
        }));
        (async () => { while (!over) { await sleep(3000); if (!over && Date.now() - fresh > 90000) end(no, new Error("feed")); } })();
        st({ s: "go" });
      });
      const r = await upload(j, file, (p) => st({ s: "up", p }));
      jset("last", { name: j.name, size: j.size, s: r.s, t: Date.now() });   // a factory page that was reloaded meanwhile asks for this
      st(r);
    } catch (e) { st({ s: "err", why: String((e && e.message) || e).slice(0, 100) }); } finally { busy = false; lastJob = Date.now(); beat(); }
  }
  GM.on("job", (n, o, v) => { if (v) take(); });
  if (W.__fdTest) W.__fdTest.state = state;
};
