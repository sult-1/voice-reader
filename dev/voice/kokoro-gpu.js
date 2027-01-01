// Kokoro on WebGPU, written for speed: the same voice model (the same weights, 32-bit, from the same file the
// factory already keeps in the browser), run by our own graphics programs in place of a general engine.
// Why: the general engine ran one sentence at a time, sent the work back to the processor for six layers (LSTM) in
// every sentence, and made hundreds of tiny jobs the card finished before the next one arrived. Here many sentences
// lie one after another on ONE timeline (a gap of silence between them, so none touches the next), every layer runs
// on the card over the whole timeline, and the card hears from the page twice per batch.
//
// Timelines: tokens; then 40 frames a second (S=1), 80 (S=2), 800 (S=20), 4800 (S=120), samples 24000 (S=600).
// Every buffer is [time][channels], channels rounded up to 4. seg[i] = first token, tokens, first frame, frames.

export const GAP = 2;                       // silent frames (40 a second) between sentences: 40 at 800/s, more than any layer reaches (25)
// what the heavier steps cost on his card (RTX 2060), in hundredths of a millisecond, for one sentence of 340 frames and
// 140 tokens: only used to cut the work into even portions (see even()); a step not named here counts as a tenth of one
const COST = { "conv1 768>768 S0": 23, attention: 20, "conv1 768>2048 S0": 31, "conv1 2048>768 S0": 59, "conv1 768>512 S0": 22, "conv1 640>2048 S0": 26, "conv5 512>512 S0": 69, "conv1 512>2048 S0": 21, "conv1 640>2048 S1": 47, 
  "conv3 512>512 S1": 44, "conv3 512>256 S2": 44, "conv1 512>256 S2": 16, "conv3 256>256 S2": 23, "conv3 514>1024 S1": 55, "conv1 514>1024 S1": 22, "conv3 1024>1024 S1": 107, "conv3 1090>1024 S1": 114, "conv1 1090>1024 S1": 46, "conv3 1090>512 S2": 113, "conv1 1090>512 S2": 47, "conv3 512>512 S2": 54,
  "conv12 22>256 S120": 242, "conv7 256>256 S20": 154, "upconv 512>256 S2": 109, "conv3 256>256 S20": 73, "conv11 256>256 S20": 237, "conv1 22>128 S120": 16, "stats 128 S120": 49, "adain 128 S120": 15, "conv11 128>128 S120": 333, "upconv 256>128 S20": 161, "conv3 128>128 S120": 103, "conv7 128>128 S120": 217, "map 128 S120": 19, "conv7 128>22 S120": 193 };
const r4 = (c) => Math.ceil(c / 4) * 4;

/** The tensors of an .onnx file, by name, as views into its bytes. */
export function readOnnx(u8) {
  const td = new TextDecoder();
  const rv = (p) => { let x = 0, m = 1, b; do { b = u8[p.i++]; x += (b & 127) * m; m *= 128; } while (b & 128); return x; };
  const fl = (s, e) => { const o = [], p = { i: s }; while (p.i < e) { const k = rv(p), w = k % 8, n = Math.floor(k / 8); let a = p.i, v = 0; if (w === 0) v = rv(p); else if (w === 1) p.i += 8; else if (w === 5) p.i += 4; else if (w === 2) { const l = rv(p); a = p.i; p.i += l; } else throw new Error("onnx"); o.push({ n, w, a, e: p.i, v }); } return o; };
  const g = fl(0, u8.length).find((f) => f.n === 7), out = {};
  for (const f of fl(g.a, g.e)) {
    if (f.n !== 5) continue;
    const q = fl(f.a, f.e), dims = [];
    for (const x of q) if (x.n === 1) { if (x.w === 0) dims.push(x.v); else { const p = { i: x.a }; while (p.i < x.e) dims.push(rv(p)); } }
    const raw = q.find((x) => x.n === 9), nm = q.find((x) => x.n === 8), dt = q.find((x) => x.n === 2);
    if (raw && dt.v === 1) out[td.decode(u8.subarray(nm.a, nm.e))] = { dims, f: () => new Float32Array(u8.slice(raw.a, raw.e).buffer) };
  }
  return out;
}

export class Kokoro {
  /** opts: frames = the longest timeline of one batch at 40 frames a second; tokens = its tokens; segs = its sentences */
  static async load(gpu, W, opts = {}) {
    const k = new Kokoro();
    k.opt = { frames: 2400, tokens: 1600, segs: 48, ...opts };
    const ad = opts.adapter || (await gpu.requestAdapter({ powerPreference: "high-performance" }));
    if (!ad) throw new Error("no gpu");
    const L = ad.limits, want = ["timestamp-query"].filter((x) => (opts.profile || opts.pace) && ad.features.has(x));
    k.dev = await ad.requestDevice({ requiredFeatures: want, requiredLimits: { maxStorageBufferBindingSize: L.maxStorageBufferBindingSize, maxBufferSize: L.maxBufferSize, maxStorageBuffersPerShaderStage: Math.min(10, L.maxStorageBuffersPerShaderStage), maxComputeInvocationsPerWorkgroup: Math.min(1024, L.maxComputeInvocationsPerWorkgroup), maxComputeWorkgroupSizeX: Math.min(1024, L.maxComputeWorkgroupSizeX), maxComputeWorkgroupStorageSize: Math.min(32768, L.maxComputeWorkgroupStorageSize) } });
    k.inv = k.dev.limits.maxComputeInvocationsPerWorkgroup;
    k.lost = false; k.dev.lost.then((i) => { k.lost = true; k.lostWhy = i.message; });
    k.errs = []; k.dev.onuncapturederror = (e) => { k.errs.push(e.error.message); if (k.errs.length < 4) console.error("gpu:", e.error.message); };
    k.put = (a) => k.put0(a); k.W = W; k.pipes = new Map(); k.pend = []; k.bytes = 0; k.pool = new Map();
    k.build();
    await Promise.all(k.pend);
    k.W = null;
    if (k.errs.length) throw new Error(k.errs[0]);
    return k;
  }
  buf(bytes, usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC) { bytes = Math.ceil(bytes / 16) * 16; this.bytes += bytes; return this.dev.createBuffer({ size: bytes, usage }); }
  put0(f32) { const b = this.buf(f32.byteLength); this.dev.queue.writeBuffer(b, 0, f32); return b; }

  // ------------------------------------------------------------ weights --
  /** [out][in][k] (or a linear layer [in][out]) as [k][in][outs]: neighbours in a work group make neighbouring outs, so
   *  they read neighbouring weights and the card fetches them in one go (1.3 → 5 thousand billion sums a second on his) */
  convW(name, lin) {
    const t = this.W[name]; if (!t) throw new Error("no weight " + name);
    const a = t.f(), [d0, d1] = t.dims, K = t.dims[2] || 1, O = lin ? d1 : d0, I = lin ? d0 : d1, O4 = r4(O) / 4, I4 = r4(I);
    const r = new Float32Array(O4 * K * I4 * 4);
    for (let o = 0; o < O; o++) for (let i = 0; i < I; i++) for (let k = 0; k < K; k++) r[(k * I4 + i) * O4 * 4 + o] = lin ? a[i * d1 + o] : a[(o * d1 + i) * K + k];
    return { b: this.put0(r), O, I, K };
  }
  vec(name, n) { const a = name ? this.W[name].f() : new Float32Array(n); const r = new Float32Array(r4(a.length)); r.set(a); return this.put0(r); }

  // ------------------------------------------------------------ programs --
  /** One step: code (WGSL without bindings), its buffers ("r" read, "w" read-write), and how many groups to run. */
  step(name, code, bufs, groups) {
    const decl = "struct U{T:u32,F:u32,N:u32,seed:u32}\n@group(0) @binding(0) var<uniform> u:U;\n" + bufs.map(([v, ty, b, m], i) => `@group(0) @binding(${i + 1}) var<storage,${m === "w" ? "read_write" : "read"}> ${v}:array<${ty}>;`).join("\n") + "\n";
    const src = decl + code;
    let p = this.pipes.get(src);
    if (!p) { p = { name }; this.pipes.set(src, p); p.bgl = this.dev.createBindGroupLayout({ entries: [{ binding: 0, visibility: 4, buffer: { type: "uniform" } }, ...bufs.map((b, i) => ({ binding: i + 1, visibility: 4, buffer: { type: b[3] === "w" ? "storage" : "read-only-storage" } }))] });
      p.ready = this.dev.createComputePipelineAsync({ label: name, layout: this.dev.createPipelineLayout({ bindGroupLayouts: [p.bgl] }), compute: { module: this.dev.createShaderModule({ code: src, label: name }), entryPoint: "main" } }).then((x) => { p.pl = x; }, (e) => { this.errs.push(name + ": " + e.message); }); this.pend.push(p.ready); }
    const st = { name, p, groups, out: bufs.find((b) => b[3] === "w")[2] };
    const ub = this.cur.ub;
    this.pend.push(p.ready.then(() => { if (p.pl) st.bg = this.dev.createBindGroup({ layout: p.bgl, entries: [ub, ...bufs.map((b) => b[2])].map((buffer, binding) => ({ binding, resource: { buffer } })) }); }));
    this.cur.steps.push(st);
  }
  // scratch buffers, handed out and taken back while the layers are laid out (the layout is the same for every batch)
  tmp(S, C) { const n = (S ? this.opt.frames * S + 8 : this.opt.tokens + 8) * r4(C) * 4, key = Math.ceil(n / 65536), l = this.pool.get(key) || []; const b = l.pop() || this.buf(key * 65536); b.key = key; return { b, S, C }; }
  /** a buffer of its own, for what a batch keeps between its halves (the other batch's work must not land in it) */
  keep(S, C) { return { b: this.buf((S ? this.opt.frames * S + 8 : this.opt.tokens + 8) * r4(C) * 4), S, C }; }
  free(...xs) { for (const x of xs) { const l = this.pool.get(x.b.key) || []; l.push(x.b); this.pool.set(x.b.key, l); } }

  /** WGSL: L = frames on this timeline; sg(t) = 1 + the sentence frame t belongs to, 0 in a gap. */
  tl(S) {
    if (!S) return `fn LL()->u32{return u.T;}fn sg(t:u32)->u32{return so[t];}`;
    return `fn LL()->u32{return u.F*${S}u;}fn sg(t:u32)->u32{let s=so[t/${S}u];${S === 120 ? "if(s==0u&&t>0u&&t%120u==0u){return so[t/120u-1u];}" : ""}return s;}`;
  }
  so(S) { return ["so", "u32", S ? this.cur.sof : this.cur.sot, "r"]; }
  rng(S) { return S ? `let sb=seg[si].z*${S}u;let sn=seg[si].w*${S}u${S === 120 ? "+1u" : ""};` : `let sb=seg[si].x;let sn=seg[si].y;`; }
  len(S) { return (n) => (S ? n.F * S : n.T); }

  /** y = conv(x) [+ res] [* scale]; works for linear layers too (K = 1) */
  conv(x, w, bias, { D = 1, res = null, scale = 1, stride = 1, pad = null, out = null } = {}) {
    const { O, I, K } = w, S = x.S, P = pad == null ? ((K - 1) / 2) * D : pad, S2 = S / stride, y = out || this.tmp(S2, O), I4 = r4(I) / 4, O4 = r4(O) / 4;
    // 16 frames (D apart) by 8 channels at once, a window of input rows sliding along the kernel: on his card (RTX 2060)
    // far faster than reading every row again for every step of the kernel
    const TB = stride > 1 ? 1 : 16, OB = Math.min(2, O4), wx = K === 1 ? 1 : 2, wy = Math.min(32 / wx, Math.ceil(O4 / OB)), DD = stride > 1 ? 1 : D;
    let s = this.tl(S2) + `const I4=${I4}u;const O4=${O4}u;\n@compute @workgroup_size(${wx},${wy},1) fn main(@builtin(global_invocation_id) g:vec3<u32>){let t0=(g.x/${DD}u)*${DD * TB}u+g.x%${DD}u;let L=LL();let o0=g.y*${OB}u;if(t0>=L||o0>=O4){return;}\n`;
    for (let t = 0; t < TB; t++) for (let b = 0; b < OB; b++) s += `var a${t}_${b}=bi[min(o0+${b}u,O4-1u)];`;
    s += `let base=i32(t0*${stride}u)-${P};\nfor(var c=0u;c<I4;c++){let p=u32(base)*I4+c;`;
    const sums = (rows) => { let z = ""; for (let b = 0; b < OB; b++) { for (let r = 0; r < 4; r++) z += `let m${b}_${r}=w[(z+${r}u)*O4+o0+${b}u];`; for (let t = 0; t < TB; t++) for (let r = 0; r < 4; r++) z += `a${t}_${b}=fma(vec4(r${t}[${r}]),m${b}_${r},a${t}_${b});`; } return z; };
    for (let i = 0; i < TB; i++) s += `var r${i}=x[p+${i * D}u*I4];`;
    if (K === 1) s += `let z=c*4u;${sums()}`;
    else { s += `for(var k=0u;k<${K}u;k++){let z=(k*I4+c)*4u;${sums()}`; for (let i = 0; i < TB - 1; i++) s += `r${i}=r${i + 1};`; s += `r${TB - 1}=x[p+(k+${TB}u)*${D}u*I4];}`; }
    s += `}\n`;
    for (let t = 0; t < TB; t++) { s += `{let t=t0+${t * DD}u;if(t<L){let f=sg(t)!=0u;`; for (let b = 0; b < OB; b++) s += `if(o0+${b}u<O4){let i=t*O4+o0+${b}u;y[i]=select(vec4(0.0),(a${t}_${b}${res ? "+rs[i]" : ""})*${scale},f);}`; s += `}}`; }
    s += `}`;
    const len = this.len(S2), gy = Math.ceil(Math.ceil(O4 / OB) / wy);
    this.step(`conv${K} ${I}>${O} S${S}`, s, [["x", "vec4<f32>", x.b], ["w", "vec4<f32>", w.b], ["bi", "vec4<f32>", bias], ["y", "vec4<f32>", y.b, "w"], this.so(S2), ...(res ? [["rs", "vec4<f32>", res.b]] : [])], (n) => [Math.ceil(Math.ceil(len(n) / (DD * TB)) * DD / wx), gy]);
    return y;
  }
  lin(x, name, bias, o) { return this.conv(x, this.convW(name, true), this.vec(bias), o); }

  /** mean and variance of every channel over each sentence */
  stats(x, own = false) {
    const C4 = r4(x.C) / 4, WX = Math.min(32, C4), R = Math.min(32, this.inv >> 5), st = this.statBuf(C4 + (own ? 'x' : ''), C4);
    const code = `var<workgroup> m:array<vec4<f32>,${WX * R}>;var<workgroup> q:array<vec4<f32>,${WX * R}>;
@compute @workgroup_size(${WX},${R},1) fn main(@builtin(workgroup_id) wg:vec3<u32>,@builtin(local_invocation_id) l:vec3<u32>){let si=wg.x;if(si>=u.N){return;}let c=wg.y*${WX}u+l.x;${this.rng(x.S)}
let base=x[sb*${C4}u+min(c,${C4 - 1}u)];let n8=(sn+${R - 1}u)/${R}u;var a=vec4(0.0);var b=vec4(0.0);if(c<${C4}u){for(var t=l.y*n8;t<min(sn,(l.y+1u)*n8);t++){let v=x[(sb+t)*${C4}u+c]-base;a+=v;b+=v*v;}}
m[l.y*${WX}u+l.x]=a;q[l.y*${WX}u+l.x]=b;workgroupBarrier();if(l.y==0u&&c<${C4}u){var A=vec4(0.0);var B=vec4(0.0);for(var i=0u;i<${R}u;i++){A+=m[i*${WX}u+l.x];B+=q[i*${WX}u+l.x];}A=A/f32(sn);y[(si*${C4}u+c)*2u]=A+base;y[(si*${C4}u+c)*2u+1u]=max(B/f32(sn)-A*A,vec4(0.0));}}`;
    this.step(`stats ${x.C} S${x.S}`, code, [["x", "vec4<f32>", x.b], ["y", "vec4<f32>", st, "w"], ["seg", "vec4<u32>", this.cur.seg]], (n) => [n.N, Math.ceil(C4 / WX)]);
    return st;
  }
  statBuf(n, C4) { const k = "st" + n; return this[k] || (this[k] = this.buf(this.opt.segs * C4 * 32)); }
  /** the style layer of that name: where its gains sit in the style table */
  gain(name) { const g = this.gains[name]; if (g === undefined) throw new Error("no style " + name); return g; }
  /** AdaIN by the style, then an activation: "snake" (x + sin²(ax)/a) or a leaky ramp */
  adain(x, style, { act = null, alpha = null, st = null } = {}) {
    const C4 = r4(x.C) / 4, go = this.gain(style), y = this.tmp(x.S, x.C);
    st = st || this.stats(x);
    const code = this.tl(x.S) + `@compute @workgroup_size(${Math.min(C4, 32)},4,1) fn main(@builtin(global_invocation_id) g:vec3<u32>){let c=g.x;let L=LL();if(c>=${C4}u){return;}for(var j=0u;j<4u;j++){let t=g.y*4u+j;if(t>=L){return;}let i=t*${C4}u+c;let s=sg(t);if(s==0u){y[i]=vec4(0.0);continue;}
let k=(s-1u)*${C4}u+c;let e=(s-1u)*u32(${this.gainN / 4});var v=(x[i]-st[k*2u])*inverseSqrt(st[k*2u+1u]+1e-5)*(1.0+ga[e+${go / 4}u+c])+ga[e+${go / 4 + C4}u+c];
${alpha ? "let al=ab[c];let z=sin(al*v);v=v+z*z/al;" : act ? `v=select(v*${act},v,v>=vec4(0.0));` : ""}y[i]=v;}}`;
    const len = this.len(x.S);
    this.step(`adain ${x.C} S${x.S}`, code, [["x", "vec4<f32>", x.b], ["st", "vec4<f32>", st], ["ga", "vec4<f32>", this.cur.gainB], ["y", "vec4<f32>", y.b, "w"], this.so(x.S), ...(alpha ? [["ab", "vec4<f32>", alpha]] : [])], (n) => [Math.ceil(C4 / Math.min(C4, 32)), Math.ceil(len(n) / 16)]);
    return y;
  }
  /** one value in, one out, element by element */
  map(x, expr, { b = null, out = null, C = x.C } = {}) {
    const C4 = r4(C) / 4, y = out || this.tmp(x.S, C), len = this.len(x.S);
    this.step(`map ${C} S${x.S}`, this.tl(x.S) + `@compute @workgroup_size(${Math.min(C4, 32)},4,1) fn main(@builtin(global_invocation_id) g:vec3<u32>){let L=LL();let c=g.x;if(c>=${C4}u){return;}for(var j=0u;j<4u;j++){let t=g.y*4u+j;if(t>=L){return;}let i=t*${C4}u+c;let v=x[i];y[i]=select(vec4(0.0),${expr},sg(t)!=0u);}}`,
      [["x", "vec4<f32>", x.b], ["y", "vec4<f32>", y.b, "w"], this.so(x.S), ...(b ? [["b", "vec4<f32>", b.b]] : [])], (n) => [Math.ceil(C4 / Math.min(C4, 32)), Math.ceil(len(n) / 16)]);
    return y;
  }
  lrelu(a) { return `select(v*${a},v,v>=vec4(0.0))`; }
  layerNorm(x, g, b, eps, { act = null, ada = null } = {}) {
    const C4 = r4(x.C) / 4, y = this.tmp(x.S, x.C), len = this.len(x.S), go = ada ? this.gain(ada) : 0;
    const code = this.tl(x.S) + `@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) q:vec3<u32>){let t=q.x;if(t>=LL()){return;}let s=sg(t);let o=t*${C4}u;if(s==0u){for(var c=0u;c<${C4}u;c++){y[o+c]=vec4(0.0);}return;}
var m=0.0;for(var c=0u;c<${C4}u;c++){m+=dot(x[o+c],vec4(1.0));}m/=${x.C}.0;var d=0.0;for(var c=0u;c<${C4}u;c++){let z=x[o+c]-m;d+=dot(z,z);}let r=inverseSqrt(d/${x.C}.0+${eps});
for(var c=0u;c<${C4}u;c++){var v=(x[o+c]-m)*r;${ada ? `let e=(s-1u)*${this.gainN / 4}u+${go / 4}u+c;v=v*(1.0+ga[e])+ga[e+${C4}u];` : "v=v*gm[c]+bt[c];"}${act ? `v=select(v*${act},v,v>=vec4(0.0));` : ""}y[o+c]=v;}}`;
    this.step(`ln ${x.C}`, code, [["x", "vec4<f32>", x.b], ["y", "vec4<f32>", y.b, "w"], this.so(x.S), ...(ada ? [["ga", "vec4<f32>", this.cur.gainB]] : [["gm", "vec4<f32>", this.vec1(g)], ["bt", "vec4<f32>", this.vec1(b)]])], (n) => [Math.ceil(len(n) / 64)]);
    return y;
  }
  vec1(name) { const c = this.vcache || (this.vcache = {}); return c[name] || (c[name] = this.vec(name)); }
  /** x then the style (128 numbers a sentence, from `off` of the voice's 256) after it */
  catStyle(x, out = null) {
    const C4 = r4(x.C) / 4, y = out || this.tmp(x.S, x.C + 128), len = this.len(x.S);
    this.step("cat style", this.tl(x.S) + `@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) q:vec3<u32>){let t=q.x;if(t>=LL()){return;}let s=sg(t);let o=t*${C4 + 32}u;for(var c=0u;c<${C4}u;c++){y[o+c]=x[t*${C4}u+c];}for(var c=0u;c<32u;c++){if(s==0u){y[o+${C4}u+c]=vec4(0.0);}else{y[o+${C4}u+c]=sty[(s-1u)*64u+32u+c];}}}`,
      [["x", "vec4<f32>", x.b], ["y", "vec4<f32>", y.b, "w"], ["sty", "vec4<f32>", this.cur.style], this.so(x.S)], (n) => [Math.ceil(len(n) / 64)]);
    return y;
  }
  /** Both directions of an LSTM, 256 cells each. Its input part is one matrix product over the whole timeline; the
   *  part that must go word by word runs as one group of 256 per sentence and direction. */
  lstm(x, [wn, rn, bn], out = null) {
    const w = this.W[wn], I = w.dims[2], a = w.f(), lw = new Float32Array(2048 * I);
    for (let d = 0; d < 2; d++) lw.set(a.subarray(d * 1024 * I, (d + 1) * 1024 * I), d * 1024 * I);
    this.W["~" + wn] = { dims: [2048, I], f: () => lw };
    const ba = this.W[bn].f(), b2 = new Float32Array(2048);
    for (let d = 0; d < 2; d++) for (let i = 0; i < 1024; i++) b2[d * 1024 + i] = ba[d * 2048 + i] + ba[d * 2048 + 1024 + i];
    const pre = this.conv(x, this.convW("~" + wn), this.put(b2)), R = this.put(this.turned(this.W[rn].f())), y = out || this.tmp(x.S, 512);   // R: [dir][gate iofc][k][cell] of 4 numbers
    delete this.W["~" + wn];
    // for games (even()) the word by word part goes in turns of 128 steps, so that it too fits in short portions: the last
    // turn's output is where the next one goes on from, and the cells wait in a buffer of their own
    const Q = 128, turns = this.opt.pace ? Math.ceil((x.S ? this.opt.frames : Math.min(512, this.opt.tokens)) / Q) : 1, cells = turns > 1 ? this.cells || (this.cells = this.buf(this.opt.segs * 2048)) : null;
    const code = (r) => `var<workgroup> h:array<vec4<f32>,64>;var<workgroup> ph:array<f32,256>;
@compute @workgroup_size(256) fn main(@builtin(workgroup_id) wg:vec3<u32>,@builtin(local_invocation_id) l:vec3<u32>){let si=wg.x;let d=wg.y;if(si>=u.N){return;}${this.rng(x.S)}let e=l.x;if(e<64u){h[e]=vec4(0.0);}var c=0.0;let n=sn;${turns > 1 ? `if(n<=${r * Q}u){return;}let at=(si*2u+d)*256u+e;` : ""}${r ? `c=cs[at];if(e<64u){let o=(sb+select(${r * Q - 1}u,n-${r * Q}u,d==1u))*512u+d*256u+e*4u;h[e]=vec4(y[o],y[o+1u],y[o+2u],y[o+3u]);}` : ""}
let r0=d*65536u+e;let r1=r0+16384u;let r2=r1+16384u;let r3=r2+16384u;
for(var j=${r * Q}u;j<${turns > 1 ? `min(n,${(r + 1) * Q}u)` : "n"};j++){let t=sb+select(j,n-1u-j,d==1u);workgroupBarrier();
var a=vec4(0.0);for(var k=0u;k<64u;k+=8u){${[...Array(8).keys()].map((i) => `let q${i}=h[k+${i}u];let w${i}=R[r0+(k+${i}u)*256u];let x${i}=R[r1+(k+${i}u)*256u];let y${i}=R[r2+(k+${i}u)*256u];let z${i}=R[r3+(k+${i}u)*256u];`).join("")}${[...Array(8).keys()].map((i) => `a+=vec4(dot(w${i},q${i}),dot(x${i},q${i}),dot(y${i},q${i}),dot(z${i},q${i}));`).join("")}}
let o=t*2048u+d*1024u+e;a+=vec4(p[o],p[o+256u],p[o+512u],p[o+768u]);let g=1.0/(1.0+exp(-a.xyz));c=g.z*c+g.x*tanh(clamp(a.w,-20.0,20.0));let hh=g.y*tanh(clamp(c,-20.0,20.0));ph[e]=hh;y[t*512u+d*256u+e]=hh;
workgroupBarrier();if(e<64u){h[e]=vec4(ph[e*4u],ph[e*4u+1u],ph[e*4u+2u],ph[e*4u+3u]);}}${turns > 1 ? "cs[at]=c;" : ""}}`;
    this.zero(y);
    for (let r = 0; r < turns; r++) this.step(`lstm S${x.S} ${r}`, code(r), [["p", "f32", pre.b], ["R", "vec4<f32>", R], ["y", "f32", y.b, "w"], ["seg", "vec4<u32>", this.cur.seg], ...(cells ? [["cs", "f32", cells, "w"]] : [])], (n) => [n.N, 2]);
    this.free(pre);
    return y;
  }
  turned(a) { const r = new Float32Array(a.length); for (let g = 0; g < 8; g++) for (let c = 0; c < 256; c++) for (let k = 0; k < 64; k++) for (let q = 0; q < 4; q++) r[(g * 16384 + k * 256 + c) * 4 + q] = a[(g * 256 + c) * 256 + k * 4 + q]; return r; }
  zero(y) { const C4 = r4(y.C) / 4, len = this.len(y.S); this.step("zero", `@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) q:vec3<u32>){if(q.x<arrayLength(&y)){y[q.x]=vec4(0.0);}}`, [["y", "vec4<f32>", y.b, "w"]], (n) => [Math.ceil(len(n) * C4 / 256)]); }

  // ------------------------------------------------------------ the model --
  build() {
    // every style layer (a matrix on the sentence's style): all of them in one table, done in one step each half
    const names = Object.keys(this.W).filter((n) => /\.fc\.weight$/.test(n)); this.gains = {}; let at = 0;
    for (const half of [1, 0]) for (const n of names) if (/^encoder/.test(n) === !!half) { this.gains[n.slice(0, -10)] = at; const C = this.W[n].dims[0] / 2; at += r4(C) * 2; if (half) this.gainEnc = at; }
    this.gainN = at;
    const gw = new Float32Array(at * 128), gb = new Float32Array(at);
    for (const n of names) { const a = this.W[n].f(), b = this.W[n.replace(/weight$/, "bias")].f(), C = this.W[n].dims[0] / 2, o = this.gains[n.slice(0, -10)]; for (let h = 0; h < 2; h++) { gw.set(a.subarray(h * C * 128, (h + 1) * C * 128), (o + h * r4(C)) * 128); gb.set(b.subarray(h * C, (h + 1) * C), o + h * r4(C)); } }
    const gt = new Float32Array(at * 128); for (let r = 0; r < at; r++) for (let j = 0; j < 128; j++) gt[j * at + r] = gw[r * 128 + j];
    this.gwB = this.put(gt); this.gbB = this.put(gb);
    const O = this.opt, st = GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST;
    // two sets of everything a batch keeps between its two halves, so one batch's words are read while another speaks
    this.ctx = [0, 1].map(() => ({ ub: this.buf(16, st), ub2: this.buf(16, st), seg: this.buf(O.segs * 16), sot: this.buf((O.tokens + 8) * 4), sof: this.buf((O.frames + 8) * 4), tok: this.buf((O.tokens + 8) * 8), al: this.buf((O.frames + 8) * 4), style: this.buf(O.segs * 1024), gainB: this.buf(O.segs * at * 4), steps: [], s1: null, s2: null,
      dur: this.buf((O.tokens + 8) * 4), durR: this.buf((O.tokens + 8) * 4, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST) }));
    this.outs = [0, 1, 2].map(() => this.buf((O.frames + 8) * 2400, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST));
    const w1 = {}, cw = this.convW.bind(this), vc = this.vec.bind(this);   // weights go to the card once, both sets use them
    this.convW = (n, l) => w1[n] || (w1[n] = cw(n, l)); this.vec = (n, c) => (n ? w1["b:" + n] || (w1["b:" + n] = vc(n, c)) : vc(n, c));
    const put = this.put, puts = [];
    let pi = 0, second = false;
    this.put = (a) => { if (!second) { const b = put(a); puts.push(b); return b; } return puts[pi++]; };
    for (const c of this.ctx) { this.cur = c; this.part1(c); this.part2(c); if (!second) { second = true; pi = 0; } }
    this.put = put; delete this.convW; delete this.vec;
  }
  part1(c) {
    // the style table: rows of 128-number dot products
    const code = (lo, hi, off) => `@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g:vec3<u32>){let r=${lo}u+g.x*4u;if(r>=${hi}u||g.y>=u.N){return;}var a=gb[r/4u];for(var j=0u;j<32u;j++){let v=sty[g.y*64u+${off}u+j];${[0, 1, 2, 3].map((q) => `a+=v[${q}]*gw[(j*4u+${q}u)*${this.gainN / 4}u+r/4u];`).join("")}}ga[g.y*${this.gainN / 4}u+r/4u]=a;}`;
    c.steps = []; c.S1ub = c.ub;
    for (const [lo, hi, off] of [[0, this.gainEnc, 32], [this.gainEnc, this.gainN, 0]]) this.step("style", code(lo, hi, off), [["gw", "vec4<f32>", this.gwB], ["gb", "vec4<f32>", this.gbB], ["sty", "vec4<f32>", c.style], ["ga", "vec4<f32>", c.gainB, "w"]], (n) => [Math.ceil((hi - lo) / 256), n.N]);
    const bt = "encoder.bert.", al = bt + "encoder.albert_layer_groups.0.albert_layers.0.";
    // word embeddings + position + type 0
    let e = this.tmp(0, 128);
    const typ = this.vec1(bt + "embeddings.token_type_embeddings.weight");
    this.step("embed", this.tl(0) + `@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) q:vec3<u32>){let t=q.x;if(t>=u.T){return;}let s=sg(t);for(var c=0u;c<32u;c++){if(s==0u){y[t*32u+c]=vec4(0.0);}else{let k=tok[t];y[t*32u+c]=we[k.x*32u+c]+pe[k.y*32u+c]+ty[c];}}}`, [["tok", "vec2<u32>", c.tok], ["we", "vec4<f32>", this.vec1(bt + "embeddings.word_embeddings.weight")], ["pe", "vec4<f32>", this.vec1(bt + "embeddings.position_embeddings.weight")], ["ty", "vec4<f32>", typ], ["y", "vec4<f32>", e.b, "w"], this.so(0)], (n) => [Math.ceil(n.T / 64)]);
    let x = this.layerNorm(e, bt + "embeddings.LayerNorm.weight", bt + "embeddings.LayerNorm.bias", 1e-12); this.free(e);
    let h = this.lin(x, "onnx::MatMul_6547", bt + "encoder.embedding_hidden_mapping_in.bias"); this.free(x);
    for (let i = 0; i < 12; i++) {
      const q = this.lin(h, "onnx::MatMul_6548", al + "attention.query.bias"), k = this.lin(h, "onnx::MatMul_6551", al + "attention.key.bias"), v = this.lin(h, "onnx::MatMul_6554", al + "attention.value.bias"), a = this.tmp(0, 768);
      this.step("attention", this.tl(0) + `var<private> sc:array<f32,512>;@compute @workgroup_size(32,4) fn main(@builtin(global_invocation_id) gg:vec3<u32>){let g=gg.yx;let t=gg.x;if(t>=u.T){return;}let s=sg(t);let o=t*192u+g.x*16u;if(s==0u){for(var c=0u;c<16u;c++){y[o+c]=vec4(0.0);}return;}
let sb=seg[s-1u].x;let sn=min(seg[s-1u].y,512u);var z0=q[o+0u]*0.125;var z1=q[o+1u]*0.125;var z2=q[o+2u]*0.125;var z3=q[o+3u]*0.125;var z4=q[o+4u]*0.125;var z5=q[o+5u]*0.125;var z6=q[o+6u]*0.125;var z7=q[o+7u]*0.125;var z8=q[o+8u]*0.125;var z9=q[o+9u]*0.125;var z10=q[o+10u]*0.125;var z11=q[o+11u]*0.125;var z12=q[o+12u]*0.125;var z13=q[o+13u]*0.125;var z14=q[o+14u]*0.125;var z15=q[o+15u]*0.125;var mx=-1e30;for(var j=0u;j<sn;j++){let b=(sb+j)*192u+g.x*16u;let k0=k[b+0u];let k1=k[b+1u];let k2=k[b+2u];let k3=k[b+3u];let k4=k[b+4u];let k5=k[b+5u];let k6=k[b+6u];let k7=k[b+7u];let k8=k[b+8u];let k9=k[b+9u];let k10=k[b+10u];let k11=k[b+11u];let k12=k[b+12u];let k13=k[b+13u];let k14=k[b+14u];let k15=k[b+15u];let d=dot(z0,k0)+dot(z1,k1)+dot(z2,k2)+dot(z3,k3)+dot(z4,k4)+dot(z5,k5)+dot(z6,k6)+dot(z7,k7)+dot(z8,k8)+dot(z9,k9)+dot(z10,k10)+dot(z11,k11)+dot(z12,k12)+dot(z13,k13)+dot(z14,k14)+dot(z15,k15);sc[j]=d;mx=max(mx,d);}
var sm=0.0;z0=vec4(0.0);z1=vec4(0.0);z2=vec4(0.0);z3=vec4(0.0);z4=vec4(0.0);z5=vec4(0.0);z6=vec4(0.0);z7=vec4(0.0);z8=vec4(0.0);z9=vec4(0.0);z10=vec4(0.0);z11=vec4(0.0);z12=vec4(0.0);z13=vec4(0.0);z14=vec4(0.0);z15=vec4(0.0);for(var j=0u;j<sn;j++){let p=exp(sc[j]-mx);sm+=p;let b=(sb+j)*192u+g.x*16u;let k0=v[b+0u];let k1=v[b+1u];let k2=v[b+2u];let k3=v[b+3u];let k4=v[b+4u];let k5=v[b+5u];let k6=v[b+6u];let k7=v[b+7u];let k8=v[b+8u];let k9=v[b+9u];let k10=v[b+10u];let k11=v[b+11u];let k12=v[b+12u];let k13=v[b+13u];let k14=v[b+14u];let k15=v[b+15u];z0+=p*k0;z1+=p*k1;z2+=p*k2;z3+=p*k3;z4+=p*k4;z5+=p*k5;z6+=p*k6;z7+=p*k7;z8+=p*k8;z9+=p*k9;z10+=p*k10;z11+=p*k11;z12+=p*k12;z13+=p*k13;z14+=p*k14;z15+=p*k15;}y[o+0u]=z0/sm;y[o+1u]=z1/sm;y[o+2u]=z2/sm;y[o+3u]=z3/sm;y[o+4u]=z4/sm;y[o+5u]=z5/sm;y[o+6u]=z6/sm;y[o+7u]=z7/sm;y[o+8u]=z8/sm;y[o+9u]=z9/sm;y[o+10u]=z10/sm;y[o+11u]=z11/sm;y[o+12u]=z12/sm;y[o+13u]=z13/sm;y[o+14u]=z14/sm;y[o+15u]=z15/sm;}`, [["q", "vec4<f32>", q.b], ["k", "vec4<f32>", k.b], ["v", "vec4<f32>", v.b], ["y", "vec4<f32>", a.b, "w"], ["seg", "vec4<u32>", c.seg], this.so(0)], (n) => [Math.ceil(n.T / 32), 3]);
      this.free(q, k, v);
      const d = this.lin(a, "onnx::MatMul_6558", al + "attention.dense.bias", { res: h }); this.free(a, h);
      const n1 = this.layerNorm(d, al + "attention.LayerNorm.weight", al + "attention.LayerNorm.bias", 1e-12); this.free(d);
      const f = this.lin(n1, "onnx::MatMul_6559", al + "ffn.bias"), g = this.map(f, "0.5*v*(1.0+tanh(clamp(0.7978845608028654*(v+0.044715*v*v*v),vec4(-20.0),vec4(20.0))))"); this.free(f);
      const f2 = this.lin(g, "onnx::MatMul_6560", al + "ffn_output.bias", { res: n1 }); this.free(g, n1);
      h = this.layerNorm(f2, al + "full_layer_layer_norm.weight", al + "full_layer_layer_norm.bias", 1e-12); this.free(f2);
    }
    let d = this.lin(h, "onnx::MatMul_6704", this.W["encoder.bert_encoder.bias"] ? "encoder.bert_encoder.bias" : this.bertBias()); this.free(h);
    // how long each sound lasts
    const P = "encoder.predictor.", L = (w) => ["onnx::LSTM_" + w, "onnx::LSTM_" + (w + 1), "onnx::LSTM_" + (w - 1)];
    let z = this.catStyle(d); this.free(d);
    for (const [i, w] of [[1, 6749], [3, 6794], [5, 6839]]) { const a = this.lstm(z, L(w)); this.free(z); const b = this.layerNorm(a, null, null, 1e-5, { ada: P + "text_encoder.lstms." + i }); this.free(a); z = this.catStyle(b, i === 5 ? this.keep(0, 640) : null); this.free(b); }
    c.d = z;                                  // kept: what the melody is made from
    const a = this.lstm(z, L(6884)), du = this.lin(a, "onnx::MatMul_6886", P + "duration_proj.linear_layer.bias"); this.free(a);
    this.step("durations", `@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) q:vec3<u32>){let t=q.x;if(t>=u.T){return;}var s=0.0;for(var c=0u;c<50u;c++){s+=1.0/(1.0+exp(-x[t*52u+c]));}y[t]=s;}`, [["x", "f32", du.b], ["y", "f32", c.dur, "w"]], (n) => [Math.ceil(n.T / 64)]); this.free(du);
    // the words as the voice part reads them
    let t = this.tmp(0, 512);
    this.step("embed2", this.tl(0) + `@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) q:vec3<u32>){let t=q.x;if(t>=u.T){return;}let s=sg(t);for(var c=0u;c<128u;c++){if(s==0u){y[t*128u+c]=vec4(0.0);}else{y[t*128u+c]=we[tok[t].x*128u+c];}}}`, [["tok", "vec2<u32>", c.tok], ["we", "vec4<f32>", this.vec1("encoder.text_encoder.embedding.weight")], ["y", "vec4<f32>", t.b, "w"], this.so(0)], (n) => [Math.ceil(n.T / 64)]);
    for (let i = 0; i < 3; i++) { const e = "encoder.text_encoder.cnn." + i, b = this.conv(t, this.convW(`/encoder/text_encoder/cnn.${i}/Mul_output_0`), this.vec(e + ".0.bias")); this.free(t); t = this.layerNorm(b, e + ".1.gamma", e + ".1.beta", 1e-5, { act: 0.2 }); this.free(b); }
    c.t = this.lstm(t, L(6930), this.keep(0, 512)); this.free(t);
    c.s1 = c.steps;
  }
  bertBias() { const n = Object.keys(this.W).find((k) => /bert_encoder\.bias$/.test(k)); if (!n) throw new Error("no bert_encoder bias"); return n; }
  /** tokens → frames: each word's row repeated for as long as it lasts */
  expand(x) {
    const C4 = r4(x.C) / 4, y = this.tmp(1, x.C);
    this.step("expand", this.tl(1) + `@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) q:vec3<u32>){let t=q.x;if(t>=u.F){return;}let s=sg(t);for(var c=0u;c<${C4}u;c++){if(s==0u){y[t*${C4}u+c]=vec4(0.0);}else{y[t*${C4}u+c]=x[al[t]*${C4}u+c];}}}`, [["x", "vec4<f32>", x.b], ["y", "vec4<f32>", y.b, "w"], ["al", "u32", this.cur.al], this.so(1)], (n) => [Math.ceil(n.F / 64)]);
    return y;
  }
  /** twice as many frames: each one twice ("near"), or spread by the layer's own 3 numbers a channel ("pool") */
  up2(x, pool) {
    const C4 = r4(x.C) / 4, y = this.tmp(x.S * 2, x.C), len = this.len(x.S * 2);
    const body = pool ? `var v=pb[c];if(t%2u==0u){v+=x[(t/2u)*${C4}u+c]*pw[c*3u+1u];}else{v+=x[(t/2u)*${C4}u+c]*pw[c*3u+2u]+x[(t/2u+1u)*${C4}u+c]*pw[c*3u];}` : `let v=x[(t/2u)*${C4}u+c];`;
    let extra = [];
    if (pool) { const [wn, bn] = pool, a = this.W[wn].f(), C = this.W[wn].dims[0], r = new Float32Array(r4(C) * 3); for (let i = 0; i < C; i++) for (let k = 0; k < 3; k++) r[(i >> 2) * 12 + k * 4 + (i & 3)] = a[i * 3 + k]; extra = [["pw", "vec4<f32>", this.put(r)], ["pb", "vec4<f32>", this.vec(bn)]]; }
    this.step("up2", this.tl(x.S * 2) + `@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) q:vec3<u32>){let t=q.x;if(t>=LL()){return;}let s=sg(t);for(var c=0u;c<${C4}u;c++){if(s==0u){y[t*${C4}u+c]=vec4(0.0);}else{${body}y[t*${C4}u+c]=v;}}}`, [["x", "vec4<f32>", x.b], ["y", "vec4<f32>", y.b, "w"], this.so(x.S * 2), ...extra], (n) => [Math.ceil(len(n) / 64)]);
    return y;
  }
  /** AdaIN residual block of the melody and the first half of the voice. wp: weight name before "Mul…", bp: bias/style name */
  block(x, wp, bp, { up = false, sc = null, st = null } = {}) {
    const m = (i) => wp + (i ? "Mul_" + i : "Mul") + "_output_0", k = up ? 1 : 0;
    let a = this.adain(x, bp + ".norm1", { act: 0.2, st });
    if (up) { const b = this.up2(a, [m(0), bp + ".pool.bias"]); this.free(a); a = b; }
    let b = this.conv(a, this.convW(m(k)), this.vec(bp + ".conv1.bias")); this.free(a);
    a = this.adain(b, bp + ".norm2", { act: 0.2 }); this.free(b);
    let r = x, rf = false;
    if (up) { r = this.up2(x); rf = true; }
    if (sc != null) { const w = this.convW(m(sc)), q = this.conv(r, w, this.zeros(w.O)); if (rf) this.free(r); r = q; rf = true; }
    b = this.conv(a, this.convW(m(k + 1)), this.vec(bp + ".conv2.bias"), { res: r, scale: 0.7071067811865476 }); this.free(a); if (rf) this.free(r);
    return b;
  }
  zeros(n) { const k = "z" + r4(n); return this[k] || (this[k] = this.buf(r4(n) * 4)); }
  resblock(x, wp, bp, st0) {
    let cur = x;
    [1, 3, 5].forEach((D, i) => {
      const w = (j) => this.convW(`${wp}/Mul_${2 + i * 6 + j * 3}_output_0`);
      let a = this.adain(cur, `${bp}.adain1.${i}`, { alpha: this.vec(`${bp}.alpha1.${i}`), st: i ? null : st0 });
      let b = this.conv(a, w(0), this.vec(`${bp}.convs1.${i}.bias`), { D }); this.free(a);
      a = this.adain(b, `${bp}.adain2.${i}`, { alpha: this.vec(`${bp}.alpha2.${i}`) }); this.free(b);
      b = this.conv(a, w(1), this.vec(`${bp}.convs2.${i}.bias`), { res: cur }); this.free(a); if (cur !== x) this.free(cur);
      cur = b;
    });
    return cur;
  }
  /** transposed conv with kernel = 2 × stride: each new frame is made from two old ones; + res */
  upconv(x, wn, bn, s, { res = null, shift = 0 } = {}) {
    const a = this.W[wn].f(), [I, Ou, K] = this.W[wn].dims, P = s / 2, O4 = r4(Ou) / 4, I4 = r4(I) / 4, r = new Float32Array(K * O4 * I * 4);
    for (let i = 0; i < I; i++) for (let o = 0; o < Ou; o++) for (let k = 0; k < K; k++) r[((k >= s ? I : 0) + i) * s * O4 * 4 + (k % s) * O4 * 4 + o] = a[(i * Ou + o) * K + k];
    const S2 = x.S * s, y = this.tmp(S2, Ou), w = this.put(r);
    // seen from the old frames: each makes s new ones together with the one before it, so this is a conv of 2 steps with
    // s × as many channels, and 16 old frames share every weight read. Old frames are leaky-ramped (0.1) as they are
    // read. shift = 1: the last stage has one frame more, a mirror of its second frame in front
    const TB = 16, OB = 2, KC = s * O4, wx = 2, wy = 16;
    let c = `fn sg(t:u32)->u32{let s=so[t/${S2}u];${shift ? `if(s==0u&&t>0u&&t%${S2}u==0u){return so[t/${S2}u-1u];}` : ""}return s;}
fn put(tt:u32,c:u32,v:vec4<f32>){${shift ? `let n=tt+1u;let me=so[tt/${S2}u];if(me!=0u){y[n*${O4}u+c]=v${res ? `+rs[n*${O4}u+c]` : ""};if(tt==seg[me-1u].z*${S2}u+1u){y[(tt-1u)*${O4}u+c]=v${res ? `+rs[(tt-1u)*${O4}u+c]` : ""};}}else if(sg(n)==0u){y[n*${O4}u+c]=vec4(0.0);}` : `if(sg(tt)!=0u){y[tt*${O4}u+c]=v${res ? `+rs[tt*${O4}u+c]` : ""};}else{y[tt*${O4}u+c]=vec4(0.0);}`}}
fn lr(v:vec4<f32>)->vec4<f32>{return select(v*0.1,v,v>=vec4(0.0));}
@compute @workgroup_size(${wx},${wy},1) fn main(@builtin(global_invocation_id) g:vec3<u32>){let f0=g.x*${TB}u;let L=u.F*${x.S}u;let o0=g.y*${OB}u;if(f0>=L||o0>=${KC}u){return;}let k=o0/${O4}u;let c=o0%${O4}u;
`;
    for (let t = 0; t < TB; t++) for (let b = 0; b < OB; b++) c += `var a${t}_${b}=bi[c+${b}u];`;
    c += `for(var j=0u;j<${I4}u;j++){let p=f0*${I4}u+j;var rm=vec4(0.0);if(f0>0u){rm=lr(x[p-${I4}u]);}`;
    for (let t = 0; t < TB; t++) c += `let r${t}=lr(x[p+${t * I4}u]);`;
    for (const [q, row] of [[0, (t) => `r${t}`], [I, (t) => (t ? `r${t - 1}` : "rm")]]) { c += "{"; for (let b = 0; b < OB; b++) { for (let r = 0; r < 4; r++) c += `let m${b}_${r}=w[(j*4u+${q + r}u)*${KC}u+o0+${b}u];`; for (let t = 0; t < TB; t++) for (let r = 0; r < 4; r++) c += `a${t}_${b}=fma(vec4(${row(t)}[${r}]),m${b}_${r},a${t}_${b});`; } c += "}"; }
    c += "}\n";
    for (let t = 0; t < TB; t++) { c += `if(f0+${t}u<L){let n=(f0+${t}u)*${s}u+k;if(n>=${P}u){`; for (let b = 0; b < OB; b++) c += `put(n-${P}u,c+${b}u,a${t}_${b});`; c += "}}"; }
    c += "}";
    this.step(`upconv ${I}>${Ou} S${x.S}`, c, [["x", "vec4<f32>", x.b], ["w", "vec4<f32>", w], ["bi", "vec4<f32>", this.vec(bn)], ["y", "vec4<f32>", y.b, "w"], ["so", "u32", this.cur.sof], ...(shift ? [["seg", "vec4<u32>", this.cur.seg]] : []), ...(res ? [["rs", "vec4<f32>", res.b]] : [])], (n) => [Math.ceil(n.F * x.S / TB / wx), Math.ceil(KC / OB / wy)]);
    return y;
  }
  part2(c) {
    const ub1 = c.ub; c.ub = c.ub2; c.steps = [];
    const E = "encoder.predictor.", D = "decoder.decoder.", DW = "/decoder/decoder/", G = DW + "generator/";
    // melody (F0) and loudness (N), 80 a second
    const en = this.expand(c.d), sh = this.lstm(en, ["onnx::LSTM_6981", "onnx::LSTM_6982", "onnx::LSTM_6980"]); this.free(en);
    const fn = ["F0", "N"].map((q) => {
      let a = this.block(sh, `/encoder/${q}.0/`, E + q + ".0");
      let b = this.block(a, `/encoder/${q}.1/`, E + q + ".1", { up: true, sc: 3 }); this.free(a);
      a = this.block(b, `/encoder/${q}.2/`, E + q + ".2"); this.free(b);
      b = this.conv(a, this.convW(E + q + "_proj.weight"), this.vec(E + q + "_proj.bias")); this.free(a);
      return b;
    });
    this.free(sh);
    const [f0, nn] = fn;
    const asr = this.expand(c.t);
    const f4 = this.conv(f0, this.convW(DW + "Mul_output_0"), this.vec(D + "F0_conv.bias"), { stride: 2, pad: 1 }), n4 = this.conv(nn, this.convW(DW + "Mul_1_output_0"), this.vec(D + "N_conv.bias"), { stride: 2, pad: 1 }); this.free(nn);
    const a64 = this.conv(asr, this.convW(DW + "asr_res/Mul_output_0"), this.vec(D + "asr_res.0.bias"));
    const cat = (x, mid, C) => {   // x, mid, F0, N
      const X4 = r4(x.C) / 4, M4 = mid ? 16 : 0, C4 = r4(C) / 4, y = this.tmp(1, C);
      this.step("cat", `@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) q:vec3<u32>){let t=q.x;if(t>=u.F){return;}let o=t*${C4}u;for(var c=0u;c<${X4}u;c++){y[o+c]=x[t*${X4}u+c];}${mid ? `for(var c=0u;c<16u;c++){y[o+${X4}u+c]=m[t*16u+c];}` : ""}y[o+${X4 + M4}u]=vec4(f[t].x,n[t].x,0.0,0.0);}`, [["x", "vec4<f32>", x.b], ["y", "vec4<f32>", y.b, "w"], ["f", "vec4<f32>", f4.b], ["n", "vec4<f32>", n4.b], ...(mid ? [["m", "vec4<f32>", mid.b]] : [])], (n) => [Math.ceil(n.F / 64)]);
      return y;
    };
    let x = cat(asr, null, 514); this.free(asr);
    let b = this.block(x, DW + "encode/", D + "encode", { sc: 2 }); this.free(x); x = b;
    for (let i = 0; i < 4; i++) { const z = cat(x, a64, 1090); this.free(x); x = this.block(z, `${DW}decode.${i}/`, D + "decode." + i, i === 3 ? { up: true, sc: 3 } : { sc: 2 }); this.free(z); }
    this.free(a64, f4, n4);
    // the hum under the voice: nine sines that follow the melody, then their spectrum
    const ph = this.tmp(2, 12), har = this.tmp(600, 1), gi = D + "generator.";
    // each frame's share of a turn, added up (the melody holds still inside a frame, the turning runs on between frames)
    this.step("phase", `@compute @workgroup_size(9) fn main(@builtin(workgroup_id) wg:vec3<u32>,@builtin(local_invocation_id) l:vec3<u32>){let si=wg.x;if(si>=u.N){return;}${this.rng(2)}let h=f32(l.x+1u)/24000.0;var c=0.0;for(var j=0u;j<sn;j++){let t=sb+j;let a=f0[t*4u];c+=300.0*fract(a*h);y[t*12u+l.x]=c;}}`, [["f0", "f32", f0.b], ["y", "f32", ph.b, "w"], ["seg", "vec4<u32>", c.seg]], (n) => [n.N]);
    const lw = this.vec("onnx::MatMul_6993"), lb = this.W[gi + "m_source.l_linear.bias"].f()[0];
    this.step("hum", this.tl(600) + `@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) q:vec3<u32>){let t=q.x+q.y*16384u;if(q.x>=16384u||t>=LL()){return;}let s=sg(t);if(s==0u){y[t]=0.0;return;}let sb=seg[s-1u].z*2u;let sn=seg[s-1u].w*2u;
let p=(f32((t-sb*300u)%300u)+0.5)/300.0-0.5;var j=i32((t-sb*300u)/300u);var w=p;if(p<0.0){j-=1;w=p+1.0;}let a=sb+u32(clamp(j,0,i32(sn)-1));let b=sb+u32(clamp(j+1,0,i32(sn)-1));
if(f0[(sb+(t-sb*300u)/300u)*4u]<=10.0){y[t]=tanh(${lb});return;}var z=${lb};for(var h=0u;h<9u;h++){let c0=ph[a*12u+h];let c1=ph[b*12u+h];z+=0.1*sin(6.283185307179586*(fract(c0)+(c1-c0)*w))*lw[h];}y[t]=tanh(z);}`, [["f0", "f32", f0.b], ["ph", "f32", ph.b], ["lw", "f32", lw], ["y", "f32", har.b, "w"], ["seg", "vec4<u32>", c.seg], this.so(600)], (n) => [64, Math.ceil(n.F * 600 / 16384)]);
    this.free(f0, ph);
    // where the hum is silent its wave is flat, and the spectrum of a flat wave has angles that are only rounding dust;
    // the voice model hears them all the same, so the ones his voice has always had are kept as they are
    const FLAT = [0.29441744089126587, 0.14720873534679413, 2.794701359221108e-08, 4.1353665380938764e-08, 6.514765971132874e-08, 7.395901491236145e-08, 8.464355261139644e-08, 7.60132436994354e-08, 1.2096545098927436e-08, 8.56135571325467e-08, 1.308313386516602e-07, 3.141592264175415, -1.0628593827277655e-06, 2.4903616905212402, -2.125396490097046, 0.7934672236442566, -2.129159927368164, 0.17297464609146118, 2.9267988204956055, -1.3449424505233765, 2.735973596572876, -1.5468424558639526];
    const sp = this.tmp(120, 22);
    const win = [...Array(20).keys()].map((i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / 20)), cs = [], sn = [];
    for (let k = 0; k < 11; k++) for (let i = 0; i < 20; i++) { cs.push((win[i] * Math.cos(2 * Math.PI * k * i / 20)).toFixed(9)); sn.push((-win[i] * Math.sin(2 * Math.PI * k * i / 20)).toFixed(9)); }
    this.step("spectrum", this.tl(120) + `const CS=array<f32,220>(${cs});const SN=array<f32,220>(${sn});const FL=array<f32,22>(${FLAT});@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) q:vec3<u32>){let t=q.x;if(t>=LL()){return;}let s=sg(t);if(s==0u){for(var c=0u;c<6u;c++){y[t*6u+c]=vec4(0.0);}return;}
let sb=i32(seg[s-1u].z*600u);let sl=i32(seg[s-1u].w*600u);let o=i32(t)*5-sb-10;var re:array<f32,11>;var im:array<f32,11>;var cs=CS;var sn=SN;var lo=1e9;var hi=-1e9;for(var i=0;i<20;i++){var p=o+i;if(p<0){p=-p;}if(p>=sl){p=2*sl-2-p;}let v=x[sb+p];lo=min(lo,v);hi=max(hi,v);for(var k=0u;k<11u;k++){let z=k*20u+u32(i);re[k]+=v*cs[z];im[k]+=v*sn[z];}}
var r:array<f32,24>;for(var k=0u;k<11u;k++){r[k]=sqrt(re[k]*re[k]+im[k]*im[k]);r[11u+k]=select(atan2(im[k],re[k]),0.0,re[k]==0.0&&im[k]==0.0);}r[11]=select(0.0,3.14159265,re[0]<0.0);r[21]=select(0.0,-3.14159265,re[10]<0.0);if(lo==hi){var fl=FL;for(var k=0u;k<22u;k++){r[k]=fl[k];}}for(var c=0u;c<6u;c++){y[t*6u+c]=vec4(r[c*4u],r[c*4u+1u],r[c*4u+2u],r[c*4u+3u]);}}`, [["x", "f32", har.b], ["y", "vec4<f32>", sp.b, "w"], ["seg", "vec4<u32>", c.seg], this.so(120)], (n) => [Math.ceil(n.F * 120 / 64)]);
    this.free(har);
    // the voice itself
    let src = this.conv(sp, this.convW(gi + "noise_convs.0.weight"), this.vec(gi + "noise_convs.0.bias"), { stride: 6, pad: 3 });
    let nr = this.resblock(src, G + "noise_res.0", gi + "noise_res.0"); this.free(src);
    b = this.upconv(x, G + "Mul_output_0", gi + "ups.0.bias", 10, { res: nr }); this.free(x, nr); x = b;
    x = this.three(x, [0, 1, 2], G, gi);
    src = this.conv(sp, this.convW(gi + "noise_convs.1.weight"), this.vec(gi + "noise_convs.1.bias")); this.free(sp);
    nr = this.resblock(src, G + "noise_res.1", gi + "noise_res.1"); this.free(src);
    b = this.upconv(x, G + "Mul_1_output_0", gi + "ups.1.bias", 6, { res: nr, shift: 1 }); this.free(x, nr); x = b;
    x = this.three(x, [3, 4, 5], G, gi);
    const lr = this.map(x, this.lrelu(0.01)); this.free(x);
    const po = this.conv(lr, this.convW(G + "Mul_2_output_0"), this.vec(gi + "conv_post.bias")); this.free(lr);
    const ib = this.put(this.W[gi + "stft.istft.stft.inverse_basis"].f()), ws = this.vec(gi + "stft.istft.stft.window_sum");
    const au = this.tmp(600, 1);
    this.step("sound", `@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) q:vec3<u32>){let t=q.x+q.y*16384u;if(q.x>=16384u||t>=u.F*600u){return;}let s=so[t/600u];if(s==0u){y[t]=0.0;return;}let sb=seg[s-1u].z*600u;let sn=seg[s-1u].w*600u;let p=t-sb+10u;let f0=sb/5u;
var z=0.0;for(var j=0u;j<4u;j++){if(p/5u<j){break;}let f=p/5u-j;if(f>sn/5u){continue;}let k=p-f*5u;let o=(f0+f)*24u;for(var i=0u;i<11u;i++){let m=exp(x[o+i]);let a=sin(x[o+11u+i]);z+=m*(cos(a)*ib[i*20u+k]+sin(a)*ib[(i+11u)*20u+k]);}}if(p<20u){let w=ws[p];if(w>1.2e-38){z/=w;}}y[t]=z*4.0;}`, [["x", "f32", po.b], ["ib", "f32", ib], ["ws", "f32", ws], ["y", "f32", au.b, "w"], ["seg", "vec4<u32>", c.seg], ["so", "u32", c.sof]], (n) => [64, Math.ceil(n.F * 600 / 16384)]);
    c.au = au; this.free(po, au);             // read out right after, before anything else runs
    c.s2 = c.steps; c.ub = ub1;
  }
  three(x, ids, G, gi) {
    const st = this.stats(x, true), r = ids.map((i) => this.resblock(x, `${G}resblocks.${i}`, `${gi}resblocks.${i}`, st)); this.free(x);   // the three start from the same sound, so its mean is taken once
    const a = this.map(r[0], "v+b[i]", { b: r[1] }); this.free(r[0], r[1]);
    const b = this.map(a, "(v+b[i])*0.33333333333", { b: r[2] }); this.free(a, r[2]);
    return b;
  }

  // ------------------------------------------------------------ running --
  /** Give the card its steps in a few portions, so the screen and other programs get their turn between them. */
  go(steps, n, o) { const r = (this.turn || Promise.resolve()).then(() => this.go0(steps, n, o)); this.turn = r.catch(() => {}); return r; }   // one half at a time: they share scratch memory
  async go0(steps, n, { portions = 1, rest = 0, tail = null, pre = null, duty = 0, slice = 3 } = {}) {
    if (pre) pre();
    if (duty) return this.even(steps, n, tail, duty, slice);
    const q = this.dev.queue, per = Math.ceil(steps.length / portions);
    for (let a = 0; a < steps.length; a += per) {
      const e = this.dev.createCommandEncoder(), part = steps.slice(a, a + per);
      if (this.prof) this.profPass(e, part, n);
      else { const p = e.beginComputePass(); for (const s of part) { const g = s.groups(n); p.setPipeline(s.p.pl); p.setBindGroup(0, s.bg); p.dispatchWorkgroups(g[0], g[1] || 1, 1); } p.end(); }
      if (tail && a + per >= steps.length) tail(e);
      q.submit([e.finish()]);
      if (rest) { const t = performance.now(); await q.onSubmittedWorkDone(); await new Promise((r) => setTimeout(r, (performance.now() - t) * rest)); }
    }
  }
  /** A share of the card, evenly (for when a game is on): portions of about `slice` ms, each started at its own time so
   *  that the card's work is `duty` of the whole. Hearing back from the card takes longer than a portion, so the page
   *  goes by what a portion should take, and the card's own clock, read every 16 portions, corrects that (s.f: this step
   *  against the rest; slow: everything, now): with a game on, a
   *  portion takes longer and the rests grow with it. A late start is made up over the next portions, up to 20 ms, so the
   *  share holds and no long burst ever follows a pause. Never more than three portions at the card. */
  async even(steps, n, tail, duty, slice) {
    const d = this.dev, q = d.queue, per = (steps[0].name === "style" ? n.T / 140 : n.F / 340) / 100, wait = this.sent || (this.sent = []);
    const ts = this.clock === undefined ? (this.clock = d.features.has("timestamp-query") ? { set: d.createQuerySet({ type: "timestamp", count: 32 }), buf: d.createBuffer({ size: 256, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }) } : null) : this.clock;
    const half = steps[0].name === "style" ? 0 : 1, slow = this.slow || (this.slow = [1, 1]), cost = (s) => (s.name.startsWith("lstm") ? 0.05 + 0.0225 * Math.max(0, Math.min(128, (half ? n.F : 180) - 128 * +s.name.slice(8))) : (COST[s.name] || 5) * per) * (s.f || 1);
    let a = 0, did = [];
    while (a < steps.length) {
      let b = a, ms = 0; while (b < steps.length) { const c = cost(steps[b]); if (b > a && ms + c > slice) break; ms += c; b++; }
      while (wait.length > 2) await wait.shift();
      let now = performance.now(); if ((this.at || 0) - now >= 1) { await new Promise((r) => setTimeout(r, this.at - now)); now = performance.now(); }
      const e = d.createCommandEncoder(), t = !!ts, k = did.length, last = b >= steps.length;
      const p = e.beginComputePass(t ? { timestampWrites: { querySet: ts.set, beginningOfPassWriteIndex: k * 2, endOfPassWriteIndex: k * 2 + 1 } } : undefined);
      for (let i = a; i < b; i++) { const s = steps[i], g = s.groups(n); p.setPipeline(s.p.pl); p.setBindGroup(0, s.bg); p.dispatchWorkgroups(g[0], g[1] || 1, 1); }
      p.end(); if (t) did.push([a, b, ms]);
      let rb = null; const mine = did; if (ts && mine.length && (last || mine.length === 16)) { rb = d.createBuffer({ size: mine.length * 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }); e.resolveQuerySet(ts.set, 0, mine.length * 2, ts.buf, 0); e.copyBufferToBuffer(ts.buf, 0, rb, 0, mine.length * 16); did = []; }
      if (last && tail) tail(e);
      q.submit([e.finish()]); wait.push(q.onSubmittedWorkDone());
      if (rb) rb.mapAsync(GPUMapMode.READ).then(() => {
        const v = new BigUint64Array(rb.getMappedRange()), took = mine.map((_, i) => Math.max(0, Number(v[i * 2 + 1] - v[i * 2])) / 1e6), w = took.reduce((x, y) => x + y, 0), was = mine.reduce((x, y) => x + y[2], 0);
        if (this.onClock) this.onClock(v.slice()); rb.destroy(); if (!(w > 0 && w < 1e5)) return;
        this.worked = (this.worked || 0) + w; slow[half] = Math.min(20, Math.max(0.2, slow[half] * 0.5 + 0.5 * w / was));
        mine.forEach(([x, y, m], i) => { const r = Math.sqrt(Math.min(4, Math.max(0.25, (took[i] + 0.05) / (m * w / was + 0.05)))); for (let j = x; j < y; j++) steps[j].f = Math.min(8, Math.max(0.1, (steps[j].f || 1) * r)); });
      }, () => {});
      else if (!ts) this.worked = (this.worked || 0) + ms;
      this.at = Math.max(this.at || 0, now - 20) + ms * slow[half] / duty; a = b;
    }
  }
  profPass(e, part, n) {
    const d = this.dev; if (!this.qs) { this.qs = d.createQuerySet({ type: "timestamp", count: 4000 }); this.qb = d.createBuffer({ size: 32000, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }); this.qi = 0; this.qn = []; }
    for (const s of part) { const g = s.groups(n), i = this.qi; this.qi += 2; this.qn.push(s.name); const p = e.beginComputePass({ timestampWrites: { querySet: this.qs, beginningOfPassWriteIndex: i, endOfPassWriteIndex: i + 1 } }); p.setPipeline(s.p.pl); p.setBindGroup(0, s.bg); p.dispatchWorkgroups(g[0], g[1] || 1, 1); p.end(); }
  }
  async profRead() {
    const d = this.dev, r = d.createBuffer({ size: 32000, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), e = d.createCommandEncoder(); e.resolveQuerySet(this.qs, 0, this.qi, this.qb, 0); e.copyBufferToBuffer(this.qb, 0, r, 0, 32000); d.queue.submit([e.finish()]);
    await r.mapAsync(GPUMapMode.READ); const a = new BigUint64Array(r.getMappedRange()), o = {}; let all = 0; this.qn.forEach((n, i) => { const ms = Number(a[i * 2 + 1] - a[i * 2]) / 1e6; o[n] = (o[n] || 0) + ms; all += ms; }); r.destroy(); this.qi = 0; this.qn = [];
    return { all, by: Object.entries(o).sort((x, y) => y[1] - x[1]).map(([k, v]) => [k, +v.toFixed(2)]) };
  }
  /** First half: items = [{ids:[token numbers, 0 at both ends], style:Float32Array(256)}]. Comes back with each item's durations. */
  async words(ci, items) {
    const c = this.ctx[ci], O = this.opt, q = this.dev.queue;
    const tok = new Uint32Array((O.tokens + 8) * 2), sot = new Uint32Array(O.tokens + 8), seg = new Uint32Array(O.segs * 4), sty = new Float32Array(O.segs * 256);
    let t = GAP;
    items.forEach((it, i) => { seg[i * 4] = t; seg[i * 4 + 1] = it.ids.length; it.ids.forEach((v, j) => { tok[(t + j) * 2] = v; tok[(t + j) * 2 + 1] = j; sot[t + j] = i + 1; }); sty.set(it.style, i * 256); t += it.ids.length + GAP; });
    if (t > O.tokens || items.length > O.segs) throw new Error("batch too big");
    const n = { T: t, F: 0, N: items.length }, pre = () => { q.writeBuffer(c.tok, 0, tok); q.writeBuffer(c.sot, 0, sot); q.writeBuffer(c.seg, 0, seg); q.writeBuffer(c.style, 0, sty); q.writeBuffer(c.ub, 0, new Uint32Array([t, 0, items.length, 0])); };
    await this.go(c.s1, n, { ...this.pace, portions: 1, pre, tail: (e) => e.copyBufferToBuffer(c.dur, 0, c.durR, 0, t * 4) });
    await c.durR.mapAsync(GPUMapMode.READ, 0, t * 4); const d = new Float32Array(c.durR.getMappedRange(0, t * 4).slice(0)); c.durR.unmap();
    const rnd = (x) => { const f = Math.floor(x), r = x - f; return Math.max(1, r > 0.5 || (r === 0.5 && f % 2) ? f + 1 : f); };
    c.seg0 = seg; c.N = items.length; c.T = t;
    c.durs = items.map((it, i) => Array.from(d.subarray(seg[i * 4], seg[i * 4] + it.ids.length), rnd));
    if (c.durs.some((a) => a.some((v) => !(v < 1000)))) throw new Error("bad durations");
    return c.durs;
  }
  /** Second half: the sound of every item, as Float32Arrays at 24 kHz. Frames must fit opts.frames (see fits). */
  async speak(ci, from = 0, to = this.ctx[ci].N, onSent = null) {
    const c = this.ctx[ci], O = this.opt, q = this.dev.queue, al = new Uint32Array(O.frames + 8), sof = new Uint32Array(O.frames + 8), seg = new Uint32Array(O.segs * 4);
    let f = GAP; const out = [], N = to - from;
    seg.set(c.seg0);
    for (let i = from; i < to; i++) { const st = f; c.durs[i].forEach((d, j) => { for (let k = 0; k < d; k++) { al[f] = c.seg0[i * 4] + j; sof[f] = i + 1; f++; } }); seg[i * 4 + 2] = st; seg[i * 4 + 3] = f - st; out.push([st * 600, (f - st) * 600]); f += GAP; }
    for (let i = 0; i < c.N; i++) if (i < from || i >= to) { seg[i * 4 + 2] = 0; seg[i * 4 + 3] = 1; }
    if (f > O.frames) throw new Error("too many frames");
    const rb = this.outs.pop(); if (!rb) throw new Error("no read buffer free");
    const n = { T: c.T, F: f, N: c.N }, pre = () => { q.writeBuffer(c.al, 0, al); q.writeBuffer(c.sof, 0, sof); q.writeBuffer(c.seg, 0, seg); q.writeBuffer(c.ub2, 0, new Uint32Array([c.T, f, c.N, 0])); };
    const sent = this.go(c.s2, n, { portions: 8, ...this.pace, pre, tail: (e) => e.copyBufferToBuffer(c.au.b, 0, rb, 0, f * 2400) });
    if (onSent) sent.then(onSent, onSent);
    try { await sent; await rb.mapAsync(GPUMapMode.READ, 0, f * 2400); const a = new Float32Array(rb.getMappedRange(0, f * 2400)), r = out.map(([s, n]) => a.slice(s, s + n)); rb.unmap(); return r; } finally { this.outs.push(rb); }
  }
  destroy() { this.ended = true; this.dev.destroy(); }
}

/** Keeps the card fed: sentences go in with push(), each one's sound comes back to its own callback. Two batches are
 *  always on their way, so the card starts the next one the moment it ends one. */
export class Stream {
  constructor(k) { k.pace = k.pace || {}; this.k = k; this.q = []; this.ready = []; this.free = [0, 1]; this.going = 0; this.reading = false; this.busyMs = 0; this.err = null; this.sec = 0; this.batches = 0; }
  push(item) { if (this.err) return item.done(null, this.err); this.q.push(item); if (!this.soon) { this.soon = true; queueMicrotask(() => { this.soon = false; this.pump(); }); } }
  fail(e) { this.err = e; for (const it of this.q.splice(0)) it.done(null, e); for (const g of this.ready.splice(0)) for (const it of g.items) it.done(null, e); }
  pump() {
    if (this.err) return;
    const k = this.k, O = k.opt;
    if (!this.reading && this.q.length && this.free.length && this.ready.length < 2) {
      const b = []; let t = GAP; while (this.q.length && b.length < O.segs && t + this.q[0].ids.length + GAP <= O.tokens) { const it = this.q.shift(); b.push(it); t += it.ids.length + GAP; }
      const ci = this.free.shift(); this.reading = true;
      k.words(ci, b).then((d) => {
        this.reading = false; const gs = [];
        for (let i = 0; i < b.length;) { let j = i, f = GAP; while (j < b.length) { const z = d[j].reduce((x, y) => x + y, 0) + GAP; if (((k.pace.fill || 0) && j > i && f + z > k.pace.fill) || f + z > O.frames) break; f += z; j++; } if (j === i) { b[i].done(null, new Error("sentence too long")); i++; continue; } gs.push({ ci, from: i, to: j, items: b.slice(i, j), f }); i = j; }
        if (gs.length) gs[gs.length - 1].last = true; else this.free.push(ci);
        this.ready.push(...gs); this.pump();
      }, (e) => { this.reading = false; for (const it of b) it.done(null, e); this.fail(e); });
    }
    while (this.ready.length && this.going < 2) {
      const g = this.ready.shift(); this.going++; const t0 = performance.now();
      k.speak(g.ci, g.from, g.to, () => { if (g.last) { this.free.push(g.ci); this.pump(); } }).then((r) => {
        this.going--; const now = performance.now(); let ms = now - Math.max(t0, this.lastEnd || 0); this.lastEnd = now; if (k.worked) { ms = k.worked - (this.w0 || 0); this.w0 = k.worked; } const n = r.reduce((a, x) => a + x.length, 0); this.busyMs += ms; this.batches++; r.forEach((x, i) => { this.sec += x.length / 24000; g.items[i].done(x, null, ms * x.length / n); }); this.pump();
      }, (e) => { this.going--; for (const it of g.items) it.done(null, e); this.fail(e); });
    }
  }
}
