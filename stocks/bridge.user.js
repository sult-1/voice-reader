// ==UserScript==
// @name         لوحة الأسهم - جسر البيانات
// @namespace    stock-board
// @version      1.1.0
// @description  يخلي «لوحة الأسهم» تقرأ الأسعار والأوبشنز والأخبار من ياهو وفينفيز وقوقل نيوز. يقرأ بس: ما يرسل أي أمر لأي موقع، وما يشتغل إلا على صفحة اللوحة.
// @match        https://sult-1.github.io/voice-reader/stocks/*
// @grant        GM_xmlhttpRequest
// @connect      query1.finance.yahoo.com
// @connect      query2.finance.yahoo.com
// @connect      fc.yahoo.com
// @connect      feeds.finance.yahoo.com
// @connect      finviz.com
// @connect      news.google.com
// @connect      www.barchart.com
// @connect      api.nasdaq.com
// @connect      *
// @run-at       document-start
// @updateURL    https://sult-1.github.io/voice-reader/stocks/bridge.user.js
// @downloadURL  https://sult-1.github.io/voice-reader/stocks/bridge.user.js
// ==/UserScript==

/*
 The board page asks with window.postMessage({sbridge:"get", id, url, article}) and gets back
 {sbridge:"res", id, status, text}. Only GET, only https. Market sites are on the list below;
 any other site only for an article title, and then without cookies. Yahoo gets its own
 cookies because its option chains need them; nothing else does.
*/
(function () {
  "use strict";
  const V = "1.1";
  const DATA = ["query1.finance.yahoo.com", "query2.finance.yahoo.com", "fc.yahoo.com", "feeds.finance.yahoo.com",
    "finviz.com", "news.google.com", "www.barchart.com", "api.nasdaq.com"];
  const YAHOO = /(^|\.)yahoo\.com$/;
  const say = (m) => window.postMessage(Object.assign({ sbridge: "x" }, m), location.origin);
  say({ sbridge: "hello", v: V });
  window.addEventListener("message", (e) => {
    const d = e.data;
    // only messages from the board page itself (Tampermonkey's sandbox wraps window, so e.source can't be compared with it)
    if (e.origin !== location.origin || !d || typeof d !== "object") return;
    if (d.sbridge === "ping") return say({ sbridge: "hello", v: V });
    if (d.sbridge !== "get") return;
    let u;
    try { u = new URL(d.url); } catch (err) { return say({ sbridge: "res", id: d.id, status: 0, text: "bad url" }); }
    const listed = DATA.includes(u.hostname);
    if (u.protocol !== "https:" || (!listed && !d.article)) return say({ sbridge: "res", id: d.id, status: 0, text: "not allowed" });
    GM_xmlhttpRequest({
      method: "GET", url: u.href, timeout: 25000,
      anonymous: !(listed && YAHOO.test(u.hostname)),
      headers: { "Accept": "*/*" },
      onload: (r) => say({ sbridge: "res", id: d.id, status: r.status, text: r.responseText }),
      onerror: () => say({ sbridge: "res", id: d.id, status: 0, text: "network" }),
      ontimeout: () => say({ sbridge: "res", id: d.id, status: 0, text: "timeout" }),
    });
  });
})();
