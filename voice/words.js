// Text → the voice model's sound numbers, with kokoro-js's own text rules and its own phonemizer (nothing of the
// reading changes), but without loading kokoro-js's engine.
const KURL = "https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/+esm", REPO = "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/";
/** a file of the voice model, from the browser's own copy (the one kokoro-js keeps) or the net, once */
export async function modelFile(path, cache = "transformers-cache", onProgress = null) {
  const url = REPO + path, c = await caches.open(cache);
  let r = await c.match(url);
  if (!r) {
    r = await fetch(url); if (!r.ok) throw new Error("model fetch " + r.status);
    if (onProgress && r.body) {
      const all = +r.headers.get("content-length") || 0, parts = [], rd = r.body.getReader(); let n = 0;
      for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; onProgress(n, all); }
      r = new Response(new Blob(parts));
    }
    await c.put(url, r.clone()).catch(() => {});
  }
  return r;
}
export async function wordsOf() {
  const [{ KokoroTTS }, tk] = await Promise.all([import(KURL), modelFile("tokenizer.json").then((r) => r.json())]);
  const V = tk.model.vocab, t = new KokoroTTS({}, (s) => ({ input_ids: [V["$"], ...[...s].map((c) => V[c]).filter((x) => x !== undefined).slice(0, 510), V["$"]] }));
  t.generate_from_ids = (ids) => ids;
  return (text, voice = "af_heart") => t.generate(text, { voice });
}
export const voiceOf = async (voice = "af_heart") => new Float32Array(await (await modelFile(`voices/${voice}.bin`, "kokoro-voices")).arrayBuffer());
/** the voice's 256 numbers for a piece of that many sounds (kokoro-js picks them the same way) */
export const styleOf = (V, n) => { const o = 256 * Math.min(Math.max(n - 2, 0), 509); return V.subarray(o, o + 256); };
