// ==UserScript==
// @name         لوحة الأسهم - جسر البيانات
// @namespace    stock-board
// @version      2.0.0
// @description  يخلي «لوحة الأسهم» تقرأ الأسعار والأوبشنز والأخبار. هذا محمّل صغير ثابت: كل مرة تفتح اللوحة يجيب آخر نسخة من الجسر من الموقع، فالتحديثات توصلك بتحديث الصفحة بس. يقرأ بس: ما يرسل أي أمر لأي موقع.
// @match        https://sult-1.github.io/voice-reader/stocks/*
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @connect      sult-1.github.io
// @connect      raw.githubusercontent.com
// @connect      query1.finance.yahoo.com
// @connect      query2.finance.yahoo.com
// @connect      fc.yahoo.com
// @connect      feeds.finance.yahoo.com
// @connect      finviz.com
// @connect      news.google.com
// @connect      www.barchart.com
// @connect      api.nasdaq.com
// @connect      *
// @require      https://sult-1.github.io/voice-reader/stocks/bridge-core.js
// @run-at       document-start
// @updateURL    https://sult-1.github.io/voice-reader/stocks/bridge.user.js
// @downloadURL  https://sult-1.github.io/voice-reader/stocks/bridge.user.js
// ==/UserScript==

/*
 This loader is meant never to change. On every page load it fetches the current bridge
 (bridge-core.js) from the site, keeps a copy, and runs it. Order: the fresh copy from the site;
 if the site can't be reached, the copy kept from last time; if this browser won't run fetched
 code, the copy Tampermonkey downloaded with @require.
*/
(function () {
  "use strict";
  const LOADER = "2.0";
  const URLS = ["https://sult-1.github.io/voice-reader/stocks/bridge-core.js",
    "https://raw.githubusercontent.com/sult-1/voice-reader/main/stocks/bridge-core.js"];
  const required = typeof sbridgeCore === "function" ? sbridgeCore : null;   // from @require
  const looksRight = (t) => typeof t === "string" && t.length > 500 && t.includes("var sbridgeCore = function");
  function get(url) {
    return new Promise((done) => {
      const t = setTimeout(() => done(null), 10000);
      try {
        GM_xmlhttpRequest({ method: "GET", url: url + "?t=" + Date.now(), nocache: true, timeout: 9000, anonymous: true,
          onload: (r) => { clearTimeout(t); done(r.status === 200 && looksRight(r.responseText) ? r.responseText : null); },
          onerror: () => { clearTimeout(t); done(null); }, ontimeout: () => { clearTimeout(t); done(null); } });
      } catch (e) { clearTimeout(t); done(null); }
    });
  }
  function compile(code) {
    try { const fn = new Function(code + "\n;return sbridgeCore;")(); if (typeof fn === "function") return fn; } catch (e) { /* next */ }
    try { const fn = (0, eval)("(function(){" + code + "\n;return sbridgeCore;})")(); if (typeof fn === "function") return fn; } catch (e) { /* next */ }
    return null;
  }
  (async () => {
    let code = null;
    for (const u of URLS) { code = await get(u); if (code) break; }
    if (code) { try { GM_setValue("core", code); } catch (e) { /* keep going */ } }
    else { try { code = GM_getValue("core", null); } catch (e) { code = null; } }
    const fn = (code && compile(code)) || required;
    if (fn) fn(GM_xmlhttpRequest, LOADER);
  })();
})();
