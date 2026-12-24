// Only for this folder: takes the files another app shares with the page (Drive's «Send a copy») and opens the page on
// them. Everything else goes to the network as usual.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "POST" || !new URL(e.request.url).pathname.endsWith("/follow/share")) return;
  e.respondWith((async () => {
    const c = await caches.open("vrf-in");
    for (const f of (await e.request.formData()).getAll("f")) if (f.name)      // one of each kind: a newer one takes its place
      await c.put(/\.pdf$/i.test(f.name) || f.type === "application/pdf" ? "in/pdf" : "in/audio", new Response(f, { headers: { "x-name": encodeURIComponent(f.name), "x-at": String(Date.now()) } }));
    return Response.redirect("./?in=1", 303);
  })());
});
