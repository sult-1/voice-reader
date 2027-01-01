// Times the new engine on real text. Used by hand from a small tab; not part of the factory.
const { Kokoro, readOnnx, GAP } = await import("./kokoro-gpu.js" + new URL(import.meta.url).search);
import { wordsOf, voiceOf, styleOf, modelFile } from "./words.js";
export async function bench(texts, { frames = 2400, tokens = 1600, segs = 48, profile = false, log = () => {} } = {}) {
  const R = {}; let t = performance.now();
  const u8 = new Uint8Array(await (await modelFile("onnx/model.onnx")).arrayBuffer()), W = readOnnx(u8); R.read = Math.round(performance.now() - t); t = performance.now();
  const words = await wordsOf(), V = await voiceOf(); R.words = Math.round(performance.now() - t); t = performance.now();
  const k = globalThis.BK = await Kokoro.load(navigator.gpu, W, { frames, tokens, segs, profile }); R.load = Math.round(performance.now() - t); R.MB = Math.round(k.bytes / 1e6);
  log("loaded " + JSON.stringify(R)); t = performance.now();
  const items = []; for (const x of texts) { const ids = Array.from(await words(x)); items.push({ text: x, ids, style: styleOf(V, ids.length) }); } R.prep = Math.round(performance.now() - t);
  const run = async (prof) => {
    const t0 = performance.now(); let ch = 0, sec = 0, tw = 0, ts = 0, n = 0; const out = [];
    for (let i = 0; i < items.length;) {
      const b = []; let tk = GAP; while (i < items.length && b.length < segs && tk + items[i].ids.length + GAP <= tokens && b.length * 2 + b.reduce((a, x) => a + x.ids.length * 2.3, 0) < frames * 0.8) { b.push(items[i]); tk += items[i].ids.length + GAP; i++; }
      if (prof) { k.prof = true; }
      let a = performance.now(); const d = await k.words(0, b); tw += performance.now() - a; a = performance.now();
      let from = 0; while (from < b.length) { let to = from, f = GAP; while (to < b.length) { const z = d[to].reduce((x, y) => x + y, 0) + GAP; if (f + z > frames) break; f += z; to++; } const o = await k.speak(0, from, to); for (const x of o) { sec += x.length / 24000; out.push(x); } from = to; n++; }
      ts += performance.now() - a; ch += b.reduce((x, y) => x + y.text.length, 0); log(`batch ${n}: ${b.length} sentences, ${ch} chars, ${sec.toFixed(0)} s of sound, words ${Math.round(tw)} ms, sound ${Math.round(ts)} ms`);
      if (prof) break;
    }
    const s = (performance.now() - t0) / 1000;
    return { cps: Math.round(ch / s), x: +(sec / s).toFixed(1), s: +s.toFixed(2), audio: +sec.toFixed(1), chars: ch, words: Math.round(tw), speak: Math.round(ts), batches: n, out };
  };
  const a = await run(false); delete a.out; R.warm = a; const b = await run(false); globalThis.BOUT = b.out; delete b.out; R.run = b;
  if (profile) { await run(true); k.prof = false; R.prof = await k.profRead(); }
  R.errs = k.errs.slice(0, 3);
  k.destroy();
  return R;
}
