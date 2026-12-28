// ==UserScript==
// @name         باحث الكتب - الوصلة
// @namespace    book-finder
// @version      1.0.0
// @description  توصل صفحة «باحث الكتب» بجيميناي، وتقرأ صفحات الكتب عشان تتأكد إنها مجانية وكاملة. محمّل صغير ثابت: التحديثات توصلك بتحديث الصفحة بس. ما تلمس تبويبات المصنع ولا محادثاتك، وما ترسل حساباتك لأي موقع.
// @match        https://sult-1.github.io/voice-reader/finder/*
// @match        https://gemini.google.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_addValueChangeListener
// @grant        GM_removeValueChangeListener
// @grant        GM_setClipboard
// @grant        GM_openInTab
// @grant        window.close
// @grant        unsafeWindow
// @connect      sult-1.github.io
// @connect      raw.githubusercontent.com
// @connect      directory.doabooks.org
// @connect      library.oapen.org
// @connect      openstax.org
// @connect      link.springer.com
// @connect      arxiv.org
// @connect      edu
// @connect      org
// @connect      com
// @connect      net
// @connect      io
// @connect      gov
// @connect      uk
// @connect      de
// @connect      ch
// @connect      ca
// @connect      au
// @connect      *
// @require      https://sult-1.github.io/voice-reader/finder/finder-core.js
// @sandbox      JavaScript
// @run-at       document-idle
// @updateURL    https://sult-1.github.io/voice-reader/finder/finder.user.js
// @downloadURL  https://sult-1.github.io/voice-reader/finder/finder.user.js
// ==/UserScript==

/*
 This loader is meant never to change. On the finder page, and in the one Gemini tab the finder
 itself opens, it fetches the current finder-core.js, keeps a copy and runs it. In every other
 Gemini tab (the book factory's, his own chats) it stops on the first line below and does nothing.
*/
(function () {
  "use strict";
  try { if (window.self !== window.top) return; } catch (e) { return; }
  if (location.hostname === "gemini.google.com") {
    let mine = false;
    try {
      if (/bookfinder/.test(location.hash)) sessionStorage.setItem("bf_tab", "1");
      mine = sessionStorage.getItem("bf_tab") === "1";
    } catch (e) { /* no storage: not ours */ }
    if (!mine) return;
  }
  const LOADER = "1.0";
  const URLS = ["https://sult-1.github.io/voice-reader/finder/finder-core.js",
    "https://raw.githubusercontent.com/sult-1/voice-reader/main/finder/finder-core.js"];
  const W = typeof unsafeWindow !== "undefined" ? unsafeWindow : window;
  const required = typeof bookFinderCore === "function" ? bookFinderCore : null;   // from @require
  const looksRight = (t) => typeof t === "string" && t.length > 2000 && t.includes("var bookFinderCore = function");
  const GM = { xhr: GM_xmlhttpRequest, set: GM_setValue, get: GM_getValue, del: GM_deleteValue, list: GM_listValues, on: GM_addValueChangeListener, off: GM_removeValueChangeListener, clip: GM_setClipboard, open: GM_openInTab, close: () => window.close(), W, LOADER };
  function get(url) {
    return new Promise((done) => {
      const t = setTimeout(() => done(null), 12000);
      const ok = (x) => { clearTimeout(t); done(looksRight(x) ? x : null); };
      try {
        GM_xmlhttpRequest({ method: "GET", url: url + "?t=" + Date.now(), nocache: true, anonymous: true, timeout: 11000,
          onload: (r) => ok(r.status === 200 ? r.responseText : null), onerror: () => ok(null), ontimeout: () => ok(null) });
      } catch (e) { ok(null); }
    });
  }
  function compile(code) {
    const wrapped = code + "\n;return bookFinderCore;";
    const tries = [
      () => new Function(wrapped)(),
      () => (0, eval)("(function(){" + wrapped + "\n})")(),
      () => { const tt = window.trustedTypes || W.trustedTypes; const p = tt.createPolicy("bookfinder-loader", { createScript: (s) => s }); return (0, eval)(p.createScript("(function(){" + wrapped + "\n})"))(); },
    ];
    for (const f of tries) { try { const fn = f(); if (typeof fn === "function") return fn; } catch (e) { /* next */ } }
    return null;
  }
  (async () => {
    let code = null;
    for (const u of URLS) { code = await get(u); if (code) break; }
    if (code) { try { GM_setValue("core", code); } catch (e) { /* keep going */ } }
    else code = GM_getValue("core", null);
    const fn = (code && compile(code)) || required;
    if (fn) fn(GM);
  })();
})();
