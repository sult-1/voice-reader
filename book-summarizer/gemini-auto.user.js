// ==UserScript==
// @name         ملخص الكتب - إرسال تلقائي لجيميناي
// @namespace    book-summarizer
// @version      1.2
// @description  يرسل رسائل الخطة لجيميناي وحدة ورا الثانية، يفحص كل رد، ويحفظ الردود كلها في ملف واحد في التنزيلات.
// @match        https://gemini.google.com/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

/*
 How it works
 - "ابدأ": pick the plan file the tool wrote ("<book> - خطة جيميناي.json"),
   with the book's text files already attached in a new chat. It sends
   message 1, waits for each reply to finish, copies it with Gemini's own
   copy button (so equations stay as LaTeX), checks it, and sends the next.
   A reply that is short, cut or has no part lines gets one redo message.
   At the end every part is saved, in order, as "<book> - ردود جيميناي.txt"
   in Downloads. That name can't match any of your own files, and if it
   exists the browser adds " (1)"; nothing in Downloads is overwritten.
 - "اجمع الردود": in a chat that is already finished, copies every reply that
   has a [[PART ...]] line and saves them the same way (newest copy of a part wins).
 Everything stays in this browser tab. Nothing is sent anywhere but the chat.
*/
(function () {
  "use strict";
  const KEY = "bsum_run_v1";
  const TICK_MS = 10000;
  const MIN_SHARE = 0.85;         // a reply under 85% of its target gets one redo
  const SLOW_NOTE_MIN = 40;       // say so when a reply takes longer than this

  // ------------------------------------------------------------ clipboard --
  let captured = null;
  const clip = navigator.clipboard;
  if (clip && !clip.__bsum) {
    const origText = clip.writeText && clip.writeText.bind(clip);
    const origWrite = clip.write && clip.write.bind(clip);
    if (origText) clip.writeText = function (t) { captured = String(t); return origText(t).catch(() => {}); };
    if (origWrite) clip.write = async function (items) {
      try {
        for (const it of items) {
          if (it.types && it.types.includes("text/plain")) {
            captured = await (await it.getType("text/plain")).text();
          }
        }
      } catch (e) { /* keep going */ }
      return origWrite(items).catch(() => {});
    };
    clip.__bsum = true;
  }

  // ----------------------------------------------------------------- page --
  const $$ = (sel, root) => [...(root || document).querySelectorAll(sel)];
  const responses = () => $$("model-response");
  const iconOf = (b) => { const m = b.querySelector("mat-icon"); return m ? (m.getAttribute("fonticon") || m.textContent || "").trim() : ""; };
  const label = (b) => (b.getAttribute("aria-label") || "") + " " + (b.getAttribute("mattooltip") || "");
  function busy() {
    return $$("button").some(b => /stop|إيقاف|ايقاف/i.test(label(b)) || iconOf(b) === "stop");
  }
  function copyButton(resp) {
    const bs = $$("button", resp);
    return bs.find(b => /^(copy|نسخ)$/i.test((b.getAttribute("aria-label") || "").trim())) ||
           bs.find(b => iconOf(b) === "copy");
  }
  function editor() { return document.querySelector("rich-textarea .ql-editor, rich-textarea [contenteditable='true']"); }
  function sendButton() {
    return $$("button").find(b => /send|إرسال|ارسال/i.test(label(b)) || iconOf(b) === "send");
  }

  // ------------------------------------------------------------- checking --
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

  // ---------------------------------------------------------------- state --
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || "null"); } catch (e) { return null; } };
  const save = (s) => localStorage.setItem(KEY, JSON.stringify(s));
  let st = load();

  function download(name, text) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 5000);
  }

  const outName = (stem) => stem + " - ردود جيميناي.txt";

  function saveAll(s) {
    const idx = Object.keys(s.got).map(Number).sort((a, b) => a - b);
    download(outName(s.stem), idx.map(i => s.got[i].text.trim()).join("\n\n") + "\n");
  }

  async function send(text) {
    const ed = editor();
    if (!ed) return false;
    ed.focus();
    document.execCommand("selectAll", false, null);
    document.execCommand("insertText", false, text);
    await new Promise(r => setTimeout(r, 1200));
    const b = sendButton();
    if (!b || b.disabled || b.getAttribute("aria-disabled") === "true") return false;
    b.click();
    return true;
  }

  // --------------------------------------------------------------- runner --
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
      if (await send(msg)) {
        Object.assign(s, { phase: "wait", before, sentAt: Date.now(), idle: 0 });
        note((s.redo ? "أرسلت طلب إعادة الجزء " : "أرسلت الجزء ") + s.k);
      } else {
        note("أنتظر زر الإرسال (يمكن الملفات لسا ترتفع)");
      }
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
        saveAll(s);
        note("خلص. حفظت «" + outName(s.stem) + "» في التنزيلات. أفلت الكتاب على build.bat");
        document.title = "✓ " + document.title;
        return save(s);
      }
      Object.assign(s, { k: s.k + 1, redo: false, phase: "send" });
      return save(s);
    }
  }

  // ----------------------------------------------------- collect existing --
  async function collect(stem) {
    const got = {};
    const rs = responses();
    for (let i = 0; i < rs.length; i++) {
      note("أنسخ الرد " + (i + 1) + " من " + rs.length);
      paint();
      const b = copyButton(rs[i]);
      captured = null;
      if (b) { b.click(); await new Promise(r => setTimeout(r, 1500)); }
      const text = captured != null ? captured : rs[i].innerText;
      const h = HEAD.exec(text);
      if (h) got[+h[1]] = { text, words: words(text) };      // newer reply of a part wins
    }
    const found = Object.keys(got).length;
    if (!found) { note("ما لقيت ردود فيها [[PART ...]] في هالمحادثة"); paint(); return; }
    // A book split over two chats: keep what was collected before, this chat wins.
    const ck = "bsum_collect_" + stem;
    let all = {};
    try { all = JSON.parse(localStorage.getItem(ck) || "{}"); } catch (e) { all = {}; }
    Object.assign(all, got);
    try { localStorage.setItem(ck, JSON.stringify(all)); } catch (e) { /* too big to keep: save this chat only */ }
    saveAll({ stem, got: all });
    const idx = Object.keys(all).map(Number).sort((a, b) => a - b);
    note("لقيت " + found + " جزء هنا. حفظت الأجزاء " + idx.join("، ") + " في «" + outName(stem) + "» في التنزيلات");
    paint();
  }

  // ------------------------------------------------------------------- UI --
  let msg = "";
  function note(t) { msg = t; if (st) { st.note = t; } }

  const box = document.createElement("div");
  box.dir = "rtl";
  box.style.cssText = "position:fixed;bottom:16px;left:16px;z-index:99999;background:#1f1f1f;color:#fff;" +
    "font:13px system-ui,sans-serif;padding:10px 12px;border-radius:10px;box-shadow:0 2px 10px #0006;max-width:340px";
  const picker = document.createElement("input");
  picker.type = "file";
  picker.accept = ".json";
  picker.style.display = "none";
  box.appendChild(picker);
  const body = document.createElement("div");
  box.appendChild(body);
  let pickFor = "start";

  function btn(text, fn) {
    const b = document.createElement("button");
    b.textContent = text;
    b.style.cssText = "margin:6px 0 0 6px;padding:4px 10px;border-radius:6px;border:0;cursor:pointer;background:#8ab4f8;color:#000";
    b.onclick = fn;
    return b;
  }

  function paint() {
    body.replaceChildren();
    const title = document.createElement("div");
    title.style.fontWeight = "bold";
    title.textContent = "ملخص الكتاب";
    body.appendChild(title);
    const line = document.createElement("div");
    line.style.marginTop = "4px";
    if (st && st.stem) {
      const done = Object.keys(st.got || {}).length;
      line.textContent = st.stem + ": " + done + " من " + st.parts.length + " جزء. " + (st.note || msg || "");
    } else {
      line.textContent = msg || "أرفق ملفات مجلد «ملفات لجيميناي» في محادثة جديدة، بعدين اضغط ابدأ واختر ملف الخطة.";
    }
    body.appendChild(line);
    if (st && st.log && st.log.length) {
      const last = st.log.slice(-3).map(x => "الجزء " + x.k + (x.redo ? " (إعادة)" : "") + ": " + x.pct + "%").join(" | ");
      const l2 = document.createElement("div");
      l2.style.cssText = "opacity:.75;margin-top:4px";
      l2.textContent = last;
      body.appendChild(l2);
    }
    if (!st || st.state === "done" || st.state === "stopped") {
      body.appendChild(btn("ابدأ", () => { pickFor = "start"; picker.value = ""; picker.click(); }));
      body.appendChild(btn("اجمع الردود", () => {
        const stem = (st && st.stem) || prompt("اسم الكتاب بالضبط (بدون .pdf):", "");
        if (stem) collect(stem.trim());
      }));
      if (st && st.state === "done") body.appendChild(btn("احفظ الملف مرة ثانية", () => saveAll(st)));
    } else if (st.state === "run") {
      body.appendChild(btn("إيقاف", () => { st.state = "paused"; note("موقف. اضغط كمّل"); save(st); paint(); }));
    } else if (st.state === "paused") {
      body.appendChild(btn("كمّل", () => { st.state = "run"; save(st); paint(); tick(); }));
      body.appendChild(btn("احفظ اللي خلص", () => saveAll(st)));
      body.appendChild(btn("إلغاء", () => { if (confirm("ألغي هالتلخيص؟ الأجزاء اللي خلصت تنحذف من الأداة (تبقى في المحادثة).")) { st.state = "stopped"; save(st); paint(); } }));
    }
  }

  picker.onchange = async () => {
    const f = picker.files[0];
    if (!f) return;
    let plan;
    try { plan = JSON.parse(await f.text()); } catch (e) { note("هذا مو ملف الخطة"); return paint(); }
    if (!plan || !plan.stem || !Array.isArray(plan.parts) || !plan.parts.length) { note("هذا مو ملف الخطة"); return paint(); }
    st = { stem: plan.stem, parts: plan.parts, k: 1, redo: false, phase: "send", state: "run",
           got: {}, log: [], chat: location.pathname, started: Date.now() };
    note("أبدأ بالجزء 1");
    save(st);
    paint();
    tick();
  };

  function mount() {
    if (!document.body) return setTimeout(mount, 500);
    document.body.appendChild(box);
    if (st && st.state === "run" && st.chat && st.chat !== "/app" && location.pathname !== st.chat) {
      st.state = "paused";
      note("التلخيص شغال في محادثة ثانية. ارجع لها واضغط كمّل");
      save(st);
    }
    paint();
    setInterval(() => {
      if (st && st.state === "run" && st.chat === "/app" && location.pathname.startsWith("/app/")) {
        st.chat = location.pathname;   // the new chat got its address after message 1
        save(st);
      }
      tick();
    }, TICK_MS);
  }
  mount();
})();
