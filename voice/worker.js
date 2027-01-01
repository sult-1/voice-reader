// The fast voice engine in a worker of its own: text in, sound out (24 kHz). See kokoro-gpu.js for how it works.
const V = self.location.search;
// asked for without waiting here: a worker that waits at its top level loses the messages that come meanwhile
const libs = Promise.all([import("./kokoro-gpu.js" + V), import("./words.js" + V)]);
let styleOf, k, st, words, voice, chain = Promise.resolve();
// «Energy is never lost.», as this voice says it: its length and how loud each twentieth of a second is. Every start
// says it once, and a card or driver that gets anything else is not used (the factory goes back to the old engine)
const TRY = [0, 156, 86, 56, 85, 46, 147, 51, 16, 102, 68, 16, 56, 156, 86, 64, 85, 16, 54, 156, 76, 61, 62, 4, 0], LEN = 50400;
const LOUD = [0, 0, 0, 0, 0, 2, 693, 1567, 1479, 1416, 726, 451, 690, 819, 603, 349, 783, 538, 870, 1063, 1082, 516, 810, 854, 473, 741, 607, 401, 212, 216, 417, 343, 171, 22, 2, 1, 0, 0, 0, 0, 0, 0];
const say = (ids) => new Promise((res, rej) => st.push({ ids, style: styleOf(voice, ids.length), done: (x, e) => (x ? res(x) : rej(e)) }));
const bad = (x) => { let m = 0; for (let i = 0; i < x.length; i += 7) { const v = x[i]; if (!(v > -4 && v < 4)) return true; m = Math.max(m, Math.abs(v)); } return m < 1e-4; };
async function load(o) {
  const [{ Kokoro, Stream, readOnnx }, W] = await libs, { wordsOf, voiceOf, modelFile } = W; styleOf = W.styleOf;
  if (!navigator.gpu) throw new Error("no gpu in worker");
  const u8 = new Uint8Array(await (await modelFile("onnx/model.onnx", "transformers-cache", (loaded, total) => postMessage({ type: "progress", loaded, total }))).arrayBuffer());
  [words, voice] = await Promise.all([wordsOf(), voiceOf(o.voice)]);
  k = await Kokoro.load(navigator.gpu, readOnnx(u8), o);
  k.pace = { portions: 24 }; st = new Stream(k);
  const x = await say(TRY);
  if (x.length !== LEN) throw new Error("self test: length " + x.length);
  LOUD.forEach((w, i) => { let s = 0; for (let j = i * 1200; j < (i + 1) * 1200; j++) s += x[j] * x[j]; const d = Math.sqrt(s / 1200) * 1e4; if (!(Math.abs(d - w) < 40 + w * 0.12)) throw new Error(`self test: ${i} is ${Math.round(d)}, not ${w}`); });
  k.dev.lost.then((i) => { if (!k.ended) postMessage({ type: "dead", err: "card lost: " + i.message }); });
}
onmessage = (e) => {
  const m = e.data;
  if (m.type === "load") load(m.opts).then(() => postMessage({ type: "ready", MB: Math.round(k.bytes / 1048576) }), (x) => postMessage({ type: "fail", err: String((x && x.stack) || x).slice(0, 600) }));
  else if (m.type === "pace") k.pace = { portions: 24, rest: m.rest || 0 };
  else if (m.type === "gen") chain = chain.then(async () => {
    const ids = Array.from(await words(m.text));
    st.push({ ids, style: styleOf(voice, ids.length), done: (x, err, ms) => {
      if (err || bad(x)) return postMessage({ type: "dead", err: String((err && err.message) || err || "bad sound for: " + m.text.slice(0, 80)), id: m.id });
      postMessage({ type: "audio", id: m.id, pcm: x, sr: 24000, ms }, [x.buffer]);
    } });
  }).catch((x) => postMessage({ type: "dead", err: String(x), id: m.id }));
};
