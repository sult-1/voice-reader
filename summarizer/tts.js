// The voice reader's own converter (../index.html), moved here so the
// factory can turn each summary into a .vrbook without a click. Same voice,
// same engines (graphics chip first, processor as a slow fallback), same
// game-mode setting (shared through localStorage), same file format.

const CDN = "https://cdnjs.cloudflare.com/ajax/libs/";
const KURL = "https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/+esm", KMODEL = "onnx-community/Kokoro-82M-v1.0-ONNX";
export const VOICE = "af_heart";
const SR = 22050, KB = 32;

function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = src; s.onload = res;
    s.onerror = () => rej(new Error("ما قدرت أحمّل أداة الصوت، تأكد من الإنترنت"));
    document.head.append(s);
  });
}

/** The text of a PDF the way the voice reader reads it, so the phone's
 *  page jumps match. Page 1 of a summary is the overview table: only its
 *  title is read aloud. */
export async function pdfText(pdf, firstPage = null) {
  let t = "";
  const pages = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    pages.push(t.length);
    let s;
    if (p === 1 && firstPage != null) s = firstPage;
    else {
      const c = await (await pdf.getPage(p)).getTextContent();
      s = c.items.map((it) => it.str || "").join(" ").replace(/\s+/g, " ").replace(/(\w)- (\w)/g, "$1$2").trim();
    }
    t += s + "\n\n";
  }
  return { text: t.trimEnd(), pages };
}

export function chunk(t) {
  const out = [], n = t.length, END = ".!?…", TAIL = ".!?…\"»”)']";
  let i = 0;
  while (i < n) {
    while (i < n && /\s/.test(t[i])) i++;
    if (i >= n) break;
    let j = i, e = -1, soft = -1;
    while (j < n && j - i < 170) {
      const c = t[j];
      if (c === "\n") { e = j; break; }
      if (END.includes(c)) { let k = j + 1; while (k < n && TAIL.includes(t[k])) k++; if (k >= n || /\s/.test(t[k])) { e = k; break; } j = k; continue; }
      if (",;:".includes(c) && j - i > 40) soft = j + 1;
      j++;
    }
    if (e < 0) { if (j >= n) e = n; else if (soft > 0) e = soft; else { const sp = t.lastIndexOf(" ", j); e = sp > i + 40 ? sp : j; } }
    if (e <= i) e = i + 1;
    if (/[A-Za-z0-9\u0600-\u06FF]/.test(t.slice(i, e))) out.push([i, e]);
    i = e;
  }
  return out;
}
export const isArabic = (t) => { const s = t.slice(0, 4000); return (s.match(/[\u0600-\u06FF]/g) || []).length > (s.match(/[A-Za-z]/g) || []).length; };

// ------------------------------------------------------------ engines --
// the factory's own switch, on unless turned off here (the voice reader keeps its own)
export const gameMode = () => { try { return localStorage.getItem("bsum.game") !== "0"; } catch (e) { return true; } };
export const setGameMode = (on) => { try { localStorage.setItem("bsum.game", on ? "1" : "0"); } catch (e) { /* ignore */ } };

const WSRC = (th) => `import {KokoroTTS} from "${KURL}";let tts=null;
try{Object.defineProperty(self.navigator,'hardwareConcurrency',{get:()=>${th * 2}})}catch(e){}
self.onmessage=async e=>{const m=e.data;
  if(m.type==='load'){try{const files={};tts=await KokoroTTS.from_pretrained('${KMODEL}',{dtype:'q8',device:'wasm',progress_callback:p=>{if(p.status==='progress'&&p.file){files[p.file]=[p.loaded||0,p.total||0];let a=0,b=0;for(const k in files){a+=files[k][0];b+=files[k][1]}self.postMessage({type:'progress',loaded:a,total:b})}}});
    self.postMessage({type:'ready'})}catch(err){self.postMessage({type:'fail',err:String(err)})}}
  else if(m.type==='gen'){try{const a=await tts.generate(m.text,{voice:m.voice});self.postMessage({type:'audio',id:m.id,pcm:a.audio,sr:a.sampling_rate},[a.audio.buffer])}catch(err){self.postMessage({type:'audio',id:m.id,err:String(err)})}}};`;

let onLoadMsg = () => {};
function progUI() {
  const files = {};
  return (p) => {
    if (p.status !== "progress" || !p.file) return;
    files[p.file] = [p.loaded || 0, p.total || 0];
    let a = 0, b = 0;
    for (const k in files) { a += files[k][0]; b += files[k][1]; }
    if (b) onLoadMsg(`أحمّل الصوت الطبيعي (أول مرة بس): ${Math.round(a / b * 100)}% من ${Math.round(b / 1048576)} ميقا`);
  };
}
async function gpuEngine() {
  let ad = null;
  try { ad = navigator.gpu ? await navigator.gpu.requestAdapter() : null; } catch (e) { /* none */ }
  if (!ad) return null;
  const { KokoroTTS } = await import(KURL);
  const tts = await KokoroTTS.from_pretrained(KMODEL, { dtype: "fp32", device: "webgpu", progress_callback: progUI() });
  return { dev: "gpu", run: async (t) => { const a = await tts.generate(t, { voice: VOICE }); return { pcm: a.audio, sr: a.sampling_rate }; } };
}
const CORES = navigator.hardwareConcurrency || 4, CPU_FULL = Math.min(4, Math.ceil(CORES / 2));
const cpuThreads = () => (gameMode() ? Math.max(1, Math.min(4, CORES - 2)) : CPU_FULL);
function cpuEngine() {
  const th = cpuThreads();
  return new Promise((res, rej) => {
    let w;
    try { w = new Worker(URL.createObjectURL(new Blob([WSRC(th)], { type: "text/javascript" })), { type: "module" }); } catch (e) { return rej(e); }
    const wait = new Map();
    let n = 0;
    const pr = progUI();
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type === "progress") pr({ status: "progress", file: "m", loaded: m.loaded, total: m.total });
      else if (m.type === "ready") res({ dev: "cpu", th, kill: () => w.terminate(), run: (t) => new Promise((r) => { const id = ++n; wait.set(id, r); w.postMessage({ type: "gen", id, text: t, voice: VOICE }); }) });
      else if (m.type === "fail") rej(new Error(m.err));
      else if (m.type === "audio") { const f = wait.get(m.id); wait.delete(m.id); if (f) f(m.err ? null : { pcm: m.pcm, sr: m.sr }); }
    };
    w.onerror = rej;
    w.postMessage({ type: "load" });
  });
}
const engs = {}, engLoad = {};
function getEng(k) {
  if (k === "cpu" && engs.cpu && engs.cpu.th !== cpuThreads()) { engs.cpu.kill(); delete engs.cpu; }
  if (engs[k]) return Promise.resolve(engs[k]);
  if (engLoad[k]) return engLoad[k];
  return (engLoad[k] = (k === "gpu" ? gpuEngine() : cpuEngine()).then((e) => { if (!e) throw new Error("no gpu"); return (engs[k] = e); }).finally(() => { delete engLoad[k]; }));
}
async function kLoad() { let err; for (const k of ["gpu", "cpu"]) { try { return await getEng(k); } catch (x) { err = x; } } throw err; }

/** Game mode: split each sentence into short, even pieces so every job on the graphics chip costs about the same. */
function pieces(t) {
  const out = [];
  for (let p of t.split(/(?<=[,;:])\s+/)) {
    while (p.length > 70) { let k = p.lastIndexOf(" ", 55); if (k < 25) k = p.indexOf(" ", 55); if (k < 0) break; out.push(p.slice(0, k)); p = p.slice(k + 1); }
    if (out.length && (p.length < 20 || out[out.length - 1].length < 20) && out[out.length - 1].length + p.length < 75) out[out.length - 1] += " " + p;
    else out.push(p);
  }
  return out.filter((x) => /[A-Za-z0-9]/.test(x));
}
/** Hand the main thread back for a moment (not a timer, so a tab behind a game isn't slowed). */
const tick = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); });

/** A new audio job for one summary. */
export function newJob(stem, title, text, pages) {
  return { stem, title, text, pages, voice: VOICE, parts: [], pairs: [], partStart: 0, next: 0, total: chunk(text).length };
}

/** Record the job's text to mp3 and return the .vrbook blob. Saves the job
 *  (with the audio so far) every 150 sentences through save(), so a reload
 *  carries on from there. Returns null if stopped. */
export async function convert(j, { save, onStatus, shouldStop }) {
  const T = j.text, C = chunk(T);
  onLoadMsg = (m) => onStatus(m, j.next / C.length);
  onStatus("أجهّز الصوت الطبيعي…", j.next / C.length);
  const eng = await kLoad();
  if (!window.lamejs) await loadScript(CDN + "lamejs/1.2.1/lame.min.js");
  const slow = eng.dev !== "gpu" ? " (على المعالج لأن ما فيه كرت شاشة متاح، فبيكون بطيء)" : "";
  let enc = new window.lamejs.Mp3Encoder(1, SR, KB), bufs = [], fed = 0, since = 0, i = j.next;
  const t0 = performance.now(), i0 = i;
  const cut = async (next) => {
    const d = enc.flush();
    if (d.length) bufs.push(new Uint8Array(d));
    const bl = new Blob(bufs, { type: "audio/mpeg" });
    j.parts.push(bl); j.partStart += bl.size * 8 / (KB * 1000);
    bufs = []; fed = 0; since = 0; j.next = next;
    enc = new window.lamejs.Mp3Encoder(1, SR, KB);
    await save(j);
  };
  function* units(from) {
    for (let k = from; k < C.length; k++) {
      const st = T.slice(C[k][0], C[k][1]);
      let ps = eng.dev === "gpu" && gameMode() ? pieces(st) : [];
      if (ps.length < 2) ps = [st];
      for (let m = 0; m < ps.length; m++) yield { k, text: ps[m], last: m === ps.length - 1 };
    }
  }
  const it = units(i), start = () => { const x = it.next(); return x.done ? null : { u: x.value, pr: eng.run(x.value.text) }; };
  let fl = start(), acc = [], asr = 24000;
  while (fl) {
    const u = fl.u, r = await fl.pr;
    fl = start();
    if (r) { acc.push(r.pcm); asr = r.sr || asr; }
    if (!u.last) continue;
    i = u.k;
    const got = acc;
    acc = [];
    if (got.length) {
      let len = 0;
      for (const g of got) len += g.length;
      const src = got.length === 1 ? got[0] : new Float32Array(len);
      if (got.length > 1) { len = 0; for (const g of got) { src.set(g, len); len += g.length; } }
      j.pairs.push([C[i][0], +(j.partStart + fed / SR + 0.05).toFixed(3)]);
      // lamejs makes silent output when it resamples 24k itself, so resample to 22050 here
      const q = asr / SR, n = Math.floor(src.length / q), s16 = new Int16Array(n);
      for (let k = 0; k < n; k++) {
        const y = k * q, a = y | 0, f = y - a;
        let x = src[a] * (1 - f) + (a + 1 < src.length ? src[a + 1] : 0) * f;
        x = x > 1 ? 1 : x < -1 ? -1 : (x || 0);
        s16[k] = x < 0 ? x * 32768 : x * 32767;
      }
      for (let k = 0; k < n; k += 1152) { const d = enc.encodeBuffer(s16.subarray(k, k + 1152)); if (d.length) bufs.push(new Uint8Array(d)); if (k % 23040 === 0) await tick(); }
      fed += n; since++;
      if (since >= 150) await cut(i + 1);
    }
    const done = i + 1;
    let eta = "";
    if (done - i0 >= 5) { const per = (performance.now() - t0) / 1000 / (done - i0); eta = "، باقي تقريباً " + Math.ceil((per * (C.length - done) + 30) / 60) + " دقيقة"; }
    onStatus(`أحوّله لصوت: ${Math.floor(done / C.length * 100)}%${eta}${slow}`, done / C.length);
    if (shouldStop() && done < C.length) { if (fl) await fl.pr.catch(() => {}); if (since) await cut(done); return null; }
  }
  if (since) await cut(C.length);
  const meta = { v: 1, title: j.title, lang: "en", text: T, pages: j.pages, pairs: j.pairs, voice: j.voice, sr: SR, kbps: KB };
  const js = new TextEncoder().encode(JSON.stringify(meta)), head = new Uint8Array(8);
  head.set([86, 82, 66, 49]);
  new DataView(head.buffer).setUint32(4, js.length, true);
  return new Blob([head, js, ...j.parts], { type: "application/octet-stream" });
}
