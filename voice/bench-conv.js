// conv1d microbenchmark: channels C in/out, kernel K, L frames. Layout [t][c]. Returns GFLOPS per variant.
globalThis.mbench = async function (gpu, o = {}) {
  const C = o.C || 128, K = o.K || 11, L = o.L || 38400, reps = o.reps || 6;
  const ad = await gpu.requestAdapter({ powerPreference: "high-performance" });
  const f = ["shader-f16", "timestamp-query", "subgroups"].filter((x) => ad.features.has(x));
  const dev = await ad.requestDevice({ requiredFeatures: f, requiredLimits: { maxStorageBufferBindingSize: ad.limits.maxStorageBufferBindingSize, maxBufferSize: ad.limits.maxBufferSize, maxComputeWorkgroupStorageSize: ad.limits.maxComputeWorkgroupStorageSize, maxComputeInvocationsPerWorkgroup: ad.limits.maxComputeInvocationsPerWorkgroup, maxComputeWorkgroupSizeX: ad.limits.maxComputeWorkgroupSizeX } });
  const C4 = C / 4, P = (K - 1) / 2;
  const res = {};
  const U = GPUBufferUsage;
  const mk = (bytes) => dev.createBuffer({ size: bytes, usage: U.STORAGE | U.COPY_DST | U.COPY_SRC });
  // code generator. st = storage type, ct = compute type, TB = time block, OB = co block in vec4, wgT
  const gen = ({ st, ct, TB, OB, wx, mode }) => {
    const S = `vec4<${st}>`, V = `vec4<${ct}>`, cv = st === ct ? "" : V;
    let s = (st === "f16" || ct === "f16" ? "enable f16;\n" : "");
    s += `@group(0) @binding(0) var<storage,read> x:array<${S}>;@group(0) @binding(1) var<storage,read> w:array<${mode === "mat" ? `mat4x4<${st}>` : S}>;@group(0) @binding(2) var<storage,read_write> y:array<${S}>;\n`;
    // weights order: [co4][k][ci4] mat4x4 (columns = ci within the 4, rows = co)
    const tw = Math.ceil(L / TB);
    s += `const L=${L}u;const C4=${C4}u;const K=${K}u;const P=${P}u;\n@compute @workgroup_size(${wx},${Math.ceil(C4 / OB)},1) fn main(@builtin(global_invocation_id) g:vec3<u32>){let t0=g.x*${TB}u;if(t0>=L){return;}let o0=g.y*${OB}u;\n`;
    for (let t = 0; t < TB; t++) for (let b = 0; b < OB; b++) s += `var a${t}_${b}=${V}(0);`;
    s += `\nfor(var k=0u;k<K;k++){`;
    for (let t = 0; t < TB; t++) s += `let i${t}=(t0+${t}u+k)*C4;`;   // input is padded by P frames in front and behind
    for (let b = 0; b < OB; b++) s += `let q${b}=((o0+${b}u)*K+k)*C4;`;
    s += `\nfor(var c=0u;c<C4;c++){`;
    for (let t = 0; t < TB; t++) s += `let v${t}=${cv}(x[i${t}+c]);`;
    for (let b = 0; b < OB; b++) {
      if (mode === "mat") s += `let m${b}=${cv ? `mat4x4<${ct}>` : ""}(w[q${b}+c]);`;
      else s += `let p${b}=(q${b}+c)*4u;` + [0, 1, 2, 3].map((r) => `let m${b}_${r}=${cv}(w[p${b}+${r}u]);`).join("");
      for (let t = 0; t < TB; t++) s += mode === "mat" ? `a${t}_${b}+=m${b}*v${t};` : mode === "dot" ? `a${t}_${b}+=${V}(dot(m${b}_0,v${t}),dot(m${b}_1,v${t}),dot(m${b}_2,v${t}),dot(m${b}_3,v${t}));` : [0, 1, 2, 3].map((r) => `a${t}_${b}=fma(${V}(v${t}[${r}]),m${b}_${r},a${t}_${b});`).join("");
    }
    s += `}}\n`;
    for (let t = 0; t < TB; t++) for (let b = 0; b < OB; b++) s += `y[(t0+${t}u)*C4+o0+${b}u]=${S}(a${t}_${b});`;
    s += `}`;
    return { code: s, nx: Math.ceil(tw / wx) };
  };
  const qs = dev.features.has("timestamp-query") ? dev.createQuerySet({ type: "timestamp", count: 2 }) : null;
  const qb = qs && dev.createBuffer({ size: 16, usage: U.QUERY_RESOLVE | U.COPY_SRC }), rb = dev.createBuffer({ size: 16, usage: U.MAP_READ | U.COPY_DST });
  const list = o.variants || [
    { st: "f32", ct: "f32", TB: 1, OB: 1, wx: 8, mode: "fma" }, { st: "f32", ct: "f32", TB: 4, OB: 1, wx: 8, mode: "fma" }, { st: "f32", ct: "f32", TB: 4, OB: 2, wx: 8, mode: "fma" },
    { st: "f32", ct: "f32", TB: 8, OB: 1, wx: 8, mode: "fma" }, { st: "f16", ct: "f32", TB: 4, OB: 1, wx: 8, mode: "fma" }, { st: "f16", ct: "f32", TB: 4, OB: 2, wx: 8, mode: "fma" }, { st: "f16", ct: "f16", TB: 4, OB: 1, wx: 8, mode: "fma" },
    { st: "f16", ct: "f16", TB: 4, OB: 2, wx: 8, mode: "fma" }, { st: "f16", ct: "f16", TB: 8, OB: 2, wx: 8, mode: "fma" }, { st: "f16", ct: "f16", TB: 4, OB: 1, wx: 8, mode: "mat" }, { st: "f16", ct: "f16", TB: 4, OB: 1, wx: 8, mode: "dot" },
  ];
  for (const v of list) {
    const bs = v.st === "f16" ? 2 : 4, { code, nx } = gen(v);
    const x = mk((L + 2 * P + 16) * C * bs), w = mk(C * C * K * bs), y = mk((L + 16) * C * bs);
    const key = Object.values(v).join("/");
    dev.pushErrorScope("validation");
    const pl = await dev.createComputePipelineAsync({ layout: "auto", compute: { module: dev.createShaderModule({ code }), entryPoint: "main" } }).catch((e) => { res[key] = "ERR " + e.message.slice(0, 200); return null; });
    await dev.popErrorScope();
    if (!pl) continue;
    const bg = dev.createBindGroup({ layout: pl.getBindGroupLayout(0), entries: [x, w, y].map((buffer, binding) => ({ binding, resource: { buffer } })) });
    const ts = [];
    for (let r = 0; r < reps; r++) {
      const e = dev.createCommandEncoder(), t0 = performance.now();
      const p = e.beginComputePass(qs ? { timestampWrites: { querySet: qs, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : {});
      p.setPipeline(pl); p.setBindGroup(0, bg); for (let z = 0; z < 4; z++) p.dispatchWorkgroups(nx, 1, 1); p.end();
      if (qs) { e.resolveQuerySet(qs, 0, 2, qb, 0); e.copyBufferToBuffer(qb, 0, rb, 0, 16); }
      dev.queue.submit([e.finish()]);
      await rb.mapAsync(GPUMapMode.READ); const a = new BigUint64Array(rb.getMappedRange()), d = Number(a[1] - a[0]) / 1e6; rb.unmap();
      ts.push(qs && d > 0 ? d : performance.now() - t0);
    }
    const ms = Math.min(...ts) / 4;
    res[key] = Math.round(2 * C * C * K * L / ms / 1e6);
    for (const b of [x, w, y]) b.destroy();
  }
  dev.destroy();
  return res;
};
