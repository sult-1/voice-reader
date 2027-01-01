// bsum-core: the Gemini side of «مصنع الكتب». Loaded by gemini-auto.user.js
// (the small loader that stays in Tampermonkey); this file is the part that
// changes. It only defines bsumCore; the loader decides when to run it.
/*
 Two halves, one script:
 - On the factory page it only passes messages: the page hands it a job (the
   plan messages and the book's text files), and it hands back every reply,
   plus a heartbeat so the page knows a Gemini tab is open.
 - In Gemini one tab (the one the factory opened) does the work: for each
   book it opens a new chat, attaches the text files, sends message 1, waits
   for each reply, copies it with Gemini's own copy button (so equations stay
   LaTeX), checks it, asks for a redo if it is short or cut, and sends the
   next. If Gemini says the usage limit is reached it waits until the time
   Gemini gives (or an hour, then tries again) and carries on in the same
   chat. Errors are retried with growing pauses; a book that keeps failing is
   marked failed and the factory moves on.
 Nothing is downloaded and nothing leaves this browser except the chat itself.
*/
var bsumCore = function (GM_setValue, GM_getValue, GM_deleteValue, GM_listValues, GM_addValueChangeListener, unsafeWindow, BSUM_LOAD) {
  "use strict";
  const VERSION = "3.8.10";   // 3.7.10: keeps its last steps beside the progress; 3.7.9: a temporary chat that will not turn on opens the page again; 3.7.8: a failed upload says what the page looked like; 3.7.7: tries the temporary chat button again by itself; 3.7.6: works on in a tab nobody looks at; 3.7.5: never takes the book finder's own tab; 3.7.4: a book's own check can go before other work ("front")
  // Gemini keeps a hidden frame of its own site inside every tab ("/_/bscframe"), and
  // Tampermonkey runs the tool there too: that copy held a lane and made a real tab
  // look like a third one. The tool runs only in the tab itself.
  try { if (window.self !== window.top) return; } catch (e) { return; }
  const W = typeof unsafeWindow !== "undefined" ? unsafeWindow : window;
  const jget = (k, d) => { try { const v = JSON.parse(GM_getValue(k, "null")); return v == null ? d : v; } catch (e) { return d; } };
  const TERMINAL = ["done", "failed", "stopped", "collected"];
  const vnum = (v) => { const x = String(v || "0").split(".").map(Number); return (x[0] || 0) * 1e6 + (x[1] || 0) * 1e3 + (x[2] || 0); };
  const sendEvt = (name, detail) => document.dispatchEvent(new CustomEvent(name, { detail: typeof detail === "string" ? detail : JSON.stringify(detail) }));

  // ------------------------------------------------------ steady timers --
  // Chrome slows the timers of a tab that is hidden, minimized or covered by
  // another window (down to about once a minute). Timers in a worker are not
  // slowed, so when Chrome lets us start one, every wait here runs on it. A
  // plain timer still backs each wait, so nothing hangs if the worker can't run.
  const NATIVE_T = window.setTimeout.bind(window);
  let worker = null, seq = 0;
  const due = new Map();   // id -> { at, run }
  try {
    const code = "onmessage=function(e){var d=e.data;setTimeout(function(){postMessage(d[0])},d[1])}";
    let url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    try { if (window.trustedTypes && window.trustedTypes.createPolicy) url = window.trustedTypes.createPolicy("bsum-timer", { createScriptURL: (u) => u }).createScriptURL(url); } catch (e) { /* plain url */ }
    const w = new Worker(url);
    w.onmessage = (e) => { if (e.data === 0) { worker = w; return; } const f = due.get(e.data); if (f) f.run(); };
    w.onerror = () => { worker = null; };
    w.postMessage([0, 0]);   // the worker answers: from now on it keeps time
  } catch (e) { worker = null; }
  /** setTimeout that keeps time in a hidden tab. */
  function setTimeout(fn, ms) {
    let done = false;
    const run = () => { if (done) return; done = true; due.delete(id); fn(); };
    const id = ++seq;
    due.set(id, { at: Date.now() + (ms || 0), run });
    NATIVE_T(run, ms);
    if (worker) worker.postMessage([id, ms || 0]);
    return id;
  }
  const seenFrames = { own: 0, late: 0 };
  // what Chrome itself says, whatever the page is told below
  const hidGet = (Object.getOwnPropertyDescriptor(Document.prototype, "hidden") || {}).get;
  const isHidden = () => { try { return hidGet ? hidGet.call(document) : document.hidden; } catch (e) { return document.hidden; } };
  // 3.7.14 (Dec 29): in a tab nobody looks at, Chrome gives no animation frames and lets a chain of timers move one step
  // a minute. Gemini sends a message through a chain of about ten «setTimeout 0», so the press on Send led nowhere until
  // the tab was shown. In such a tab only, its short waits and frames go through page messages, which are not slowed.
  if (location.hostname === "gemini.google.com") try {
    const st0 = W.setTimeout.bind(W), ct0 = W.clearTimeout.bind(W), raf = W.requestAnimationFrame.bind(W), caf = W.cancelAnimationFrame.bind(W);
    const held = new Map(), frames = new Map(), line = [], ch = new MessageChannel();
    let hid = 1e9, asked = 0;
    // shown = Chrome says so and a frame asked for a second ago came (a tab can call itself visible and get none)
    const watched = () => { if (isHidden()) return false; const now = Date.now(); if (!asked) { asked = now; raf(() => { asked = 0; }); } return now - asked < 1000; };
    ch.port1.onmessage = () => { const f = line.shift(); if (f) f(); };
    const bucket = (max) => { let left = max, since = 0; return (fn) => { const now = Date.now(); if (now - since > 1000) { since = now; left = max; } if (left-- > 0) { line.push(fn); ch.port2.postMessage(0); } else setTimeout(fn, 50); }; };
    const soon = bucket(400), frameSoon = bucket(30);   // a loop on the page can't keep the processor busy
    W.setTimeout = (cb, ms, ...a) => {
      if (typeof cb !== "function" || watched()) return st0(cb, ms, ...a);
      const id = ++hid, go = () => { const n = held.get(id); if (n == null) return; held.delete(id); ct0(n); cb.apply(W, a); };
      held.set(id, st0(go, ms));
      if (!(ms > 20)) soon(go); else setTimeout(go, ms);
      return id;
    };
    W.clearTimeout = (id) => { const n = held.get(id); if (n != null) { held.delete(id); ct0(n); } else ct0(id); };
    W.requestAnimationFrame = (cb) => {
      const id = ++hid, go = () => { const o = frames.get(id); if (!o) return; frames.delete(id); caf(o.n); o.at + 100 < Date.now() ? seenFrames.late++ : seenFrames.own++; cb(W.performance.now()); };
      frames.set(id, { n: raf(go), at: Date.now(), go });
      if (!watched()) frameSoon(go);
      return id;
    };
    W.cancelAnimationFrame = (id) => { const o = frames.get(id); if (o) { caf(o.n); frames.delete(id); } else caf(id); };
    // 3.8.4 (Dec 30): the same for work the page keeps for an idle moment, which never comes in such a tab
    if (W.requestIdleCallback) {
      const ric = W.requestIdleCallback.bind(W), cic = W.cancelIdleCallback.bind(W), idles = new Map();
      W.requestIdleCallback = (cb, o) => { if (watched()) return ric(cb, o); const id = ++hid; idles.set(id, 1); setTimeout(() => { if (!idles.delete(id)) return; const t = performance.now(); cb({ didTimeout: false, timeRemaining: () => Math.max(0, 30 - (performance.now() - t)) }); }, 30); return id; };
      W.cancelIdleCallback = (id) => { if (!idles.delete(id)) cic(id); };
    }
    // 3.9 (Dec 31): what else Chrome only does together with a frame, measured in a tab nobody looks at: watchers of size and of what is in view
    // never call, and movements never end. A page that waits for one of them stands still. In such a tab they are answered from here.
    const seers = new Set(), rectOf = (e) => e.getBoundingClientRect(), RO = W.ResizeObserver, IO = W.IntersectionObserver;
    const box = (x, y, w, h) => new W.DOMRect(x, y, w, h), say = (o, l) => { try { o.cb.call(o.me, l, o.me); } catch (e) { NATIVE_T(() => { throw e; }, 0); } };
    if (RO) {
      W.ResizeObserver = class ResizeObserver extends RO {
        constructor(cb) { let o = null; super((l, me) => { if (o) for (const e of l) o.at.set(e.target, e.contentRect.width + "x" + e.contentRect.height); cb.call(me, l, me); }); o = this.__o = { me: this, cb, at: new Map(), els: new Set(), kind: "ro" }; }
        observe(el, opt) { super.observe(el, opt); this.__o.els.add(el); seers.add(this.__o); }
        unobserve(el) { super.unobserve(el); this.__o.els.delete(el); this.__o.at.delete(el); }
        disconnect() { super.disconnect(); this.__o.els.clear(); this.__o.at.clear(); seers.delete(this.__o); }
      };
    }
    if (IO) {
      W.IntersectionObserver = class IntersectionObserver extends IO {
        constructor(cb, opt) { let o = null; super((l, me) => { if (o) for (const e of l) o.at.set(e.target, stepOf(o, e.intersectionRatio, e.isIntersecting)); cb.call(me, l, me); }, opt); o = this.__o = { me: this, cb, at: new Map(), els: new Set(), kind: "io", th: [].concat((opt && opt.threshold) || 0), root: (opt && opt.root) || null, m: String((opt && opt.rootMargin) || "0px").trim().split(/\s+/) }; }
        observe(el) { super.observe(el); this.__o.els.add(el); seers.add(this.__o); }
        unobserve(el) { super.unobserve(el); this.__o.els.delete(el); this.__o.at.delete(el); }
        disconnect() { super.disconnect(); this.__o.els.clear(); this.__o.at.clear(); seers.delete(this.__o); }
      };
    }
    const stepOf = (o, ratio, on) => (on ? 1 + o.th.filter((t) => ratio >= t).length : 0);
    function lookRound() {
      for (const o of [...seers]) {
        const news = [];
        for (const el of [...o.els]) {
          if (!el.isConnected && !o.at.has(el)) continue;
          if (o.kind === "ro") {
            const c = W.getComputedStyle(el), n = (k) => parseFloat(c[k]) || 0, svg = !(el instanceof W.HTMLElement) && el.getBBox, bw = svg ? rectOf(el).width : el.offsetWidth, bh = svg ? rectOf(el).height : el.offsetHeight;
            const w = Math.max(0, bw - (svg ? 0 : n("paddingLeft") + n("paddingRight") + n("borderLeftWidth") + n("borderRightWidth"))), h = Math.max(0, bh - (svg ? 0 : n("paddingTop") + n("paddingBottom") + n("borderTopWidth") + n("borderBottomWidth"))), key = Math.round(w) + "x" + Math.round(h), was = o.at.get(el);
            if (was === key || was && was.split("x").map((x) => Math.round(+x)).join("x") === key || was == null && !w && !h) continue; o.at.set(el, key);
            news.push({ target: el, contentRect: box(n("paddingLeft"), n("paddingTop"), w, h), contentBoxSize: [{ inlineSize: w, blockSize: h }], borderBoxSize: [{ inlineSize: bw, blockSize: bh }], devicePixelContentBoxSize: [{ inlineSize: w, blockSize: h }] });
          } else {
            const r = rectOf(el), R = o.root && o.root.getBoundingClientRect ? rectOf(o.root) : { left: 0, top: 0, right: W.innerWidth, bottom: W.innerHeight }, m = [0, 1, 2, 3].map((i) => { const v = o.m[i] || o.m[i - 2] || o.m[0], x = parseFloat(v) || 0; return /%/.test(v) ? x / 100 * (i % 2 ? R.right - R.left : R.bottom - R.top) : x; });
            const x0 = Math.max(r.left, R.left - m[3]), x1 = Math.min(r.right, R.right + m[1]), y0 = Math.max(r.top, R.top - m[0]), y1 = Math.min(r.bottom, R.bottom + m[2]), on = el.isConnected && x1 >= x0 && y1 >= y0 && !!(r.width || r.height || el.getClientRects().length), a = r.width * r.height, ratio = on ? (a ? (x1 - x0) * (y1 - y0) / a : 1) : 0, st = stepOf(o, ratio, on);
            if (o.at.get(el) === st) continue; o.at.set(el, st);
            news.push({ target: el, time: W.performance.now(), isIntersecting: on, intersectionRatio: ratio, boundingClientRect: r, intersectionRect: on ? box(x0, y0, x1 - x0, y1 - y0) : box(0, 0, 0, 0), rootBounds: box(R.left - m[3], R.top - m[0], R.right - R.left + m[1] + m[3], R.bottom - R.top + m[0] + m[2]) });
          }
        }
        if (news.length) say(o, news);
      }
      // a movement whose time is over is ended, and those who wait for its end are told
      const D = W.document, t = Date.now(); if (!D.getAnimations) return;
      for (const a of D.getAnimations()) {
        const end = a.effect ? +a.effect.getComputedTiming().endTime : 0; if (!isFinite(end) || a.playState === "finished" || a.playState === "paused") continue;
        if (!moves.has(a)) { moves.set(a, t); if (end > 0) continue; }
        if (t - moves.get(a) < end) continue; moves.delete(a);
        const el = a.effect && a.effect.target, tr = a.transitionProperty, nm = a.animationName; try { a.finish(); } catch (e) { continue; }
        if (el && (tr || nm)) el.dispatchEvent(tr ? new W.TransitionEvent("transitionend", { bubbles: true, propertyName: tr, elapsedTime: end / 1000 }) : new W.AnimationEvent("animationend", { bubbles: true, animationName: nm, elapsedTime: end / 1000 }));
      }
    }
    const moves = new WeakMap(), round = () => { setTimeout(round, 120); if (!watched()) try { lookRound(); } catch (e) { console.error(e); } };
    NATIVE_T(round, 0);
    // asked for while the tab was shown, and then it was not
    const late = () => { const now = Date.now(); for (const o of [...frames.values()]) if (now - o.at > 120) try { o.go(); } catch (e) { console.error(e); } setTimeout(late, 60); };
    NATIVE_T(late, 0);
  } catch (e) { /* the tab works when it is shown */ }
  let toldShown = false;
  /** 3.8.4: Gemini puts off starting an upload in a tab nobody looks at. In a tab the factory works in, and only there, the page is told it is shown. */
  function tellShown() {
    if (toldShown || !isHidden()) return; toldShown = true;
    try {
      const D = W.document; Object.defineProperty(D, "hidden", { configurable: true, get: () => false }); Object.defineProperty(D, "visibilityState", { configurable: true, get: () => "visible" });
      D.dispatchEvent(new (W.Event || Event)("visibilitychange", { bubbles: true }));
    } catch (e) { /* as it was */ }
    awake();
  }
  // 3.8.5: after five minutes out of sight Chrome runs a page's own waits once a minute, also those Gemini took hold of before this tool
  // came in. A page with an open connection is spared (Chrome's own rule), so the tab keeps one to itself: nothing leaves the computer.
  let line2 = null;
  async function awake() {
    if (line2) return;
    try {
      const P = W.RTCPeerConnection || RTCPeerConnection, a = new P(), b = new P(), ch = a.createDataChannel("bsum"); line2 = { a, b, ch, open: 0 };
      a.onicecandidate = (e) => { if (e.candidate) b.addIceCandidate(e.candidate).catch(() => {}); }; b.onicecandidate = (e) => { if (e.candidate) a.addIceCandidate(e.candidate).catch(() => {}); };
      ch.onopen = () => { line2.open = 1; };
      await a.setLocalDescription(await a.createOffer()); await b.setRemoteDescription(a.localDescription);
      await b.setLocalDescription(await b.createAnswer()); await a.setRemoteDescription(b.localDescription);
    } catch (e) { line2 = { open: 0, err: String(e).slice(0, 60) }; }
  }
  /** Run every wait whose time has come (a pulse from the factory page calls this). */
  function fireDue() { const now = Date.now(); for (const f of [...due.values()]) if (f.at <= now) f.run(); }
  function setInterval(fn, ms) {
    const loop = () => { setTimeout(loop, ms); try { fn(); } catch (e) { console.error(e); } };
    setTimeout(loop, ms);
  }

  // ==================================================== the factory page ==
  if (location.hostname !== "gemini.google.com") {
    document.documentElement.dataset.bsumBridge = VERSION;
    const push = (id) => { const v = GM_getValue("prog_" + id, null); if (v) sendEvt("bsum:progress", v); };
    // 3.6.0: books waiting for Gemini are a list ("books"), each with its own files ("jobfiles_<id>"),
    // so a tab with nothing left in one book starts the next book at once. Only this page writes the list.
    const dropBook = (id) => {
      GM_setValue("books", JSON.stringify(jget("books", []).filter((x) => x.id !== id)));
      GM_deleteValue("jobfiles_" + id);
      for (const k of GM_listValues()) if (k.startsWith("arch_") && k.endsWith("_" + id)) GM_deleteValue(k);
    };
    const pruneBooks = () => { for (const b of jget("books", [])) { const pg = jget("prog_" + b.id, null); if (pg && TERMINAL.includes(pg.state)) dropBook(b.id); } };
    // a book handed over by a version before 3.6.0 ("book" or a waiting "job") joins the list
    const migrateBooks = () => {
      if (Array.isArray(jget("books", null))) return;
      const list = [], b = jget("book", null), j = jget("job", null);
      if (b && b.id && Array.isArray(b.parts)) {
        const pg = jget("prog_" + b.id, null), f = jget("jobfiles", null);
        if (!(pg && TERMINAL.includes(pg.state)) && f) { GM_setValue("jobfiles_" + b.id, JSON.stringify(f)); list.push({ id: b.id, stem: b.stem, parts: b.parts, created: b.created || Date.now() }); }
      }
      if (j && !j.claimed && j.id && Array.isArray(j.parts) && j.files && !list.some((x) => x.id === j.id)) { GM_setValue("jobfiles_" + j.id, JSON.stringify(j.files)); list.push({ id: j.id, stem: j.stem, parts: j.parts, created: j.created || Date.now() }); }
      GM_setValue("books", JSON.stringify(list));
      GM_deleteValue("book"); GM_deleteValue("job");
    };
    migrateBooks(); pruneBooks();
    for (const k of GM_listValues()) if (k.startsWith("prog_")) { const p = jget(k, null); if (!p || Date.now() - (p.t || 0) > 4 * 864e5 && !jget("books", []).some((x) => x.id === k.slice(5))) GM_deleteValue(k); }   // news of books finished days ago
    // 3.7.0: the factory page looks at the site every few minutes and says which version of this
    // tool is there; the Gemini tabs update themselves to it at a safe moment
    const sayVer = (v) => { if (/^\d+\.\d+(\.\d+)?$/.test(String(v)) && vnum(v) > vnum(GM_getValue("core_ver", "0"))) GM_setValue("core_ver", String(v)); };
    sayVer(VERSION);
    document.addEventListener("bsum:corever", (e) => sayVer(e.detail));
    document.addEventListener("bsum:send", (e) => {
      const job = JSON.parse(e.detail);
      migrateBooks();
      for (const x of jget("books", [])) if (x.id === job.id || x.stem === job.stem) dropBook(x.id);   // a book sent again replaces its older run
      GM_setValue("jobfiles_" + job.id, JSON.stringify(job.files));
      const me = { id: job.id, stem: job.stem, parts: job.parts, created: job.created || Date.now(), front: !!job.front, kind: job.kind || "" }, was = jget("books", []), at = job.front ? was.filter((x) => x.front).length : was.length;
      const l = [...was.slice(0, at), me, ...was.slice(at)];
      while (l.length > 12) dropBook(l.splice(l.findIndex((x) => x.id !== me.id), 1)[0].id);
      GM_setValue("books", JSON.stringify(l));
    });
    // new messages for a book already running (a new chat every few parts)
    document.addEventListener("bsum:parts", (e) => {
      GM_setValue("parts_upd", e.detail);
      try { const u = JSON.parse(e.detail), l = jget("books", []), b = l.find((x) => x.id === u.id); if (b && Array.isArray(u.parts) && u.parts.length === b.parts.length) { b.parts = u.parts; GM_setValue("books", JSON.stringify(l)); } } catch (err) { /* bad update */ }
    });
    document.addEventListener("bsum:pull", () => { for (const k of GM_listValues()) if (k.startsWith("prog_")) push(k.slice(5)); sendEvt("bsum:paused", +GM_getValue("gem_pause", 0) > 0 ? "1" : "0"); sendEvt("bsum:trail", GM_getValue("trail", "[]"));
      // 3.8.1: every job this side still knows, so the page can tell one that got lost and send it again
      sendEvt("bsum:known", [...jget("books", []).map((x) => x.id), ...GM_listValues().filter((k) => k.startsWith("prog_")).map((k) => k.slice(5))]); });
    document.addEventListener("bsum:forget", (e) => { GM_deleteValue("prog_" + e.detail); dropBook(e.detail); });
    GM_addValueChangeListener("last", (name, old, val) => { if (val) { push(String(val).split("|")[0]); pruneBooks(); } });
    // how many Gemini tabs work now (3.8.0: up to four, each in its own chats)
    const tabsNow = () => ["a", "b", "c", "d"].filter((x) => { try { const o = JSON.parse(GM_getValue("owner_" + x, "null")); return !!o && Date.now() - o.t < 75000; } catch (e) { return false; } }).length;
    // Gemini's freezes (3.5.0): how many and how long in the last hour and day, for the factory page
    const freezes = () => {
      let l = []; try { l = JSON.parse(GM_getValue("freezes", "[]")) || []; } catch (e) { l = []; }
      const sum = (from) => { const x = l.filter((f) => f.t > from); return { n: x.length, max: x.reduce((a, f) => Math.max(a, f.s), 0), total: Math.round(x.reduce((a, f) => a + f.s, 0)), worst: x.reduce((a, f) => (!a || f.s > a.s ? f : a), null) }; };
      return { hour: sum(Date.now() - 36e5), day: sum(Date.now() - 864e5) };
    };
    // Gemini tabs still on a version before 3.6.0 (they don't see the book list): the page asks him to refresh them
    const oldTabs = () => ["a", "b", "c", "d"].filter((x) => { const o = jget("owner_" + x, null); if (!o || Date.now() - o.t >= 75000) return false; const v = String(o.v || "0").split(".").map(Number); return (v[0] || 0) * 1e6 + (v[1] || 0) * 1e3 + (v[2] || 0) < 3006000; }).length;
    // 3.8.7: how Gemini is doing now, for the factory's own line: each window, its replies in the last hour and day, and the limit's end
    const nowState = () => {
      const t = Date.now(), h = jget("hold", null), win = [];
      for (const x of ["a", "b", "c", "d"]) { const o = jget("owner_" + x, null), l = jget("pace_" + x, []), on = !!o && t - o.t < 75000, hour = l.filter((r) => r[0] > t - 36e5); win.push({ n: win.length + 1, on, v: on ? o.v : "", hid: on && !!o.h, hour: hour.length, w: hour.filter((r) => r[1] === "w").length, day: l.filter((r) => r[0] > t - 864e5).length, last: l.length ? l[l.length - 1][0] : 0 }); }
      return { win, limit: h && h.until > t ? h.until : 0, rest: t - +GM_getValue("resting", 0) < 90000, jobs: jget("books", []).length };
    };
    const beat = () => { sendEvt("bsum:now", nowState()); const t = +GM_getValue("gem_beat", 0); sendEvt("bsum:beat", String(t ? Date.now() - t : 1e12)); sendEvt("bsum:lanes", String(tabsNow())); sendEvt("bsum:oldtabs", String(oldTabs())); sendEvt("bsum:resting", Date.now() - +GM_getValue("resting", 0) < 90000 ? "1" : "0"); sendEvt("bsum:freezes", freezes()); };
    GM_addValueChangeListener("gem_beat", beat);
    setInterval(beat, 5000);
    // The pulse: a Gemini tab in the background or behind other windows gets its
    // timers slowed by Chrome, but a stored value changing still reaches it at once.
    // This page keeps time in a worker and changes "pulse" every 2 seconds.
    setInterval(() => { const t = +GM_getValue("gem_beat", 0); if (t && Date.now() - t < 10 * 60000) GM_setValue("pulse", Date.now()); }, 2000);
    // «بداية نظيفة»: the page wipes its work folder and asks us to forget every run
    document.documentElement.dataset.bsumReset = "1";
    document.addEventListener("bsum:reset", () => {
      for (const k of GM_listValues()) if (["bsum_run_v2", "job", "jobfiles", "last", "book", "hold"].includes(k) || /^(prog_|jobfiles_|arch_|lane_)/.test(k)) GM_deleteValue(k);
      GM_setValue("books", "[]");
      GM_setValue("reset", Date.now());   // the Gemini tab cleans its input box and opens a new chat
    });
    // the Gemini panel's «بداية نظيفة» button asks the page to do it
    GM_addValueChangeListener("reset_req", (name, old, val) => { if (val) sendEvt("bsum:reset-req", String(val)); });
    // «وقّف جيميناي مؤقتاً» on the factory page: both Gemini tabs finish the reply they are
    // writing and send nothing more till he presses it again (he uses Gemini himself meanwhile)
    document.addEventListener("bsum:pause", (e) => { GM_setValue("gem_pause", e.detail === "1" ? Date.now() : 0); });
    const paused = () => sendEvt("bsum:paused", +GM_getValue("gem_pause", 0) > 0 ? "1" : "0");
    GM_addValueChangeListener("gem_pause", paused);
    sendEvt("bsum:ready", VERSION);
    paused();
    beat();
    return;
  }

  // ============================================================= gemini ==
  const TICK_MS = 10000;
  const MIN_SHARE = 0.7;           // a reply under 70% of its target gets a redo (Dec 19: 85% sent almost every part twice)
  const MAX_TRIES = 4;             // bad replies for one part before giving up on the book
  const MAX_ERRORS = 6;            // Gemini errors for one part before giving up on the book
  const BACKOFF = [2, 5, 15, 30, 60, 60];   // minutes between error retries
  const LIMIT_WAIT = 60;           // minutes to wait when Gemini gives no time
  const MODEL_WAIT = 20;           // minutes between looks for Neon or Helium
  const BUSY_MAX = 45;             // minutes one reply may take before it counts as stuck
  const SLOW_NOTE_MIN = 20;
  const KEY = "bsum_run_v2";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const realChat = (p) => /\/app\/[^/?#]+/.test(p || "");   // a chat with its own address ("/app/abc…")
  /** A wait of about `ms`: it ends when the naps add up to `ms` or the clock says
   *  `ms` passed (a slowed tab), after at least `least` looks. */
  function waiter(ms, least = 2) {
    const end = Date.now() + ms;
    let spent = 0, looks = 0;
    return {
      get over() { return spent >= ms || (Date.now() >= end && looks >= least); },
      async nap(x) { looks++; await sleep(x); spent += x; },
    };
  }

  // ------------------------------------------------- which tabs work --
  // Two Gemini tabs can work on one book at the same time, each in its own
  // chats: tab 1 holds lane "a", tab 2 lane "b". A tab keeps its lane while it
  // writes a heartbeat; a lane whose heartbeat is older than 3 minutes is free
  // for another tab. A third tab does nothing.
  // A closed tab frees its lane at once: it lets go when the page goes away,
  // and every working tab holds a lock ("bsum-gemini-<tab>") that Chrome drops
  // when the tab closes or dies, so a lane whose tab holds no lock is free.
  // 3.8.0 (his ask, Dec 30): four tabs, lanes a to d. Half of the working tabs write (summaries, and the
  // other jobs the factory hands over: missing parts, equations, a part to settle), half compare parts with
  // the book. A tab whose kind has nothing waiting takes the other kind.
  const LANES = ["a", "b", "c", "d"];
  const STALE = 3 * 60000;
  let TAB = sessionStorage.getItem("bsum_tab") || Math.random().toString(36).slice(2);
  sessionStorage.setItem("bsum_tab", TAB);
  const ownerOf = (x) => { try { return JSON.parse(GM_getValue("owner_" + x, "null")); } catch (e) { return null; } };
  let liveLocks = null, liveAt = 0, lockSince = 0;   // the locks held in Gemini tabs now (null = can't tell)
  async function lookLocks() {
    try {
      if (!navigator.locks || !navigator.locks.query) return;
      const t = Date.now(), q = await navigator.locks.query();
      liveLocks = new Set((q.held || []).map((l) => l.name)); liveAt = t;
    } catch (e) { liveLocks = null; }
  }
  /** The tab that holds this lane is gone (closed, crashed, or reloaded as another tab). */
  const goneTab = (o) => !!o && !!o.lk && o.tab !== TAB && !!liveLocks && o.since < liveAt && !liveLocks.has("bsum-gemini-" + o.tab);
  const staleOwner = (o) => !o || Date.now() - o.t > STALE || goneTab(o);
  const laneNo = (x) => Math.max(1, LANES.indexOf(x) + 1);
  const liveLanes = () => LANES.filter((x) => x === SLOT || !staleOwner(ownerOf(x)));
  /** "write" or "check": what this tab takes first. A tab alone finishes books first, so it checks. */
  function role() { const l = liveLanes(), i = l.indexOf(SLOT); return l.length > 1 && i < Math.ceil(l.length / 2) ? "write" : "check"; }
  const kindOf = (b) => (b.kind ? (b.kind === "check" ? "check" : "write") : /^run-/.test(String(b.id)) ? "check" : "write");
  let SLOT = null, slotAt = 0;
  const isOwner = () => !!SLOT && (ownerOf(SLOT) || {}).tab === TAB;
  function claim() { if (!SLOT) return; GM_setValue("owner_" + SLOT, JSON.stringify({ tab: TAB, t: Date.now(), lk: lockSince ? 1 : 0, since: lockSince, v: VERSION, h: isHidden() ? 1 : 0, st: st && active(st) ? st.state : "" })); GM_setValue("gem_beat", Date.now()); }
  // A check tab (sessionStorage bsum_debug=1) never takes a lane: it only lets the steps be tried by hand.
  const DEBUG = (() => { try { if (/bsum[-_]check/.test(location.href)) sessionStorage.setItem("bsum_debug", "1"); return sessionStorage.getItem("bsum_debug") === "1" || sessionStorage.getItem("bf_tab") === "1"; } catch (e) { return false; } })();
  const sick = () => +(sessionStorage.getItem("bsum_sick") || 0) > Date.now() && isHidden();
  function heartbeat() {
    if (DEBUG) return;
    if (sick()) { GM_setValue("resting", Date.now()); return; }
    if (sessionStorage.getItem("bsum_sick")) sessionStorage.removeItem("bsum_sick");
    if (SLOT) tellShown();
    if (SLOT) {
      const o = ownerOf(SLOT);
      if (!o || o.tab === TAB || staleOwner(o)) return claim();
      SLOT = null; st = null;   // another tab holds this lane now
    }
    const pref = sessionStorage.getItem("bsum_lane");
    for (const x of [pref, ...LANES]) {
      if (!LANES.includes(x)) continue;
      const o = ownerOf(x);
      if ((o && o.tab === TAB) || staleOwner(o)) {
        SLOT = x; slotAt = Date.now(); sessionStorage.setItem("bsum_lane", x);
        claim(); st = loadLane(x);
        return;
      }
    }
  }

  // ---------------------------------------------------------- clipboard --
  let captured = null;
  const clip = W.navigator && W.navigator.clipboard;
  if (clip && !clip.__bsum) {
    const origText = clip.writeText && clip.writeText.bind(clip);
    const origWrite = clip.write && clip.write.bind(clip);
    if (origText) clip.writeText = function (t) { captured = String(t); return origText(t).catch(() => {}); };
    if (origWrite) clip.write = async function (items) {
      try {
        for (const it of items) if (it.types && it.types.includes("text/plain")) captured = await (await it.getType("text/plain")).text();
      } catch (e) { /* keep going */ }
      return origWrite(items).catch(() => {});
    };
    clip.__bsum = true;
  }
  document.addEventListener("copy", (e) => {
    try { const t = e.clipboardData && e.clipboardData.getData("text/plain"); if (t) captured = t; } catch (err) { /* ignore */ }
  });

  // --------------------------------------------------------------- page --
  const $$ = (sel, root) => [...(root || document).querySelectorAll(sel)];
  const responses = () => $$("model-response");
  const iconOf = (b) => { const m = b.querySelector("mat-icon"); return m ? (m.getAttribute("fonticon") || m.textContent || "").trim() : ""; };
  const label = (b) => (b.getAttribute("aria-label") || "") + " " + (b.getAttribute("mattooltip") || "");
  const stopButton = () => $$("button").find((b) => /stop|إيقاف|ايقاف/i.test(label(b)) || iconOf(b) === "stop");
  const busy = () => !!stopButton();
  function copyButton(resp) {
    const bs = $$("button", resp);
    return bs.find((b) => /^(copy|نسخ)$/i.test((b.getAttribute("aria-label") || "").trim())) || bs.find((b) => iconOf(b) === "copy");
  }
  const editor = () => document.querySelector("rich-textarea .ql-editor, rich-textarea [contenteditable='true'], [contenteditable='true'][role='textbox']");
  const isSend = (b) => ((/send|إرسال|ارسال/i.test(label(b)) && !/feedback|ملاحظات|share|مشاركة/i.test(label(b))) || iconOf(b) === "send" || /\bsend-button\b/.test(b.className || ""));
  const sendButton = () => { const box = composer(); return (box && $$("button", box).find(isSend)) || $$("button").find((b) => isSend(b) && !b.closest("user-query, model-response, #bsum-panel")); };
  const LOAD = Math.random().toString(36).slice(2);   // this page load: attachments don't survive a reload
  // The script never reloads Gemini: a fresh start is Gemini's own "New chat" button.
  const NEWCHAT = /new chat|محادثة جديدة|دردشة جديدة/i;
  function newChatButton() {
    const all = $$("[data-test-id], button, a, [role=button]").filter((b) => !b.closest("#bsum-panel, user-query, model-response"));
    const txt = (b) => { const t = (b.innerText || "").trim(); return t.length < 40 ? t : ""; };
    // Gemini's "New chat" in the side list (href /app). The Gemini logo ("Gemini – new chat")
    // does nothing inside a temporary chat, so it comes last.
    const plain = (b) => /^(new chat|محادثة جديدة|دردشة جديدة)$/i.test((b.getAttribute("aria-label") || "").trim()) || /^(new chat|محادثة جديدة|دردشة جديدة)$/i.test(txt(b));
    // 3.7.2 (Dec 29): in a narrow window Gemini marks the box around the button too, and a click on the box does
    // nothing, so every chat after the first waited for him: the button inside is pressed, one that shows first.
    const ids = all.filter((b) => /new[-_]?chat/i.test(b.getAttribute("data-test-id") || "")).map(pressable);
    return ids.find(shown) || all.find((b) => plain(b) && shown(b)) || ids[0] ||
      all.find((b) => plain(b) && shown(b)) || all.find(plain) ||
      all.find((b) => NEWCHAT.test(label(b) + " " + txt(b)) && !/^gemini\b/i.test(label(b).trim())) ||
      all.find((b) => NEWCHAT.test(label(b) + " " + txt(b))) ||
      all.find((b) => b.tagName === "A" && /^(https:\/\/gemini\.google\.com)?\/app\/?$/.test(b.getAttribute("href") || ""));
  }
  const freshChat = () => !realChat(location.pathname) && !$$("user-query").length && !responses().length;
  /** Open a new, empty chat with Gemini's button. `force` clicks even on an empty chat (to clear the input box). */
  async function newChat(force) {
    if (!force && freshChat() && editor() && (!wantTemp() || tempState())) return true;
    // 3.7.3 (Dec 29): in a narrow window an empty chat has no «New chat» button at all. An empty chat is
    // already new: it only needs temporary mode on. With no button in a used chat, the side menu holds one.
    const empty = () => freshChat() && editor() && !(editor().innerText || "").trim();
    if (!force && empty() && (!wantTemp() || await tempOn())) return true;
    let b = newChatButton();
    if (!b && empty()) return !wantTemp() || await tempOn();
    if (!b) {
      const menu = $$("button").find((x) => shown(x) && outsideChat(x) && (/main menu|expand menu|القائمة الرئيسية|توسيع القائمة/i.test(label(x)) || iconOf(x) === "menu"));
      if (menu) { menu.click(); await sleep(1200); b = newChatButton(); }
    }
    // 3.7.6: nothing was sent here yet and there is no button (a narrow window): Gemini's own page opened again is a new
    // chat. Before, a message left in the box after a failed upload kept the tab waiting for him.
    if (!b && freshChat() && st && !st.started && Date.now() - (+sessionStorage.getItem("bsum_rl") || 0) > 90000) { sessionStorage.setItem("bsum_rl", String(Date.now())); save(st); location.reload(); await sleep(60000); }
    if (!b) return false;
    b.click();
    for (const w = waiter(15000); !w.over;) {
      await w.nap(500);
      if (freshChat() && editor()) { await sleep(1500); if (wantTemp()) await tempOn(); return true; }
    }
    return false;
  }

  // ------------------------------------------------- temporary chat --
  // Each chat of a book is a Gemini "Temporary chat" (the dotted circle with a
  // pencil, top right): it uses far less of the credit and doesn't pile up in
  // his chat list. A chat writes 3 parts only, so nothing is lost by not keeping
  // it. The first message of a chat goes only once temporary mode is seen on;
  // if the button can't be found he presses it once and the tool learns it.
  const wantTemp = () => GM_getValue("temp_chat", "1") !== "0";
  const TEMP = /temporary|temp[-_ ]?chat|incognito|ghost|dashed|dotted|مؤقت|عابر|مخفي|خفي|سري/i;
  const TEMP_NOTE = /just stopping by|stopping by|just stepping by|stepping by|temporary chat|temp chat|محادثة مؤقتة|محادثات مؤقتة|المحادثة المؤقتة|المحادثات المؤقتة|محادثة عابرة|المحادثة العابرة|دردشة مؤقتة/i;
  const sigOf = (b) => ({ aria: b.getAttribute("aria-label") || "", tip: b.getAttribute("mattooltip") || b.getAttribute("data-tooltip") || "", tid: b.getAttribute("data-test-id") || "", icon: iconOf(b) });
  const learned = () => { try { return JSON.parse(GM_getValue("temp_sig", "null")); } catch (e) { return null; } };
  const EXIT = /exit|close|leave|\bend\b|turn off|إنهاء|انهاء|إغلاق|اغلاق|خروج|أغلق|اقفل|سكّر|سكر/i;
  /** A match that is a wrapper (not the button itself) stands for the button inside or around it. */
  const pressable = (b) => (b.matches("button, [role=button], a") ? b : b.querySelector("button, [role=button]") || b.closest("button, [role=button]") || b);
  function tempButton() {
    const seen = new Set();
    const all = $$("button, [role=button], a, [data-test-id]").map(pressable).filter((b) => {
      if (seen.has(b)) return false; seen.add(b);
      return outsideChat(b) && shown(b) && !NOT_PICKER.test(label(b)) && !EXIT.test(label(b) + " " + (b.getAttribute("data-test-id") || ""))
        && !NEWCHAT.test(label(b)) && !b.closest("conversations-list, [data-test-id*='conversation' i], [class*='conversation-item' i]") && !realChat((b.getAttribute("href") || "").split(/[?#]/)[0]);
    });
    // Gemini's own: <temp-chat-button><button aria-label="Turn on temporary chat"> (icon gemini_chat_temp)
    const own = all.find((b) => b.closest("temp-chat-button") || /gemini_chat_temp/.test(iconOf(b)) || /turn on temporary chat/i.test(label(b)));
    if (own) return own;
    const L = learned();
    if (L) {
      const hit = all.find((b) => { const g = sigOf(b); return (L.tid && g.tid === L.tid) || (L.aria && g.aria === L.aria) || (L.tip && g.tip === L.tip) || (L.icon && g.icon === L.icon && !g.aria === !L.aria); });
      if (hit) return hit;
    }
    const txt = (b) => { const t = (b.innerText || "").trim(); return t.length < 40 ? t : ""; };
    return all.find((b) => /temp(?:orary)?[-_]?chat|incognito/i.test((b.getAttribute("data-test-id") || "") + " " + (b.getAttribute("class") || ""))) ||
      all.find((b) => TEMP.test(label(b) + " " + txt(b) + " " + iconOf(b) + " " + (b.getAttribute("data-test-id") || "")));
  }
  /** Gemini says on the page (not on a button or in a menu) that this is a temporary chat. */
  function tempNotice() {
    const w = document.createTreeWalker(document.body, 4 /* text */);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (!TEMP_NOTE.test(n.data) || /\bturn (?:on|off)\b|تشغيل|إيقاف|ايقاف/i.test(n.data)) continue;   // a tooltip of the button isn't the notice
      const e = n.parentElement;
      if (!e || e.closest("#bsum-panel, button, [role=button], a, nav, side-navigation, bard-sidenav, conversations-list, [role=navigation], [role=tooltip], mat-tooltip-component, .mat-mdc-tooltip, .cdk-overlay-container, user-query, model-response, rich-textarea")) continue;
      if (shown(e)) return true;
    }
    return false;
  }
  /** true = on, false = off. */
  function tempState() {
    // 3.8.8 (Dec 31): in a minimized window Gemini turns it on but never draws its notice; the button that turns it off says so
    if ($$("button, [role=button]").some((b) => /^\s*(?:turn off|إيقاف|ايقاف|إطفاء) (?:temporary chat|المحادثة (?:المؤقتة|العابرة))/i.test(label(b)) && outsideChat(b) && shown(b))) return true;
    const b = tempButton();
    if (b) {
      const v = b.getAttribute("aria-pressed") || b.getAttribute("aria-checked") || b.getAttribute("aria-selected");
      if (v === "true" || /\b(?:active|selected|checked|pressed|is-on|enabled)\b/i.test(b.getAttribute("class") || "")) return true;
    }
    return tempNotice();
  }
  let tempSaid = "";
  /** Turn on Gemini's temporary chat in the empty chat just opened. true only when it is seen on. */
  async function tempOn() {
    if (tempState()) { tempSaid = "محادثة عابرة ✓"; return true; }
    const b = tempButton();
    if (b) {
      b.click();
      for (const w = waiter(8000); !w.over;) { await w.nap(500); if (tempState() && editor()) break; }
      await sleep(1200);
      if (tempState()) { tempSaid = "محادثة عابرة ✓"; return true; }
    }
    // no named button (or it didn't turn on): the icon button at the top right of the empty chat, where he showed it
    for (const c of cornerButtons()) {
      if (c === b) continue;
      const sig = sigOf(c);
      c.click();
      let on = false;
      for (const w = waiter(5000); !w.over && !on;) { await w.nap(500); on = tempState(); }
      if (on) { await sleep(1200); GM_setValue("temp_sig", JSON.stringify(sig)); tempSaid = "محادثة عابرة ✓ (لقيت الزر وحفظته)"; return true; }
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));   // it opened something else: close it
      await sleep(500);
      if (!freshChat()) break;
    }
    tempSaid = b ? "ضغطت زر المحادثة العابرة بس ما بيّن إنها اشتغلت" : "ما لقيت زر المحادثة العابرة";
    return false;
  }
  const tempLook = () => {
    const b = tempButton(), g = sigOf(b || document.body);
    return [tempSaid.slice(0, 40), b ? `${b.tagName} ${g.aria}|${g.icon}|${b.getAttribute("aria-pressed")}|${b.disabled ? "off" : "on"}` : "no", document.visibilityState[0] + (document.hasFocus() ? "f" : ""), `fr${seenFrames.own}/${seenFrames.late}`, (W.innerWidth || 0) + "w", document.readyState[0], editor() ? "ed" : "noed", $$("[role=dialog], .cdk-overlay-container > *").length + "ov"].join("; ");
  };
  const NOT_TEMP = /get app|download|install|account|profile|sign|share|menu|settings|upgrade|more|search|help|gemini|تطبيق|تنزيل|حساب|مشاركة|قائمة|إعدادات|اعدادات|ترقية|المزيد|بحث|مساعدة/i;
  /** Small icon buttons in the top right of the empty chat, the far right first (at most 2). */
  function cornerButtons() {
    if (!freshChat()) return [];
    const ed = editor(), er = ed && ed.getBoundingClientRect ? ed.getBoundingClientRect() : null;
    const mid = er && er.width ? er.left + er.width / 2 : (W.innerWidth || 1000) / 2;
    return $$("button, [role=button]").filter((b) => {
      if (!outsideChat(b) || !shown(b) || b.closest("nav, side-navigation, bard-sidenav, conversations-list, [role=navigation], rich-textarea") || (ed && b.contains(ed))) return false;
      const t = (b.innerText || "").trim();
      if (t.length > 2 || b.querySelector("img")) return false;   // an icon, not "Get app" or the account picture
      const all = label(b) + " " + iconOf(b) + " " + (b.getAttribute("data-test-id") || "");
      if (EXIT.test(all) || NEWCHAT.test(all) || NOT_TEMP.test(all) || NOT_PICKER.test(all)) return false;
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.top < 160 && r.left > mid;
    }).sort((x, y) => y.getBoundingClientRect().right - x.getBoundingClientRect().right).slice(0, 2);
  }
  // When he presses the button himself, the tool remembers which one it is.
  document.addEventListener("click", (e) => {
    const b = e.target && e.target.closest && e.target.closest("button, [role=button], a");
    if (!b || b.closest("#bsum-panel")) return;
    if (!st || !active(st) || tempState() || !freshChat()) return;   // learn only the button that turns it on, in an empty chat
    const sig = sigOf(b);
    (async () => { for (let i = 0; i < 20; i++) { await sleep(300); if (tempState()) { GM_setValue("temp_sig", JSON.stringify(sig)); tempSaid = "محادثة عابرة ✓ (حفظت الزر)"; return; } } })();
  }, true);
  /** Go back to a chat by its link in Gemini's list (no reload). */
  async function goChat(path) {
    if (location.pathname === path) return true;
    const id = path.split("/").pop();
    const a = $$("a[href]").find((x) => !x.closest("#bsum-panel") && (x.getAttribute("href") || "").split(/[?#]/)[0].endsWith("/" + id));
    if (!a) return false;
    a.click();
    for (const w = waiter(10000); !w.over;) { await w.nap(500); if (location.pathname === path) { await sleep(1500); return true; } }
    return false;
  }

  // ---------------------------------------------------- reply as a file --
  // Gemini freezes on a very long reply written in the chat, but not when it
  // writes the reply into a file. So each part is asked for as a Markdown file
  // (part-N.md), which keeps the LaTeX and the [FIGURE] lines as they are. The
  // tool presses the file's download button and catches the file before it is
  // saved, so nothing lands in Downloads. If no file can be caught twice in a
  // book, that book goes on with the reply written in the chat.
  const fileMode = () => GM_getValue("file_mode", "0") === "1";   // off: on the real Gemini (Dec 19) the "file" came back as a code block in the chat, not a file
  /** Dec 21 (3.5.1): the freezes come from Gemini drawing the reply's math. Each equation
   *  becomes hundreds of page elements, and Gemini draws the whole reply again with every
   *  piece that streams in (book 33's part 8, pages 259-277: 755 words, 173 equations, 12,490
   *  elements, the page blocked 4, 9, then 19 seconds). Asked to write the reply inside one
   *  code block, Gemini shows it as plain text: the same part came back longer (1,155 words),
   *  as 90 elements, and the page never blocked more than a third of a second. The text inside
   *  is the same markdown with the same LaTeX, so the PDF is built from it as before. */
  const codeMode = () => GM_getValue("code_block", "1") === "1";
  const CODE_LINE = "مهم: اكتب الرد كله داخل كتلة كود واحدة (```text في أولها و``` في آخرها)، من أول سطر [[PART ...]] لآخر سطر [[END PART ...]]، وما تكتب شيء برا الكتلة. المعادلات تبقى بنفس صيغة LaTeX داخل الكتلة.";
  /** The reply's own text: inside its code block(s) when it has them. */
  function unfence(text, r) {
    const t = String(text || "");
    const blocks = [...t.matchAll(/```[^\n`]*\n([\s\S]*?)(?:\n```|$(?![\s\S]))/g)].map((m) => m[1]);
    if (blocks.length && HEAD.test(blocks.join("\n"))) return blocks.join("\n").trim() + "\n";
    if (r && !/```/.test(t)) {
      const inner = [...r.querySelectorAll("pre")].map((p) => (p.querySelector("code") || p).textContent).filter(Boolean);
      if (inner.length && HEAD.test(inner.join("\n"))) return inner.join("\n").trim() + "\n";
    }
    return t;
  }
  const FILE_LINE = (k) => `اكتب الجزء ${k} كله في ملف Markdown واحد (.md) اسمه part-${k}.md، من أول سطر [[PART ${k} ...]] لآخر سطر، وفي المحادثة اكتب بس: تم.`;
  let grabbing = false, grabbed = null;
  const blobs = new Map();
  try {
    const U = W.URL, make = U.createObjectURL.bind(U);
    U.createObjectURL = function (o) {
      const u = make(o);
      try { if (o && typeof o.text === "function") { blobs.set(u, o); if (grabbing) grabbed = { blob: o }; } } catch (e) { /* not a file */ }
      return u;
    };
    const AP = W.HTMLAnchorElement.prototype, aClick = AP.click;
    AP.click = function () {
      if (grabbing && (this.download || /^blob:/.test(this.href || ""))) { const b = blobs.get(this.href); grabbed = b ? { blob: b } : { url: this.href }; return; }
      return aClick.call(this);
    };
    const wOpen = W.open;
    W.open = function (u, ...r) { if (grabbing && u) { grabbed = { url: String(u) }; return null; } return wOpen.call(W, u, ...r); };
    document.addEventListener("click", (e) => {
      const a = grabbing && e.target && e.target.closest && e.target.closest("a[download], a[href^='blob:']");
      if (!a) return;
      e.preventDefault(); e.stopPropagation();
      const b = blobs.get(a.href); grabbed = b ? { blob: b } : { url: a.href };
    }, true);
  } catch (e) { /* no catching: replies are read from the chat */ }
  const DOWNLOAD = /download|تنزيل|تحميل|file_download|save_alt|حفظ/i;
  const dlButtons = (root, outside) => $$("button, a, [role=button], [role=menuitem]", root)
    .filter((b) => shown(b) && !b.closest("#bsum-panel") && (!outside || outsideChat(b)) && DOWNLOAD.test(label(b) + " " + iconOf(b) + " " + ((b.innerText || "").length < 40 ? b.innerText : "")));
  /** The text of the .md file in this reply, or null. */
  async function grabFile(resp) {
    grabbing = true; grabbed = null;
    const read = async () => {
      if (!grabbed) return null;
      if (grabbed.blob) return await grabbed.blob.text();
      try { const r = await W.fetch(grabbed.url, { credentials: "include" }); if (r.ok) return await r.text(); } catch (e) { /* cross-site */ }
      return null;
    };
    const press = async (b) => {
      b.click();
      for (const w = waiter(4000); !w.over && !grabbed;) await w.nap(300);
      if (!grabbed) {   // a menu of formats or a "Download" item
        const it = menuItems().find((i) => /markdown|\.md\b/i.test(txtOf(i))) || menuItems().find((i) => DOWNLOAD.test(txtOf(i)));
        if (it) { it.click(); for (const w = waiter(15000); !w.over && !grabbed;) await w.nap(300); }
      }
      return read();
    };
    try {
      // 1) the download button on the file in the reply
      for (const b of dlButtons(resp).slice(0, 2)) { const t = await press(b); if (t) return t; }
      // 2) open the file (its name in the reply) and use the viewer's download or copy button
      const chip = $$("*", resp).find((e) => !e.children.length && /\.md\b/i.test(e.textContent || "") && (e.textContent || "").length < 80);
      if (chip) {
        (chip.closest("button, a, [role=button]") || chip).click();
        await sleep(2500);
        for (const b of dlButtons(document, true).slice(0, 2)) { const t = await press(b); if (t) return t; }
        const cp = $$("button").find((b) => outsideChat(b) && shown(b) && /^(copy|نسخ)/i.test(label(b).trim() || iconOf(b)));
        if (cp) { captured = null; cp.click(); await sleep(1500); if (captured && HEAD.test(captured)) { const t = captured; captured = null; return t; } }
        closeMenu();
      }
      return null;
    } finally { grabbing = false; if (menuItems().length) closeMenu(); }
  }

  // -------------------------------------------------------------- model --
  // Only Gemini's two strong models write the summary: Neon or Helium. When
  // their credit runs out Gemini drops to a lighter model (Flash); nothing is
  // ever sent with that one.
  const STRONG = /\b(neon|helium)/i;
  const KNOWN = /\b(neon|helium|hydrogen|flash)/i;
  const MODEL_NAME = /\b(neon|helium|hydrogen|flash)|\b(pro|thinking|fast|ultra)\b|gemini\s*\d/i;
  const outsideChat = (e) => !e.closest("#bsum-panel, user-query, model-response");
  const shown = (e) => typeof e.getClientRects !== "function" || e.getClientRects().length !== 0;
  const txtOf = (e) => (e.innerText || e.textContent || "").replace(/[ \t]+/g, " ").trim();
  const fullText = (r) => (r ? r.innerText || "" : "");
  /** The model's name as an item shows it: its first line, unless the name is further down. */
  // a narrow Gemini window shows the picker as "Gemini Neon" in two spans, read as "GeminiNeon" (Dec 20)
  const nameIn = (e) => { const t = txtOf(e).replace(/([a-z])([A-Z])/g, "$1 $2"), first = t.split("\n")[0].trim(); return MODEL_NAME.test(first) ? first : t.replace(/\s+/g, " "); };
  /** Strong when the first model named is Neon or Helium (a description may mention another). */
  const strongName = (t) => { const m = /\b(neon|helium|hydrogen|flash)/i.exec(t || ""); return !!m && STRONG.test(m[1]); };
  /** Gemini's model picker (the button that shows the model's name). */
  // buttons next to the picker that are never it (Gemini's "Upload and tools", the mic, send)
  const NOT_PICKER = /upload|attach|tools?\b|files?\b|microphone|\bmic\b|voice|send|إرفاق|ارفاق|أدوات|ادوات|ملف|ميكروفون|إرسال|ارسال/i;
  function modelButton() {
    const bs = $$("button, [role=button]").filter((b) => outsideChat(b) && shown(b) && !NOT_PICKER.test(label(b)));
    const tag = (b) => (b.getAttribute("data-test-id") || "") + " " + (b.getAttribute("class") || "") +
      (b.closest("bard-mode-switcher, [class*='mode-switch' i], [class*='model-select' i], [class*='model-picker' i], [data-test-id*='mode-switch' i]") ? " mode-switch" : "");
    const short = (b) => { const t = txtOf(b); return t.length < 60 ? t : ""; };
    const named = (b) => MODEL_NAME.test(short(b)) || MODEL_NAME.test(b.getAttribute("aria-label") || "");
    // Gemini's own picker, whatever it shows now ("Auto", "Neon", "Carbon"…)
    const own = bs.find((b) => b.getAttribute("data-test-id") === "bard-mode-menu-button" || /mode picker/i.test(b.getAttribute("aria-label") || ""));
    if (own) return own;
    return bs.find((b) => /mode[-_]?(menu|switch|picker|select)|model[-_]?(menu|switch|picker|select)/i.test(tag(b)) && named(b))
      || bs.find((b) => b.getAttribute("aria-haspopup") && MODEL_NAME.test(short(b)))
      || bs.find((b) => MODEL_NAME.test(short(b)) && composer() && composer().contains(b));
  }
  /** The model in use now, or null when the picker can't be seen. */
  function modelName() {
    const b = modelButton();
    if (!b) return null;
    return (nameIn(b) || b.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
  }
  const menuItems = () => $$("[role=menuitem], [role=menuitemradio], [role=option], .mat-mdc-menu-item, [mat-menu-item], bard-mode-list-button")
    .filter((e) => outsideChat(e) && shown(e) && !(e.parentElement && e.parentElement.closest("[role=menuitem], [role=menuitemradio], [role=option], .mat-mdc-menu-item, [mat-menu-item], bard-mode-list-button")));
  const OFF = /upgrade|unavailable|not available|limit (?:reached|resets?)|reached|resets? (?:at|in|on)|try again|ترقية|غير متاح|غير متوفر|وصلت|يتجدد/i;
  const itemOff = (e) => e.disabled || e.getAttribute("aria-disabled") === "true" || /\bdisabled\b|locked/i.test(e.getAttribute("class") || "") || OFF.test(txtOf(e));
  function closeMenu() {
    const bd = document.querySelector(".cdk-overlay-backdrop");
    if (bd) bd.click();
    (document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
  }
  let lastMenu = "";   // what the strong models' items said the last time (Gemini may give a reset time)
  /** Open the picker and choose Neon or Helium (the one used before first). */
  async function pickStrong() {
    const b = modelButton();
    if (!b) return false;
    b.click();
    let items = [];
    for (const w = waiter(5000); !w.over;) { await w.nap(300); items = menuItems(); if (items.length) break; }
    const strong = items.filter((i) => strongName(nameIn(i)));
    lastMenu = strong.map(txtOf).join("\n");
    const usable = strong.filter((i) => !itemOff(i));
    const pref = String(GM_getValue("strong_model", "")).toLowerCase();
    const pick = usable.find((i) => pref && nameIn(i).toLowerCase().includes(pref)) || usable[0];
    if (!pick) { closeMenu(); await sleep(500); return false; }
    pick.click();
    for (const w = waiter(5000); !w.over;) { await w.nap(500); if (strongName(modelName())) break; }
    if (menuItems().length) { closeMenu(); await sleep(500); }
    return strongName(modelName());
  }
  /** true when Neon or Helium is picked (switching to one when needed). If
   *  neither can be picked, the book waits like at the limit and looks again. */
  async function strongModel(s) {
    let name = modelName();
    if (name == null) { await sleep(2000); name = modelName(); }
    if (name == null) { s.noPicker = true; return true; }   // no picker at all: don't block
    if (!KNOWN.test(name) && !modelButton().matches("[data-test-id='bard-mode-menu-button'], [aria-label*='mode picker' i]")) { s.noPicker = true; return true; }   // a button we only guessed at, naming no model we know
    s.noPicker = false;
    if (strongName(name)) { GM_setValue("strong_model", (STRONG.exec(name) || [""])[0].toLowerCase()); return true; }
    note("الموديل الحين «" + name.slice(0, 40) + "». أحوّله لـ Neon أو Helium"); paint();
    if (await pickStrong()) {
      name = modelName();
      GM_setValue("strong_model", (STRONG.exec(name) || [""])[0].toLowerCase());
      note("حوّلت الموديل لـ «" + name.slice(0, 40) + "»");
      return true;
    }
    // no strong model now: wait, then look again (sooner if Gemini says when it comes back)
    // Dec 21 (3.5.3): Gemini says when Neon and Helium come back in the line above the input box
    // ("Limit reached · Resets at 20:53"); the menu may say it too. Wait for that time, not 2 minutes.
    const banner = limitLinesNow().filter((l) => isLimit(l) && /\bresets?\b|يتجدد|يتصفر/i.test(l)).join("\n");
    const said = parseReset(lastMenu) || parseReset(banner);
    let until = said ? Math.min(Math.max(said, Date.now() + 2 * 60000), Date.now() + 26 * 3600e3)
      : Math.min(Date.now() + 2 * 60000, Date.now() + MODEL_WAIT * 60000);
    // Dec 21 (3.5.2): when the other tab already knows when the limit resets, wait for that same
    // time rather than looking again every few minutes
    const hd = hold();
    if (hd && hd.lane !== SLOT && hd.until > until) until = hd.until;
    Object.assign(s, { state: "limit", until, phase: "send", limits: (s.limits || 0) + 1 });
    setHold(until, said ? (banner.split("\n")[0] || "ما فيه Neon ولا Helium") : "ما فيه Neon ولا Helium");
    const t = new Date(until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    note(said ? "خلص حد Neon وHelium" + (banner ? " («" + banner.split("\n")[0].slice(0, 60) + "»)" : "") + "، وما أرسل بغيرهم. أكمّل الجزء " + s.k + " الساعة " + t + "."
      : "ما فيه Neon ولا Helium الحين (الموديل «" + (modelName() || name).slice(0, 40) + "»)، وما أرسل بغيرهم. أشيّك مرة ثانية الساعة " + t + ".");
    save(s);
    return false;
  }

  // --------------------------------------------- limit and error notices --
  const LIMIT = /\blimits?\b|quota|out of (?:free )?(?:messages|prompts|requests)|الحد|حدّ|استنفد|نفد|حصتك/i;
  const LIMIT_CTX = /reach|hit|until|reset|try again|come back|tomorrow|available again|وصلت|بلغت|حتى|حاول|عد |يتجدد|غد|متاح/i;
  const ERROR = /something went wrong|went wrong|an error|error occurred|couldn'?t (?:generate|complete|process|respond)|can'?t (?:help|complete|respond)[^.]{0,30}right now|having (?:a hard time|trouble)|try again|حدث خطأ|حدثت مشكلة|حصل خطأ|تعذّ?ر|خطأ ما|حاول مرة أخرى|حاول مجدد/i;
  const isLimit = (l) => LIMIT.test(l) && LIMIT_CTX.test(l);
  // page lines outside the reply must say it plainly (a chat title can hold "limits")
  const LIMIT_PLAIN = /(?:reached|hit|exceeded|used up)\b[^.\n]{0,40}\blimit|\blimit\b[^.\n]{0,30}\b(?:resets?|until)\b|out of (?:free )?(?:messages|prompts|requests)|\bquota\b|(?:وصلت|بلغت|تجاوزت)[^.\n]{0,25}حد|استنفدت|نفد(?:ت)? /i;
  /** Short lines of the page outside the chat itself and outside our panel. */
  function pageLines() {
    const skip = [...responses(), ...$$("user-query"), ...$$("nav, side-navigation, bard-sidenav, conversations-list, [role=navigation]")].map((e) => e.innerText).join("\n");
    const panel = box.innerText;
    const out = [];
    for (const l of (document.body.innerText || "").split("\n")) {
      const x = l.trim();
      if (x.length < 8 || x.length > 400 || panel.includes(x) || skip.includes(x)) continue;
      out.push(x);
    }
    return out;
  }
  const alerts = () => $$("[role=alert], [role=status], mat-snack-bar-container, .mat-mdc-snack-bar-container, simple-snack-bar")
    .filter((e) => !box.contains(e)).map((e) => (e.innerText || "").trim()).filter((t) => t && t.length < 600);
  /** Is Gemini saying the limit is reached, or showing an error? Page lines
   *  that were already there when the message went out don't count unless
   *  `loose` (a send that fails). */
  function notice(resp, loose) {
    const own = resp ? (resp.textContent || "").replace(/\s+/g, " ").trim() : "";
    const seen = new Set((st && st.seen) || []);
    const cb = loose && composer() ? composer().innerText || "" : "";
    const fresh = pageLines().filter((l) => !seen.has(l) || (loose && cb.includes(l)));
    const newAlert = (a) => loose || a.split("\n").some((x) => x.trim() && !seen.has(x.trim()));
    const near = [...(own && own.length < 900 ? [own] : []), ...alerts().filter(newAlert)];
    for (const l of near) if (isLimit(l)) return { kind: "limit", text: l };
    for (const l of fresh) if (LIMIT_PLAIN.test(l)) return { kind: "limit", text: l };
    for (const l of near) if (ERROR.test(l)) return { kind: "error", text: l };
    return null;
  }
  const limitLinesNow = () => pageLines().filter((l) => LIMIT.test(l)).slice(0, 40);

  /** When Gemini says the limit resets, as a time stamp (null if it doesn't say). */
  function parseReset(text, now = Date.now()) {
    const t = String(text).replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d));
    let m = /(?:in|after|within)\s+(?:about\s+)?(\d+)\s*(hours?|hrs?|h|minutes?|mins?|m)\b/i.exec(t) || /(?:خلال|بعد)\s+(\d+)\s*(ساعة|ساعات|دقيقة|دقائق)/.exec(t);
    if (m) return now + +m[1] * (/^h|ساع/i.test(m[2]) ? 3600e3 : 60e3) + 60e3;
    if (/(?:in|after|within)\s+an?\s+hour|خلال ساعة|بعد ساعة/i.test(t)) return now + 3600e3 + 60e3;
    m = /(\d{1,2})[:.](\d{2})\s*(a\.?\s?m\.?|p\.?\s?m\.?|صباحًا|صباحا|مساءً|مساء|ص|م)?/i.exec(t);
    const tomorrow = /tomorrow|غد/i.test(t);
    if (m) {
      let h = +m[1];
      const mi = +m[2], ap = (m[3] || "").toLowerCase();
      if (h > 23 || mi > 59) return null;
      const pm = /^p|^م|مساء/.test(ap), am = /^a|^ص|صباح/.test(ap);
      if (pm && h < 12) h += 12;
      if (am && h === 12) h = 0;
      const MON = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
      const dm = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})\b/i.exec(t) || /\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*/i.exec(t);
      const hours = ap || h > 12 || h === 0 ? [h] : [h, h + 12];
      const cands = [];
      if (dm) {
        const name = isNaN(dm[1]) ? dm[1] : dm[2], day = +(isNaN(dm[1]) ? dm[2] : dm[1]);
        const mon = MON.indexOf(name.slice(0, 3).toLowerCase());
        for (const hh of hours) { const d = new Date(new Date(now).getFullYear(), mon, day, hh, mi); if (d.getTime() < now - 864e5) d.setFullYear(d.getFullYear() + 1); if (d.getTime() > now) cands.push(d.getTime()); }
      } else {
        for (const off of tomorrow ? [1] : [0, 1]) for (const hh of hours) { const d = new Date(now); d.setDate(d.getDate() + off); d.setHours(hh, mi, 0, 0); if (d.getTime() > now) cands.push(d.getTime()); }
      }
      if (cands.length) return Math.min(...cands) + 60e3;
    }
    if (tomorrow) { const d = new Date(now); d.setDate(d.getDate() + 1); d.setHours(0, 5, 0, 0); return d.getTime(); }
    return null;
  }

  // ----------------------------------------------------------- checking --
  const MATH = /\$\$[\s\S]+?\$\$|\$[^$\n]+?\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)/g;
  const WORD = /[\p{L}\p{M}]{2,}/gu;
  // An equation stands in for the words around it in a math book (Dec 19, book 19: a full reply
  // with 78 display and 349 inline equations had only 812 plain words, 32% of its target), so a
  // display equation counts as 8 words and an inline one as 2.
  const DISPLAY = /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]/g;
  const words = (t) => {
    t = t || "";
    const big = (t.match(DISPLAY) || []).length, small = (t.replace(DISPLAY, " ").match(MATH) || []).length;
    return (t.replace(MATH, " ").match(WORD) || []).length + 8 * big + 2 * small;
  };
  const HEAD = /\[\[\s*PART\s+(\d+)\s*\|/i;
  const TAIL = /\[\[\s*END\s+PART\s+(\d+)\s*\|/i;
  const HEAD_LINE = /\[\[\s*PART\s+\d+\s*\|[^\]]*\]\]/i, TAIL_LINE = /\[\[\s*END\s+PART\s+\d+\s*\|[^\]]*\]\]/i;
  const STOP = /\[\[\s*STOP/i;
  function judge(text, part) {
    const h = HEAD.exec(text || "");
    const w = words(text);
    const problems = [];
    if (!h) problems.push("ما فيه سطر بداية الجزء");
    else if (+h[1] !== part.index) problems.push("رقم الجزء غلط (" + h[1] + ")");
    if (!TAIL.test(text || "")) problems.push("ما فيه سطر النهاية");
    const said = (t) => String(t).replace(/\s+/g, " ").trim().slice(0, 160);
    const stop = /\[\[\s*STOP\s*:?([\s\S]*?)(?:\]\]|$)/i.exec(text || "");
    if (stop) problems.push("جيميناي وقف وقال: «" + said(stop[1]) + "»");
    if (w < part.target * MIN_SHARE) problems.push("قصير: " + w + " من " + part.target + " كلمة");
    if (!stop && !h && w < 300 && (text || "").trim()) problems.push("رد جيميناي: «" + said(text) + "»");
    return { ok: problems.length === 0, words: w, problems, pct: part.target > 0 ? Math.round(100 * w / part.target) : null };   // 3.8.7: a check has no length asked for, so no percent (it showed words x 100: 6000%)
  }

  // -------------------------------------------------------------- state --
  // Each lane keeps its own run ("lane_a", "lane_b"): which parts it is on,
  // its chat, and every reply it got. The book's replies are both lanes' together.
  const laneKey = (x) => "lane_" + x;
  const loadLane = (x) => {
    let l = null;
    try { l = JSON.parse(GM_getValue(laneKey(x), "null")); } catch (e) { return null; }
    if (l && l.started === undefined) l.started = realChat(l.chat);   // kept by 3.1: a chat with an address had its first message
    return l;
  };
  let st = null;
  const active = (s) => !!s && ["attach", "needfiles", "needtemp", "run", "limit", "retry", "paused"].includes(s.state);
  const idle = () => !active(st);
  function save(s) {
    if (!s || s !== st || !SLOT) return;
    const cur = loadLane(SLOT);
    if (cur && cur.id === s.id && (cur.moves || 0) > (s.moves || 0)) { st = cur; return; }   // the other tab took this lane's parts over
    GM_setValue(laneKey(SLOT), JSON.stringify(s));
    publish(s);
  }
  /** Both lanes' runs of this book. */
  // a lane that moved on to the next book leaves its replies of this book behind ("arch_<lane>_<id>")
  const lanesOf = (id) => LANES.map((x) => (x === SLOT ? st : loadLane(x))).filter((l) => l && l.id === id)
    .concat(LANES.map((x) => jget("arch_" + x + "_" + id, null)).filter(Boolean));
  const otherRuns = (id) => LANES.filter((x) => x !== SLOT).map((x) => { const l = loadLane(x); if (l) l.lane = x; return l; }).filter((l) => l && l.id === id);
  /** Every reply of the book, from both lanes (a good one beats a short one). */
  function allGot(id) {
    const got = {};
    for (const l of lanesOf(id)) for (const [k, v] of Object.entries(l.got || {})) {
      const g = got[k];
      if (!g || (v.ok && !g.ok) || (!!v.ok === !!g.ok && v.words > g.words)) got[k] = v;
    }
    return got;
  }
  const missingOf = (s) => s.parts.map((p) => p.index).filter((i) => !allGot(s.id)[i]);
  // the factory page reads this: the book as both lanes have it
  function publish(s) {
    if (!s || !s.id) return;
    const ls = lanesOf(s.id), got = {};
    for (const [k, v] of Object.entries(allGot(s.id))) got[k] = { text: v.text, words: v.words, pct: v.pct, ok: v.ok };
    const n = s.parts.length, missing = s.parts.map((p) => p.index).filter((i) => !got[i]);
    const has = (...xs) => ls.filter((l) => xs.includes(l.state));
    let state = "run", until = null;
    if (has("failed").length) state = "failed";
    else if (has("stopped").length) state = "stopped";
    // every part has a reply, and no tab is still redoing one (a weak first reply is kept while its redo is asked, 3.6.0)
    else if (!missing.length && !ls.some(active)) state = "done";
    else if (has("run", "attach").length) state = has("run").length ? "run" : "attach";
    else if (has("needfiles").length) state = "needfiles";
    else if (has("paused").length) state = "paused";
    else if (has("limit", "retry").length) { const w = has("limit", "retry").sort((a, b) => (a.until || 0) - (b.until || 0))[0]; state = w.state; until = w.until || null; }
    const said = (state === "failed" ? has("failed") : ls).filter((l) => l.note);
    const note = said.map((l) => (ls.length > 1 ? "تبويب " + laneNo(l.lane) + ": " : "") + l.note).join(" | ");
    GM_setValue("prog_" + s.id, JSON.stringify({ id: s.id, stem: s.stem, state, note, k: missing[0] || n, n, until, got, trail: jget("trail", []), t: Date.now() }));
    GM_setValue("last", s.id + "|" + Date.now());
  }
  const allText = (s) => { const g = allGot(s.id); return Object.keys(g).map(Number).sort((a, b) => a - b).map((i) => g[i].text.trim()).join("\n\n") + "\n"; };
  // When one tab hits Gemini's limit (or no strong model is left), the other waits too.
  /** 3.8.7: when each reply came in, by window, for the factory's line «أداء جيميناي» (the last 24 hours). */
  function paceAdd(kind) { try { const key = "pace_" + SLOT, l = jget(key, []).filter((x) => x[0] > Date.now() - 864e5); l.push([Date.now(), kind]); GM_setValue(key, JSON.stringify(l.slice(-1500))); } catch (e) { /* only a count */ } }
  const hold = () => { try { return JSON.parse(GM_getValue("hold", "null")); } catch (e) { return null; } };
  function setHold(until, why) { const h = hold(); if (!h || h.until < until || h.lane === SLOT) GM_setValue("hold", JSON.stringify({ until, why: String(why || "").slice(0, 120), lane: SLOT })); }

  const edText = () => { const e = editor(); return e ? (e.innerText || e.textContent || "").trim() : ""; };
  const norm = (t) => String(t || "").replace(/\s+/g, " ").trim();
  /** Put the message in the input box (replacing whatever is there), without sending. */
  async function typeText(text) {
    const ed = editor();
    if (!ed) return false;
    if (norm(edText()) === norm(text)) return true;
    ed.focus();
    document.execCommand("selectAll", false, null);
    document.execCommand("insertText", false, text);
    await sleep(1200);
    return !!edText();
  }
  /** true = sent, false = didn't go, "busy" = the send button is still off (files loading). */
  async function typeAndSend(text) {
    if (!(await typeText(text))) return false;
    const asked = $$("user-query").length;
    const went = () => $$("user-query").length > asked || !edText();
    const b = sendButton();
    if (b && (b.disabled || b.getAttribute("aria-disabled") === "true")) return "busy";
    if (b) b.click();
    else {
      const e = editor();
      if (!e) return false;
      e.focus();
      e.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    }
    for (const w = waiter(4000); !w.over;) { await w.nap(500); if (went()) return true; }
    // 3.7.13: in a tab nobody looks at the press can do nothing: Enter in the box is the other way, with a longer wait
    if (b && editor()) {
      const e = editor(), k = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true };
      e.focus(); e.dispatchEvent(new KeyboardEvent("keydown", k)); e.dispatchEvent(new KeyboardEvent("keyup", k));
      for (const w = waiter(8000); !w.over;) { await w.nap(500); if (went()) return true; }
      trail("send: " + sendLook(b));
    }
    return false;
  }
  /** What the page did about a message that would not go (for the last steps). */
  const sendLook = (b) => {
    try {
      const net = performance.getEntriesByType("resource").slice(-12).map((r) => r.name.replace(/^https?:\/\//, "").replace(/\?.*$/, "").slice(-34) + ":" + Math.round((performance.now() - r.startTime) / 1000) + "s" + (r.responseEnd ? "" : "!"));
      const box = composer(), bar = $$("mat-snack-bar-container, [role=alert], [role=status], .cdk-overlay-container").map((x) => (x.innerText || "").trim()).filter(Boolean).join("/").slice(0, 100);
      return (label(b) + "," + (b.className || "")).slice(0, 80) + " · box " + $$("*", box).filter((x) => /upload|progress|load|spin/i.test(String(x.className || "") + x.tagName)).slice(0, 6).map((x) => x.tagName.toLowerCase() + "." + String(x.className.baseVal || x.className).slice(0, 40)).join(",") + " · " + bar + " · " + net.join(" ");
    } catch (e) { return "?" + e.message; }
  };

  // --------------------------------------------------------- attaching --
  // Gemini takes files from its own upload input, a drop, or a paste. Each
  // book's files go in exactly once: we try one way, and the moment anything
  // shows up in the input box we stop trying other ways (Gemini shortens long
  // file names, so the names alone can't tell us it worked). If the box ends
  // up with the wrong number of files we start over in a fresh chat; nothing
  // is ever added on top. The first message goes only after uploads end.
  const inHistory = (e) => !!e.closest("user-query, model-response, #bsum-panel");
  /** The input box: the part of the page around the text field, below the chat. */
  function composer() {
    const ed = editor();
    if (!ed) return null;
    let n = ed;
    for (let i = 0; i < 10 && n.parentElement && n.parentElement !== document.body; i++) {
      const up = n.parentElement;
      if (up.querySelector("user-query, model-response, #bsum-panel, nav, [role=navigation]")) break;
      n = up;
    }
    return n;
  }
  const CHIP = "uploader-file-preview, file-preview, [data-test-id*='file-preview' i], [class*='file-preview' i], [class*='attachment' i], [class*='uploaded-file' i], [data-test-id*='attachment' i]";
  const REMOVE = /remove|delete|cancel|discard|إزالة|ازالة|احذف|حذف|إلغاء/i;
  /** The remove buttons of the files waiting in the input box. */
  function removeButtons() {
    const box = composer();
    if (!box) return [];
    const ed = editor();
    return $$("button", box).filter((b) => !inHistory(b) && !b.contains(ed) && REMOVE.test(label(b) + " " + iconOf(b)) &&
      (!!b.closest(CHIP) || /file|ملف|\.txt/i.test(label(b)) || iconOf(b) === "close" || iconOf(b) === "cancel"));
  }
  // 3.8.8 (Dec 31, his ask: work while minimized): in a window nobody looks at the file goes up and is attached, only Gemini never draws it (seen in the
  // lab: a tab that was never shown sent its message and Gemini read the secret word out of the file). There the finished upload itself counts.
  let ghost = null; const ups = [];
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (/ProcessFile/i.test(e.name)) ups.push({ t: e.startTime, ok: !e.responseStatus || e.responseStatus < 400 }); }).observe({ type: "resource", buffered: true }); } catch (e) { /* the box is looked at, as before */ }
  const ghostCount = () => (ghost && isHidden() && document.querySelector(".with-file-preview") && ups.filter((u) => u.ok && u.t >= ghost.at).length >= ghost.n ? ghost.n : 0);
  /** How many files sit in the input box now. */
  function attachedCount(names) {
    const box = composer();
    if (!box) return 0;
    const ed = editor();
    // the box's text without what's typed in the message field
    let text = box.innerText || "";
    const typed = ed ? ed.innerText || "" : "";
    if (typed) text = text.split(typed).join(" ");
    text = text.replace(/\s+/g, " ");
    // Gemini shortens a long name in the middle ("8_Brain___...of_You - 1"), so a file
    // counts when the end of its name shows: "You - 1", not followed by another digit.
    const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const byName = (names || []).filter((n) => {
      const stem = n.replace(/\.txt$/i, "");
      return new RegExp(esc(stem.slice(-7)) + "(?!\\d)").test(text);
    }).length;
    if (byName) return byName;
    // each file chip carries a "TXT" label
    const tags = $$("*", box).filter((e) => !inHistory(e) && !(ed && ed.contains(e)) && !e.children.length && /^txt$/i.test((e.textContent || "").trim())).length;
    if (tags) return tags;
    // innermost chip-like elements that hold something (an empty wrapper is not a file)
    const chips = $$(CHIP, box).filter((c) => !inHistory(c) && !(ed && c.contains(ed)) && !c.querySelector(CHIP) && ((c.textContent || "").trim() || c.querySelector("button, img"))).length;
    return Math.max(chips, removeButtons().length) || ghostCount();
  }
  /** Size of the input box: it grows when a file lands even if we can't count it. */
  const boxSize = () => { const b = composer(); return b ? b.querySelectorAll("*").length : 0; };
  /** Files still uploading in the box. */
  const uploading = () => {
    const b = composer(); if (ghostCount()) return false;
    return !!b && $$("mat-progress-spinner, mat-progress-bar, [role=progressbar], [class*='progress' i], [class*='spinner' i], [class*='uploading' i]", b)
      .some((e) => !inHistory(e) && (typeof e.getClientRects !== "function" || e.getClientRects().length !== 0));
  };
  async function emptyBox(names) {
    for (let t = 0; t < 40 && attachedCount(names) > 0; t++) {
      const b = removeButtons()[0];
      if (!b) break;
      b.click();
      await sleep(400);
    }
    return attachedCount(names) === 0;
  }
  /** Wait until the count stops moving and every upload ends. */
  async function settle(names, want, ms) {
    let last = -1, same = 0, spent = 0;
    const t0 = Date.now();
    for (const w = waiter(ms, 5); !w.over;) {
      const c = attachedCount(names);
      same = c === last && !uploading() ? same + 1 : 0;
      last = c;
      if (same >= 3 && (c >= want || !(ghost && isHidden()) && (spent > 15000 || Date.now() - t0 > 15000))) return c;
      await w.nap(1000); spent += 1000;
    }
    return attachedCount(names);
  }
  /** "ok", "none" (no way worked) or "wrong" (the box holds the wrong number of files). */
  let attachSaid = [];
  async function attachFiles(files) {
    const names = files.map((f) => f.name), n = files.length;
    const dt = () => { const d = new DataTransfer(); for (const f of files) d.items.add(new File([f.text], f.name, { type: "text/plain" })); return d; };
    for (const w = waiter(30000); !w.over && !editor();) await w.nap(1000);
    const ed = editor();
    if (!ed) return "none";
    if (attachedCount(names) > 0 && !(await emptyBox(names))) { attachSaid = ["box not emptied"]; return "wrong"; }
    const ways = [
      () => {
        const ins = $$("input[type=file]").filter((i) => !inHistory(i));
        const inp = ins.find((i) => /\.txt\b/i.test(i.getAttribute("accept") || "")) || ins.find((i) => !/^\s*image\/\*,\s*video\/\*\s*$/i.test(i.getAttribute("accept") || "")) || ins[0];
        if (!inp) return false;
        ghost = { at: performance.now(), n };
        inp.files = dt().files;
        inp.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      },
      async () => {
        const area = ed.closest("rich-textarea") || ed;
        const target = area.parentElement || area;
        const d = dt();
        for (const type of ["dragenter", "dragover"]) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: d }));
        await sleep(400);
        const r = target.getBoundingClientRect();
        const over = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) || target;
        over.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: d }));
        return true;
      },
      () => { ed.focus(); ed.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt() })); return true; },
    ];
    seenFrames.own = seenFrames.late = 0; attachSaid = [];
    for (const way of ways) {
      const size = boxSize();
      try { if (!(await way())) continue; } catch (e) { continue; }
      let moved = false;
      for (const w = waiter(10000, 3); !w.over && !moved;) { await w.nap(1000); moved = attachedCount(names) > 0 || boxSize() > size + 2 || uploading() || isHidden() && !!document.querySelector(".with-file-preview"); }
      attachSaid.push(`${ways.indexOf(way) + 1}${moved ? "+" : "-"} ${size}>${boxSize()}`);
      if (!moved) continue;   // this way did nothing: try the next one
      // this way worked: never add files on top of it
      const c = await settle(names, n, 180000);
      attachSaid.push(`c${c} up${uploading() ? 1 : 0} box${boxSize()} ${document.visibilityState[0]}${document.hasFocus() ? "f" : ""} fr${seenFrames.own}/${seenFrames.late} «${((composer() || {}).innerText || "").replace(/\s+/g, " ").slice(-60)}»`);
      return c === n || (c === 0 && boxSize() > size + 2) ? "ok" : "wrong";   // 0: the files are there but we can't count them
    }
    return "none";
  }

  // ------------------------------------------------------------ freezes --
  // Dec 21 (3.5.0): every time Gemini's page blocks for 1.5 seconds or more, the tab notes how
  // long, on which part and reply, so freezes can be followed over days without anyone
  // watching. Chrome reports each block when it ends ("longtask"). The list keeps 3 days.
  const FZ_MIN = 1.5, FZ_BAD = 8, FZ_BAD_SUM = 20, FZ_KEEP = 3 * 864e5;
  let fzCur = null;   // { key, n, max, total }: the reply being written now
  const fzKey = (s) => s ? `${s.id}|${s.k}|${s.half || 0}|${s.redo ? 1 : 0}` : "";
  const fzList = () => { try { return JSON.parse(GM_getValue("freezes", "[]")) || []; } catch (e) { return []; } };
  function onFreeze(sec) {
    if (DEBUG || !SLOT) return;
    const s = st && st.state === "run" ? st : null;
    const key = fzKey(s);
    if (!fzCur || fzCur.key !== key) fzCur = { key, n: 0, max: 0, total: 0 };
    fzCur.n++; fzCur.max = Math.max(fzCur.max, sec); fzCur.total += sec;
    const cut = Date.now() - FZ_KEEP;
    const l = fzList().filter((x) => x.t > cut);
    l.push({ t: Date.now(), lane: SLOT, stem: s ? s.stem : "", k: s ? (s.half ? s.k + "." + s.half : s.k) : "", redo: s && s.redo ? 1 : 0, ph: s ? s.phase : "", s: +sec.toFixed(1) });
    GM_setValue("freezes", JSON.stringify(l.slice(-400)));
  }
  try {
    if (location.hostname === "gemini.google.com" && window.PerformanceObserver && (PerformanceObserver.supportedEntryTypes || []).includes("longtask")) {
      new PerformanceObserver((list) => { for (const e of list.getEntries()) if (e.duration >= FZ_MIN * 1000) onFreeze(e.duration / 1000); }).observe({ type: "longtask", buffered: false });
    } else if (location.hostname === "gemini.google.com") {
      // no longtask reports: a clock that should tick every half second, counted only while the tab shows
      let last = performance.now();
      const beat = () => { const now = performance.now(), gap = (now - last - 500) / 1000; last = now; if (!isHidden() && gap >= FZ_MIN) onFreeze(gap); NATIVE_T(beat, 500); };
      NATIVE_T(beat, 500);
      document.addEventListener("visibilitychange", () => { last = performance.now(); });
    }
  } catch (e) { /* no freeze count */ }
  /** After a reply: its freezes go in the part's log, and a book whose replies still freeze
   *  badly gets shorter replies (a lower cap) from its next part on. */
  function freezeAfter(s, entry) {
    const f = fzCur && fzCur.key === fzKey(s) ? fzCur : null;
    fzCur = null;
    if (!f) return;
    entry.fz = { n: f.n, max: +f.max.toFixed(1), total: +f.total.toFixed(1) };
    if (f.max < FZ_BAD && f.total < FZ_BAD_SUM) return;
    setCaps();
    const now = s.halfCap || bookCap(s.id) || CAP;
    const cap = Math.max(CAP_MIN, Math.floor(now * 0.75 / 50) * 50);
    if (cap < (bookCap(s.id) || 1e9)) {
      GM_setValue(capKey(s.id), cap);
      entry.cap = cap;
      s.fzNote = `جيميناي علّق ${Math.round(f.max)} ثانية في الجزء ${s.k}، فالردود الجاية لهالكتاب أقصر (حوالي ${cap} كلمة لكل رد)`;
    }
  }
  /** For the factory page and the panel: freezes in the last hour and today. */
  function freezeSummary() {
    const l = fzList(), now = Date.now();
    const sum = (from) => { const x = l.filter((f) => f.t > from); return { n: x.length, max: x.reduce((a, f) => Math.max(a, f.s), 0), total: Math.round(x.reduce((a, f) => a + f.s, 0)), worst: x.reduce((a, f) => (!a || f.s > a.s ? f : a), null) }; };
    return { hour: sum(now - 36e5), day: sum(now - 864e5) };
  }

  // ------------------------------------------------------------- runner --
  let working = false, busyFrom = 0, tempAt = 0;
  const gemPaused = () => +GM_getValue("gem_pause", 0) > 0;
  GM_addValueChangeListener("gem_pause", () => { paint(); if (!gemPaused()) setTimeout(tick, 300); });
  // ------------------------------------------------------- self update --
  // 3.7.0: when a newer version of this tool is on the site (the factory page says so, or another
  // page loaded it), the tab finishes what it is on (the reply being written, and the part's next
  // piece in the same chat), hands it back, and reloads itself before it opens its next chat.
  // A version that still doesn't load is tried again after 30 minutes, three times at most.
  let verLen = -1, verKept = null;
  function siteVersion() {
    const c = GM_getValue("core_code", "") || "";
    if (c.length !== verLen) { verLen = c.length; const m = /const VERSION = "([\d.]+)"/.exec(c.slice(0, 4000)); verKept = m ? m[1] : null; }
    const said = GM_getValue("core_ver", "0");
    return vnum(said) >= vnum(verKept) ? said : verKept;
  }
  function wantUpdate() {
    const v = siteVersion();
    if (!v || vnum(v) <= vnum(VERSION)) return null;
    let t = null; try { t = JSON.parse(sessionStorage.getItem("bsum_upd") || "null"); } catch (e) { t = null; }
    if (t && t.v === v && (t.n >= 3 || Date.now() - t.t < 30 * 60000)) return null;
    return v;
  }
  /** Nothing is lost by reloading now: no reply being written, no piece of a part still to ask in this chat. */
  function safeToReload() {
    if (working || attaching || going || resetting) return false;
    if (!st || !active(st)) return true;
    if (["attach", "needfiles", "needtemp", "limit", "retry"].includes(st.state)) return !st.started;
    if (st.state === "run") return !st.started && st.phase === "send" && Date.now() - (st.upSince || st.busySince || Date.now()) > 60000;   // 3.8.2: waiting on an upload, nothing sent yet
    return false;
  }
  function selfUpdate() {
    if (DEBUG) return false;
    const v = wantUpdate();
    if (!v || !safeToReload()) return false;
    let t = null; try { t = JSON.parse(sessionStorage.getItem("bsum_upd") || "null"); } catch (e) { t = null; }
    sessionStorage.setItem("bsum_upd", JSON.stringify({ v, t: Date.now(), n: t && t.v === v ? (t.n || 0) + 1 : 1 }));
    note("أحدّث الأداة للنسخة " + v + "، وأكمّل بعدها من نفس المكان…");
    if (st) save(st);
    paint();
    location.reload();
    return true;
  }

  async function tick() {
    lastTick = Date.now();
    await lookLocks();
    heartbeat();
    if (!isOwner()) return paint();
    if (selfUpdate()) return;
    // a step that hangs (a page that never answers) doesn't stop the tab for good
    if ((working || attaching || going) && busyFrom && Date.now() - busyFrom > 15 * 60000) { working = attaching = going = false; }
    if (working || resetting || attaching || going) return;
    working = true; busyFrom = Date.now();
    try {
      if (slotAt) { slotAt = 0; await sleep(2500); heartbeat(); if (!isOwner()) return; }   // two tabs opened together: settle who has which lane
      st = loadLane(SLOT);   // the other tab may have changed this lane (took its parts over)
      takePartsUpdate();
      dropOld();
      // paused from the factory: a reply Gemini is writing is still taken (its credit is spent),
      // nothing new goes out, and limit or retry waits just wait
      if (gemPaused() && !(st && st.state === "run" && (st.phase === "wait" || st.phase === "copy"))) return;
      if (st && (st.state === "limit" || st.state === "retry") && Date.now() >= st.until) await resume();
      else if (st && st.state === "run") await step();
      else if (st && (st.state === "attach" || st.state === "needfiles")) { if (st.state === "needfiles") { st.state = "attach"; st.attachTries = 0; save(st); } await attachAgain(); }
      else if (st && st.state === "needtemp") {
        // 3.7.6: the button can come late in a tab nobody looks at, so it is tried again by itself
        if (!tempReady(st) && freshChat() && Date.now() - tempAt > 20000) {
          tempAt = Date.now();
          if (!(await tempOn())) {
            note("المحادثة العابرة ما اشتغلت، أعيد المحاولة بنفسي [" + tempLook() + "]"); save(st);
            // the page itself is stuck: opened again it is a new, empty chat (at most every 90 s)
            if (!st.started && Date.now() - (+sessionStorage.getItem("bsum_rl") || 0) > 90000) { sessionStorage.setItem("bsum_rl", String(Date.now())); location.reload(); await sleep(60000); }
          }
        }
        if (tempReady(st) && freshChat()) { st.state = "attach"; st.tempMiss = 0; note("محادثة عابرة ✓ أكمّل"); save(st); await attachAgain(); } }
      else if (idle()) await nextWork();
    } catch (e) { note("خطأ: " + e.message); }
    finally { working = false; }
    paint();
  }

  /** Wait, then send the same part again. */
  function waitUntil(s, kind, until, why) {
    Object.assign(s, { state: kind, until, phase: "send" });
    const t = new Date(until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    note(kind === "limit" ? `خلص حد جيميناي${why ? " («" + why.slice(0, 120) + "»)" : ""}. أكمّل الجزء ${s.k} الساعة ${t}.`
      : `جيميناي علّق${why ? " («" + why.slice(0, 80) + "»)" : ""}. أعيد الجزء ${s.k} الساعة ${t}.`);
    return save(s);
  }
  function onLimit(s, text) {
    let until = parseReset(text) || Date.now() + LIMIT_WAIT * 60000;
    until = Math.min(Math.max(until, Date.now() + 2 * 60000), Date.now() + 26 * 3600e3);
    s.limits = (s.limits || 0) + 1;
    setHold(until, text);
    return waitUntil(s, "limit", until, text);
  }
  function onError(s, why) {
    s.errs = s.errs || {};
    const n = s.errs[s.k] = (s.errs[s.k] || 0) + 1;
    if (n > MAX_ERRORS) return giveUp(s, `جيميناي يطلع خطأ في الجزء ${s.k} (${why})`);
    return waitUntil(s, "retry", Date.now() + BACKOFF[Math.min(n, BACKOFF.length) - 1] * 60000, why);
  }
  /** Parts that got stuck start once more from their first part in a clean new
   *  chat (files attached again) before the book is skipped. */
  function restartBook(s, why) {
    if ((s.restarts || 0) >= 1) return false;
    const a = s.from || 1, z = s.to || s.parts.length;
    for (let i = a; i <= z; i++) delete s.got[i];
    Object.assign(s, { restarts: (s.restarts || 0) + 1, k: a, chatStart: a, redo: false, tries: {}, errs: {}, attachTries: 0, failSend: 0, failSince: null, busy: 0, busySince: null,
      phase: "send", state: "attach", chat: "/app", started: false, until: null, attachedIn: null });
    note("علق (" + String(why).slice(0, 100) + "). أبدأ الأجزاء " + a + " إلى " + z + " من جديد في محادثة نظيفة");
    save(s);
    return true;
  }
  function giveUp(s, why) {
    if (restartBook(s, why)) return;
    Object.assign(s, { state: "failed", phase: "send" });
    note("تخطيت الكتاب: " + why);
    return save(s);
  }
  async function resume() {
    const s = st;
    Object.assign(s, { state: "run", phase: "send", until: null });
    const h = hold();
    if (h && h.lane === SLOT) GM_deleteValue("hold");   // this tab waited for its own limit: it looks again itself
    note("أكمّل الجزء " + s.k);
    save(s);
    // same chat, no reload: old notices are ignored because the send step notes them first
    if (s.started && !inBookChat(s) && !(realChat(s.chat) && (await goChat(s.chat)))) again(s, "محادثة الكتاب ما عادت مفتوحة");
  }
  // ------------------------------------------------ which chat is the book's --
  // A temporary chat may have no address of its own, so the chat is also known
  // by the start of its first message.
  const keyOf = (t) => String(t || "").replace(/[^\p{L}\p{N}]+/gu, "");
  function inBookChat(s) {
    if (!s.started) return true;
    if (realChat(s.chat)) return location.pathname === s.chat;
    return !!s.mark && $$("user-query").some((q) => keyOf(q.innerText).includes(s.mark));
  }
  /** This chat may get its first message: temporary mode is on, or not wanted. */
  const tempReady = (s) => !wantTemp() || s.tempSkip || tempState();
  function needTemp(s) {
    s.state = "needtemp";
    note("ما قدرت أشغّل المحادثة العابرة لحالي. اضغط زرها فوق على اليمين (الدائرة المنقّطة اللي عليها قلم) مرة وحدة، وأحفظه وأكمّل.");
    return save(s);
  }
  /** Start this tab's missing parts again in a new chat (keeps every reply it has). */
  function again(s, why) {
    const got = allGot(s.id), a = s.from || 1, z = s.to || s.parts.length;
    let k = a;
    while (k <= z && got[k]) k++;
    if (k > z) {
      s.state = missingOf(s).length ? "free" : "done";
      note(s.state === "done" ? "خلص «" + s.stem + "». الردود رجعت للمصنع." : "خلصت أجزائي. آخذ اللي بعدها");
      return save(s);
    }
    Object.assign(s, { k, chatStart: k, redo: false, tries: {}, errs: {}, attachTries: 0, failSend: 0, failSince: null, busy: 0, busySince: null,
      phase: "send", state: "attach", chat: "/app", started: false, until: null, attachedIn: null, tempSkip: false, tempMiss: 0 });
    note(why + ". أكمّل من الجزء " + k + " في محادثة جديدة");
    return save(s);
  }
  /** Put the book's files in an empty input box, once. A box that ends up
   * wrong is dropped for a fresh chat; after 3 tries the user attaches them. */
  let attaching = false;
  /** A long chat gets slow and freezes, so each chat writes a few parts only
   *  (parts from..to of the book): the first part of a chat goes with its
   *  "fresh" message (plan of these parts + full rules), and only the files
   *  that hold their pages go along. The two tabs take these groups in turn. */
  // Two parts per chat at most: each part is a long reply full of equations, and Gemini's
  // page gets slower to draw with every one (Dec 19: a chat of 4 froze Chrome and Gemini
  // had to resume replies). A new chat costs nothing; a frozen one costs redos.
  // Dec 19, later: one part per chat. With two parts' pages in the file, Gemini summed up the
  // whole file in the first reply (part 6 of book 18 ran into chapters 6 and 7), so the next
  // part repeated it and every reply came out thin. Now the file holds just the part's pages.
  const CHAT_MAX = Math.max(1, +GM_getValue("chat_max", 1) || 1);
  const chunkSize = (parts) => (parts[0] && parts[0].fresh ? Math.min(CHAT_MAX, parts[0].chatParts || CHAT_MAX) : parts.length);
  /** «Page Unresponsive» (Dec 20): while a long reply streams in, Gemini builds the whole reply
   *  again with every piece that arrives, so the work grows with the square of its length and,
   *  in a part dense with equations, blocks the page for 8, 19, then 27 seconds (measured on
   *  book 30's part 14: 64 display equations, 22,000 letters). Drawing equations differently or
   *  only on screen didn't help (the math itself was 4% of it). So a part that dense goes as two
   *  replies in the same chat, each on half its pages and half its words. The summary keeps its
   *  length; the tool joins the two halves into the part's one reply. */
  const DENSE = 12;          // math symbols per 100 words of the book's text
  const SPLIT_FROM = 1600;   // words: a dense part shorter than this goes in one reply
  // (3.4.8's two halves for dense parts; kept for a part already started that way)
  function halves(s, part) {
    if (!part || !part.pages || !(part.target >= SPLIT_FROM) || GM_getValue("split_dense", "1") !== "1") return null;
    const { map, sym } = bookPageStats(s && s.id);
    const pgs = [];
    for (let p = part.pages[0]; p <= part.pages[1]; p++) if ((map.get(p) || 0) > 20) pgs.push(p);
    const w = pgs.reduce((a, p) => a + map.get(p), 0), m = pgs.reduce((a, p) => a + (sym.get(p) || 0), 0);
    if (pgs.length < 6 || !w || 100 * m / w < DENSE) return null;
    let acc = 0, cut = pgs[0];
    for (const p of pgs) { acc += map.get(p); if (acc >= w / 2) { cut = p; break; } }
    if (cut >= part.pages[1]) return null;
    const tail = (/\[\[END PART \d+ \|[^\]]*\]\]/.exec(part.fresh || part.message || "") || [`[[END PART ${part.index} | NEXT PAGE ${part.pages[1] + 1}]]`])[0];
    const half = Math.round(part.target * acc / w / 50) * 50;
    return [
      { index: part.index, n: 1, of: 2, pages: [part.pages[0], cut], target: half, head: `[[PART ${part.index} | PAGES ${part.pages[0]}-${cut}]]`, tail: `[[END PART ${part.index} | NEXT PAGE ${cut + 1}]]` },
      { index: part.index, n: 2, of: 2, pages: [cut + 1, part.pages[1]], target: part.target - half, head: `[[PART ${part.index} | PAGES ${cut + 1}-${part.pages[1]}]]`, tail },
    ];
  }
  /** Dec 21 (3.5.0): the freezes went on in parts that weren't dense by our count (book 33,
   *  part 8: 40 pages, 3,300 words; and redos of 3,000+ words). How long Gemini's page blocks
   *  grows with the reply's length, math or not. So every reply is kept short: a part longer
   *  than the cap goes as 2 or 3 replies in the same chat, each on its share of the pages, and
   *  the tool joins them into the part's one reply. The cap is lower for a dense part, and a
   *  book whose replies still freeze gets a lower cap for its next parts (see freezes below). */
  const CAP_PLAIN = 1800, CAP_DENSE_PLAIN = 1500, CAP_MIN = 800;
  // in code-block replies (3.5.1) the page doesn't freeze, so a part goes in one reply unless very long
  let CAP = 1800, CAP_DENSE = 1500;
  const setCaps = () => { const c = codeMode(); CAP = c ? 3600 : CAP_PLAIN; CAP_DENSE = c ? 3600 : CAP_DENSE_PLAIN; };
  const capKey = (id) => "cap_" + id;
  const bookCap = (id) => +GM_getValue(capKey(id), 0) || 0;
  function pieces(s, part, cap) {
    setCaps();
    if (!part || !part.pages || !(part.target > 0) || GM_getValue("split_dense", "1") !== "1") return null;
    const { map, sym } = bookPageStats(s && s.id);
    const pgs = [];
    for (let p = part.pages[0]; p <= part.pages[1]; p++) if ((map.get(p) || 0) > 20) pgs.push(p);
    const w = pgs.reduce((a, p) => a + map.get(p), 0), m = pgs.reduce((a, p) => a + (sym.get(p) || 0), 0);
    if (!w) return null;
    if (!cap) { const bc = bookCap(s && s.id); cap = Math.min(100 * m / w >= DENSE ? CAP_DENSE : CAP, bc || 1e9); }
    const N = Math.min(4, Math.ceil(part.target / cap), Math.floor(pgs.length / 3));
    if (N < 2) return null;
    const tail = (/\[\[END PART \d+ \|[^\]]*\]\]/.exec(part.fresh || part.message || "") || [`[[END PART ${part.index} | NEXT PAGE ${part.pages[1] + 1}]]`])[0];
    const out = [];
    let acc = 0, from = part.pages[0], given = 0, i = 0;
    for (const p of pgs) {
      acc += map.get(p);
      if (out.length < N - 1 && acc >= w * (out.length + 1) / N && p < part.pages[1]) {
        const t = Math.round(part.target * acc / w / 50) * 50 - given;
        out.push({ index: part.index, n: out.length + 1, of: N, pages: [from, p], target: t, head: `[[PART ${part.index} | PAGES ${from}-${p}]]`, tail: `[[END PART ${part.index} | NEXT PAGE ${p + 1}]]` });
        given += t; from = p + 1;
      }
      i++;
    }
    if (!out.length) return null;
    out.push({ index: part.index, n: out.length + 1, of: out.length + 1, pages: [from, part.pages[1]], target: part.target - given, head: `[[PART ${part.index} | PAGES ${from}-${part.pages[1]}]]`, tail });
    for (const x of out) x.of = out.length;
    return out;
  }
  /** How the part in hand is cut, fixed when the part starts (a cap that drops later
   *  applies to the next parts, so the pieces already written still fit together). */
  function piecesNow(s, part) {
    if (s.halfK === s.k && s.halfOf === undefined && s.half) return halves(s, part);   // started by 3.4.9
    if (s.halfK === s.k) return s.halfCap ? pieces(s, part, s.halfCap) : null;
    return pieces(s, part);
  }
  /** The piece of the part this chat writes now (null: the part goes in one reply). */
  function halfNow(s, part) {
    // a lane cuts the part when it first asks for it; a reply already asked for whole stays whole
    if (s.halfK !== s.k && s.state && (s.phase !== "send" || s.redo)) return null;
    if (s.halfK !== s.k && s.state) {
      const hs = pieces(s, part);
      let cap = 0;
      if (hs) { const { map, sym } = bookPageStats(s.id); let w = 0, m = 0; for (let p = part.pages[0]; p <= part.pages[1]; p++) { w += map.get(p) || 0; m += sym.get(p) || 0; } cap = Math.min(w && 100 * m / w >= DENSE ? CAP_DENSE : CAP, bookCap(s.id) || 1e9); }
      Object.assign(s, { halfK: s.k, half: hs ? 1 : 0, halfOf: hs ? hs.length : 0, halfCap: cap, halfGot: {} });
    }
    const hs = piecesNow(s, part);
    if (!hs) return null;
    return hs[Math.max(1, s.half || 1) - 1];
  }
  const ORD = ["الأول", "الثاني", "الثالث", "الرابع"];
  const halfLine = (h) => `النص ${ORD[h.n - 1]} من ${h.of || 2} من الجزء ${h.index}: صفحات ${h.pages[0]}-${h.pages[1]}، حوالي ${h.target} كلمة. أول سطر ${h.head} وآخر سطر ${h.tail}`;
  function msgFor(s, part) {
    const h = halfNow(s, part);
    let m = part.fresh && !s.started && s.k === (s.chatStart || 1) ? onlyParts(part.fresh, part.index, (s.to || part.index)) : s.redo ? part.redo : part.message;
    if (h) {
      const first = part.fresh && !s.started && s.k === (s.chatStart || 1);
      const of = h.of || 2, why = `الجزء طويل، فاكتبه على ${of === 2 ? "ردين" : of + " ردود"}.`;
      m = first ? m.replace(/\n*اكتب الحين الجزء \d+ فقط\.?\s*$/, "") + `\n\n${why} اكتب الحين ${halfLine(h)} فقط. ${of === 2 ? "النص الثاني" : "الباقي"} أطلبه منك بعده.`
        : s.redo ? `ردك على ${halfLine(h).split(":")[0]} طلع قصير أو ناقص. أعد كتابة ${halfLine(h)} كامل. نفس الشروط.`
        : h.n === 1 ? `اكتب ${halfLine(h)}. ${why} نفس الشروط.`
        : `اكتب الحين ${halfLine(h)}. كمّل من حيث وقفت بدون ما تعيد شيء. نفس الشروط.`;
      part = h;
    }
    m += lengthPlan(s, part);
    if (fileMode() && !s.noFile) return m + "\n\n" + FILE_LINE(part.index);
    return codeMode() ? m + "\n\n" + CODE_LINE : m;
  }
  /** A "fresh" message names only the parts this chat writes (a factory page from before
   *  one part per chat lists two). */
  function onlyParts(m, a, z) {
    const lines = String(m).split("\n").filter((l) => { const x = /^الجزء (\d+): صفحات/.exec(l); return !x || (+x[1] >= a && +x[1] <= z); });
    const n = lines.filter((l) => /^الجزء \d+: صفحات/.test(l)).length;
    return lines.join("\n").replace(/لخّصها على [^،:\n]*?(?:أجزاء|جزء واحد)/, "لخّصها على " + (n > 1 ? n + " أجزاء" : "جزء واحد"));
  }
  /** Gemini writes about a third of a long target when it gets one number (Dec 19, book 18:
   *  first replies 27-43%, redos 53-76%), but it keeps to a short number for each stretch
   *  of pages. So every message ends with the part cut into 4-8 stretches, each with its
   *  own words, in the same shares as the book's text. */
  let pageWords = null;   // { id, map: page -> words of the book's text, sym: page -> math symbols }
  const MATH_SYM = new Set("=±√∫∑∏∂∞≈≠≤≥×÷→⇒∝′″αβγδεζηθικλμνξπρστυφχψωΓΔΘΛΞΠΣΦΨΩ²³⁴ⁿ₀₁₂");
  function bookPageStats(id) {
    if (pageWords && pageWords.id === id) return pageWords;
    const files = filesOf(id);
    const map = new Map(), sym = new Map();
    for (const f of files || []) for (const piece of String(f.text).split(/(?==== PAGE \d+ ===)/)) {
      const m = /^=== PAGE (\d+) ===/.exec(piece);
      if (!m || legalPage(piece)) continue;
      const body = piece.slice(m[0].length);
      let n = 0; for (const c of body) if (MATH_SYM.has(c)) n++;
      map.set(+m[1], (map.get(+m[1]) || 0) + words(body));
      sym.set(+m[1], (sym.get(+m[1]) || 0) + n);
    }
    pageWords = { id, map, sym };
    return pageWords;
  }
  const bookPageWords = (id) => bookPageStats(id).map;
  function lengthPlan(s, part) {
    if (!part || !part.pages || !(part.target > 0) || GM_getValue("length_plan", "1") !== "1") return "";
    const map = bookPageWords(s && s.id);
    const pgs = [];
    for (let p = part.pages[0]; p <= part.pages[1]; p++) if ((map.get(p) || 0) > 20) pgs.push(p);
    const total = pgs.reduce((a, p) => a + map.get(p), 0);
    if (pgs.length < 4 || !total) return "";
    const n = Math.max(3, Math.min(8, Math.round(part.target / 450), pgs.length));
    const cuts = [];
    let acc = 0, start = 0;
    for (let i = 0; i < pgs.length; i++) {
      acc += map.get(pgs[i]);
      const left = pgs.length - i - 1, need = n - cuts.length - 1;
      if ((acc >= total * (cuts.length + 1) / n && need > 0 && left >= need) || i === pgs.length - 1) { cuts.push([start, i, acc]); start = i + 1; }
    }
    const round = (x) => Math.max(100, Math.round(x / 50) * 50);
    let prev = 0;
    const lines = cuts.map(([a, b, upto]) => {
      const share = (upto - prev) / total; prev = upto;
      return `- صفحات ${pgs[a]}${pgs[b] !== pgs[a] ? "-" + pgs[b] : ""}: حوالي ${round(part.target * share)} كلمة`;
    });
    return `\n\nتوزيع الطول للجزء ${part.index} (للطول بس، لا تكتبه في الرد):\n${lines.join("\n")}\nالمجموع حوالي ${part.target} كلمة. خلّص كل مقطع بطوله قبل اللي بعده، ولا تختصر آخر الجزء.`;
  }
  function pageSpan(text) {
    let a = Infinity, b = -Infinity;
    for (const m of String(text).matchAll(/=== PAGE (\d+) ===/g)) { a = Math.min(a, +m[1]); b = Math.max(b, +m[1]); }
    return [a, b];
  }
  /** One file for this chat: just the pages of its parts, cut out of the book's
   *  files (less to upload, less for Gemini to read on every reply, one file to
   *  check). Split in two only when it would be too big for one file. */
  // a copyright / publishing page (the same test as the factory's): never sent to Gemini,
  // also for books planned before the factory learned to leave these out
  const LEGAL = [/copyright\s*©|©\s*(?:19|20)\d\d|\(c\)\s*(?:19|20)\d\d|copyright\s+(?:19|20)\d\d/i, /all rights reserved/i, /\bisbn\b[\s:-]*(?:97[89])?[\d-]{9,}/i,
    /library of congress|cataloging[- ]in[- ]publication|british library cataloguing/i, /printed in (?:the )?(?:united states|great britain|u\.?s\.?a|canada|china)/i,
    /no part of this (?:book|publication) may be (?:reproduced|used)/i, /(?:grateful )?acknowledg(?:e)?ment is made|permission to reprint|reprinted (?:by|with) permission/i,
    /first (?:edition|published)|\b10 9 8 7 6 5 4 3 2 1\b|\bebook isbn\b|jacket design|book design by|published by\b/i,
    /جميع الحقوق محفوظة|حقوق الطبع|حقوق النشر|ردمك|الطبعة الأولى/];
  const legalPage = (t) => (String(t).match(/[\p{L}]{2,}/gu) || []).length < 700 && LEGAL.filter((rx) => rx.test(t)).length >= 2;
  function chatFile(s, files) {
    if (!files || !files.length) return files;
    const a = s.parts[(s.chatStart || 1) - 1], z = s.parts[(s.to || s.parts.length) - 1];
    if (!a || !a.pages || !z || !z.pages) return chatFiles(s, files);
    const from = a.pages[0], to = z.pages[1], pages = [];
    for (const f of files) for (const piece of String(f.text).split(/(?==== PAGE \d+ ===)/)) {
      const m = /^=== PAGE (\d+) ===/.exec(piece);
      if (m && +m[1] >= from && +m[1] <= to && !legalPage(piece)) pages.push(piece.endsWith("\n") ? piece : piece + "\n");
    }
    if (!pages.length) return chatFiles(s, files);
    const enc = new TextEncoder(), out = [];
    let cur = "", size = 0;
    for (const p of pages) { const n = enc.encode(p).length; if (cur && size + n > 250000) { out.push(cur); cur = ""; size = 0; } cur += p; size += n; }
    if (cur) out.push(cur);
    const stem = String(files[0].name).replace(/ - \d+\.txt$/i, "");
    const tag = (s.chatStart || 1) + "-" + (s.to || s.parts.length);
    return out.map((text, i) => ({ name: `${stem} - parts ${tag}${out.length > 1 ? " - " + (i + 1) : ""}.txt`, text }));
  }
  /** The files this chat needs, from the stored book files. */
  function chatFiles(s, files) {
    if (!files) return files;
    const a = s.parts[(s.chatStart || 1) - 1], z = s.parts[(s.to || s.parts.length) - 1];
    if (!a || !a.pages || !z || !z.pages) return files;
    const from = a.pages[0], to = z.pages[1];
    const keep = files.filter((f) => { const [x, y] = pageSpan(f.text); return y >= from && x <= to; });
    return keep.length ? keep : files;
  }
  function takePartsUpdate() {
    let u = null;
    try { u = JSON.parse(GM_getValue("parts_upd", "null")); } catch (e) { u = null; }
    if (!u || !st || u.id !== st.id || !Array.isArray(u.parts) || u.parts.length !== st.parts.length || (st.parts[0] && st.parts[0].fresh)) return;
    st.parts = u.parts;
    if (!st.chatStart) st.chatStart = 1;
    if (!st.from) st.from = st.chatStart;
    st.to = Math.min(st.chatStart + chunkSize(u.parts) - 1, u.parts.length);
    const b = book();   // a factory page before 3.6.0 keeps one book; 3.6.0's page updates its list itself
    if (b && b.id === st.id) { b.parts = u.parts; GM_setValue("book", JSON.stringify(b)); }
    save(st);
  }
  /** My run is for a book the factory moved on from, or the other tab stopped it. */
  function dropOld() {
    if (!st || !active(st)) return;
    // 3.8.4: the page took this job back (it sends what is missing again): the tab lets go of it quietly. Saying «stopped» here read as a cancel by him
    if (bookGone(st.id)) { st.state = "gone"; msg = "الكتاب رجع للمصنع، أنتظر اللي بعده"; GM_setValue(laneKey(SLOT), JSON.stringify(st)); return; }
    if (otherRuns(st.id).some((o) => ["failed", "stopped"].includes(o.state))) { st.state = "stopped"; note("وقفت: الكتاب انتهى في تبويب ثاني أو المصنع انتقل للي بعده"); save(st); }
  }
  async function attachAgain(force) {
    if (attaching) return;
    attaching = true; busyFrom = Date.now();
    try { await attachOnce(force); } finally { attaching = false; }
  }
  async function attachOnce(force) {
    // the other tab hit Gemini's limit: wait for the same reset instead of trying a new chat now (3.5.2)
    const hd = hold();
    if (hd && hd.lane !== SLOT && hd.until > Date.now() + 1000) {
      Object.assign(st, { state: "limit", until: hd.until, phase: "send" });
      const t = new Date(hd.until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
      note(`تبويب ثاني وصل لحد جيميناي${hd.why ? " («" + hd.why.slice(0, 80) + "»)" : ""}. أكمّل الجزء ${st.k} الساعة ${t} معه.`);
      return save(st);
    }
    let files = filesOf(st.id);
    files = chatFile(st, files);
    if (files) st.files = files.map((f) => f.name);
    st.state = "attach"; st.attachedIn = null; st.chat = "/app"; st.started = false; save(st); paint();
    if (!(await newChat(force))) { note("اضغط «محادثة جديدة» في جيميناي، والأداة تكمّل لحالها"); return save(st); }
    if (!tempReady(st) && !(await tempOn())) return needTemp(st);
    await sleep(3000);   // let a new chat settle before adding files
    if (!(await strongModel(st))) return;   // pick the model before the files go in
    st.attachTries = (st.attachTries || 0) + 1;
    if (st.attachTries > 4) return attachLater(st);
    const part = st.parts[st.k - 1];
    await typeText(msgFor(st, part));   // the message first, then the files
    const r = files ? await attachFiles(files) : "none";
    // 3.7.12: a file of an older run stays in the box and has no remove button here: the page opened again is an empty box
    if (r === "wrong" && attachSaid[0] === "box not emptied" && !st.started && Date.now() - (+sessionStorage.getItem("bsum_rl") || 0) > 20000) {
      sessionStorage.setItem("bsum_rl", String(Date.now())); st.attachTries = 0;
      note("في المربع ملف من قبل، أفتح الصفحة من جديد"); save(st); location.reload(); await sleep(60000); return;
    }
    if (r === "ok") {
      Object.assign(st, { state: "run", phase: "send", attachedIn: LOAD, boxWith: boxSize(), countWith: attachedCount(st.files) });
      note("أرفقت " + files.length + " ملفات. أبدأ بالجزء " + st.k);
    }
    else if (st.attachTries < 4) {
      note("الملف ما انرفع صح، أرفعه من جديد بنفسي [" + attachSaid.join("; ") + "]");
      save(st); return attachOnce(true);
    } else return attachLater(st);
    save(st);
  }
  /** Attaching never waits on him: after a few misses the tab tries again by itself in 2 minutes. */
  function attachLater(s) {
    s.attachTries = 0;
    Object.assign(s, { state: "retry", until: Date.now() + 2 * 60000, phase: "send", started: false });
    note("ما انرفع الملف هالمرة. أعيد أرفعه بنفسي بعد دقيقتين. [" + attachSaid.join("; ") + "]");
    return save(s);
  }

  /** Nothing was sent in this chat yet: the page opened again is an empty box, and the file goes up once more. */
  async function reopen(s, why) {
    const b = sendButton(), bad = (+sessionStorage.getItem("bsum_bad") || 0) + 1; trail(why + ": " + (b ? sendLook(b) : "no button") + " · up " + performance.getEntriesByType("resource").filter((r) => /upload/i.test(r.name)).slice(-3).map((r) => Math.round((performance.now() - r.startTime) / 1000) + "s" + (r.responseEnd ? "" : "!")).join(","));
    sessionStorage.setItem("bsum_bad", String(bad));
    // in a tab nobody looks at Gemini sends the file up and never takes note of it (seen Dec 30, whatever the tab is told): the others take its parts, and it rests till it is seen
    if (isHidden() && bad > 3) {   // 3.8.8: a minimized window works too, so it tries like the others first, and rests 20 minutes, not till it is seen
      sessionStorage.setItem("bsum_sick", String(Date.now() + 20 * 60000)); sessionStorage.setItem("bsum_bad", "0");
      s.state = "gone"; note("هالتبويب ورا الشاشة وما قدر يرفع الملف. الباقي أخذوا شغله"); GM_setValue(laneKey(SLOT), JSON.stringify(s)); GM_deleteValue("owner_" + SLOT); SLOT = null; st = null; return paint();
    }
    sessionStorage.setItem("bsum_rl", String(Date.now()));
    Object.assign(s, { state: "attach", attachTries: 0, attachedIn: null, busy: 0, busySince: null, upSince: null });
    note(why + "، أفتح الصفحة من جديد وأرفع الملف"); save(s); location.reload(); await sleep(60000);
  }
  async function step() {
    const s = st;
    const part = s.parts[s.k - 1];
    if (s.started && !inBookChat(s)) {
      // the book's chat is gone from this tab: back to it if it has an address, else the rest goes in a new chat
      if (realChat(s.chat) && (await goChat(s.chat))) return;
      again(s, "محادثة الكتاب ما عادت مفتوحة");
      return attachAgain();
    }
    if (s.phase === "send") {
      if (!s.started) {
        // the first message hasn't gone yet: it goes only with every file in the box, from this page load
        if (realChat(location.pathname) || $$("user-query").length) return attachAgain();
        const n = s.files.length, c = attachedCount(s.files);
        const lost = s.attachedIn !== LOAD || c > n || (s.countWith >= n ? c < n : boxSize() < (s.boxWith || 0) - 2);
        if (lost) { note("الملفات مو موجودة في مربع الكتابة. أرفقها من جديد"); save(s); return attachAgain(); }
        // 3.8.2: in a tab nobody looks at, the turning circle of a finished upload can stay for good. After a minute and a
        // half the send button decides (it is off while a file is really going up); after four minutes the page is opened again.
        if (uploading()) {
          s.upSince = s.upSince || Date.now(); const min = (Date.now() - s.upSince) / 60000;
          if (min > 4 && Date.now() - (+sessionStorage.getItem("bsum_rl") || 0) > 90000) return reopen(s, "الرفع طوّل");
          const b = sendButton();
          if (min < 1.5 || !b || b.disabled || b.getAttribute("aria-disabled") === "true") { note("أنتظر الملفات تخلص رفع"); return save(s); }
          trail("upload circle stays: " + sendLook(b));
        } else s.upSince = null;
        if (!tempReady(s)) {
          // temporary mode went off before the first message (say picking the model reset it): a fresh chat, a few times
          s.tempMiss = (s.tempMiss || 0) + 1;
          if (s.tempMiss >= 3) return needTemp(s);
          note("المحادثة مو عابرة. أفتح محادثة عابرة جديدة"); save(s);
          return attachAgain(true);
        }
      }
      const h = hold();
      if (h && h.lane !== SLOT && h.until > Date.now() + 1000) return waitUntil(s, "limit", h.until, "تبويب ثاني وصل للحد" + (h.why ? ": " + h.why : ""));
      if (!(await strongModel(s))) return;   // never send with a light model
      const msg = msgFor(s, part);
      const before = responses().length;
      s.seen = limitLinesNow();
      const sent = await typeAndSend(msg);
      if (sent === "busy") {
        s.busy = (s.busy || 0) + 1; s.busySince = s.busySince || Date.now();
        if (!s.started && Date.now() - s.busySince > 4 * 60000 && Date.now() - (+sessionStorage.getItem("bsum_rl") || 0) > 90000) return reopen(s, "زر الإرسال مطفي");
        if (s.busy < 300 && Date.now() - s.busySince < 50 * 60000) { note("أنتظر الملفات تخلص رفع"); return save(s); }
      }
      if (sent === true) {
        sessionStorage.setItem("bsum_bad", "0"); ghost = null;
        if (!s.started && isHidden() && s.files.length) {   // the message that went must show its file
          let there = false; for (const w = waiter(6000); !w.over && !there;) { there = $$("user-query [data-test-id='uploaded-file'], user-query user-query-file-preview").length > 0; if (!there) await w.nap(500); }
          trail("sent while minimized, file " + (there ? "went with it" : "missing"));
          if (!there && (s.noFile = (s.noFile || 0) + 1) < 4) { note("الرسالة راحت بدون ملفها، أعيدها في محادثة جديدة"); save(s); return attachAgain(true); }
        }
        if (!s.started) Object.assign(s, { tempMiss: 0, started: true, mark: keyOf(msg).slice(0, 60), chat: realChat(location.pathname) ? location.pathname : "temp" });
        Object.assign(s, { phase: "wait", before, sentAt: Date.now(), idle: 0, quiet: 0, fileTried: false, failSend: 0, failSince: null, attachTries: 0, busy: 0, busySince: null });
        note((s.redo ? "أرسلت طلب إعادة الجزء " : "أرسلت الجزء ") + s.k);
        return save(s);
      }
      s.failSend = (s.failSend || 0) + 1; s.failSince = s.failSince || Date.now();
      const failMin = (Date.now() - s.failSince) / 60000;
      const n = notice(null, true);
      if (n && n.kind === "limit") { s.failSend = 0; s.failSince = null; return onLimit(s, n.text); }
      // A fresh chat starts over only on a plain stop: Gemini shows an error, or the
      // message hasn't gone for 10 minutes. A short delay never throws the files away.
      if (!s.started && ((n && n.kind === "error") || s.failSend >= 60 || failMin >= 10)) {
        s.failSend = 0; s.failSince = null;
        note("ما انرسلت" + (n ? " («" + n.text.slice(0, 80) + "»)" : " من 10 دقايق") + ". أفتح محادثة جديدة وأعيد");
        save(s);
        return attachAgain(true);
      }
      if (s.started && (s.failSend >= 12 || failMin >= 2)) { s.failSend = 0; s.failSince = null; return onError(s, "ما قدرت أرسل"); }   // a started chat: wait and try again there
      note("أنتظر زر الإرسال (يمكن الملفات لسا ترتفع)");
      return save(s);
    }
    if (s.phase === "wait") {
      const r = responses()[s.before];
      const mins = (Date.now() - s.sentAt) / 60000;
      if (busy()) {
        s.idle = 0;
        if (mins > BUSY_MAX) { const b = stopButton(); if (b) b.click(); s.phase = "copy"; note("الرد طوّل كثير، وقّفته"); return save(s); }
        const said = "جيميناي يكتب الجزء " + s.k + " (" + Math.round(mins) + " دقيقة)" + (mins > SLOW_NOTE_MIN ? "، متأخر بس أنتظره" : "");
        if (s.note === said) return;   // nothing new: don't rewrite the whole book's state while Gemini is drawing
        note(said);
        return save(s);
      }
      if (!r) {
        // nothing came back: a limit notice, an error, or the message never went
        const n = notice(null, false);
        if (n && n.kind === "limit") return onLimit(s, n.text);
        if (mins > 3) return onError(s, n ? n.text : "ما جا رد");
        note("أنتظر رد جيميناي على الجزء " + s.k);
        return save(s);
      }
      if (fileMode() && !s.noFile && !s.fileTried) {
        if (++s.idle < 2) return save(s);          // the reply has settled
        s.fileTried = true; s.idle = 0;
        note("آخذ ملف الجزء " + s.k + " من جيميناي"); paint();
        const t = await grabFile(r);
        if (t && HEAD.test(t)) { captured = t; s.gotFile = (s.gotFile || 0) + 1; s.phase = "copy"; return save(s); }
        s.fileFails = (s.fileFails || 0) + 1;
        if (s.fileFails >= 2 && !s.gotFile) { s.noFile = true; note("ما قدرت آخذ الملف من جيميناي مرتين، فأكمّل هالكتاب بالنص العادي"); }
      }
      if (!copyButton(r)) {
        if (++s.quiet < 3) return save(s);
        const n = notice(r, false);
        if (n && n.kind === "limit") return onLimit(s, n.text);
        if (n || fullText(r).trim().length < 200) return onError(s, n ? n.text : "رد فاضي");
        s.phase = "copy";                       // a reply without a copy button: read it as it shows
        return save(s);
      }
      if (++s.idle < 2) return save(s);          // two quiet checks in a row
      captured = null;
      copyButton(r).click();
      s.phase = "copy";
      return save(s);
    }
    if (s.phase === "copy") {
      const r = responses()[s.before];
      let text = unfence(captured != null ? captured : fullText(r), r);
      const h = halfNow(s, part);
      const j = judge(text, h || part);
      // Gemini refused ([[STOP ...]]): asking again in the same chat rarely helps, so start the book clean once
      if (!j.ok && STOP.test(text || "") && restartBook(s, j.problems.find((x) => x.startsWith("جيميناي وقف")) || "جيميناي وقف")) return;
      if (!j.ok) {
        const n = notice(r, false);
        if (n && n.kind === "limit") return onLimit(s, n.text);
        if (n && !HEAD.test(text)) return onError(s, n.text);
      }
      const key = h ? s.k + "." + h.n : s.k;
      const store = h ? (s.halfGot = s.halfGot || {}) : s.got;
      const prev = store[h ? h.n : s.k];
      if (!prev || j.words > prev.words || j.ok) store[h ? h.n : s.k] = { text, words: j.words, pct: j.pct, ok: j.ok, redo: !!s.redo };
      const entry = { k: key, redo: !!s.redo, words: j.words, pct: j.pct, problems: j.problems };
      freezeAfter(s, entry); if (j.ok || !s.redo) paceAdd(part.target > 0 ? "w" : "c");
      s.log.push(entry);
      if (s.fzNote) { note(s.fzNote); s.fzNote = null; }
      s.log = s.log.slice(-30);
      s.tries = s.tries || {};
      const what = h ? `النص ${ORD[h.n - 1]} من الجزء ${s.k}` : "الجزء " + s.k;
      if (!j.ok) {
        const n = s.tries[key] = (s.tries[key] || 0) + 1;
        const best = store[h ? h.n : s.k];
        const usable = best && HEAD.test(best.text) && (best.words >= (h || part).target * 0.5
          // 3.8.9: whole from its first line to its last, only short, every time: pages of exercises and references have no more to give (book 49, part 109). The check against the pages still follows
          || n >= MAX_TRIES && TAIL.test(best.text) && best.words >= 300 && best.words >= (h || part).target * 0.15);
        if (n === 1 || (!usable && n < MAX_TRIES)) {
          Object.assign(s, { redo: true, phase: "send" });
          note(what + ": " + j.problems.join("، ") + ". أطلب إعادته");
          return save(s);
        }
        if (!usable) return giveUp(s, `${what} ما زبط بعد ${n} محاولات (${j.problems.join("، ")})`);
      }
      if (h && h.n < (h.of || 2)) {
        // this piece is in: the next one goes next, in the same chat
        Object.assign(s, { half: h.n + 1, redo: false, phase: "send" });
        note(what + " وصل. أطلب النص " + ORD[h.n]);
        return save(s);
      }
      if (h) {
        // every piece in: one reply for the part, with the part's own first and last lines
        const hs = piecesNow(s, part);
        const got = hs.map((x) => s.halfGot[x.n]);
        const bodies = got.map((g) => g.text.replace(HEAD_LINE, "").replace(TAIL_LINE, "").trim());
        const joined = `[[PART ${part.index} | PAGES ${part.pages[0]}-${part.pages[1]}]]\n${bodies.join("\n\n")}\n${hs[hs.length - 1].tail}`;
        const jw = got.reduce((a, g) => a + g.words, 0);
        s.got[s.k] = { text: joined, words: jw, pct: part.target > 0 ? Math.round(100 * jw / part.target) : null, ok: got.every((g) => g.ok), redo: got.some((g) => g.redo), halves: true };
        Object.assign(s, { halfK: null, half: 0, halfOf: undefined, halfCap: undefined, halfGot: {} });
      }
      if (s.k >= (s.to || s.parts.length)) {
        // this chat's parts are done; the next ones go in a new chat (here or in the other tab)
        if (!missingOf(s).length) { s.state = "done"; note("خلص «" + s.stem + "». الردود رجعت للمصنع، وأنتظر الكتاب الجاي."); }
        else { s.state = "free"; note(`كتبت الأجزاء ${s.chatStart || 1} إلى ${s.k}. آخذ اللي بعدها في محادثة جديدة`); }
        return save(s);
      }
      Object.assign(s, { k: s.k + 1, redo: false, phase: "send" });
      return save(s);
    }
  }

  // --------------------------------------------------------------- jobs --
  // The factory hands books over in a list ("books", 3.6.0), each with its files in
  // "jobfiles_<id>". Each tab takes the next group of parts nobody has, oldest book first:
  // tab 1 part 1, tab 2 part 2, then whoever is free takes the next one. A tab with
  // nothing left in a book (the last part is in the other tab) starts the next book.
  // A factory page before 3.6.0 hands over one book at a time ("job", then "book").
  const pendingJob = () => { try { const j = JSON.parse(GM_getValue("job", "null")); return j && !j.claimed && j.parts ? j : null; } catch (e) { return null; } };
  const book = () => { try { return JSON.parse(GM_getValue("book", "null")); } catch (e) { return null; } };
  function takeJob(job) {
    GM_setValue("book", JSON.stringify({ id: job.id, stem: job.stem, parts: job.parts, created: job.created || Date.now() }));
    GM_setValue("jobfiles", JSON.stringify(job.files));
    GM_setValue("job", JSON.stringify({ id: job.id, stem: job.stem, claimed: true, created: job.created }));
  }
  /** The books to work on, oldest first. */
  function bookList(look) {
    const l = jget("books", null);
    if (!Array.isArray(l) && !look) { const job = pendingJob(); if (job) takeJob(job); }
    const out = (Array.isArray(l) ? l : []).filter((x) => x && x.id && Array.isArray(x.parts) && x.parts.length);
    const b = book();   // kept by an older page, or by a run from before 3.1
    if (b && b.id && Array.isArray(b.parts) && b.parts.length && !out.some((x) => x.id === b.id)) out.unshift(b);
    return out;
  }
  const bookGone = (id) => { const l = jget("books", null); if (!Array.isArray(l)) { const j = pendingJob(); return !!j && j.id !== id; } const b = book(); return !l.some((x) => x.id === id) && !(b && b.id === id); };
  function filesOf(id) {
    const f = jget("jobfiles_" + id, null);
    if (f) return f;
    const b = book();
    return !b || b.id === id ? jget("jobfiles", null) : null;
  }
  /** This lane moves on to another book: its replies of the last one stay where the other tab can count them. */
  function leaveBook(s) {
    if (!s || !s.id || !Object.keys(s.got || {}).length) return;
    // 3.8.3: a tab now goes back and forth between books, so what it left behind the last time is kept too (it was written over, and those parts were asked for again)
    const key = "arch_" + SLOT + "_" + s.id, got = Object.assign({}, (jget(key, null) || {}).got);
    for (const [k, v] of Object.entries(s.got)) if (!got[k] || (v.ok && !got[k].ok) || (!!v.ok === !!got[k].ok && v.words >= got[k].words)) got[k] = v;
    GM_setValue(key, JSON.stringify({ id: s.id, stem: s.stem, lane: SLOT, parts: s.parts, got, state: "done", note: "" }));
  }
  const overlap = (l, a, z) => !!l.from && l.from <= z && (l.to || l.parts.length) >= a;
  let going = false;
  async function nextWork() {
    if (going || !isOwner()) return;
    const all = bookList(), mine = role();
    if (!all.length) return;
    const list = [...all.filter((b) => kindOf(b) === mine), ...all.filter((b) => kindOf(b) !== mine)];
    going = true;
    try {
      let busyIn = null;
      for (const b of list) {
        if (st && st.id === b.id && ["failed", "stopped"].includes(st.state)) continue;
        const pg = jget("prog_" + b.id, null);
        if (pg && TERMINAL.includes(pg.state)) continue;   // a book already handed back
        const others = otherRuns(b.id);   // the other tabs' runs of this book
        if (others.some((o) => ["failed", "stopped"].includes(o.state))) continue;
        const got = allGot(b.id), n = b.parts.length, cp = chunkSize(b.parts);
        if (b.parts.every((p) => got[p.index])) {
          if (st && st.id === b.id && st.state !== "done") { st.state = "done"; note("خلص «" + b.stem + "». الردود رجعت للمصنع."); save(st); }
          continue;
        }
        for (let a = 1; a <= n; a += cp) {
          const z = Math.min(a + cp - 1, n);
          const left = b.parts.slice(a - 1, z).map((p) => p.index).filter((i) => !got[i]);
          if (!left.length) continue;
          const on = others.filter((o) => active(o) && overlap(o, a, z));
          if (on.some((o) => !staleOwner(ownerOf(o.lane)))) continue;   // another tab is on these
          // the tab that had them is gone (silent for 3 minutes): take its parts over
          for (const o of on) { GM_setValue(laneKey(o.lane), JSON.stringify(Object.assign({}, o, { state: "moved", moves: (o.moves || 0) + 1, note: "كمّلها تبويب ثاني" }))); o.state = "moved"; }
          if (!st || st.id !== b.id) { leaveBook(st); st = { id: b.id, stem: b.stem, lane: SLOT, parts: b.parts, files: [], got: {}, log: [], k: 1, state: "free", started: Date.now(), moves: 0 }; }
          Object.assign(st, { lane: SLOT, from: left[0], to: z, k: left[0], chatStart: left[0], redo: false, tries: {}, errs: {}, restarts: 0, attachTries: 0, autoAgain: false,
            failSend: 0, failSince: null, busy: 0, busySince: null, phase: "send", state: "attach", chat: "/app", started: false, until: null, attachedIn: null, tempSkip: false, tempMiss: 0 });
          note((all[0].id !== b.id ? "«" + b.stem + "»: " : "") + `آخذ الأجزاء ${left[0]} إلى ${z}…`);
          save(st); paint();
          if (SLOT !== "a") {
            // tabs may pick the same parts at the same moment: the lower number keeps them
            await sleep(2500);
            const first = LANES.slice(0, LANES.indexOf(SLOT)).map(loadLane).some((o2) => o2 && o2.id === st.id && active(o2) && overlap(o2, st.from, st.to));
            if (first) { st.state = "free"; note("تبويب ثاني أخذ هالأجزاء. آخذ اللي بعدها"); return save(st); }
          }
          going = false;
          return attachAgain();
        }
        busyIn = busyIn || others.find(active) || null;
      }
      if (!st || st.state === "done") return;
      const wait = busyIn ? `باقي الأجزاء في التبويب ${laneNo(busyIn.lane)}، وما فيه كتاب ثاني جاهز. أنتظر` : "أنتظر الكتاب الجاي من المصنع";
      if (st.state !== "free" || st.note !== wait) { st.state = "free"; note(wait); save(st); }
    } finally { going = false; }
  }
  /** A run kept by the one-tab version (before 3.1) becomes lane "a". */
  function migrate() {
    let old = null, o = null;
    try { old = JSON.parse(GM_getValue(KEY, "null")); o = JSON.parse(GM_getValue("owner", "null")); } catch (e) { /* nothing to move */ }
    if (!old) return;
    if (o && o.tab !== TAB && Date.now() - o.t < STALE) return;   // an older Gemini tab still runs it
    const la = loadLane("a");
    if ((!la || !active(la)) && old.id && Array.isArray(old.parts) && old.parts.length) {
      const n = old.parts.length, from = old.chatStart || 1;
      GM_setValue(laneKey("a"), JSON.stringify(Object.assign({}, old, { lane: "a", from, chatStart: from, to: Math.min(from + chunkSize(old.parts) - 1, n), moves: 0 })));
      const b = book();
      if (!b || b.id !== old.id) GM_setValue("book", JSON.stringify({ id: old.id, stem: old.stem, parts: old.parts, created: old.started || Date.now() }));
      sessionStorage.setItem("bsum_lane", "a");
    }
    GM_deleteValue(KEY); GM_deleteValue("owner");
  }

  // ------------------------------------------------------- collect chat --
  async function collect() {
    const stem = (st && st.stem) || prompt("اسم الكتاب بالضبط (بدون .pdf):", "");
    if (!stem) return;
    const got = {};
    const rs = responses();
    for (let i = 0; i < rs.length; i++) {
      note("أنسخ الرد " + (i + 1) + " من " + rs.length); paint();
      const b = copyButton(rs[i]);
      captured = null;
      if (b) { b.click(); await sleep(1500); }
      const text = captured != null ? captured : fullText(rs[i]);
      const h = HEAD.exec(text);
      if (h) got[+h[1]] = { text, words: words(text) };
    }
    const found = Object.keys(got).length;
    if (!found) { note("ما لقيت ردود فيها [[PART ...]] في هالمحادثة"); return paint(); }
    const id = "collect-" + stem.trim();
    GM_setValue("prog_" + id, JSON.stringify({ id, stem: stem.trim(), state: "collected", note: "", got, t: Date.now() }));
    GM_setValue("last", id + "|" + Date.now());
    note("رجّعت " + found + " أجزاء للمصنع (الأجزاء " + Object.keys(got).join("، ") + ").");
    paint();
  }

  // ----------------------------------------------------------------- UI --
  let msg = "";
  function note(t) { msg = t; if (st) { if (st.note !== t) trail(t); st.note = t; } }
  /** The last steps of each tab with what its input box looked like, for finding out why it got stuck. */
  function trail(t) {
    try {
      const l = jget("trail", []) || [], b = sendButton(), f = (st && st.files) || [];
      const send = b ? (b.disabled || b.getAttribute("aria-disabled") === "true" ? "-" : "+") : "x";
      l.push([new Date().toTimeString().slice(0, 8), SLOT, String(t).slice(0, 900), "f" + attachedCount(f) + "/" + f.length + " up" + (uploading() ? 1 : 0) + " s" + send + " t" + (tempState() ? 1 : 0) + " " + (isHidden() ? "h" : "v") + (toldShown ? "+" : "") + (line2 ? (line2.open ? "w" : "x") : "") + " fr" + seenFrames.own + "/" + seenFrames.late + " q" + $$("user-query").length]);
      GM_setValue("trail", JSON.stringify(l.slice(-60)));
    } catch (e) { /* only a log */ }
  }
  const box = document.createElement("div");
  box.dir = "rtl";
  box.id = "bsum-panel";
  box.style.cssText = "position:fixed;bottom:16px;left:16px;z-index:99999;background:#1f1f1f;color:#fff;" +
    "font:13px system-ui,sans-serif;padding:10px 12px;border-radius:10px;box-shadow:0 2px 10px #0006;max-width:360px";
  const body = document.createElement("div");
  box.appendChild(body);
  function btn(text, fn) {
    const b = document.createElement("button");
    b.textContent = text;
    b.style.cssText = "margin:6px 0 0 6px;padding:4px 10px;border-radius:6px;border:0;cursor:pointer;background:#8ab4f8;color:#000";
    b.onclick = fn;
    return b;
  }
  function line(text, css) { const d = document.createElement("div"); d.style.cssText = css || "margin-top:4px"; d.textContent = text; body.appendChild(d); }
  function left(until) {
    const x = Math.max(0, Math.round((until - Date.now()) / 1000)), h = Math.floor(x / 3600), m = Math.floor(x % 3600 / 60), sec = x % 60;
    return h ? h + " ساعة و" + m + " دقيقة" : m ? m + " دقيقة و" + sec + " ثانية" : sec + " ثانية";
  }
  function paint() {
    body.replaceChildren();
    line("مصنع الكتب · " + VERSION + (SLOT ? " · تبويب " + laneNo(SLOT) + (role() === "write" ? " (يلخّص)" : " (يطابق)") : "") + (BSUM_LOAD && BSUM_LOAD.mode === "require" ? " (نسخة احتياط)" : ""), "font-weight:bold");
    if (DEBUG) { line("تبويب فحص: ما ياخذ أي كتاب.", "margin-top:4px;opacity:.9"); return; }
    if (sick()) { line("ما قدر يرفع ملفاته، فأخذوا الباقي شغله. يرتاح 20 دقيقة ويرجع لحاله.", "margin-top:4px;opacity:.9"); return; }
    if (!SLOT) { line("فيه 4 تبويبات جيميناي شغالة، وهذا الزايد ما يشتغل. تقدر تسكّره.", "margin-top:4px;opacity:.9"); return; }
    if (st && st.stem) {
      const done = Object.keys(allGot(st.id)).length;
      line(st.stem + ": خلص " + done + " من " + st.parts.length + " جزء" + (active(st) && st.from ? " (هالتبويب على الأجزاء " + st.from + " إلى " + st.to + ")" : "") + ". " + (st.note || msg || ""));
    } else line(msg || "ينتظر كتاب من صفحة «مصنع الكتب».");
    if (gemPaused()) line(st && st.state === "run" && (st.phase === "wait" || st.phase === "copy")
      ? "⏸ موقف مؤقتاً من صفحة المصنع. آخذ الرد اللي جيميناي يكتبه الحين، بعدين أوقف."
      : "⏸ موقف مؤقتاً من صفحة المصنع. ما أرسل شيء لين ترجّعه من هناك.", "margin-top:4px;font-weight:bold;color:#ffd27a");
    { const f = freezeSummary().hour; if (f.n) line(`تعليق جيميناي آخر ساعة (كل التبويبات): ${f.n} مرة، أطولها ${Math.round(f.max)} ثانية`, "margin-top:4px;opacity:.8"); }
    { const v = !DEBUG && wantUpdate(); if (v) line("فيه نسخة جديدة من الأداة (" + v + "). أحدّث هالتبويب بنفسي أول ما يخلص الرد اللي ينكتب.", "margin-top:4px;opacity:.85"); }
    { let t = null; try { t = JSON.parse(sessionStorage.getItem("bsum_upd") || "null"); } catch (e) { t = null; } if (t && vnum(t.v) > vnum(VERSION) && t.n >= 3) line("حاولت أحدّث للنسخة " + t.v + " وما نزلت. حدّث الصفحة بنفسك (F5).", "margin-top:4px;color:#f6aea9"); }
    if (st && st.noPicker && active(st)) line("ما شفت زر اختيار الموديل. تأكد إنه Neon أو Helium.", "margin-top:4px;color:#f6aea9");

    if (st && (st.state === "limit" || st.state === "retry") && st.until) line("باقي " + left(st.until), "margin-top:4px;font-weight:bold");
    if (st && st.state === "needtemp") {
      body.appendChild(btn("كمّل بمحادثة عادية هالمرة", () => { claim(); st.tempSkip = true; st.state = "attach"; note("أكمّل بمحادثة عادية لهالأجزاء"); save(st); paint(); tick(); }));
    }
    if (st && st.log && st.log.length) { const len = (x) => { const p = st.parts.find((q) => q.index === Math.floor(+x.k)); return p && p.target > 0; }; line((st.log.slice(-3).some(len) ? "طول الرد من المطلوب: " : "وصل: ") + st.log.slice(-3).map((x) => "الجزء " + x.k + (x.redo ? " (إعادة)" : "") + (len(x) ? " " + x.pct + "%" : " ✓")).join(" | "), "opacity:.75;margin-top:4px"); }
    if (!st || !active(st)) {
      body.appendChild(btn("اجمع الردود", collect));
      if (st && Object.keys(st.got || {}).length) body.appendChild(btn("انسخ الردود", () => { navigator.clipboard.writeText(allText(st)); note("نسختها. الصقها في المصنع ← «الصق الردود يدوياً»"); paint(); }));
    } else if (st.state === "run") {
      body.appendChild(btn("إيقاف", () => { st.state = "paused"; note("موقف. اضغط كمّل"); save(st); paint(); }));
      body.appendChild(btn("علق؟ كمّل من محادثة جديدة", carryOn));
    } else if (st.state === "limit" || st.state === "retry") {
      body.appendChild(btn("جرّب الحين", () => { claim(); GM_deleteValue("hold"); st.until = Date.now(); save(st); tick(); }));
      body.appendChild(btn("إيقاف", () => { st.state = "paused"; note("موقف. اضغط كمّل"); save(st); paint(); }));
    } else if (st.state === "paused") {
      body.appendChild(btn("كمّل", carryOn));
      body.appendChild(btn("انسخ الردود", () => { navigator.clipboard.writeText(allText(st)); note("نسختها."); paint(); }));
      body.appendChild(btn("إلغاء الكتاب", () => { if (confirm("ألغي هالكتاب؟ المصنع يتخطاه ويكمّل اللي بعده. الأجزاء اللي خلصت باقية.")) { st.state = "stopped"; note("انلغى"); save(st); paint(); } }));
    }
    if (active(st || {}) && tempSaid) line(tempSaid, "opacity:.75;margin-top:4px");
    const tmp = btn(wantTemp() ? "المحادثة العابرة: شغالة" : "المحادثة العابرة: طافية", () => { GM_setValue("temp_chat", wantTemp() ? "0" : "1"); tempSaid = ""; paint(); });
    tmp.style.background = "#3c4043"; tmp.style.color = "#fff";
    body.appendChild(tmp);
    const fm = btn(fileMode() ? "الرد: ملف md" : "الرد: نص بالمحادثة", () => { GM_setValue("file_mode", fileMode() ? "0" : "1"); paint(); });
    fm.style.background = "#3c4043"; fm.style.color = "#fff";
    body.appendChild(fm);
    if (st && st.noFile && active(st)) line("هالكتاب بالنص العادي لأن الملف ما انأخذ.", "opacity:.75;margin-top:4px");
    const clean = btn("بداية نظيفة", askCleanStart);
    clean.style.background = "#f6aea9";
    body.appendChild(clean);
  }

  /** «كمّل»: whatever got stuck, this tab's missing parts go on in a new chat.
   *  Every reply it already has stays. */
  async function carryOn() {
    claim();
    working = attaching = going = false;   // a hung step must not block the button
    st = loadLane(SLOT) || st;
    if (!st) return paint();
    if (st.state === "paused" && st.started && inBookChat(st) && st.phase === "send") { st.state = "run"; note("أكمّل الجزء " + st.k); save(st); paint(); return tick(); }
    const h = hold();
    if (h && h.lane === SLOT) GM_deleteValue("hold");
    again(st, "طلبت أكمّل");
    paint();
    tick();
  }

  // ------------------------------------------------------ clean start --
  let resetting = false;
  /** The factory started clean: drop the run, empty the input box, open a new chat. */
  async function cleanSlate() {
    if (resetting) return;
    resetting = true;
    try {
      st = null; msg = "بداية نظيفة: أنظّف جيميناي…"; paint();
      for (const w = waiter(15000); !w.over && working;) await w.nap(500);   // let a running step end (it can't save any more)
      st = null;
      await emptyBox([]);
      if (edText() && editor()) { editor().focus(); document.execCommand("selectAll", false, null); document.execCommand("delete", false, null); }
      if (isOwner()) { claim(); await newChat(true); }
      note("بداية نظيفة ✓ أنتظر أول كتاب من المصنع.");
    } finally { resetting = false; }
    paint();
    setTimeout(tick, 1000);
  }
  async function askCleanStart() {
    if (!confirm("بداية نظيفة؟ أوقف الشغل، وأمسح ملفات الشغل في «الأجزاء»، وأبدأ من أول كتاب ما له ملخص. كتبك الأصلية والملخصات الجاهزة ما تنمس.")) return;
    const before = +GM_getValue("reset", 0);
    GM_setValue("reset_req", Date.now());
    note("طلبت من صفحة المصنع تبدأ من جديد…"); paint();
    for (const w = waiter(10000); !w.over;) { await w.nap(500); if (+GM_getValue("reset", 0) !== before) return; }
    note("صفحة المصنع مو مفتوحة. افتحها واضغط «بداية نظيفة» هناك."); paint();
  }

  let lastTick = 0;
  async function mount() {
    if (!document.body) return setTimeout(mount, 500);
    GM_addValueChangeListener("reset", () => cleanSlate());
    // a pulse from the factory page: due waits run, and the work moves on even when Chrome slows this tab
    GM_addValueChangeListener("pulse", () => { fireDue(); if (Date.now() - lastTick > TICK_MS + 1000) tick(); });
    document.body.appendChild(box);
    // a page that holds a lock is never frozen by Chrome while it sits in the background,
    // and the lock tells the other tabs this one is alive (Chrome drops it when the tab closes)
    try {
      if (navigator.locks) {
        await lookLocks();
        if (liveLocks && liveLocks.has("bsum-gemini-" + TAB)) {   // a duplicated tab copies the id: this one gets its own
          TAB = Math.random().toString(36).slice(2); sessionStorage.setItem("bsum_tab", TAB);
        }
        navigator.locks.request("bsum-gemini-" + TAB, () => { lockSince = Date.now(); if (isOwner()) claim(); return new Promise(() => {}); });
      }
    } catch (e) { /* older Chrome */ }
    // closing or reloading the tab lets go of its lane right away
    W.addEventListener("pagehide", () => { try { if (SLOT && isOwner()) GM_deleteValue("owner_" + SLOT); } catch (e) { /* closing */ } });
    await lookLocks();
    if (/bsum=/.test(location.hash)) history.replaceState(null, "", location.pathname + location.search);   // from older factory pages
    migrate();
    heartbeat(); paint();
    await sleep(2500); heartbeat(); slotAt = 0;   // two tabs opened together: settle who has which lane
    if (st && isOwner()) {
      // back to the book's chat after a reload somewhere else
      if (["run", "limit", "retry"].includes(st.state) && st.started && !inBookChat(st) && !(realChat(st.chat) && (await goChat(st.chat)))) {
        again(st, "تبويب جيميناي انفتح من جديد");   // a temporary chat doesn't come back after a reload
      }
      if (st.state === "attach") { paint(); await attachAgain(); }
      else if (st.state === "needfiles") { st.state = "attach"; st.attachTries = 0; save(st); paint(); await attachAgain(); }
    }
    paint();
    setInterval(() => {
      if (st && st.state === "run" && st.started && !realChat(st.chat) && realChat(location.pathname) && inBookChat(st)) {
        st.chat = location.pathname;   // the new chat got its address after message 1
        save(st);
      }
      tick();
    }, TICK_MS);
    setInterval(() => { if (st && (st.state === "limit" || st.state === "retry")) paint(); }, 1000);
    GM_addValueChangeListener("job", () => { if (idle()) setTimeout(tick, 300); });
    GM_addValueChangeListener("books", () => { if (idle()) setTimeout(tick, 300); });
    GM_addValueChangeListener("core_ver", () => setTimeout(tick, 500));
  }
  if (typeof window !== "undefined") window.__bsumTest = { parseReset, isLimit, LIMIT_PLAIN, freeze: (sec) => onFreeze(sec), freezes: () => freezeSummary() };
  if (DEBUG) {
    const desc = (b) => b ? { tag: b.tagName, aria: b.getAttribute("aria-label"), text: (b.innerText || "").trim().slice(0, 40), icon: iconOf(b), tid: b.getAttribute("data-test-id") } : null;
    W.__bsum = {
      version: VERSION,
      // does Chrome report the page's long blocks to the tool? (a 1.2 s busy loop should show as one)
      fzProbe: async () => { let got = 0; const o = new PerformanceObserver((l) => { got += l.getEntries().length; }); o.observe({ type: "longtask" }); const t = performance.now(); while (performance.now() - t < 1200) { /* busy */ } await sleep(800); o.disconnect(); return { got, list: freezeSummary() }; },
      upd: () => ({ version: VERSION, site: siteVersion(), want: wantUpdate(), lanes: LANES.map((x) => { const o = ownerOf(x); return o ? x + ":" + (o.v || "<3.6") + ":" + Math.round((Date.now() - o.t) / 1000) + "s" : x + ":-"; }) }),
      limitNow: () => { const l = limitLinesNow().filter((x) => isLimit(x) && /\bresets?\b|يتجدد|يتصفر/i.test(x)); const r = parseReset(l.join("\n")); return { lines: l, reset: r ? new Date(r).toTimeString().slice(0, 5) : null }; },
      look: () => ({ path: location.pathname, fresh: freshChat(), editor: !!editor(), temp: tempState(), tempBtn: desc(tempButton()), newChatBtn: desc(newChatButton()), model: modelName(), modelBtn: desc(modelButton()), queries: $$("user-query").length, replies: responses().length, tempSaid }),
      newChat: (force) => newChat(force),
      tempOn: () => tempOn(),
      pickStrong: () => pickStrong(),
      menu: () => menuItems().map((i) => txtOf(i).slice(0, 60)),
      closeMenu: () => closeMenu(),
      attach: (n) => attachFiles(Array.from({ length: n || 1 }, (_, i) => ({ name: "bsum check - " + (i + 1) + ".txt", text: "=== PAGE 1 ===\ncheck " + (i + 1) + "\n" }))),
      count: (names) => attachedCount(names),
      typeText: (t) => typeText(t),
      grab: () => grabFile(responses()[responses().length - 1]),
      emptyBox: () => emptyBox([]),
      // a real part in this tab, as a lane would send it (go=false: just show the message and files)
      trial: async (k, go, extra) => {
        const b = bookList(true)[0];
        if (!b || !b.parts || !b.parts[k - 1]) return "no part " + k;
        const t = { id: b.id, parts: b.parts, chatStart: k, to: Math.min(k + CHAT_MAX - 1, b.parts.length), k, started: false, redo: false };
        let files = filesOf(b.id);
        files = chatFile(t, files);
        const msg = msgFor(t, b.parts[k - 1]) + (extra ? "\n\n" + extra : "");
        if (!go) return { target: b.parts[k - 1].target, pages: b.parts[k - 1].pages, msg, files: (files || []).map((f) => f.name + " " + f.text.length) };
        if (!(await newChat(true))) return "no new chat";
        if (!tempReady(t) && !(await tempOn())) return "no temp";
        await sleep(3000);
        if (!strongName(modelName()) && !(await pickStrong())) return "no model";
        await typeText(msg);
        if ((await attachFiles(files)) !== "ok") return "attach failed";
        for (let i = 0; i < 120 && uploading(); i++) await sleep(1000);
        await sleep(2000);
        return { sent: await typeAndSend(msg), model: modelName(), temp: tempState() };
      },
      // any text file and message, as a lane would send them (to try a new kind of message)
      trialText: async (name, text, msg) => {
        if (!(await newChat(true))) return "no new chat";
        if (!tempState() && !(await tempOn())) return "no temp";
        await sleep(3000);
        if (!strongName(modelName()) && !(await pickStrong())) return "no model";
        await typeText(msg);
        if ((await attachFiles([{ name, text }])) !== "ok") return "attach failed";
        for (let i = 0; i < 120 && uploading(); i++) await sleep(1000);
        await sleep(2000);
        return { sent: await typeAndSend(msg), model: modelName(), temp: tempState() };
      },
      last: () => { const r = responses()[responses().length - 1]; const t = unfence(fullText(r), r); return { busy: !!busy(), words: words(t), head: HEAD.test(t), tail: TAIL.test(t), start: t.slice(0, 200), end: t.slice(-300) }; },
      state: () => {
        const lane = (x) => { const l = loadLane(x); return l && { id: l.id, stem: l.stem, state: l.state, k: l.k, from: l.from, to: l.to, note: l.note, log: (l.log || []).slice(-8), stops: Object.entries(l.got || {}).filter(([, g]) => /\[\[\s*STOP/i.test(g.text || "")).map(([k, g]) => k + ": " + (/\[\[\s*STOP[\s\S]{0,300}/i.exec(g.text) || [""])[0]) }; };
        const list = bookList(true), job = list[0] || null, files = job ? filesOf(job.id) : null;
        return { a: lane("a"), b: lane("b"), c: lane("c"), d: lane("d"), role: SLOT ? role() : null, books: list.map((x) => ({ id: x.id, stem: x.stem, kind: kindOf(x), parts: x.parts.length })), book: job && { id: job.id, stem: job.stem, parts: (job.parts || []).length }, files: (files || []).map((f) => ({ name: f.name, len: f.text.length })) };
      },
      pages: (from, to) => {
        const b0 = bookList(true)[0], files = b0 ? filesOf(b0.id) : null;
        const out = [];
        for (const f of files || []) for (const piece of String(f.text).split(/(?==== PAGE \d+ ===)/)) { const m = /^=== PAGE (\d+) ===/.exec(piece); if (m && +m[1] >= from && +m[1] <= to) out.push(piece.slice(0, 600)); }
        return out;
      },
      prog: () => GM_listValues().filter((k) => k.startsWith("prog_")).map((k) => { try { const p = JSON.parse(GM_getValue(k, "{}")); return { stem: p.stem, state: p.state, k: p.k, n: p.n, note: String(p.note || "").slice(0, 400), stops: Object.entries(p.got || {}).filter(([, g]) => /\[\[\s*STOP|copyright|حقوق/i.test(g.text || "") && (g.text || "").length < 3000).map(([i, g]) => i + ": " + String(g.text).slice(0, 400)) }; } catch (e) { return k; } }),
      perf: () => {
        const t = (f) => { const a = performance.now(); let v; try { v = f(); } catch (e) { v = "err " + e.message; } return { ms: Math.round(performance.now() - a), v: typeof v === "string" ? v.length : (Array.isArray(v) ? v.length : !!v) }; };
        const last = () => responses()[responses().length - 1];
        const size = (k) => (GM_getValue(k, "") || "").length;
        return {
          nodes: document.getElementsByTagName("*").length, replies: responses().length,
          bodyText: t(() => document.body.innerText), pageLines: t(() => pageLines()), notice: t(() => notice(last(), false)),
          tempState: t(() => tempState()), tempButton: t(() => tempButton()), modelButton: t(() => modelButton()), busy: t(() => busy()),
          copyButton: t(() => last() && copyButton(last())), lastText: t(() => last() ? last().innerText : ""), composer: t(() => composer()),
          sizes: { lane_a: size("lane_a"), lane_b: size("lane_b"), book: size("book"), jobfiles: size("jobfiles"), progs: GM_listValues().filter((k) => k.startsWith("prog_")).map((k) => k + ":" + size(k)) },
        };
      },
    };
  }
  // the lab (Dec 31): a check tab opened with #bsum-check-lab does what another check tab asks, so a tab nobody looks at can be measured. Off everywhere else.
  if (DEBUG) {
    const chipLook = () => { const b = composer(); return b ? $$("*", b).filter((e) => !inHistory(e) && /chip|preview|upload|spinner|progress|attach|loading/i.test(String(e.className && e.className.baseVal != null ? e.className.baseVal : e.className) + e.tagName)).slice(0, 14).map((e) => e.tagName.toLowerCase() + "." + String(e.className && e.className.baseVal != null ? e.className.baseVal : e.className).slice(0, 70)).join(" > ") : "no box"; };
    const now = () => { const b = sendButton(); return "n" + attachedCount(["lab file - 1.txt"]) + " up" + (uploading() ? 1 : 0) + " s" + (b ? (b.disabled || b.getAttribute("aria-disabled") === "true" ? "off" : "on") : "-") + " an" + document.getAnimations().length; };
    const LABS = {
      probe: async () => {
        const o = { hidden: isHidden(), focus: document.hasFocus() }, d = document.createElement("div"); d.style.cssText = "position:fixed;left:0;top:0;width:10px;height:10px;opacity:1;transition:opacity .2s"; document.body.append(d);
        let fr = 0, nfr = 0, nt = 0; const F = () => { fr++; W.requestAnimationFrame(F); }; W.requestAnimationFrame(F);
        const I = document.createElement("iframe"); document.body.append(I); const iw = I.contentWindow, N = () => { nfr++; iw.requestAnimationFrame(N); }, NT = () => { nt++; iw.setTimeout(NT, 0); }; iw.requestAnimationFrame(N); NT();
        Object.assign(o, { io: 0, ro: 0, te: 0, af: 0, vt: 0, idle: 0 }); new W.IntersectionObserver(() => o.io++).observe(d); new W.ResizeObserver(() => o.ro++).observe(d);
        d.addEventListener("transitionend", () => o.te++); d.offsetWidth; d.style.opacity = "0.3"; d.style.width = "50px";
        const an = d.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200 }); an.finished.then(() => o.af++); an.onfinish = () => { o.aof = 1; };
        try { const v = document.startViewTransition(() => { o.vt++; }); v.finished.then(() => { o.vf = 1; }).catch((e) => { o.vf = e.name; }); } catch (e) { o.vt = e.message; }
        iw.requestIdleCallback(() => o.idle++);
        await sleep(5000); o.fr = fr; o.nfr = nfr; o.nt = nt; o.op = W.getComputedStyle(d).opacity; o.zone = Object.keys(W).filter((k) => /zone|ng/i.test(k)).slice(0, 8).join(" "); o.ng = (document.querySelector("[ng-version]") || { getAttribute: () => "" }).getAttribute("ng-version"); d.remove(); I.remove(); return o;
      },
      temp: async () => { const t = Date.now(), log = [], a = await newChat(true); log.push("new " + a + " " + (Date.now() - t)); const b = tempState() || await tempOn(); log.push("temp " + b + " " + (Date.now() - t) + " " + tempSaid); return log; },
      upload: async (size, shown) => {
        if (shown) tellShown();
        const log = [], t = Date.now(), say = (x) => log.push(((Date.now() - t) / 1000).toFixed(0) + ":" + x);
        await typeText("Reply with only the secret word written in the attached file. If no file is attached, reply NOFILE."); say("typed " + now());
        const text = "=== PAGE 1 ===\nThe secret word is ZEBRA" + Math.floor(1000 + Math.random() * 9000) + ".\n" + "lab words here ".repeat(Math.ceil((size || 20000) / 15)), ed = editor();
        const inp = $$("input[type=file]").filter((i) => !inHistory(i)), d = new DataTransfer(); d.items.add(new File([text], "lab file - 1.txt", { type: "text/plain" })); say("inputs " + inp.length);
        if (inp[0]) { inp[0].files = d.files; inp[0].dispatchEvent(new Event("change", { bubbles: true })); } else ed.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: d }));
        let last = ""; const wait = async (n) => { for (let i = 0; i < n; i++) { await sleep(1000); const x = now(); if (x !== last) { say(x); last = x; } if (/n1 up0 son/.test(x)) return true; } return false; };
        if (await wait(20)) return log;
        say(/ZEBRA\d+/.exec(text)[0]);
        say("net " + performance.getEntriesByType("resource").filter((r) => /upload|ProcessFile|batchexecute/i.test(r.name)).slice(-6).map((r) => (/upload/i.test(r.name) ? "upload" : (/rpcids.([^&]*)/.exec(r.name) || [0, "x"])[1]) + (r.responseEnd ? "" : "!") + ((performance.now() - r.startTime) / 1000 | 0)).join(","));
        return log;
        document.getAnimations().forEach((a) => { try { a.finish(); } catch (e) { try { a.cancel(); } catch (x) { /* */ } } }); say("nudge: animations"); if (await wait(4)) return log;
        for (const e of $$("*", composer())) { e.dispatchEvent(new AnimationEvent("animationend", { bubbles: true })); e.dispatchEvent(new TransitionEvent("transitionend", { bubbles: true })); } say("nudge: end events"); if (await wait(4)) return log;
        W.dispatchEvent(new Event("resize")); W.dispatchEvent(new Event("focus")); document.dispatchEvent(new Event("visibilitychange")); say("nudge: resize, focus"); if (await wait(4)) return log;
        ed.click(); ed.dispatchEvent(new InputEvent("input", { bubbles: true })); composer().dispatchEvent(new MouseEvent("mousemove", { bubbles: true })); say("nudge: click, input"); if (await wait(5)) return log;
        return log;
      },
      send: async () => { const r = await typeAndSend("Reply with only the secret word written in the attached file. If no file is attached, reply NOFILE."); const t = Date.now(); while (Date.now() - t < 25000 && (!responses().length || busy())) await sleep(500); const x = responses()[responses().length - 1]; return { r, q: $$("user-query").length, a: x ? fullText(x).slice(0, 80) : "", s: Date.now() - t }; },
      look: async () => ({ now: now(), chip: chipLook(), temp: tempState(), model: modelName(), hidden: isHidden() }),
      html: async (sel, from, n) => { const e = document.querySelector(sel); return e ? e.outerHTML.replace(/<!--[\s\S]*?-->/g, "").replace(/_ng(content|host)-[\w-]+(="")?/g, "").replace(/<svg[\s\S]*?<\/svg>/g, "<svg>").replace(/\s+/g, " ").slice(from || 0, (from || 0) + (n || 900)) : "none"; },
      buttons: async () => $$("button, [role=button]").filter((b) => !b.closest("#bsum-panel")).map((b) => (label(b).trim() || iconOf(b) || (b.innerText || "").trim()).slice(0, 28) + (b.getBoundingClientRect().width ? "" : "(0)")).join(" | "),
      anims: async () => document.getAnimations().map((a) => a.constructor.name + ":" + (a.animationName || a.transitionProperty || a.id) + ":" + a.playState + ":" + (a.pending ? "p" : "") + ":" + (a.effect && a.effect.target ? a.effect.target.tagName.toLowerCase() + "." + String(a.effect.target.className && a.effect.target.className.baseVal != null ? a.effect.target.className.baseVal : a.effect.target.className).slice(0, 40) : "") + ":" + (a.effect ? a.effect.getComputedTiming().endTime : "")).join(" | "),
      mods: async () => performance.getEntriesByType("resource").filter((r) => /_\/js|\/m=/.test(r.name)).map((r) => (/\/m=([^/?]*)/.exec(r.name) || [0, "?"])[1].slice(0, 60) + "@" + Math.round(r.startTime / 1000)).join(" "),
      trial: (size) => { const w = "ZEBRA" + Math.floor(1000 + Math.random() * 9000); return W.__bsum.trialText("lab book - 1.txt", "=== PAGE 1 ===\nThe secret word is " + w + ".\n" + "lab words here ".repeat(Math.ceil((size || 20000) / 15)), "Reply with only the secret word written in the attached file. If no file is attached, reply NOFILE.").then((x) => [w, x, attachSaid, $$("user-query [data-test-id=uploaded-file]").length]); },
      reload: async () => { setTimeout(() => location.reload(), 500); return "reloading"; },
    };
    const LAB = /bsum-check-lab/.test(location.href) || sessionStorage.getItem("bsum_lab") === "1";
    if (LAB) {
      sessionStorage.setItem("bsum_lab", "1"); GM_setValue("lab_res", JSON.stringify({ id: "hello", t: Date.now(), hidden: isHidden() }));
      let last = GM_getValue("lab_cmd", ""), running = false;
      setInterval(async () => {
        const c = GM_getValue("lab_cmd", ""); if (!c || c === last || running) return; last = c; running = true;
        const q = JSON.parse(c); let out;
        try { out = await LABS[q.code](...(q.args || [])); } catch (e) { out = "ERR " + (e && e.stack || e); }
        GM_setValue("lab_res", JSON.stringify({ id: q.id, t: Date.now(), hidden: isHidden(), out })); running = false;
      }, 400);
    } else W.__bsum.lab = async (code, ms, ...args) => { const id = Math.random().toString(36).slice(2); GM_setValue("lab_cmd", JSON.stringify({ id, code, args })); const t = Date.now(); while (Date.now() - t < (ms || 40000)) { await sleep(300); const r = GM_getValue("lab_res", ""); if (r && JSON.parse(r).id === id) return JSON.parse(r); } return "no answer: " + GM_getValue("lab_res", "").slice(0, 200); };
    W.__bsum.owners = () => LANES.map((x) => { const o = ownerOf(x) || {}; return x + ":" + (o.h ? "hidden" : "shown") + " " + (o.st || "") + " " + Math.round((Date.now() - (o.t || 0)) / 1000) + "s"; }).join(", ");
  }
  mount();
};
