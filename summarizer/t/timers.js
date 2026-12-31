// Timers that keep time when the page sits in the background.
// Chrome slows the timers of a hidden tab (down to about once a minute), but
// not the timers inside a worker. Every wait goes to a small worker; a plain
// timer backs each one, so nothing hangs if the worker can't start.
const NATIVE_T = window.setTimeout.bind(window), NATIVE_C = window.clearTimeout.bind(window);
let worker = null, seq = 0;
const due = new Map();   // id -> { run, native }
try {
  const code = "onmessage=function(e){var d=e.data;setTimeout(function(){postMessage(d[0])},d[1])}";
  const w = new Worker(URL.createObjectURL(new Blob([code], { type: "text/javascript" })));
  w.onmessage = (e) => { if (e.data === 0) { worker = w; return; } const f = due.get(e.data); if (f) f.run(); };
  w.onerror = () => { worker = null; };
  w.postMessage([0, 0]);
} catch (e) { worker = null; }

export function setTimeout(fn, ms) {
  const id = ++seq;
  let done = false;
  const run = () => { if (done) return; done = true; const f = due.get(id); due.delete(id); if (f) NATIVE_C(f.native); fn(); };
  due.set(id, { run, native: NATIVE_T(run, ms || 0) });
  if (worker) worker.postMessage([id, ms || 0]);
  return id;
}
export function clearTimeout(id) {
  const f = due.get(id);
  if (!f) return;
  due.delete(id);
  NATIVE_C(f.native);
}
export function setInterval(fn, ms) {
  const loop = () => { setTimeout(loop, ms); try { fn(); } catch (e) { console.error(e); } };
  return setTimeout(loop, ms);
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A page that holds a lock is not frozen by Chrome in the background. */
export function keepAwake(name) {
  try { if (navigator.locks) navigator.locks.request(name, () => new Promise(() => {})); } catch (e) { /* older browser */ }
}
