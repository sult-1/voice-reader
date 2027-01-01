// times ways to run one LSTM (both directions, 256 cells) over N sentences of T steps
globalThis.lbench = async function (gpu, { N = 8, T = 400, list = ["cur", "f16", "1024", "lanes2"], reps = 4 } = {}) {
  const U = GPUBufferUsage, res = {}, ad = await gpu.requestAdapter({ powerPreference: "high-performance" });
  const dev = await ad.requestDevice({ requiredFeatures: ["shader-f16", "timestamp-query", "subgroups"].filter((x) => ad.features.has(x)), requiredLimits: { maxComputeInvocationsPerWorkgroup: ad.limits.maxComputeInvocationsPerWorkgroup, maxComputeWorkgroupSizeX: ad.limits.maxComputeWorkgroupSizeX } });
  const mk = (b) => dev.createBuffer({ size: b, usage: U.STORAGE | U.COPY_DST });
  const p = mk(N * T * 2048 * 4), y = mk(N * T * 512 * 4), R32 = mk(2048 * 256 * 4), R16 = mk(2048 * 256 * 2);
  const A = [...Array(8).keys()], decl = (r) => `@group(0) @binding(0) var<storage,read> p:array<f32>;@group(0) @binding(1) var<storage,read> R:array<vec4<${r}>>;@group(0) @binding(2) var<storage,read_write> y:array<f32>;\n`;
  const codes = {
    cur: (r = "f32") => (r === "f16" ? "enable f16;\n" : "") + decl(r) + `var<workgroup> h:array<vec4<f32>,64>;var<workgroup> ph:array<f32,256>;@compute @workgroup_size(256) fn main(@builtin(workgroup_id) wg:vec3<u32>,@builtin(local_invocation_id) l:vec3<u32>){let sb=wg.x*${T}u;let d=wg.y;let e=l.x;if(e<64u){h[e]=vec4(0.0);}var c=0.0;let r0=(d*1024u+e)*64u;let r1=r0+16384u;let r2=r1+16384u;let r3=r2+16384u;
for(var j=0u;j<${T}u;j++){let t=sb+select(j,${T - 1}u-j,d==1u);workgroupBarrier();var a=vec4(0.0);for(var k=0u;k<64u;k+=8u){${A.map((i) => `let q${i}=h[k+${i}u];let w${i}=vec4<f32>(R[r0+k+${i}u]);let x${i}=vec4<f32>(R[r1+k+${i}u]);let y${i}=vec4<f32>(R[r2+k+${i}u]);let z${i}=vec4<f32>(R[r3+k+${i}u]);`).join("")}${A.map((i) => `a+=vec4(dot(w${i},q${i}),dot(x${i},q${i}),dot(y${i},q${i}),dot(z${i},q${i}));`).join("")}}
let o=t*2048u+d*1024u+e;a+=vec4(p[o],p[o+256u],p[o+512u],p[o+768u]);let g=1.0/(1.0+exp(-a.xyz));c=g.z*c+g.x*tanh(a.w);let hh=g.y*tanh(c);ph[e]=hh;y[t*512u+d*256u+e]=hh;workgroupBarrier();if(e<64u){h[e]=vec4(ph[e*4u],ph[e*4u+1u],ph[e*4u+2u],ph[e*4u+3u]);}}}`,
    f16: () => codes.cur("f16"),
    // weights turned round: [dir][gate][k][cell], so neighbours in the group read neighbours in memory
    tr: () => codes.cur().replace("let r0=(d*1024u+e)*64u;let r1=r0+16384u;", "let r0=d*65536u+e;let r1=r0+16384u;").replace(/R\[r(\d)\+k\+(\d)u\]/g, "R[r$1+(k+$2u)*256u]"),
    tr2: () => codes.cur().replace("let r0=(d*1024u+e)*64u;let r1=r0+16384u;let r2=r1+16384u;let r3=r2+16384u;", "let r0=d*65536u+e;").replace(/R\[r(\d)\+k\+(\d)u\]/g, (m, a, b) => `R[r0+((k+${b}u)*4u+${a}u)*256u]`),
    // four cells to an invocation: a 4×4 block of every gate per step, 64 invocations
    b4: () => decl("f32") + `var<workgroup> h:array<vec4<f32>,64>;@compute @workgroup_size(64) fn main(@builtin(workgroup_id) wg:vec3<u32>,@builtin(local_invocation_id) l:vec3<u32>){let sb=wg.x*${T}u;let d=wg.y;let e=l.x;h[e]=vec4(0.0);var c=vec4(0.0);let r0=(d*1024u+e*4u)*64u;
for(var j=0u;j<${T}u;j++){let t=sb+select(j,${T - 1}u-j,d==1u);workgroupBarrier();${[0, 1, 2, 3].map((g) => `var a${g}=vec4(0.0);`).join("")}for(var k=0u;k<64u;k+=2u){let q0=h[k];let q1=h[k+1u];${[0, 1, 2, 3].map((g) => [0, 1].map((i) => `let m${g}_${i}=mat4x4(R[r0+${g * 16384}u+k*4u+${i * 4}u],R[r0+${g * 16384}u+k*4u+${i * 4 + 1}u],R[r0+${g * 16384}u+k*4u+${i * 4 + 2}u],R[r0+${g * 16384}u+k*4u+${i * 4 + 3}u]);`).join("") + `a${g}+=m${g}_0*q0+m${g}_1*q1;`).join("")}}
let o=t*2048u+d*1024u+e*4u;${[0, 1, 2, 3].map((g) => `a${g}+=vec4(p[o+${g * 256}u],p[o+${g * 256 + 1}u],p[o+${g * 256 + 2}u],p[o+${g * 256 + 3}u]);`).join("")}let gi=1.0/(1.0+exp(-a0));let go=1.0/(1.0+exp(-a1));let gf=1.0/(1.0+exp(-a2));c=gf*c+gi*tanh(a3);let hh=go*tanh(c);let z=t*512u+d*256u+e*4u;y[z]=hh.x;y[z+1u]=hh.y;y[z+2u]=hh.z;y[z+3u]=hh.w;workgroupBarrier();h[e]=hh;}}`,
    // the gates' weights lie together: one invocation, one cell, weights read as [cell][k][4 gates]
    empty: () => decl("f32") + `var<workgroup> h:array<vec4<f32>,64>;@compute @workgroup_size(256) fn main(@builtin(workgroup_id) wg:vec3<u32>,@builtin(local_invocation_id) l:vec3<u32>){let e=l.x;var c=0.0;for(var j=0u;j<${T}u;j++){workgroupBarrier();c+=h[e&63u].x+p[(wg.x*${T}u+j)*2048u+e]+R[e].x;workgroupBarrier();if(e<64u){h[e]=vec4(c);}}y[e]=c;}`,
  };
  const qs = dev.createQuerySet({ type: "timestamp", count: 2 }), qb = dev.createBuffer({ size: 16, usage: U.QUERY_RESOLVE | U.COPY_SRC }), rb = dev.createBuffer({ size: 16, usage: U.MAP_READ | U.COPY_DST });
  for (const n of list) {
    const pl = await dev.createComputePipelineAsync({ layout: "auto", compute: { module: dev.createShaderModule({ code: codes[n]() }), entryPoint: "main" } }).catch((e) => { res[n] = e.message.slice(0, 300); });
    if (!pl) continue;
    const bg = dev.createBindGroup({ layout: pl.getBindGroupLayout(0), entries: [p, n === "f16" ? R16 : R32, y].map((buffer, binding) => ({ binding, resource: { buffer } })) }), ts = [];
    for (let r = 0; r < reps; r++) { const e = dev.createCommandEncoder(), q = e.beginComputePass({ timestampWrites: { querySet: qs, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } }); q.setPipeline(pl); q.setBindGroup(0, bg); q.dispatchWorkgroups(N, 2, 1); q.end(); e.resolveQuerySet(qs, 0, 2, qb, 0); e.copyBufferToBuffer(qb, 0, rb, 0, 16); dev.queue.submit([e.finish()]); await rb.mapAsync(1); const a = new BigUint64Array(rb.getMappedRange()); ts.push(Number(a[1] - a[0]) / 1e6); rb.unmap(); }
    res[n] = Math.min(...ts).toFixed(1);
  }
  dev.destroy(); return res;
};
