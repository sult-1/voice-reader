// ==UserScript==
// @name         ملخص الكتب - إرسال تلقائي لجيميناي
// @namespace    book-summarizer
// @version      3.0.0
// @description  يوصل «مصنع الكتب» بجيميناي. هذا محمّل صغير ثابت: كل مرة تفتح جيميناي أو المصنع يجيب آخر نسخة من الأداة من الموقع، فالتحديثات توصلك بدون ما تلصق شيء.
// @match        https://gemini.google.com/*
// @match        https://sult-1.github.io/voice-reader/summarizer/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_addValueChangeListener
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      sult-1.github.io
// @connect      raw.githubusercontent.com
// @require      https://sult-1.github.io/voice-reader/summarizer/gemini-core.js
// @sandbox      JavaScript
// @run-at       document-idle
// @updateURL    https://sult-1.github.io/voice-reader/summarizer/gemini-auto.user.js
// @downloadURL  https://sult-1.github.io/voice-reader/summarizer/gemini-auto.user.js
// ==/UserScript==

/*
 This loader is meant never to change. On every page load it fetches the
 current tool (gemini-core.js) from the site, keeps a copy, and runs it.
 Order: the fresh copy from the site; if the site can't be reached, the copy
 kept from last time; if this browser won't run fetched code at all, the copy
 Tampermonkey itself downloaded with @require (that one only renews when
 Tampermonkey checks for updates).
*/
(function () {
  "use strict";
  const LOADER = "3.0";
  const URLS = ["https://sult-1.github.io/voice-reader/summarizer/gemini-core.js",
    "https://raw.githubusercontent.com/sult-1/voice-reader/main/summarizer/gemini-core.js"];
  const W = typeof unsafeWindow !== "undefined" ? unsafeWindow : window;
  const api = [GM_setValue, GM_getValue, GM_deleteValue, GM_listValues, GM_addValueChangeListener, W];
  const ARGS = "GM_setValue,GM_getValue,GM_deleteValue,GM_listValues,GM_addValueChangeListener,unsafeWindow,BSUM_LOAD";
  const required = typeof bsumCore === "function" ? bsumCore : null;   // from @require
  const looksRight = (t) => typeof t === "string" && t.length > 5000 && t.includes("var bsumCore = function");

  function get(url) {
    return new Promise((done) => {
      const t = setTimeout(() => done(null), 12000);
      const ok = (x) => { clearTimeout(t); done(looksRight(x) ? x : null); };
      try {
        GM_xmlhttpRequest({ method: "GET", url: url + "?t=" + Date.now(), nocache: true, timeout: 11000,
          onload: (r) => ok(r.status === 200 ? r.responseText : null), onerror: () => ok(null), ontimeout: () => ok(null) });
      } catch (e) { ok(null); }
    });
  }
  /** Turn the core's text into its function, without running it. */
  function compile(code) {
    const wrapped = code + "\n;return bsumCore;";
    const tries = [
      () => new Function(wrapped)(),
      () => (0, eval)("(function(){" + wrapped + "\n})")(),
      () => {   // pages that demand Trusted Types for scripts
        const tt = (typeof window !== "undefined" && window.trustedTypes) || (W && W.trustedTypes);
        const p = tt.createPolicy("bsum-loader", { createScript: (s) => s });
        return (0, eval)(p.createScript("(function(){" + wrapped + "\n})"))();
      },
    ];
    let last = null;
    for (const f of tries) {
      try { const fn = f(); if (typeof fn === "function") return { fn }; } catch (e) { last = e; }
    }
    return { err: last };
  }
  function warn(text) {
    const show = () => {
      if (!document.body) return setTimeout(show, 500);
      const b = document.createElement("div");
      b.dir = "rtl";
      b.style.cssText = "position:fixed;bottom:16px;left:16px;z-index:99999;background:#7a1c1c;color:#fff;font:13px system-ui,sans-serif;padding:10px 12px;border-radius:10px;max-width:360px";
      b.textContent = text;
      document.body.appendChild(b);
    };
    show();
  }

  (async () => {
    const tried = [];
    let fresh = null;
    for (const u of URLS) { fresh = await get(u); if (fresh) break; }
    if (fresh) {
      const c = compile(fresh);
      if (c.fn) { try { GM_setValue("core_code", fresh); } catch (e) { /* keep going */ } return c.fn(...api, { mode: "fresh", loader: LOADER }); }
      tried.push("ما قدر يشغّل النسخة الجديدة: " + (c.err && c.err.message));
    } else tried.push("ما وصل للموقع");
    const kept = GM_getValue("core_code", null);
    if (!fresh && looksRight(kept)) {
      const c = compile(kept);
      if (c.fn) return c.fn(...api, { mode: "cached", loader: LOADER });
      tried.push("ما قدر يشغّل النسخة المحفوظة: " + (c.err && c.err.message));
    }
    if (required) return required(...api, { mode: "require", loader: LOADER, why: tried.join(" | ") });
    warn("أداة مصنع الكتب ما اشتغلت. " + tried.join(" | ") + ". صوّر هالمربع وأرسله.");
  })();
})();
