// Only for this folder. The audio element can't add the Drive permission to its requests, so it asks for
// "stream/<book>" here, and the page itself reads the bytes from Drive and hands them over. Nothing is kept.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin || !u.pathname.includes("/follow/stream/")) return;
  e.respondWith((async () => {
    const m = /bytes=(\d+)-(\d*)/.exec(e.request.headers.get("range") || "bytes=0-");
    const page = await self.clients.get(e.clientId); if (!page) return new Response("", { status: 503 });
    const r = await new Promise((res) => {
      const c = new MessageChannel(); c.port1.onmessage = (x) => res(x.data);
      page.postMessage({ stream: u.pathname.split("/").pop(), a: +m[1], z: m[2] ? +m[2] + 1 : Infinity }, [c.port2]);
    });
    if (!r.buf) return new Response("", { status: r.status || 503 });
    return new Response(r.buf, { status: 206, headers: { "Content-Type": "audio/mpeg", "Accept-Ranges": "bytes", "Content-Length": String(r.buf.byteLength), "Content-Range": `bytes ${r.a}-${r.a + r.buf.byteLength - 1}/${r.total}`, "Cache-Control": "no-store" } });
  })());
});
