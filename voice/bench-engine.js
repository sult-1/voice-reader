// Times the new engine on real text. Used by hand from a small tab; not part of the factory.
const { Kokoro, Stream, readOnnx, GAP } = await import("./kokoro-gpu.js" + new URL(import.meta.url).search);
import { wordsOf, voiceOf, styleOf, modelFile } from "./words.js";
export async function bench(texts, { frames = 2400, tokens = 1600, segs = 48, profile = false, log = () => {} } = {}) {
  const R = {}; let t = performance.now();
  const u8 = new Uint8Array(await (await modelFile("onnx/model.onnx")).arrayBuffer()), W = readOnnx(u8); R.read = Math.round(performance.now() - t); t = performance.now();
  const words = await wordsOf(), V = await voiceOf(); R.words = Math.round(performance.now() - t); t = performance.now();
  const k = globalThis.BK = await Kokoro.load(navigator.gpu, W, { frames, tokens, segs, profile }); R.load = Math.round(performance.now() - t); R.MB = Math.round(k.bytes / 1e6);
  log("loaded " + JSON.stringify(R)); t = performance.now();
  const items = []; for (const x of texts) { const ids = Array.from(await words(x)); items.push({ text: x, ids, style: styleOf(V, ids.length) }); } R.prep = Math.round(performance.now() - t);
  const all = async () => {
    const st = new Stream(k), t0 = performance.now(), out = [];
    await Promise.all(items.map((it, i) => new Promise((r) => st.push({ ...it, done: (x, e) => { out[i] = x; if (e) R.err = String(e); r(); } }))));
    const s = (performance.now() - t0) / 1000, ch = items.reduce((a, x) => a + x.text.length, 0); log(`run ${s.toFixed(1)} s`);
    return { cps: Math.round(ch / s), x: +(st.sec / s).toFixed(1), s: +s.toFixed(2), audio: Math.round(st.sec), chars: ch, batches: st.batches, out };
  };
  if (profile) {
    k.prof = true; const b = []; let t = GAP; for (const it of items) { if (t + it.ids.length + GAP > tokens || b.length >= segs) break; b.push(it); t += it.ids.length + GAP; }
    const d = await k.words(0, b); let to = 0, f = GAP; while (to < b.length) { const z = d[to].reduce((x, y) => x + y, 0) + GAP; if (f + z > frames) break; f += z; to++; } await k.speak(0, 0, to); k.prof = false; R.prof = await k.profRead(); R.prof.audio = f / 40; R.prof.n = to;
  }
  const a = await all(); delete a.out; R.warm = a; const b = await all(); globalThis.BOUT = b.out; delete b.out; R.run = b;
  R.errs = k.errs.slice(0, 3);
  k.destroy();
  return R;
}
