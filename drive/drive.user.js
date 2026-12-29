// ==UserScript==
// @name         مصنع الكتب - توصيل الدرايف
// @namespace    book-drive
// @version      1.0.0
// @description  يرفع ملخص كل كتاب وصوته من «مصنع الكتب» إلى مجلد «الكتب النهائية» في الدرايف، في تبويب يفتحه المصنع ويسكره لحاله. محمّل صغير ثابت: التحديثات توصلك لحالها. ما يشتغل في تبويبات الدرايف اللي تفتحها أنت، وما يحذف شي.
// @match        https://sult-1.github.io/voice-reader/summarizer/*
// @match        https://drive.google.com/drive/*
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_addValueChangeListener
// @grant        GM_removeValueChangeListener
// @grant        GM_openInTab
// @grant        window.close
// @grant        unsafeWindow
// @connect      sult-1.github.io
// @connect      raw.githubusercontent.com
// @require      https://sult-1.github.io/voice-reader/drive/drive-core.js
// @noframes
// @sandbox      JavaScript
// @run-at       document-start
// @updateURL    https://sult-1.github.io/voice-reader/drive/drive.user.js
// @downloadURL  https://sult-1.github.io/voice-reader/drive/drive.user.js
// ==/UserScript==

/*
 This loader is meant never to change. On the factory page, and in the one Drive tab the factory
 itself opens, it fetches the current drive-core.js, keeps a copy and runs it. In every other
 Drive tab it stops on the lines below and does nothing.
*/
(function () {
  "use strict";
  try { if (window.self !== window.top) return; } catch (e) { return; }
  if (location.hostname === "drive.google.com") {
    let mine = false;
    try {
      const first = (performance.getEntriesByType("navigation")[0] || {}).name || "";
      if (/bookfactory/.test(location.href) || /bookfactory/.test(first)) sessionStorage.setItem("fd_tab", "1");
      mine = sessionStorage.getItem("fd_tab") === "1";
    } catch (e) { /* no storage: not ours */ }
    if (!mine) return;
  }
  const LOADER = "1.0";
  const URLS = ["https://sult-1.github.io/voice-reader/drive/drive-core.js",
    "https://raw.githubusercontent.com/sult-1/voice-reader/main/drive/drive-core.js"];
  const W = typeof unsafeWindow !== "undefined" ? unsafeWindow : window;
  const required = typeof factoryDriveCore === "function" ? factoryDriveCore : null;   // from @require
  const looksRight = (t) => typeof t === "string" && t.length > 2000 && t.includes("var factoryDriveCore = function");
  const GM = { xhr: GM_xmlhttpRequest, set: GM_setValue, get: GM_getValue, del: GM_deleteValue, list: GM_listValues, on: GM_addValueChangeListener, off: GM_removeValueChangeListener, open: GM_openInTab, close: () => window.close(), W, LOADER };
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
    const wrapped = code + "\n;return factoryDriveCore;";
    const tries = [
      () => new Function(wrapped)(),
      () => (0, eval)("(function(){" + wrapped + "\n})")(),
      () => { const tt = window.trustedTypes || W.trustedTypes; const p = tt.createPolicy("factory-drive-loader", { createScript: (s) => s }); return (0, eval)(p.createScript("(function(){" + wrapped + "\n})"))(); },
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
