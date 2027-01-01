// The voice reader's own converter (../index.html), moved here so the
// factory can turn each summary into a .vrbook without a click. Same voice,
// graphics chip first, processor as a slow fallback, same file format.

const CDN = "https://cdnjs.cloudflare.com/ajax/libs/";
const KURL = "https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/+esm", KMODEL = "onnx-community/Kokoro-82M-v1.0-ONNX";
/** the engine's worker code, for the factory's own check page */
export const workerSource = () => GSRC;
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
// Super charge: for when he's asleep or away. Several voice engines, each in
// its own worker on the graphics chip, are kept fed so the chip stays near full
// load without stops. Off unless turned on; when it is off, «سوبر ألعاب» is on.
/** Engines in super charge: fixed (Dec 21: adding engines on the fly raised memory and swings). */
export const superEngines = () => { try { const n = +localStorage.getItem("bsum.engines"); return n >= 1 && n <= 4 ? n : 2; } catch (e) { return 2; } };
export const setSuperEngines = (n) => { try { localStorage.setItem("bsum.engines", String(n)); } catch (e) { /* ignore */ } };
export const superMode = () => { try { return localStorage.getItem("bsum.super") === "1"; } catch (e) { return false; } };
export const setSuperMode = (on) => { try { localStorage.setItem("bsum.super", on ? "1" : "0"); } catch (e) { /* ignore */ } };

// 3.59 (his ask, Jan 1 2027): the ordinary game mode is gone, and «سوبر ألعاب» is for every game, in three levels he
// picks himself, so nothing has to look at the game. All three run the fast engine at a fixed share of the card (see
// even() in ../voice/kokoro-gpu.js): short portions with even rests, because what made his games stutter was the card
// jumping between 30% and 85%, not its average. Two modes are left, this one and super charge: one is always on.
export const lightMode = () => !superMode();
/** the card's share at each level, and how many frames of sound (40 a second) go together: more is faster, in longer portions */
export const LIGHT = { low: { duty: 0.3, fill: 360 }, mid: { duty: 0.5, fill: 360 }, high: { duty: 0.75, fill: 640 } };
export const LIGHT_NAME = { low: "خفيف", mid: "وسط", high: "قوي" };
/** the old engines at that level, for a card the fast one can't run on: how many, and how much of each piece they rest */
const LIGHT_OLD = { low: [1, 0.3], mid: [1, 0], high: [2, 0.35] };
export const lightPower = () => { try { const p = localStorage.getItem("bsum.lightPower"); return LIGHT[p] ? p : "low"; } catch (e) { return "low"; } };
export const setLightPower = (p) => { try { localStorage.setItem("bsum.lightPower", p); } catch (e) { /* ignore */ } };
// a page last left in the old game mode (or with no mode at all) goes to the lightest level, once
try { if (!localStorage.getItem("bsum.games359")) { if (!superMode() && localStorage.getItem("bsum.light") !== "1") setLightPower("low"); for (const k of ["bsum.game", "bsum.light"]) localStorage.removeItem(k); localStorage.setItem("bsum.games359", "1"); } } catch (e) { /* ignore */ }


const WSRC = (th) => `import {KokoroTTS} from "${KURL}";let tts=null;
try{Object.defineProperty(self.navigator,'hardwareConcurrency',{get:()=>${th * 2}})}catch(e){}
self.onmessage=async e=>{const m=e.data;
  if(m.type==='load'){try{const files={};tts=await KokoroTTS.from_pretrained('${KMODEL}',{dtype:'q8',device:'wasm',progress_callback:p=>{if(p.status==='progress'&&p.file){files[p.file]=[p.loaded||0,p.total||0];let a=0,b=0;for(const k in files){a+=files[k][0];b+=files[k][1]}self.postMessage({type:'progress',loaded:a,total:b})}}});
    self.postMessage({type:'ready'})}catch(err){self.postMessage({type:'fail',err:String(err)})}}
  else if(m.type==='gen'){try{const a=await tts.generate(m.text,{voice:m.voice});self.postMessage({type:'audio',id:m.id,pcm:a.audio,sr:a.sampling_rate},[a.audio.buffer])}catch(err){self.postMessage({type:'audio',id:m.id,err:String(err)})}}};`;

// one voice engine on the graphics chip, in a worker (jobs run one after another inside it)
// (3.4) the worker counts the graphics-chip memory its voice engine holds (buffers made minus
// buffers let go), for the log; Windows can spill that memory into RAM when the chip is full
// (3.6) The voice engine (onnxruntime on WebGPU) keeps the graphics-chip buffers it is done with, to
// reuse them, up to a fixed number of each size: for the big sizes that is up to about 4 GB per
// engine. Kokoro's big buffers change size with every sentence, so they pile up (measured on his PC,
// Dec 22: one engine held 2.2 GB after a few sentences; the model itself is 0.35 GB), and Windows
// moves what doesn't fit on the chip into RAM. The engine reads its limits from a Map built when it
// starts; the worker hands it a Map that keeps fewer of the big ones. Same model, same sound.
// Measured on his PC (Dec 22, one engine, same 18 sentences, turns with the unchanged engine):
// unchanged 2.2 GB, 32-37 characters a second; kept under 1.6 GB, 38 (same speed); 1.2 GB, 18 (too
// tight: it keeps remaking big buffers); 3 per size, 1.0 GB but about a quarter slower.
// 3.7: his own audio log then showed that with 3 engines on a real book each engine settles near
// 1.9 GB by itself, and holding it to 1.6 GB made the audio about 17% slower (162 → 134 characters a
// second, same sentence length, 3 engines) while his PC's RAM stayed the same (25.7 GB both, his PC
// monitor). So the limit is now 2.2 GB: above where an engine settles, so it costs no speed, and it
// still stops an engine from growing toward the 4.2 GB the voice engine would otherwise allow.
// 3.8 (his ask, Dec 22: super charge takes too much RAM). Each engine kept about two copies of the
// voice model in its own memory (WebAssembly memory, which never shrinks) though the model works on the
// graphics chip: the file itself and a copy made while the engine was built. Now the engine gets the
// model the way large models are loaded: a small file with the layout, plus the weights as a "data" file
// that goes straight to the graphics chip. The "data" file is the original model file itself (the layout
// points into it), so the weights and the voice are the same. Measured here on the same Kokoro voice
// model (Dec 22, WebGPU on a software graphics chip): engine memory 656 MB -> 100 MB, sound bit-for-bit
// the same. If that way fails to load, the engine loads the old way.
function splitOnnx(u8, loc, min) {
  const rv = (p) => { let x = 0, m = 1, b; do { b = u8[p.i++]; x += (b & 127) * m; m *= 128; } while (b & 128); return x; };
  const ev = (x) => { const o = []; while (x >= 128) { o.push((x % 128) | 128); x = Math.floor(x / 128); } o.push(x); return o; };
  const fields = (s, e) => { const out = [], p = { i: s }; while (p.i < e) { const f0 = p.i, k = rv(p), w = k % 8, n = Math.floor(k / 8); let ps = p.i, pe; if (w === 0) { rv(p); pe = p.i; } else if (w === 1) { p.i += 8; pe = p.i; } else if (w === 5) { p.i += 4; pe = p.i; } else if (w === 2) { const l = rv(p); ps = p.i; p.i += l; pe = p.i; } else throw new Error("wire " + w); out.push({ n, w, f0, ps, pe, end: p.i }); } return out; };
  const te = new TextEncoder(), bytes = (a) => Uint8Array.from(a);
  const lenField = (n, payload) => { const h = bytes([...ev(n * 8 + 2), ...ev(payload.length)]); const r = new Uint8Array(h.length + payload.length); r.set(h); r.set(payload, h.length); return r; };
  const cat = (parts) => { let n = 0; for (const x of parts) n += x.length; const r = new Uint8Array(n); n = 0; for (const x of parts) { r.set(x, n); n += x.length; } return r; };
  const entry = (k, v) => lenField(13, cat([lenField(1, te.encode(k)), lenField(2, te.encode(v))]));
  const top = fields(0, u8.length), g = top.find((f) => f.n === 7 && f.w === 2);
  if (!g) throw new Error("no graph");
  let moved = 0, count = 0;
  const gparts = fields(g.ps, g.pe).map((f) => {
    if (f.n !== 5 || f.w !== 2) return u8.subarray(f.f0, f.end);
    const tf = fields(f.ps, f.pe), raw = tf.find((x) => x.n === 9 && x.w === 2);
    if (!raw || raw.pe - raw.ps < min || tf.some((x) => x.n === 13 || x.n === 14)) return u8.subarray(f.f0, f.end);
    moved += raw.pe - raw.ps; count++;
    const keep = tf.filter((x) => x !== raw).map((x) => u8.subarray(x.f0, x.end));
    return lenField(5, cat([...keep, entry("location", loc), entry("offset", String(raw.ps)), entry("length", String(raw.pe - raw.ps)), bytes([14 * 8, 1])]));
  });
  const graph = lenField(7, cat(gparts));
  const model = cat(top.map((f) => (f === g ? graph : u8.subarray(f.f0, f.end))));
  return { model, moved, count };
}
// 3.11 (his limit, Dec 22): the engines together hold at most what he set for the graphics card (5.3 GB unless he
// picks another), shared evenly: each engine stops keeping finished buffers once it holds its share
const BUF_CAP = "(k>=8388608&&gb.b>capB)?0:v";
// 3.14 (his log, Dec 22): the two engines ran at ~131 chars/s while holding ~3.0 GB, then slowed to ~110 as what they
// kept grew to 3.6-4.1 GB (with other programs on his 6 GB card, likely spilling into shared memory). So 3.2 GB is the
// default now; 5.3 stays in the menu
export const gpuLimitMB = () => { try { const n = +localStorage.getItem("bsum.gpuMB"); return n >= 1500 && n <= 12000 ? n : 3200; } catch (e) { return 3200; } };
export const setGpuLimitMB = (n) => { try { localStorage.setItem("bsum.gpuMB", String(n)); } catch (e) { /* ignore */ } };
const GSRC = `let tts=null,chain=Promise.resolve();const gb={n:0,b:0};let capOn=0,capB=2200*1048576,easeF=0;
const mems=[];try{const OM=WebAssembly.Memory;WebAssembly.Memory=new Proxy(OM,{construct(t,a,n){const m=Reflect.construct(t,a,n);mems.push(m);return m}});const grab=r=>{try{const x=(r&&r.instance)||r;for(const v of Object.values((x&&x.exports)||{}))if(v instanceof OM)mems.push(v)}catch(e){}return r};const oi=WebAssembly.instantiate,os=WebAssembly.instantiateStreaming;WebAssembly.instantiate=function(...a){return oi.apply(this,a).then(grab)};if(os)WebAssembly.instantiateStreaming=function(...a){return os.apply(this,a).then(grab)}}catch(e){}
const wasmMB=()=>{let b=0;for(const m of new Set(mems))try{b+=m.buffer.byteLength}catch(e){}return Math.round(b/1048576)};
${splitOnnx.toString()}
let splitN=0,splitOff=0;const KREPO='/Kokoro-82M-v1.0-ONNX/';const isK=u=>!splitOff&&typeof u==='string'&&/^https?:/.test(u)&&u.includes(KREPO);
try{const C=self.caches;if(C&&C.open){const co=C.open.bind(C);C.open=async nm=>{const c=await co(nm);if(nm!=='transformers-cache')return c;
const orig=async k=>{let r=await c.match(k);if(!r){r=await fetch(k);if(!r.ok)throw new Error('model fetch '+r.status);try{await c.put(k,r.clone())}catch(e){}}return r};
let mP=null;const getM=k=>mP||(mP=orig(k).then(r=>r.arrayBuffer()).then(b=>new Uint8Array(b)));const uOf=k=>typeof k==='string'?k:k&&k.url;
return{match:async(k,o)=>{const u=uOf(k);if(!isK(u))return c.match(k,o);
if(u.endsWith('/config.json')){const j=await (await orig(u)).json();j['transformers.js_config']=Object.assign({},j['transformers.js_config'],{use_external_data_format:true});return new Response(JSON.stringify(j),{headers:{'content-type':'application/json'}})}
if(u.endsWith('/onnx/model.onnx')){const b=await getM(u);try{const r=splitOnnx(b,'model.onnx_data',1024);splitN=r.count;return new Response(r.model)}catch(e){splitN=-1;return new Response(b)}}
if(u.endsWith('/onnx/model.onnx_data')){const b=await getM(u.slice(0,-5));mP=null;return new Response(b)}
return c.match(k,o)},put:async(k,r)=>{const u=uOf(k);if(isK(u)&&(u.endsWith('/config.json')||u.endsWith('/onnx/model.onnx')||u.endsWith('/onnx/model.onnx_data')))return;return c.put(k,r)},delete:(...a)=>c.delete(...a),keys:(...a)=>c.keys(...a)}}}}catch(e){}

try{const D=self.GPUDevice&&self.GPUDevice.prototype,B=self.GPUBuffer&&self.GPUBuffer.prototype;if(D&&B){const cb=D.createBuffer,de=B.destroy;D.createBuffer=function(d){const x=cb.call(this,d);gb.n++;gb.b+=(d&&d.size)||0;try{x.__bs=(d&&d.size)||0}catch(e){}return x};B.destroy=function(){if(this.__bs!==undefined&&!this.__bd){this.__bd=1;gb.n--;gb.b-=this.__bs}return de.call(this)}}}catch(e){}
const M0=self.Map;try{class BM extends M0{constructor(a){super(a);try{if(Array.isArray(a)&&a.length>20&&a.some(x=>Array.isArray(x)&&x[0]===167772160)){const g=M0.prototype.get.bind(this);this.get=k=>{const v=g(k);return v===undefined?v:(${BUF_CAP})};capOn=1}}catch(e){}}}self.Map=BM}catch(e){}
self.onmessage=e=>{const m=e.data;
  if(m.type==='load'){if(m.capMB)capB=m.capMB*1048576;(async()=>{try{if(!self.navigator.gpu||!(await self.navigator.gpu.requestAdapter()))throw new Error('no gpu in worker');
    const {KokoroTTS}=await import("${KURL}");
    try{tts=await KokoroTTS.from_pretrained('${KMODEL}',{dtype:'fp32',device:'webgpu'})}catch(err){if(splitOff)throw err;splitOff=1;splitN=0;tts=await KokoroTTS.from_pretrained('${KMODEL}',{dtype:'fp32',device:'webgpu'})}await tts.generate('Ready.',{voice:'${VOICE}'});self.Map=M0;self.postMessage({type:'ready',capOn,split:splitN,wasm:wasmMB()})}catch(err){self.Map=M0;self.postMessage({type:'fail',err:String(err)})}})()}
  else if(m.type==='ease'){easeF=+m.f||0}
  else if(m.type==='gen'){chain=chain.then(async()=>{const t0=performance.now();try{const a=await tts.generate(m.text,{voice:m.voice});const ms=performance.now()-t0;self.postMessage({type:'audio',id:m.id,pcm:a.audio,sr:a.sampling_rate,ms,mem:(self.performance.memory&&self.performance.memory.usedJSHeapSize)||0,gbn:gb.n,gbb:gb.b,wasm:wasmMB()},[a.audio.buffer]);if(easeF>0)await new Promise(r=>setTimeout(r,ms*easeF))}catch(err){self.postMessage({type:'audio',id:m.id,err:String(err),ms:performance.now()-t0})}})}};`;
let gpuAll = 0;   // every engine's time on sentences, kept when an engine goes
// 3.12: engine time per character by piece length, so his own log shows which length is cheapest
const LEN_B = [[0, 40, "<40"], [40, 70, "40-69"], [70, 100, "70-99"], [100, 1e9, "100+"]];
const lenAcc = LEN_B.map(() => ({ ms: 0, ch: 0, n: 0 }));
const lenAdd = (len, ms) => { const k = LEN_B.findIndex((b) => len >= b[0] && len < b[1]); if (k >= 0) { lenAcc[k].ms += ms; lenAcc[k].ch += len; lenAcc[k].n++; } };
function gpuWorker(capMB) {
  return new Promise((res, rej) => {
    let w;
    try { w = new Worker(URL.createObjectURL(new Blob([GSRC], { type: "text/javascript" })), { type: "module" }); } catch (e) { return rej(e); }
    const wait = new Map();
    let n = 0;
    const lens = new Map();
    const me = { busy: 0, jobs: 0, gpuMs: 0, kill: () => w.terminate(), ease: (f) => w.postMessage({ type: "ease", f }),
      run: (t) => new Promise((r) => { const id = ++n; me.busy++; me.jobs++; wait.set(id, r); lens.set(id, t.length); w.postMessage({ type: "gen", id, text: t, voice: VOICE }); }) };
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type === "ready") { me.capOn = !!m.capOn; me.split = m.split || 0; me.wasm = m.wasm || 0; res(me); }
      else if (m.type === "fail") { w.terminate(); rej(new Error(m.err)); }
      else if (m.type === "audio") { me.busy--; me.gpuMs += m.ms || 0; gpuAll += m.ms || 0; if (m.mem) me.mem = m.mem; if (m.wasm) me.wasm = m.wasm; if (m.gbb !== undefined) { me.gbn = m.gbn; me.gbb = m.gbb; if (me.jobs >= 20 && me.gb0 === undefined) me.gb0 = m.gbb; } if (!m.err && lens.has(m.id)) lenAdd(lens.get(m.id), m.ms || 0); lens.delete(m.id); const f = wait.get(m.id); wait.delete(m.id); if (f) f(m.err ? null : { pcm: m.pcm, sr: m.sr }); }
    };
    w.onerror = (e) => { w.terminate(); rej(e); };
    w.postMessage({ type: "load", capMB });
  });
}
/** A set of engines; each job goes to the one with the fewest jobs waiting. */
async function gpuPool(size, rest = 0) {
  const ws = [];
  const share = () => (size === 1 ? Math.min(2200, gpuLimitMB()) : Math.floor(gpuLimitMB() / size));   // each engine's share of his limit; one alone never needs more than 2.2 GB
  let easeF = rest;
  const mk = async () => { const w = await gpuWorker(share()); if (easeF) w.ease(easeF); return w; };
  for (let i = 0; i < size; i++) ws.push(await mk());
  return {
    dev: "gpu", pool: true, ws,
    // 3.12: each engine rests this share of its last piece's time before the next one (0 = full speed)
    setEase: (f) => { easeF = f = Math.max(f, rest); for (const w of ws) w.ease(f); },
    get size() { return ws.length; },
    run: (t) => ws.filter((w) => !w.retiring).reduce((a, b) => (b.busy < a.busy ? b : a)).run(t),
    add: async () => { ws.push(await mk()); },
    // a fresh engine in place of an old one: the new one loads while the others work on, and the
    // old one finishes what it holds and goes (with all the memory it gathered)
    renew: async (old) => {
      const nw = await mk();
      ws.push(nw);
      old.retiring = true;
      const end = () => { if (old.busy) return setTimeout(end, 300); old.kill(); const k = ws.indexOf(old); if (k >= 0) ws.splice(k, 1); };
      end();
    },
    drop: () => { if (ws.length > 1) { const w = ws.pop(); const end = () => (w.busy ? setTimeout(end, 500) : w.kill()); end(); } },
    kill: () => { for (const w of ws.splice(0)) w.kill(); },
  };
}
/** mp3 encoding in its own worker, so the page keeps up with several engines. The worker
 *  also turns the engines' 24k sound into 22050 (that work used to sit on the page itself). */
function encWorker(sr, kb) {
  const src = `importScripts("${CDN}lamejs/1.2.1/lame.min.js");let enc=new lamejs.Mp3Encoder(1,${sr},${kb});
const rs=(src,asr)=>{const q=asr/${sr},n=Math.floor(src.length/q),s16=new Int16Array(n);for(let k=0;k<n;k++){const y=k*q,a=y|0,f=y-a;let x=src[a]*(1-f)+(a+1<src.length?src[a+1]:0)*f;x=x>1?1:x<-1?-1:(x||0);s16[k]=x<0?x*32768:x*32767}return s16};
onmessage=e=>{const m=e.data;if(m.type==='enc'){const s16=m.pcm?rs(m.pcm,m.sr):m.s16;const out=[];for(let k=0;k<s16.length;k+=1152){const d=enc.encodeBuffer(s16.subarray(k,k+1152));if(d.length)out.push(new Uint8Array(d))}postMessage({type:'data',out})}
  else if(m.type==='flush'){const d=enc.flush();postMessage({type:'flushed',out:d.length?[new Uint8Array(d)]:[]});enc=new lamejs.Mp3Encoder(1,${sr},${kb})}};`;
  const w = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
  const got = [], flushes = [];
  const me = { pending: 0 };   // sentences sent to the encoder and not encoded yet (for the log)
  w.onmessage = (e) => { if (e.data.type === "data") me.pending--; got.push(...e.data.out); if (e.data.type === "flushed") { const f = flushes.shift(); const all = got.splice(0); if (f) f(all); } };
  return Object.assign(me, {
    enc: (s16) => { me.pending++; w.postMessage({ type: "enc", s16 }, [s16.buffer]); },
    encPcm: (pcm, rate) => { me.pending++; w.postMessage({ type: "enc", pcm, sr: rate }, [pcm.buffer]); },
    flush: () => new Promise((r) => { flushes.push(r); w.postMessage({ type: "flush" }); }),
    kill: () => w.terminate(),
  });
}

let onLoadMsg = () => {};
// 3.58 (his ask, Jan 1 2027: the whole card, every way to go faster). Measured on his RTX 2060: the two engines above made
// 45-110 characters a second, because each runs one piece at a time, comes back to the processor for six layers of every
// piece, and leaves the card waiting between hundreds of tiny jobs. The fast engine (../voice/) runs the same voice, same
// weights, same 32-bit sums, with graphics programs of our own: whole sentences, several at once, nothing back to the
// processor: 740 a second on the same card, 65 times as fast as speech (published PyTorch + CUDA numbers for this voice:
// 36 times on a T4, 96 on an A10G). Its sound differs from the old one's by half a decibel, less than the old one differs
// between two cuts of a sentence. If it can't start, or fails three times, the old engines take over where it stopped.
async function fastEngine(level = null) {
  // for games: one or two sentences at a time and a short timeline, so each portion is short and the game keeps its memory
  const opts = level ? { voice: VOICE, frames: 800, tokens: 1100, segs: 8, pace: { slice: 3, ...LIGHT[level] } } : { voice: VOICE };
  const me = { busy: 0, jobs: 0, gpuMs: 0, retiring: false }, wait = new Map();
  let w = null, n = 0, alt = null, fails = 0, over = false;
  const begin = () => new Promise((res, rej) => {
    const x = new Worker(new URL("../voice/worker.js" + new URL(import.meta.url).search, import.meta.url), { type: "module" }), pr = progUI();
    const t = setTimeout(() => { x.terminate(); rej(new Error("fast engine: no answer")); }, 15 * 60000);
    x.onmessage = (e) => {
      const m = e.data;
      if (m.type === "progress") pr({ status: "progress", file: "m", loaded: m.loaded, total: m.total });
      else if (m.type === "ready") { clearTimeout(t); me.gbb = m.MB * 1048576; w = x; res(); }
      else if (m.type === "fail") { clearTimeout(t); x.terminate(); rej(new Error(m.err)); }
      else if (m.type === "dead") { if (x === w) again(m.err); }
      else if (m.type === "audio") { const f = wait.get(m.id); if (!f) return; wait.delete(m.id); me.busy--; me.gpuMs += m.ms || 0; gpuAll += m.ms || 0; lenAdd(f.t.length, m.ms || 0); f.r({ pcm: m.pcm, sr: m.sr }); }
    };
    x.onerror = (e) => { clearTimeout(t); x.terminate(); if (x === w) again(e.message || "worker error"); else rej(new Error(e.message || "worker error")); };
    x.postMessage({ type: "load", opts });
  });
  // the sentences it still owes are asked again from a fresh engine; after three failures, from the old ones
  const again = async (why) => {
    console.warn("fast engine:", why); stats.fastErr = why;
    if (w) w.terminate(); w = null;
    if (over) return;
    fails++;
    try { if (fails >= 3) throw new Error("failed three times"); await begin(); if (over) return w.terminate(); for (const [id, f] of wait) w.postMessage({ type: "gen", id, text: f.t }); } catch (e) {
      try { alt = await (level ? gpuPool(...LIGHT_OLD[level]) : gpuPool(superEngines())); } catch (x) { alt = await kLoad(); }
      me.gbb = undefined;
      for (const [id, f] of [...wait]) { wait.delete(id); alt.run(f.t).then((r) => { me.busy--; f.r(r); }, () => { me.busy--; f.r(null); }); }
    }
  };
  await begin();
  return {
    dev: "gpu", pool: true, fast: true, light: !!level, ws: [me], size: 1,
    run: (t) => { me.busy++; me.jobs++; if (alt) return alt.run(t).finally(() => { me.busy--; }); return new Promise((r) => { const id = ++n; wait.set(id, { t, r }); if (w) w.postMessage({ type: "gen", id, text: t }); }); },
    // another level while it runs: the share changes at the next portion, nothing starts over
    level, setLevel(l) { this.level = l; Object.assign(opts.pace, LIGHT[l]); if (w) w.postMessage({ type: "pace", pace: opts.pace }); },
    setEase: () => {}, add: async () => {}, renew: async () => {}, drop: () => {},
    kill: () => { over = true; if (w) w.terminate(); w = null; if (alt && alt.kill) alt.kill(); },
  };
}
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
const cpuThreads = () => (lightMode() ? Math.max(1, Math.min(4, CORES - 2)) : CPU_FULL);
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

/** One old engine alone: split each sentence into short, even pieces so every job on the graphics chip costs about the same. */
function pieces(t) {
  const out = [];
  for (let p of t.split(/(?<=[,;:])\s+/)) {
    while (p.length > 70) { let k = p.lastIndexOf(" ", 55); if (k < 25) k = p.indexOf(" ", 55); if (k < 0) break; out.push(p.slice(0, k)); p = p.slice(k + 1); }
    if (out.length && (p.length < 20 || out[out.length - 1].length < 20) && out[out.length - 1].length + p.length < 75) out[out.length - 1] += " " + p;
    else out.push(p);
  }
  return out.filter((x) => /[A-Za-z0-9]/.test(x));
}
/** 3.12 (his ask, Dec 22): super charge's pieces, longer than the ones above (his 3.11 log: two engines on ~44-character
 *  pieces made ~120 characters a second, every engine always busy, the card at 70-80%: each piece is too little work
 *  for the card). Clauses are joined up to 90 characters, a longer one is cut at a space before 85. Same voice.
 *  3.14 (his log): a piece under 40 characters cost about twice as much per character, so a short piece goes into
 *  its shorter neighbour, or the two are shared evenly when together they'd pass 90; and no piece passes 90 (the
 *  rare longer one only made the engines keep bigger buffers). A short sentence on its own stays as it is. */
function longPieces(t, max = 90, min = 40) {
  const out = [];
  for (let p of t.split(/(?<=[,;:])\s+/)) {
    while (p.length > max) { let k = p.lastIndexOf(" ", max - 5); if (k < min) k = p.indexOf(" ", max - 5); if (k < 0 || k >= p.length - 1) break; out.push(p.slice(0, k)); p = p.slice(k + 1); }
    if (out.length && out[out.length - 1].length + p.length + 1 <= max) out[out.length - 1] += " " + p;
    else out.push(p);
  }
  for (let i = 0, guard = 0; i < out.length && guard < 200; i++, guard++) {
    if (out[i].length >= min || out.length < 2) continue;
    const j = i === 0 ? 1 : i === out.length - 1 ? i - 1 : (out[i - 1].length <= out[i + 1].length ? i - 1 : i + 1);
    const a = Math.min(i, j), both = out[a] + " " + out[a + 1];
    if (both.length <= max) out.splice(a, 2, both);
    else {
      const mid = both.length >> 1;
      let k = both.lastIndexOf(" ", mid); if (k < min) k = both.indexOf(" ", mid);
      if (k < 0) continue;
      out.splice(a, 2, both.slice(0, k), both.slice(k + 1));
    }
    i = Math.max(-1, a - 2);
  }
  return out.filter((x) => /[A-Za-z0-9]/.test(x));
}
/** Hand the main thread back for a moment (not a timer, so a tab behind a game isn't slowed). */
const tick = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); });

/** What the audio is doing now, for the factory page's meter: engines, and characters a
 *  second over each 10 seconds of the last few minutes. */
export const stats = { on: false, engines: 0, dev: "", rates: [], since: 0, chars: 0, idle: [], diag: [], info: null, doing: new Set(), backoff: 0 };
/** The audio log (Dec 21, 3.2): one row every 10 seconds while audio runs, so his own numbers
 *  can show where the time and memory go. The factory page keeps the last hours and lets him
 *  download them. */
const diagNow = { t0: 0, jobs: 0, chars: 0, gpuMs: 0, waitMs: 0, idle: [], renews: 0, lag: 0, mpc: [] };
function diagRow(eng, ew, q, inflight) {
  const now = performance.now();
  if (!diagNow.t0) { diagNow.t0 = now; return; }
  if (now - diagNow.t0 < 10000) return;
  const sec = (now - diagNow.t0) / 1000;
  const ws = eng.pool ? eng.ws : [];
  const gpu = gpuAll;
  const row = {
    t: Date.now(), engines: ws.filter((w) => !w.retiring).length || 1, jobs: diagNow.jobs, chars: diagNow.chars, charsPerSec: Math.round(diagNow.chars / sec),
    gpuBusyPct: ws.length ? Math.round(100 * (gpu - (diagNow.gpu0 || 0)) / (sec * 1000 * ws.length)) : null,
    waitMsPerSec: Math.round(diagNow.waitMs / sec), idlePct: diagNow.idle.length ? Math.round(100 * diagNow.idle.reduce((a, b) => a + b, 0) / diagNow.idle.length) : null,
    inflight, buffered: q.length, encBacklog: (stats.encs || []).reduce((a, e) => a + e.pending, 0) || (ew ? ew.pending : 0), renews: diagNow.renews,
    heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
    jobsPerEngine: ws.map((w) => w.jobs).join("/"),
    // 3.4: how long each engine took for one character (ms), how late the page's own clock ran
    // (the whole computer stalling, e.g. Windows writing memory to disk), the engines' own memory,
    // whether the page was hidden, and what else the factory was doing at the time
    msPerChar: diagNow.chars && ws.length ? +((gpu - (diagNow.gpu0 || 0)) / diagNow.chars).toFixed(1) : null,
    lagMs: Math.round(diagNow.lag), engMB: ws.length ? Math.round(ws.reduce((a, w) => a + (w.mem || 0), 0) / 1048576) : null,
    gpuBufMB: ws.some((w) => w.gbb !== undefined) ? Math.round(ws.reduce((a, w) => a + (w.gbb || 0), 0) / 1048576) : null,
    gpuBufs: ws.some((w) => w.gbn !== undefined) ? ws.reduce((a, w) => a + (w.gbn || 0), 0) : null,
    pageTotalMB: performance.memory ? Math.round(performance.memory.totalJSHeapSize / 1048576) : null, audioHeldMB: Math.round((stats.heldBytes || 0) / 1048576),
    bufCap: ws.length ? ws.filter((w) => w.capOn).length : null,
    // 3.8: the engines' own memory (WebAssembly), and how many engines got the model as layout + data
    wasmMB: ws.some((w) => w.wasm) ? ws.reduce((a, w) => a + (w.wasm || 0), 0) : null,
    splitOn: ws.length ? ws.filter((w) => w.split > 0).length : null,
    fast: eng.fast ? 1 : 0, share: eng.fast ? (eng.light ? Math.round(LIGHT[eng.level].duty * 100) : 100) : null, hidden: typeof document !== "undefined" && document.hidden ? 1 : 0, doing: [...stats.doing].join("+") || "-", backoff: stats.backoff,
    // 3.12: how much the engines were resting for other programs (%), and engine ms per character by piece length (xN = pieces)
    ease: Math.round((stats.ease || 0) * 100),
    // 3.13: how many times it eased in these 10 seconds, and for how many seconds
    easeOns: stats.easeOns || 0, easedS: Math.round(((stats.easedMs || 0) + (stats.ease ? now - stats.easeT : 0)) / 1000),
    lenMs: lenAcc.map((a, k) => (a.n ? LEN_B[k][2] + ":" + (a.ms / a.ch).toFixed(1) + "x" + a.n : "")).filter(Boolean).join(" "),
  };
  for (const a of lenAcc) { a.ms = 0; a.ch = 0; a.n = 0; }
  stats.easeOns = 0; stats.easedMs = 0; if (stats.ease) stats.easeT = now;
  stats.diag.push(row);
  if (stats.diag.length > 2160) stats.diag.shift();
  Object.assign(diagNow, { t0: now, jobs: 0, chars: 0, waitMs: 0, idle: [], renews: 0, gpu0: gpu, lag: 0 });
  if (row.msPerChar != null && row.jobs >= 3 && !stats.ease) { diagNow.mpc.push(row.msPerChar); if (diagNow.mpc.length > 30) diagNow.mpc.shift(); }
  return row;
}
function statChars(n) {
  const now = performance.now();
  if (!stats.since) stats.since = now;
  stats.chars += n;
  if (now - stats.since >= 10000) {
    stats.rates.push(Math.round(stats.chars / ((now - stats.since) / 1000)));
    if (stats.rates.length > 30) stats.rates.shift();
    stats.since = now; stats.chars = 0;
  }
}

/** A new audio job for one summary. */
export function newJob(stem, title, text, pages) {
  return { stem, title, text, pages, voice: VOICE, parts: [], pairs: [], partStart: 0, next: 0, total: chunk(text).length };
}

/** Record the job's text to mp3 and return the .vrbook blob. Saves the job
 *  (with the audio so far) every 150 sentences through save(), so a reload
 *  carries on from there. Returns null if stopped. */
export async function convert(j, { save, onStatus, shouldStop, putPart, getPart }) {
  const T = j.text, C = chunk(T);
  // the audio so far: each piece kept under its own key and written once (with putPart);
  // a job from before that carries its pieces inside itself, and moves them out now
  let parts = [];
  if (putPart) {
    if (j.parts && j.parts.length) { for (let n = 0; n < j.parts.length; n++) parts.push(await putPart(n, j.parts[n])); j.nparts = parts.length; j.parts = []; await save(Object.assign({}, j, { pairs: j.pairs.slice() })); }
    else for (let n = 0; n < (j.nparts || 0); n++) { const b = await getPart(n); if (!b) throw new Error("audio piece " + n + " missing"); parts.push(b); }
  } else parts = j.parts;
  stats.heldBytes = parts.reduce((x, b) => x + ((b && b.size) || 0), 0);   // the book's audio so far, kept by the page
  onLoadMsg = (m) => onStatus(m, j.next / C.length);
  onStatus("أجهّز الصوت الطبيعي…", j.next / C.length);
  let eng = null, ew = null;
  if (superMode()) {
    onStatus("سوبر تشارج: أشغّل محرك الصوت السريع على كرت الشاشة…", j.next / C.length);
    try { eng = await fastEngine(); } catch (e) { console.warn("fast engine off:", e); stats.fastErr = String(e); eng = null; }
    if (!eng) try { eng = await gpuPool(superEngines()); ew = encWorker(SR, KB); } catch (e) { console.warn("super charge off:", e); eng = null; }
  }
  if (!eng && lightMode()) {
    onStatus("سوبر ألعاب: أشغّل محرك الصوت السريع على كرت الشاشة…", j.next / C.length);
    try { eng = await fastEngine(lightPower()); } catch (e) { console.warn("fast engine off:", e); stats.fastErr = String(e); eng = null; }
    if (!eng) try { eng = await gpuPool(...LIGHT_OLD[lightPower()]); eng.light = true; ew = encWorker(SR, KB); } catch (e) { console.warn("super game off:", e); eng = null; }
  }
  if (!eng) eng = await kLoad();
  if (!window.lamejs) await loadScript(CDN + "lamejs/1.2.1/lame.min.js");
  const slow = eng.dev !== "gpu" ? " (على المعالج لأن ما فيه كرت شاشة متاح، فبيكون بطيء)" : "";
  let enc = new window.lamejs.Mp3Encoder(1, SR, KB), bufs = [], fed = 0, since = 0, i = j.next;
  const t0 = performance.now(), i0 = i;
  stats.fast = !!eng.fast; stats.fastErr = eng.fast ? null : stats.fastErr;
  // Saving goes on behind the work: the chip is fed while the last part is written
  // (a save that held the loop let the chip run dry for a moment every 150 sentences).
  let saving = Promise.resolve();
  // 3.58: the fast engine makes sound faster than one mp3 encoder writes it (about 50 times as fast as speech), so each
  // part of 150 sentences goes to the next of three. A part's place in the book is known once the parts before it are
  // written, so its sentence times are kept from its own start and added up then
  const ews = eng.fast ? [0, 1, 2].map(() => encWorker(SR, KB)) : null; let wn = 0, rel = [];
  if (ews) ew = ews[0];
  stats.encs = ews;
  const cutFast = async (next, wait) => {
    const mine = rel, out = ew.flush(), n = parts.length;
    parts.push(null); rel = []; fed = 0; since = 0; ew = ews[++wn % ews.length];
    saving = saving.then(async () => {
      const bl = new Blob(await out, { type: "audio/mpeg" });
      for (const [a, t] of mine) j.pairs.push([a, +(j.partStart + t + 0.05).toFixed(3)]);
      j.partStart += bl.size * 8 / (KB * 1000); j.next = next; j.nparts = n + 1; stats.heldBytes = (stats.heldBytes || 0) + bl.size;
      parts[n] = bl;
      try { if (putPart) parts[n] = await putPart(n, bl); await save(Object.assign({}, j, { parts: putPart ? [] : parts.slice(0, n + 1), pairs: j.pairs.slice() })); } catch (e) { console.warn("save:", e); }
    });
    if (wait) await saving;
  };
  const cut = async (next, wait) => {
    if (ews) return cutFast(next, wait);
    if (ew) bufs.push(...(await ew.flush()));
    else { const d = enc.flush(); if (d.length) bufs.push(new Uint8Array(d)); }
    const bl = new Blob(bufs, { type: "audio/mpeg" });
    j.partStart += bl.size * 8 / (KB * 1000);
    bufs = []; fed = 0; since = 0; j.next = next;
    enc = new window.lamejs.Mp3Encoder(1, SR, KB);
    if (putPart) {
      const n = parts.length;
      parts.push(bl); stats.heldBytes = (stats.heldBytes || 0) + bl.size;
      j.nparts = parts.length;
      const snap = Object.assign({}, j, { parts: [], pairs: j.pairs.slice() });
      saving = saving.then(async () => { parts[n] = await putPart(n, bl); await save(snap); }).catch((e) => console.warn("save:", e));
    } else {
      parts.push(bl); stats.heldBytes = (stats.heldBytes || 0) + bl.size;
      const snap = Object.assign({}, j, { parts: parts.slice(), pairs: j.pairs.slice() });
      saving = saving.then(() => save(snap)).catch((e) => console.warn("save:", e));
    }
    if (wait) await saving;
  };
  // super charge: add engines while each one still makes the work faster, and keep
  // the fastest number (the chip is meant to run near full, 85-95%). Each engine holds its
  // own copy of the voice in memory (about half a gigabyte), so no more than 4, and 3 on a
  // computer with little memory.
  const MAX_ENG = (navigator.deviceMemory || 8) < 8 ? 3 : 4;
  const ramp = { at: performance.now() + 20000, chars: 0, rates: {}, fixed: true };   // the count is his choice now
  const measure = async (n) => {
    if (ramp.fixed) return;
    ramp.chars += n;
    const now = performance.now();
    if (now < ramp.at) return;
    if (ramp.from === undefined) { ramp.from = now; ramp.chars = 0; ramp.at = now + 90000; return; }   // 90 s, so one slow minute doesn't decide
    ramp.rates[eng.size] = ramp.chars / ((now - ramp.from) / 1000);
    const best = Math.max(...Object.values(ramp.rates)), prev = ramp.rates[eng.size - 1];
    if (prev !== undefined && ramp.rates[eng.size] < prev * 1.05) {
      ramp.fixed = true;   // one more didn't make it clearly faster: stop adding
    } else if (eng.size < MAX_ENG) {
      try { await eng.add(); } catch (e) { ramp.fixed = true; }   // no room on the chip for another
    } else ramp.fixed = true;
    if (ramp.fixed) {
      // the fewest engines within 3% of the fastest: an engine that adds nothing only adds memory
      const keep = Math.min(...Object.keys(ramp.rates).map(Number).filter((k) => ramp.rates[k] >= best * 0.97));
      while (eng.size > keep) eng.drop();
    }
    ramp.from = undefined; ramp.at = performance.now() + 15000; ramp.chars = 0;   // let the new number settle, then measure again
  };
  // jobs waiting at each engine: enough for a few seconds of work, so a busy page
  // (a save, the Gemini tabs' updates) never lets the chip run dry
  const depth = () => (eng.fast ? (eng.light ? 32 : 96) : eng.pool ? eng.size * 6 : 1);
  function* units(from) {
    for (let k = from; k < C.length; k++) {
      const st = T.slice(C[k][0], C[k][1]);
      // 3.11 (his ask, Dec 22): super charge cuts sentences into the same short pieces as the old game mode. His log:
      // game mode, one engine on pieces of ~44 characters, made 76 characters a second; super charge, 3 engines on
      // whole sentences of ~102, made 140 together while holding 6.2 GB on his 6 GB card. Short pieces keep each
      // engine's graphics memory small, so two engines fit on the card without spilling into RAM. Same voice.
      let ps = eng.dev === "gpu" && !eng.fast ? (eng.pool ? longPieces(st) : pieces(st)) : [];
      if (ps.length < 2) ps = [st];
      for (let m = 0; m < ps.length; m++) yield { k, text: ps[m], last: m === ps.length - 1 };
    }
  }
  // Dec 21 (3.1): the chip went 80% → 30-50% and back. The jobs were refilled only when the
  // OLDEST one came back (the audio has to be written in order), so one engine on a slow
  // sentence held back new work for all the others, and they ran dry. Now every engine gets
  // its next job the moment it finishes one; finished sentences wait in order (a bounded
  // number) for the slow one. The meter shows how often an engine sat with nothing to do.
  let inflight = 0, stopping = false;
  const q = [];
  const start = () => {
    const x = it.next();
    if (x.done) return null;
    const job = { u: x.value };
    inflight++;
    job.pr = eng.run(x.value.text).then((r) => { inflight--; fill(); return r; }, () => { inflight--; fill(); return null; });
    return job;
  };
  const it = units(i);
  const fill = () => { while (!stopping && inflight < depth() && q.length < depth() * (eng.fast ? 2 : 3)) { const x = start(); if (!x) break; q.push(x); } };
  Object.assign(stats, { on: true, dev: eng.dev, engines: eng.pool ? eng.size : 1, rates: [], since: 0, chars: 0, idle: [] });
  // how often an engine had nothing queued (sampled twice a second, last minute)
  let lastT = performance.now();
  const idleT = eng.pool ? setInterval(() => { const tn = performance.now(); diagNow.lag = Math.max(diagNow.lag, tn - lastT - 500); lastT = tn; const live = eng.ws.filter((w) => !w.retiring), n = live.length, free = live.filter((w) => !w.busy).length; const v = n ? free / n : 0; stats.idle.push(v); diagNow.idle.push(v); if (stats.idle.length > 120) stats.idle.shift(); }, 500) : null;
  // engines are swapped for fresh ones every so many sentences: a long run gathers memory inside
  // the voice engine (on the graphics chip and in RAM), and a fresh engine starts clean
  const RENEW_AFTER = globalThis.__bsumRenewAfter || (eng.pool ? 3000 : 1500);   // 3.11: pieces, about twice the jobs per sentence
  let renewing = null;
  if (eng.pool && !stats.info) navigator.gpu.requestAdapter().then((a) => { const i = (a && a.info) || {}; stats.info = { gpu: [i.vendor, i.architecture, i.device, i.description].filter(Boolean).join(" "), ramGB: navigator.deviceMemory || null, cores: navigator.hardwareConcurrency || null, engines: eng.size }; }).catch(() => {});
  Object.assign(diagNow, { t0: 0, jobs: 0, chars: 0, gpuMs: 0, waitMs: 0, idle: [], renews: 0, gpu0: gpuAll, lag: 0, mpc: [] });
  // 3.4: when every sentence suddenly takes far longer (his log, Dec 21: 15 → 40-77 ms a character
  // while Windows ran out of memory and wrote it to disk), one engine goes, which frees its memory.
  // 3.12 (his ask, Dec 22): a milder slowdown (another program using the card) only eases the engines about 10%;
  // an engine that went comes back after 3 calm minutes, not 10.
  // 3.13 (his ask): back to full after 15 calm seconds (checked every 5 s), since his agents open and close programs in short bursts
  const want = eng.pool ? eng.size : 1;
  let slowRows = 0, easeRows = 0, calmRows = 0, easedAt = 0, calmSince = performance.now(), adding = false;
  stats.backoff = 0; stats.ease = 0; stats.easeOns = 0; stats.easedMs = 0;
  const setEase = (f) => {
    const now = performance.now();
    if (f && !stats.ease) { stats.easeOns++; stats.easeT = now; }
    if (!f && stats.ease) stats.easedMs += now - stats.easeT;
    stats.ease = f; if (eng.pool && eng.setEase) eng.setEase(f);
  };
  const q5 = { t0: performance.now(), g0: gpuAll, ch: 0, calm: 0 };
  const quickCalm = (n) => {
    q5.ch += n;
    const now = performance.now();
    if (now - q5.t0 < 5000) return;
    const mpc = q5.ch ? (gpuAll - q5.g0) / q5.ch : null;
    Object.assign(q5, { t0: now, g0: gpuAll, ch: 0 });
    if (!stats.ease || mpc == null) { q5.calm = 0; return; }
    const m = diagNow.mpc.slice().sort((a, b) => a - b), base = m.length >= 6 ? m[m.length >> 2] : null;
    if (base && mpc <= base * 1.15) { if (++q5.calm >= 3) { setEase(0); q5.calm = 0; } } else q5.calm = 0;
  };
  const backoff = (row) => {
    if (!eng.pool || eng.fast || !row || row.msPerChar == null) return;   // the fast engine is one, and his word for it is the whole card
    const m = diagNow.mpc.slice(0, -1).slice().sort((a, b) => a - b), base = m.length >= 6 ? m[m.length >> 1] : null;
    const live = eng.ws.filter((w) => !w.retiring).length;
    if (base && row.msPerChar > base * 2.5 && row.jobs >= 1) slowRows++; else slowRows = 0;
    // the normal speed for easing: the faster quarter of full-speed rows, so short busy bursts don't raise it
    const fast = m.length >= 6 ? m[m.length >> 2] : null;
    if (fast && row.msPerChar > fast * 1.4 && row.jobs >= 1) easeRows++; else easeRows = 0;
    if (base && row.msPerChar <= base * 1.15) calmRows++; else calmRows = 0;
    // the normal speed is learned only from rows at full speed; after 10 minutes eased it goes back to full to look again
    if (!stats.ease && easeRows >= 2) { setEase(0.1); calmRows = 0; q5.calm = 0; easedAt = performance.now(); }
    else if (stats.ease && performance.now() - easedAt > 10 * 60000) setEase(0);
    if (slowRows >= 3 && live > 1) { eng.drop(); stats.backoff++; slowRows = 0; calmSince = performance.now(); diagNow.mpc = []; return; }
    if (slowRows) { calmSince = performance.now(); return; }
    if (live < want && !adding && performance.now() - calmSince > 3 * 60000) {
      adding = true; calmSince = performance.now();
      eng.add().then(() => { stats.backoff = Math.max(0, stats.backoff - 1); }, () => {}).finally(() => { adding = false; });
    }
  };
  fill();
  let acc = [], asr = 24000;
  while (q.length) {
    const fl0 = q.shift(), u = fl0.u, w0 = performance.now(), r = await fl0.pr;
    diagNow.waitMs += performance.now() - w0;
    fill();
    if (r) { statChars(u.text.length); diagNow.jobs++; diagNow.chars += u.text.length; await measure(u.text.length); quickCalm(u.text.length); stats.engines = eng.pool ? eng.ws.filter((w) => !w.retiring).length : 1; }
    if (eng.fast && eng.light && eng.level !== lightPower()) eng.setLevel(lightPower());
    backoff(diagRow(eng, ew, q, inflight));
    if (eng.pool && !eng.fast) {
      // swapped after so many sentences, or sooner when its memory on the chip has grown to twice
      // what it held after its first 20 sentences (plus 200 MB)
      const old = !renewing && eng.ws.find((w) => !w.retiring && (w.jobs >= RENEW_AFTER || (w.gb0 !== undefined && w.gbb > w.gb0 * 2 + 200 * 1048576)));
      if (old) { diagNow.renews++; renewing = eng.renew(old).catch((e) => console.warn("renew:", e)).finally(() => { renewing = null; }); }
    }
    if (ews && ews.some((e) => e.pending > 300)) await new Promise((res) => { const t = () => (ews.some((e) => e.pending > 200) ? setTimeout(t, 200) : res()); t(); });   // never more sound waiting than the encoders can take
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
      if (ews) rel.push([C[i][0], fed / SR]); else j.pairs.push([C[i][0], +(j.partStart + fed / SR + 0.05).toFixed(3)]);
      // lamejs makes silent output when it resamples 24k itself, so resample to 22050 first
      // (in the encoding worker when there is one)
      if (ew) { fed += Math.floor(src.length / (asr / SR)); since++; ew.encPcm(src, asr); if (since >= 150) await cut(i + 1); }
      else {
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
    }
    const done = i + 1;
    let eta = "";
    if (done - i0 >= 5) { const per = (performance.now() - t0) / 1000 / (done - i0); eta = "، باقي تقريباً " + Math.ceil((per * (C.length - done) + 30) / 60) + " دقيقة"; }
    onStatus(`أحوّله لصوت${eng.light ? ` (سوبر ألعاب، ${LIGHT_NAME[eng.level || lightPower()]})` : eng.fast ? " (سوبر تشارج، المحرك السريع)" : eng.pool ? " (سوبر تشارج، " + eng.size + " محركات)" : ""}: ${Math.floor(done / C.length * 100)}%${eta}${slow}`, done / C.length);
    if (shouldStop() && done < C.length) {
      stopping = true;
      if (eng.fast) q.length = 0; else for (const x of q.splice(0)) await x.pr.catch(() => {});
      if (since) await cut(done, true);
      await saving;
      if (renewing) await renewing;
      if (eng.pool) eng.kill();
      for (const e of ews || [ew]) if (e) e.kill();
      if (idleT) clearInterval(idleT);
      stats.on = false;
      return null;
    }
  }
  if (since) await cut(C.length, true);
  await saving;
  if (renewing) await renewing;
  if (eng.pool) eng.kill();
  for (const e of ews || [ew]) if (e) e.kill();
  if (idleT) clearInterval(idleT);
  stats.on = false;
  const meta = { v: 1, title: j.title, lang: "en", text: T, pages: j.pages, pairs: j.pairs, voice: j.voice, sr: SR, kbps: KB };
  const js = new TextEncoder().encode(JSON.stringify(meta)), head = new Uint8Array(8);
  head.set([86, 82, 66, 49]);
  new DataView(head.buffer).setUint32(4, js.length, true);
  return new Blob([head, js, ...parts], { type: "application/octet-stream" });
}
