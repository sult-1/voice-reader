// ==UserScript==
// @name         ملخص الكتب - إرسال تلقائي لجيميناي
// @namespace    book-summarizer
// @version      2.0
// @description  يوصل صفحة «ملخّص الكتب» بجيميناي: يرفق ملفات الكتاب، يرسل الرسائل وحدة ورا الثانية، ويرجّع الردود للصفحة. ما ينزّل شيء في التنزيلات.
// @match        https://gemini.google.com/*
// @match        https://sult-1.github.io/voice-reader/summarizer/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_addValueChangeListener
// @grant        unsafeWindow
// @sandbox      JavaScript
// @run-at       document-idle
// @updateURL    https://sult-1.github.io/voice-reader/summarizer/gemini-auto.user.js
// @downloadURL  https://sult-1.github.io/voice-reader/summarizer/gemini-auto.user.js
// ==/UserScript==

/*
 Two halves, one script:
 - On the summary page it only passes messages: the page hands it a job (the
   plan messages and the book's text files), and it hands back every reply.
 - In Gemini it picks up the job, attaches the text files to a new chat, sends
   message 1, waits for each reply, copies it with Gemini's own copy button (so
   equations stay LaTeX), checks it, asks once for a redo if it is short or cut,
   and sends the next. Every reply goes straight back to the summary page.
 Nothing is downloaded and nothing leaves this browser except the chat itself.
*/
(function () {
  "use strict";
  const VERSION = "2.0";
  const W = typeof unsafeWindow !== "undefined" ? unsafeWindow : window;
  const sendEvt = (name, detail) => document.dispatchEvent(new CustomEvent(name, { detail: typeof detail === "string" ? detail : JSON.stringify(detail) }));

  // =================================================== the summary page ==
  if (location.hostname !== "gemini.google.com") {
    document.documentElement.dataset.bsumBridge = VERSION;
    const push = (id) => { const v = GM_getValue("prog_" + id, null); if (v) sendEvt("bsum:progress", v); };
    document.addEventListener("bsum:send", (e) => {
      const job = JSON.parse(e.detail);
      GM_setValue("job", JSON.stringify(job));
    });
    document.addEventListener("bsum:pull", () => { for (const k of GM_listValues()) if (k.startsWith("prog_")) push(k.slice(5)); });
    document.addEventListener("bsum:forget", (e) => { GM_deleteValue("prog_" + e.detail); });
    GM_addValueChangeListener("last", (name, old, val) => { if (val) push(String(val).split("|")[0]); });
    sendEvt("bsum:ready", VERSION);
    return;
  }

  // ============================================================= gemini ==
  const TICK_MS = 10000;
  const MIN_SHARE = 0.85;         // a reply under 85% of its target gets one redo
  const SLOW_NOTE_MIN = 40;
  const KEY = "bsum_run_v2";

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
  const busy = () => $$("button").some((b) => /stop|إيقاف|ايقاف/i.test(label(b)) || iconOf(b) === "stop");
  function copyButton(resp) {
    const bs = $$("button", resp);
    return bs.find((b) => /^(copy|نسخ)$/i.test((b.getAttribute("aria-label") || "").trim())) || bs.find((b) => iconOf(b) === "copy");
  }
  const editor = () => document.querySelector("rich-textarea .ql-editor, rich-textarea [contenteditable='true'], [contenteditable='true'][role='textbox']");
  const sendButton = () => $$("button").find((b) => /send|إرسال|ارسال/i.test(label(b)) || iconOf(b) === "send");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ----------------------------------------------------------- checking --
  const MATH = /\$\$[\s\S]+?\$\$|\$[^$\n]+?\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)/g;
  const WORD = /[\p{L}\p{M}]{2,}/gu;
  const words = (t) => ((t || "").replace(MATH, " ").match(WORD) || []).length;
  const HEAD = /\[\[\s*PART\s+(\d+)\s*\|/i;
  const TAIL = /\[\[\s*END\s+PART\s+(\d+)\s*\|/i;
  const STOP = /\[\[\s*STOP/i;
  function judge(text, part) {
    const h = HEAD.exec(text || "");
    const w = words(text);
    const problems = [];
    if (!h) problems.push("ما فيه سطر بداية الجزء");
    else if (+h[1] !== part.index) problems.push("رقم الجزء غلط (" + h[1] + ")");
    if (!TAIL.test(text || "")) problems.push("ما فيه سطر النهاية");
    if (STOP.test(text || "")) problems.push("جيميناي وقف");
    if (w < part.target * MIN_SHARE) problems.push("قصير: " + w + " من " + part.target + " كلمة");
    return { ok: problems.length === 0, words: w, problems, pct: Math.round(100 * w / Math.max(1, part.target)) };
  }

  // -------------------------------------------------------------- state --
  const load = () => { try { return JSON.parse(GM_getValue(KEY, "null")); } catch (e) { return null; } };
  let st = load();
  function save(s) {
    GM_setValue(KEY, JSON.stringify(s));
    publish(s);
  }
  // the summary page reads this
  function publish(s) {
    if (!s || !s.id) return;
    const got = {};
    for (const [k, v] of Object.entries(s.got || {})) got[k] = { text: v.text, words: v.words, pct: v.pct, ok: v.ok };
    GM_setValue("prog_" + s.id, JSON.stringify({ id: s.id, stem: s.stem, state: s.state, note: s.note || "", k: s.k, n: s.parts.length, got, t: Date.now() }));
    GM_setValue("last", s.id + "|" + Date.now());
  }
  const allText = (s) => Object.keys(s.got).map(Number).sort((a, b) => a - b).map((i) => s.got[i].text.trim()).join("\n\n") + "\n";

  async function typeAndSend(text) {
    const ed = editor();
    if (!ed) return false;
    ed.focus();
    document.execCommand("selectAll", false, null);
    document.execCommand("insertText", false, text);
    await sleep(1200);
    const b = sendButton();
    if (!b || b.disabled || b.getAttribute("aria-disabled") === "true") return false;
    b.click();
    return true;
  }

  // --------------------------------------------------------- attaching --
  // Gemini takes files from its own upload input, a drop, or a paste. We try
  // each and look for the file names in the page; if none works the user
  // attaches them from their folder and presses one button.
  const attached = (names) => { const t = document.body.innerText; return names.filter((n) => t.includes(n) || t.includes(n.replace(/\.txt$/, ""))).length; };
  async function waitFor(names, ms) {
    for (let t = 0; t < ms; t += 500) { if (attached(names) >= names.length) return true; await sleep(500); }
    return attached(names) > 0;
  }
  async function attachFiles(files) {
    const names = files.map((f) => f.name);
    const dt = () => { const d = new DataTransfer(); for (const f of files) d.items.add(new File([f.text], f.name, { type: "text/plain" })); return d; };
    for (let t = 0; t < 30 && !editor(); t++) await sleep(1000);
    const ed = editor();
    if (!ed) return false;
    // 1. a file input already in the page
    const inp = $$("input[type=file]").find((i) => i.multiple || true);
    if (inp) {
      try { inp.files = dt().files; inp.dispatchEvent(new Event("change", { bubbles: true })); } catch (e) { /* next */ }
      if (await waitFor(names, 6000)) return waitFor(names, 20000);
    }
    // 2. drop on the input box
    const box = ed.closest("rich-textarea") || ed;
    const target = box.parentElement || box;
    try {
      const d = dt();
      for (const type of ["dragenter", "dragover"]) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: d }));
      await sleep(400);
      const r = target.getBoundingClientRect();
      const over = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) || target;
      over.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: d }));
    } catch (e) { /* next */ }
    if (await waitFor(names, 6000)) return waitFor(names, 20000);
    // 3. paste
    try { ed.focus(); ed.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt() })); } catch (e) { /* give up */ }
    if (await waitFor(names, 6000)) return waitFor(names, 20000);
    return false;
  }

  // ------------------------------------------------------------- runner --
  let working = false;
  async function tick() {
    if (working || !st || st.state !== "run") return;
    working = true;
    try { await step(); } catch (e) { note("خطأ: " + e.message); } finally { working = false; }
    paint();
  }

  async function step() {
    const s = st;
    const part = s.parts[s.k - 1];
    if (s.phase === "send") {
      const msg = s.redo ? part.redo : part.message;
      const before = responses().length;
      if (await typeAndSend(msg)) {
        Object.assign(s, { phase: "wait", before, sentAt: Date.now(), idle: 0 });
        note((s.redo ? "أرسلت طلب إعادة الجزء " : "أرسلت الجزء ") + s.k);
      } else note("أنتظر زر الإرسال (يمكن الملفات لسا ترتفع)");
      return save(s);
    }
    if (s.phase === "wait") {
      const r = responses()[s.before];
      const mins = Math.round((Date.now() - s.sentAt) / 60000);
      if (!r || busy() || !copyButton(r)) {
        s.idle = 0;
        note("جيميناي يكتب الجزء " + s.k + " (" + mins + " دقيقة)" + (mins > SLOW_NOTE_MIN ? "، متأخر بس أنتظره" : ""));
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
      const text = captured != null ? captured : (r ? r.innerText : "");
      const j = judge(text, part);
      const prev = s.got[s.k];
      if (!prev || j.words > prev.words || j.ok) s.got[s.k] = { text, words: j.words, pct: j.pct, ok: j.ok, redo: !!s.redo };
      s.log.push({ k: s.k, redo: !!s.redo, words: j.words, pct: j.pct, problems: j.problems });
      if (!j.ok && !s.redo) {
        Object.assign(s, { redo: true, phase: "send" });
        note("الجزء " + s.k + ": " + j.problems.join("، ") + ". أطلب إعادته");
        return save(s);
      }
      const best = s.got[s.k];
      if (!j.ok && (!HEAD.test(best.text) || best.words < part.target * 0.5)) {
        s.state = "paused";
        note("وقفت عند الجزء " + s.k + ": " + j.problems.join("، ") + ". اضغط «كمّل» يرسله مرة ثانية");
        Object.assign(s, { redo: false, phase: "send" });
        return save(s);
      }
      if (s.k >= s.parts.length) {
        s.state = "done";
        note("خلص. الردود رجعت لصفحة الملخص، والملخص ينبني هناك لحاله.");
        document.title = "✓ " + document.title;
        return save(s);
      }
      Object.assign(s, { k: s.k + 1, redo: false, phase: "send" });
      return save(s);
    }
  }

  // --------------------------------------------------------------- jobs --
  async function takeJob() {
    const want = (location.hash.match(/bsum=([\w-]+)/) || [])[1];
    for (let t = 0; t < 60; t++) {
      let job = null;
      try { job = JSON.parse(GM_getValue("job", "null")); } catch (e) { job = null; }
      if (job && !job.claimed && (job.id === want || (!want && Date.now() - job.created < 10 * 60000))) {
        job.claimed = true;
        GM_setValue("job", JSON.stringify({ id: job.id, stem: job.stem, claimed: true, created: job.created }));
        if (want) history.replaceState(null, "", location.pathname + location.search);
        return job;
      }
      if (!want) return null;
      await sleep(1000);
    }
    return null;
  }

  async function begin(job) {
    st = { id: job.id, stem: job.stem, parts: job.parts, files: job.files.map((f) => f.name), k: 1, redo: false, phase: "send",
      state: "attach", got: {}, log: [], chat: location.pathname, started: Date.now() };
    note("أرفق ملفات الكتاب…");
    save(st); paint();
    if (location.pathname !== "/app" && location.pathname !== "/app/") {
      note("افتح محادثة جديدة في جيميناي، بعدين اضغط «ابدأ».");
      st.state = "needfiles"; save(st); paint();
      return;
    }
    const ok = await attachFiles(job.files);
    if (ok) {
      st.state = "run";
      note("أرفقت الملفات. أبدأ بالجزء 1");
      save(st); paint(); tick();
    } else {
      st.state = "needfiles";
      note("ما قدرت أرفق الملفات لحالي.");
      save(st); paint();
    }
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
      const text = captured != null ? captured : rs[i].innerText;
      const h = HEAD.exec(text);
      if (h) got[+h[1]] = { text, words: words(text) };
    }
    const found = Object.keys(got).length;
    if (!found) { note("ما لقيت ردود فيها [[PART ...]] في هالمحادثة"); return paint(); }
    const id = "collect-" + stem.trim();
    GM_setValue("prog_" + id, JSON.stringify({ id, stem: stem.trim(), state: "collected", note: "", got, t: Date.now() }));
    GM_setValue("last", id + "|" + Date.now());
    note("رجّعت " + found + " أجزاء لصفحة الملخص (الأجزاء " + Object.keys(got).join("، ") + ").");
    paint();
  }

  // ----------------------------------------------------------------- UI --
  let msg = "";
  function note(t) { msg = t; if (st) st.note = t; }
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
  function paint() {
    body.replaceChildren();
    line("ملخص الكتاب", "font-weight:bold");
    if (st && st.stem) {
      const done = Object.keys(st.got || {}).length;
      line(st.stem + ": " + done + " من " + st.parts.length + " جزء. " + (st.note || msg || ""));
    } else line(msg || "ابدأ من صفحة «ملخّص الكتب»: اضغط «ابدأ في جيميناي» هناك.");
    if (st && st.state === "needfiles") {
      line("أرفق الملفات بنفسك: اضغط + تحت مربع الكتابة ← «رفع ملفات»، وروح لمجلد الملخصات ← «الأجزاء» ← «" + st.stem + "»، واختر الملفات اللي تنتهي بـ ‎- 1.txt‎ إلى ‎- " + st.files.length + ".txt‎ (" + st.files.length + " ملفات). بعدين اضغط «رفعتها، ابدأ».", "margin-top:6px;opacity:.9");
      body.appendChild(btn("رفعتها، ابدأ", () => { st.state = "run"; st.chat = location.pathname; note("أبدأ بالجزء 1"); save(st); paint(); tick(); }));
      body.appendChild(btn("إلغاء", () => { st.state = "stopped"; save(st); paint(); }));
    }
    if (st && st.log && st.log.length) line(st.log.slice(-3).map((x) => "الجزء " + x.k + (x.redo ? " (إعادة)" : "") + ": " + x.pct + "%").join(" | "), "opacity:.75;margin-top:4px");
    if (!st || st.state === "done" || st.state === "stopped") {
      body.appendChild(btn("اجمع الردود", collect));
      if (st && Object.keys(st.got || {}).length) body.appendChild(btn("انسخ الردود", () => { navigator.clipboard.writeText(allText(st)); note("نسختها. الصقها في صفحة الملخص ← «الصق الردود يدوياً»"); paint(); }));
    } else if (st.state === "run") {
      body.appendChild(btn("إيقاف", () => { st.state = "paused"; note("موقف. اضغط كمّل"); save(st); paint(); }));
    } else if (st.state === "paused") {
      body.appendChild(btn("كمّل", () => { st.state = "run"; save(st); paint(); tick(); }));
      body.appendChild(btn("انسخ الردود", () => { navigator.clipboard.writeText(allText(st)); note("نسختها."); paint(); }));
      body.appendChild(btn("إلغاء", () => { if (confirm("ألغي هالتلخيص؟ الأجزاء اللي خلصت باقية في صفحة الملخص وفي المحادثة.")) { st.state = "stopped"; save(st); paint(); } }));
    }
  }

  async function mount() {
    if (!document.body) return setTimeout(mount, 500);
    document.body.appendChild(box);
    if (st && st.state === "run" && st.chat && st.chat !== "/app" && location.pathname !== st.chat) {
      st.state = "paused";
      note("التلخيص شغال في محادثة ثانية. ارجع لها واضغط كمّل");
      save(st);
    }
    if (st && st.state === "attach") { st.state = "needfiles"; save(st); }
    paint();
    const job = await takeJob();
    if (job) {
      if (st && st.state === "run" && !confirm("فيه تلخيص شغال («" + st.stem + "»). أوقفه وأبدأ «" + job.stem + "»؟")) return;
      await begin(job);
    }
    setInterval(() => {
      if (st && st.state === "run" && (st.chat === "/app" || st.chat === "/app/") && location.pathname.startsWith("/app/") && location.pathname.length > 6) {
        st.chat = location.pathname;   // the new chat got its address after message 1
        save(st);
      }
      tick();
    }, TICK_MS);
  }
  mount();
})();
