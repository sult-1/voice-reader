// second round: a window of input rows is kept while the kernel slides over it, so each row is read once per channel group
globalThis.mbench2 = async function (gpu, o = {}) {
  const C = o.C || 128, K = o.K || 11, D = o.D || 1, L = o.L || 38400, reps = o.reps || 6, C4 = C / 4, P = (K - 1) / 2 * D, U = GPUBufferUsage, res = {};
  const ad = await gpu.requestAdapter({ powerPreference: "high-performance" });
  const dev = await ad.requestDevice({ requiredFeatures: ["shader-f16", "timestamp-query"].filter((x) => ad.features.has(x)), requiredLimits: { maxStorageBufferBindingSize: ad.limits.maxStorageBufferBindingSize, maxBufferSize: ad.limits.maxBufferSize, maxComputeInvocationsPerWorkgroup: ad.limits.maxComputeInvocationsPerWorkgroup } });
  const gen = ({ wt, TB, OB, wx, un, tr, wyy }) => {
    const W4 = (b, W, r) => (tr ? `w[((${W})+${r}u)*${C4}u+o0+${b}u]` : `w[q${b}+${W}+${r}u]`);
    const cv = wt === "f16" ? "vec4<f32>" : "";
    let s = (wt === "f16" ? "enable f16;\n" : "") + `@group(0) @binding(0) var<storage,read> x:array<vec4<f32>>;@group(0) @binding(1) var<storage,read> w:array<vec4<${wt}>>;@group(0) @binding(2) var<storage,read_write> y:array<vec4<f32>>;\n`;
    const wy = Math.min(wyy || 8, Math.ceil(C4 / OB));
    s += `@compute @workgroup_size(${wx},${wy},1) fn main(@builtin(global_invocation_id) g:vec3<u32>){let t0=(g.x/${D}u)*${D * TB}u+g.x%${D}u;let o0=g.y*${OB}u;if(t0>=${L}u||o0>=${C4}u){return;}\n`;
    for (let t = 0; t < TB; t++) for (let b = 0; b < OB; b++) s += `var a${t}_${b}=vec4(0.0);`;
    for (let b = 0; b < OB; b++) s += `let q${b}=(o0+${b}u)*${C4 * K * 4}u;`;
    s += `\nfor(var c=0u;c<${C4}u;c++){let p=t0*${C4}u+c;`;
    const row = (i) => `x[p+${i * D * C4}u]`;
    const fma = (k, W) => { let z = ""; for (let b = 0; b < OB; b++) { for (let r = 0; r < 4; r++) z += `let m${b}_${r}=${cv}(${W4(b, W, r)});`; for (let t = 0; t < TB; t++) for (let r = 0; r < 4; r++) z += `a${t}_${b}=fma(vec4(${un ? `r${t + k}` : `r${t}`}[${r}]),m${b}_${r},a${t}_${b});`; } return z; };
    if (un) { for (let i = 0; i < TB + K - 1; i++) s += `let r${i}=${row(i)};`; for (let k = 0; k < K; k++) s += `{${fma(k, `(${k * C4}u+c)*4u`)}}\n`; } else {
      for (let i = 0; i < TB; i++) s += `var r${i}=${row(i)};`;
      s += `for(var k=0u;k<${K}u;k++){let z=(k*${C4}u+c)*4u;${fma(0, "z")}`; for (let i = 0; i < TB - 1; i++) s += `r${i}=r${i + 1};`; s += `r${TB - 1}=x[p+(k+${TB}u)*${D * C4}u];}`;
    }
    s += `}\n`;
    for (let t = 0; t < TB; t++) { s += `{let t=t0+${t * D}u;if(t<${L}u){`; for (let b = 0; b < OB; b++) s += `y[t*${C4}u+o0+${b}u]=a${t}_${b};`; s += `}}`; }
    return { code: s + "}", nx: Math.ceil(Math.ceil(L / (D * TB)) * D / wx), ny: Math.ceil(Math.ceil(C4 / OB) / wy) };
  };
  const qs = dev.features.has("timestamp-query") ? dev.createQuerySet({ type: "timestamp", count: 2 }) : null, qb = dev.createBuffer({ size: 16, usage: U.QUERY_RESOLVE | U.COPY_SRC }), rb = dev.createBuffer({ size: 16, usage: U.MAP_READ | U.COPY_DST });
  for (const v of o.variants) {
    const { code, nx, ny } = gen(v), key = Object.values(v).join("/"), mk = (b) => dev.createBuffer({ size: b, usage: U.STORAGE });
    const x = mk((L + 2 * P + 16 * D) * C * 4), w = mk(C * C * K * (v.wt === "f16" ? 2 : 4)), y = mk((L + 16) * C * 4), t00 = performance.now();
    const pl = await dev.createComputePipelineAsync({ layout: "auto", compute: { module: dev.createShaderModule({ code }), entryPoint: "main" } }).catch((e) => { res[key] = "ERR " + e.message.slice(0, 200); return null; });
    const cms = Math.round(performance.now() - t00); if (!pl) continue;
    const bg = dev.createBindGroup({ layout: pl.getBindGroupLayout(0), entries: [x, w, y].map((buffer, binding) => ({ binding, resource: { buffer } })) }), ts = [];
    for (let r = 0; r < reps; r++) {
      const e = dev.createCommandEncoder(), p = e.beginComputePass({ timestampWrites: { querySet: qs, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } });
      p.setPipeline(pl); p.setBindGroup(0, bg); for (let z = 0; z < 4; z++) p.dispatchWorkgroups(nx, ny, 1); p.end(); e.resolveQuerySet(qs, 0, 2, qb, 0); e.copyBufferToBuffer(qb, 0, rb, 0, 16); dev.queue.submit([e.finish()]);
      await rb.mapAsync(GPUMapMode.READ); const a = new BigUint64Array(rb.getMappedRange()); ts.push(Number(a[1] - a[0]) / 1e6); rb.unmap();
    }
    ts.sort((a, b) => a - b); res[key] = [Math.round(2 * C * C * K * L * 4 / ts[0] / 1e6), Math.round(2 * C * C * K * L * 4 / ts[ts.length >> 1] / 1e6), cms];
    for (const b of [x, w, y]) b.destroy();
  }
  dev.destroy(); return res;
};
