// Chrome slows the timers of a page in a hidden tab or a minimized window, down to one step a minute. The
// timers of a worker are not slowed, so while this page is out of sight its waits run there too.
const T = window.setTimeout.bind(window), C = window.clearTimeout.bind(window), held = new Map();
let worker = null, id = 1e9;
try {
  const w = new Worker(URL.createObjectURL(new Blob(["onmessage=function(e){var d=e.data;setTimeout(function(){postMessage(d[0])},d[1])}"], { type: "text/javascript" })));
  w.onmessage = (e) => { if (e.data === 0) { worker = w; return; } const f = held.get(e.data); if (f) f.go(); };
  w.onerror = () => { worker = null; };
  w.postMessage([0, 0]);
  window.setTimeout = (fn, ms, ...a) => {
    if (typeof fn !== "function" || !worker) return T(fn, ms, ...a);
    const n = ++id, go = () => { const f = held.get(n); if (!f) return; held.delete(n); C(f.t); fn(...a); };
    held.set(n, { go, t: T(go, ms) }); worker.postMessage([n, ms || 0]); return n;
  };
  window.clearTimeout = (n) => { const f = held.get(n); if (f) { held.delete(n); C(f.t); } else C(n); };
} catch (e) { /* plain timers */ }
