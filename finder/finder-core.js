// The book finder's helper. The small loader in Tampermonkey (finder.user.js) downloads this file
// on every page load and runs it, so a fix here reaches him by refreshing. It runs in two places:
//  - on the finder page: reads a book's page or a piece of its PDF for the page (GET only, without
//    his cookies), and passes one message at a time to Gemini;
//  - in the one Gemini tab the finder opened (sessionStorage bf_tab): sends that message in a
//    temporary chat with Neon or Helium, waits for the reply, hands it back.
// It never runs in the factory's Gemini tabs or his own, and shares no storage with the factory.
var bookFinderCore = function (GM) {
  "use strict";
  const V = "1.10";
  const GEMINI = "https://gemini.google.com/app#bsum-check-bookfinder";   // "bsum-check" keeps the factory's tool from taking this tab for its books
  const jget = (k) => { try { return JSON.parse(GM.get(k, "null")); } catch (e) { return null; } };
  const jset = (k, v) => GM.set(k, JSON.stringify(v));

  // ====================================================== the finder page ==
  if (location.hostname !== "gemini.google.com") {
    const say = (m, move) => window.postMessage(Object.assign({ bf: "x" }, m), location.origin, move || []);
    const hello = () => say({ bf: "hello", v: V, loader: GM.LOADER });
    let tab = null;
    const shut = () => { try { if (tab && !tab.closed) tab.close(); } catch (x) { /* it closes itself */ } tab = null; };
    const alive = () => Date.now() - (+GM.get("beat", 0) || 0) < 15000;
    window.addEventListener("message", (e) => {
      const d = e.data;
      if (e.origin !== location.origin || !d || typeof d !== "object") return;
      if (d.bf === "ping") return hello();
      if (d.bf === "peek") return say({ bf: "peeked", beat: Date.now() - (+GM.get("beat", 0) || 0), dbg: GM.get("dbg", ""), note: GM.get("note", ""), job: !!jget("job"), pulse: Date.now() - (+GM.get("pulse", 0) || 0) });
      if (d.bf === "get") {
        let u; try { u = new URL(d.url); } catch (err) { return say({ bf: "res", id: d.id, status: 0, err: "bad url" }); }
        if (!/^https?:$/.test(u.protocol)) return say({ bf: "res", id: d.id, status: 0, err: "bad url" });
        const headers = { Accept: d.accept || "text/html,application/pdf,application/json;q=0.9,*/*;q=0.8" };
        if (d.range) headers.Range = "bytes=" + d.range[0] + "-" + d.range[1];
        let over = false;
        const end = (m, buf) => { if (over) return; over = true; clearTimeout(t); say(Object.assign({ bf: "res", id: d.id }, m, buf ? { buf } : {})); };
        const t = setTimeout(() => { end({ status: 0, err: "timeout" }); try { req && req.abort && req.abort(); } catch (x) { /* done */ } }, (d.timeout || 40000) + 2000);
        let req = null;
        try {
          req = GM.xhr({ method: "GET", url: u.href, anonymous: true, responseType: "arraybuffer", timeout: d.timeout || 40000, headers,
            onprogress: (p) => { if (p.loaded > (d.max || 160e6)) { end({ status: 0, err: "big" }); try { req.abort(); } catch (x) { /* done */ } } },
            onload: (r) => end({ status: r.status, url: r.finalUrl || u.href, headers: String(r.responseHeaders || "").slice(0, 4000) }, r.response instanceof ArrayBuffer ? r.response : (r.response && r.response.byteLength != null ? new Uint8Array(r.response).slice().buffer : null)),
            onerror: () => end({ status: 0, err: "network" }), ontimeout: () => end({ status: 0, err: "timeout" }), onabort: () => end({ status: 0, err: "abort" }) });
        } catch (x) { end({ status: 0, err: String(x && x.message || x) }); }
        return;
      }
      if (d.bf === "ask") {
        GM.del("reply"); GM.del("note"); GM.del("bye");
        jset("job", { id: d.id, text: d.text, t: Date.now() });
        if (!alive()) { shut(); tab = GM.open(GEMINI, { active: false, insert: true, setParent: true }); }   // the last one went to sleep: it doesn't stay beside the new one
        return;
      }
      if (d.bf === "stop") { GM.del("job"); GM.set("bye", Date.now()); setTimeout(shut, 1500); }
    });
    GM.on("reply", (k, o, v) => { if (v) { const r = jget("reply"); if (r) say({ bf: "reply", id: r.id, text: r.text, err: r.err, until: r.until, model: r.model }); } });
    GM.on("dbg", (k, o, v) => { if (v) say({ bf: "dbg", text: String(v) }); });
    GM.on("note", (k, o, v) => { if (v) say({ bf: "note", text: String(v) }); });
    // Chrome slows a tab in the background; a stored value changing still reaches it at once.
    try {
      const w = new Worker(URL.createObjectURL(new Blob(["setInterval(function(){postMessage(1)},2000)"], { type: "text/javascript" })));
      w.onmessage = () => { if (jget("job")) GM.set("pulse", Date.now()); };
    } catch (e) { setInterval(() => { if (jget("job")) GM.set("pulse", Date.now()); }, 2000); }
    hello();
    return;
  }

  // ================================================== our own Gemini tab ==
  const W = GM.W || window;
  const NT = window.setTimeout.bind(window);
  const due = new Map(); let seq = 0, worker = null;
  // This tab opens in the background, where Chrome slows a page's own timers to one a minute. A
  // worker's timers keep time, and a held lock keeps Chrome from freezing the tab.
  try {
    let url = URL.createObjectURL(new Blob(["onmessage=function(e){var d=e.data;setTimeout(function(){postMessage(d[0])},d[1])}"], { type: "text/javascript" }));
    try { const tt = window.trustedTypes || W.trustedTypes; if (tt) url = tt.createPolicy("bookfinder-timer", { createScriptURL: (u) => u }).createScriptURL(url); } catch (e) { /* plain address */ }
    const w = new Worker(url);
    w.onmessage = (e) => { if (e.data === 0) { worker = w; return; } if (e.data === -1) { w.postMessage([-1, 3000]); return tick(); } const f = due.get(e.data); if (f) f.run(); };
    w.onerror = () => { worker = null; };
    w.postMessage([0, 0]); w.postMessage([-1, 3000]);
  } catch (e) { worker = null; }
  try { if (navigator.locks) navigator.locks.request("bookfinder-gemini-" + Math.random().toString(36).slice(2), () => new Promise(() => {})); } catch (e) { /* older Chrome */ }
  // 1.9 (Dec 29): in a tab nobody looks at, Chrome gives no animation frames and lets a chain of timers move one step
  // a minute. Gemini sends a message through a chain of about ten «setTimeout 0», so the press on Send led nowhere until
  // the tab was shown. In such a tab only, its short waits and frames go through page messages, which are not slowed.
  try {
    const st0 = W.setTimeout.bind(W), ct0 = W.clearTimeout.bind(W), raf = W.requestAnimationFrame.bind(W), caf = W.cancelAnimationFrame.bind(W);
    const held = new Map(), frames = new Map(), line = [], ch = new MessageChannel();
    let hid = 1e9, asked = 0;
    // shown = Chrome says so and a frame asked for a second ago came (a tab can call itself visible and get none)
    const watched = () => { if (document.hidden) return false; const now = Date.now(); if (!asked) { asked = now; raf(() => { asked = 0; }); } return now - asked < 1000; };
    ch.port1.onmessage = () => { const f = line.shift(); if (f) f(); };
    const bucket = (max) => { let left = max, since = 0; return (fn) => { const now = Date.now(); if (now - since > 1000) { since = now; left = max; } if (left-- > 0) { line.push(fn); ch.port2.postMessage(0); } else later(fn, 50); }; };
    const soon = bucket(400), frameSoon = bucket(30);   // a loop on the page can't keep the processor busy
    W.setTimeout = (cb, ms, ...a) => {
      if (typeof cb !== "function" || watched()) return st0(cb, ms, ...a);
      const id = ++hid, go = () => { const n = held.get(id); if (n == null) return; held.delete(id); ct0(n); cb.apply(W, a); };
      held.set(id, st0(go, ms));
      if (!(ms > 20)) soon(go); else later(go, ms);
      return id;
    };
    W.clearTimeout = (id) => { const n = held.get(id); if (n != null) { held.delete(id); ct0(n); } else ct0(id); };
    W.requestAnimationFrame = (cb) => {
      const id = ++hid, go = () => { const o = frames.get(id); if (!o) return; frames.delete(id); caf(o.n); cb(W.performance.now()); };
      frames.set(id, { n: raf(go), at: Date.now(), go });
      if (!watched()) frameSoon(go);
      return id;
    };
    W.cancelAnimationFrame = (id) => { const o = frames.get(id); if (o) { caf(o.n); frames.delete(id); } else caf(id); };
    // asked for while the tab was shown, and then it was not
    const late = () => { const now = Date.now(); for (const o of [...frames.values()]) if (now - o.at > 120) try { o.go(); } catch (e) { console.error(e); } later(late, 60); };
    NT(late, 0);
  } catch (e) { /* the tab works when it is shown */ }
  const later = (fn, ms) => { const id = ++seq; const run = () => { if (due.delete(id)) fn(); }; due.set(id, { at: Date.now() + ms, run }); NT(run, ms); if (worker) worker.postMessage([id, ms]); };
  GM.on("pulse", () => { const n = Date.now(); for (const f of [...due.values()]) if (f.at <= n) f.run(); tick(); });
  const sleep = (ms) => new Promise((r) => later(r, ms));
  async function until(fn, ms, step) { const end = Date.now() + ms; for (;;) { let v = null; try { v = fn(); } catch (e) { v = null; } if (v) return v; if (Date.now() > end) return null; await sleep(step || 400); } }

  const $$ = (s, r) => [...(r || document).querySelectorAll(s)];
  const label = (b) => (b.getAttribute("aria-label") || "") + " " + (b.getAttribute("mattooltip") || "");
  const iconOf = (b) => { const m = b.querySelector("mat-icon"); return m ? (m.getAttribute("fonticon") || m.textContent || "").trim() : ""; };
  const shown = (e) => e.getClientRects().length !== 0;
  const outside = (e) => !e.closest("#bf-panel, #bsum-panel, user-query, model-response");
  const replies = () => $$("model-response");
  const busy = () => $$("button").some((b) => outside(b) && (/\bstop\b|إيقاف|ايقاف/i.test(label(b)) || iconOf(b) === "stop"));
  const editor = () => document.querySelector("rich-textarea .ql-editor, rich-textarea [contenteditable='true'], [contenteditable='true'][role='textbox']");
  const edText = () => { const e = editor(); return e ? (e.innerText || "").trim() : ""; };
  const isSend = (b) => outside(b) && ((/send|إرسال|ارسال/i.test(label(b)) && !/feedback|ملاحظات|share|مشاركة/i.test(label(b))) || iconOf(b) === "send" || /\bsend-button\b/.test(b.className || ""));
  const fresh = () => !/\/app\/[^/?#]+/.test(location.pathname) && !$$("user-query").length && !replies().length;

  function newChatButton() {
    const all = $$("[data-test-id], button, a, [role=button]").filter(outside);
    const plain = (b) => /^(new chat|محادثة جديدة|دردشة جديدة)$/i.test((b.getAttribute("aria-label") || "").trim()) || /^(new chat|محادثة جديدة|دردشة جديدة)$/i.test((b.innerText || "").trim());
    return all.find((b) => plain(b) && shown(b)) || all.find((b) => /new[-_]?chat/i.test(b.getAttribute("data-test-id") || "")) || all.find(plain)
      || all.find((b) => b.tagName === "A" && /^(https:\/\/gemini\.google\.com)?\/app\/?$/.test(b.getAttribute("href") || ""));
  }
  const tempBtn = () => $$("button").find((b) => b.closest("temp-chat-button") || /gemini_chat_temp/.test(iconOf(b)) || /turn (on|off) temporary chat/i.test(label(b)));
  const tempOn = () => $$("button").some((b) => /turn off temporary chat/i.test(label(b))) || $$("h1, h2, p, span, div").some((e) => !e.children.length && outside(e) && !e.closest("button, [role=tooltip], .cdk-overlay-container") && shown(e) && /just stopping by|temporary chats? (?:don.t|do not|won.t)|المحادثات المؤقتة لا/i.test(e.textContent || ""));
  async function openChat() {
    dbg("worker " + !!worker + ", hidden " + document.hidden);
    // Gemini builds its page late in a tab nobody has looked at yet: give it time, then ask to be shown once
    if (!(await until(editor, 25000))) return "ما فتح جيميناي (يمكن يبي تسجيل دخول)";
    if (!fresh()) { const b = newChatButton(); if (!b) return "ما لقيت زر المحادثة الجديدة"; b.click(); if (!(await until(() => fresh() && editor(), 15000))) return "المحادثة الجديدة ما فتحت"; await sleep(1200); }
    dbg("editor yes, fresh " + fresh());
    if (!tempOn()) { const b = await until(tempBtn, 10000); if (b) { dbg("temp button"); b.click(); await until(tempOn, 8000); await sleep(1000); } }
    dbg("temp " + tempOn() + ", hidden " + document.hidden);
    return tempOn() ? null : "ما قدرت أشغل المحادثة العابرة";
  }
  const GOOD = /\b(neon|helium)\b/i;
  const picker = () => $$("button").find((b) => b.getAttribute("data-test-id") === "bard-mode-menu-button" || /mode picker/i.test(b.getAttribute("aria-label") || ""));
  const words = (e) => (e.innerText || e.textContent || "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\s+/g, " ").trim();
  const modelNow = () => { const b = picker(); return b ? words(b) + " " + (b.getAttribute("aria-label") || "") : ""; };
  // the side list has menu items of its own, always there: only items naming a model we want count
  const items = () => $$("[role=menuitem], [role=menuitemradio], [role=option], .mat-mdc-menu-item, bard-mode-list-button").filter((e) => outside(e) && shown(e) && !e.closest("nav, side-navigation, bard-sidenav, conversations-list, [role=navigation]") && GOOD.test(words(e).slice(0, 80)));
  const shut = () => { const bd = document.querySelector(".cdk-overlay-backdrop"); if (bd) bd.click(); };
  async function pickModel() {   // Neon first (it analyses better), then Helium
    const b = await until(picker, 8000);
    if (!b) return "ما لقيت قائمة الموديل";
    if (/\bneon\b/i.test(modelNow())) return null;
    b.click();
    await until(() => items().length, 6000);
    const off = (i) => i.disabled || i.getAttribute("aria-disabled") === "true" || /limit reached|resets? at|unavailable|upgrade/i.test(words(i));
    const list = items();
    // with the limit reached Gemini takes both names out of the list and only says when it resets (1.10, Dec 30)
    if (!list.length) { const l = pageSays(/\bresets?\b.{0,24}\d{1,2}:\d{2}/i) || pageSays(LIMIT); shut(); return l ? "LIMIT " + l : "ما لقيت Neon ولا Helium في القائمة"; }
    const pick = list.find((i) => /neon/i.test(words(i)) && !off(i)) || list.find((i) => !off(i));
    if (!pick) { const said = list.map(words).join(" | "); shut(); return "LIMIT " + said; }
    pick.click();
    await until(() => GOOD.test(modelNow()), 5000);
    if (items().length) shut();
    await sleep(400);
    return GOOD.test(modelNow()) ? null : "الموديل ما تبدّل لـNeon ولا Helium";
  }
  async function send(text) {
    dbg("typing, hidden " + document.hidden);
    const ed = editor(); if (!ed) return false;
    ed.focus();
    document.execCommand("selectAll", false, null);
    document.execCommand("insertText", false, text);
    await sleep(1000);
    if (edText().length < Math.min(200, text.length / 2)) return false;
    dbg("typed " + edText().length);
    const asked = $$("user-query").length;
    // gone = the question shows, the box is empty, or Gemini is writing. A long message can take a while to
    // show in a background tab, so the button is never pressed again once any of these is seen.
    const gone = () => $$("user-query").length > asked || edText().length < 20 || busy();
    for (let i = 0; i < 6; i++) {
      if (gone()) return true;
      const b = $$("button").filter(isSend).find(shown) || $$("button").find(isSend);
      dbg("send " + i + ": " + (b ? label(b).trim() + (b.disabled || b.getAttribute("aria-disabled") === "true" ? " off" : " on") : "no button") + ", box " + edText().length + ", asked " + $$("user-query").length + ", busy " + busy());
      if (b && !b.disabled && b.getAttribute("aria-disabled") !== "true") { if (i % 2) { const k = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }; ed.focus(); ed.dispatchEvent(new KeyboardEvent("keydown", k)); ed.dispatchEvent(new KeyboardEvent("keyup", k)); } else b.click(); if (await until(gone, 8000)) return true; }
      await sleep(700);
    }
    return false;
  }
  const LIMIT = /(?:reached|hit|exceeded)\b[^.\n]{0,40}\blimit|\blimit reached|\blimit\b[^.\n]{0,30}\bresets?\b|وصلت[^.\n]{0,25}حد/i;
  const ERR = /something went wrong|an error occurred|couldn.t (?:generate|complete)|حدث خطأ|حصل خطأ/i;
  const pageSays = (rx) => { for (const l of (document.body.innerText || "").split("\n")) if (l.length < 300 && rx.test(l)) return l.trim(); return null; };
  function resetTime(t) {
    let m = /(\d{1,2}):(\d{2})\s*(am|pm)?/i.exec(t || ""); if (!m) return Date.now() + 30 * 60000;
    let h = +m[1]; if (/pm/i.test(m[3] || "") && h < 12) h += 12; if (/am/i.test(m[3] || "") && h === 12) h = 0;
    const d = new Date(); d.setHours(h, +m[2], 0, 0); if (d <= new Date()) d.setDate(d.getDate() + 1);
    return +d + 60000;
  }
  function textOf(r) {
    const code = $$("pre", r).map((p) => (p.querySelector("code") || p).textContent || "").filter((t) => t.trim());
    const all = code.join("\n");
    return all.length > 40 ? all : (r.innerText || "");
  }

  const box = document.createElement("div");
  box.id = "bf-panel"; box.dir = "rtl";
  box.style.cssText = "position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:99999;background:#14323a;color:#fff;font:13px system-ui,sans-serif;padding:8px 14px;border-radius:10px;max-width:420px";
  const dbg = (t) => GM.set("dbg", Date.now() + " " + t);
  const note = (t) => { box.textContent = "باحث الكتب " + V + ": " + t; GM.set("note", t); };
  document.body.appendChild(box);
  box.textContent = "باحث الكتب " + V + ": هذا تبويبه، وينقفل لحاله إذا خلص";

  let working = false, last = null;
  const answer = (id, m) => { const j = jget("job"); if (j && j.id === id) { GM.del("job"); jset("reply", Object.assign({ id, t: Date.now() }, m)); } };
  async function run(job) {
    note("أفتح محادثة عابرة");
    let bad = await openChat();
    if (bad) {   // a fresh load of our own tab gets it going again; three times at most
      const j = jget("job"); if (!j || j.id !== job.id) return;
      if ((j.n || 0) < 3) { j.n = (j.n || 0) + 1; jset("job", j); dbg("reload " + j.n + ": " + bad); history.replaceState(history.state, "", "/app#bsum-check-bookfinder"); await sleep(300); location.reload(); await sleep(60000); return; }
      return answer(job.id, { err: bad });
    }
    bad = await pickModel();
    if (bad && /^LIMIT/.test(bad)) return answer(job.id, { err: "limit", until: resetTime(bad) });
    if (bad) return answer(job.id, { err: bad });
    const model = (GOOD.exec(modelNow()) || [""])[0];
    if (!(await send(job.text))) { const l = pageSays(LIMIT); return answer(job.id, l ? { err: "limit", until: resetTime(l) } : { err: "الرسالة ما انرسلت" }); }
    note("جيميناي (" + model + ") يبحث ويكتب");
    const start = Date.now(); let prev = "", since = Date.now();
    for (;;) {
      await sleep(1500);
      const j = jget("job"); if (!j || j.id !== job.id) return;   // stopped from the page
      const r = replies().pop(), t = r ? textOf(r) : "";
      if (t !== prev) { prev = t; since = Date.now(); }
      const still = Date.now() - since;
      if (!busy() && t.length > 40 && still > 6000) return answer(job.id, { text: t, model });
      if (!busy() && still > 25000) {
        const l = pageSays(LIMIT); if (l) return answer(job.id, { err: "limit", until: resetTime(l) });
        const e = pageSays(ERR); if (e || still > 90000) return answer(job.id, { err: e || "جيميناي ما رد" });
      }
      if (Date.now() - start > 12 * 60000) return answer(job.id, t.length > 200 ? { text: t, model } : { err: "جيميناي طوّل" });
    }
  }
  async function tick() {
    GM.set("beat", Date.now());
    if (working) return;
    const j = jget("job");
    if (!j || j.id === last) return;
    working = true; last = j.id;
    try { await run(j); } catch (e) { answer(j.id, { err: String(e && e.message || e) }); }
    working = false;
  }
  GM.on("job", () => tick());
  GM.on("bye", (k, o, v) => { if (v) { GM.set("beat", 0); try { GM.close(); } catch (e) { /* stays open */ } } });
  setInterval(tick, 3000);
  W.addEventListener("pagehide", () => { try { GM.set("beat", 0); } catch (e) { /* closing */ } });
  tick();
};
