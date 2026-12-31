// «قريته»: the green tick he puts on a book he finished reading (his ask, Dec 31). One list for the factory and the finder,
// kept in the browser store both pages share: kv «read» = {number: {t: title, at}}. A tick belongs to a number AND its title,
// so a number that gets another book later starts without one. Nothing else reads or changes it.
const open = () => new Promise((ok, no) => { const r = indexedDB.open("bsum", 1); r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains("kv")) r.result.createObjectStore("kv"); }; r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const kv = async (write) => { const db = await open(); try { return await new Promise((ok, no) => { const t = db.transaction("kv", write ? "readwrite" : "readonly"), s = t.objectStore("kv"), q = s.get("read"); let out; q.onsuccess = () => { out = q.result || null; if (write) { out = write(out || {}); s.put(out, "read"); } }; t.oncomplete = () => ok(out); t.onerror = () => no(t.error); }); } finally { db.close(); } };
const words = (t) => String(t || "").replace(/\.pdf$/i, "").replace(/^\s*\d+[\s._-]*/, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").split(" ").filter((w) => w.length > 2 && !/^(?:the|and|for|with|from|short|edition)$/.test(w));
/** The same book under two spellings of its name ("14The_Road_to_Reality" and "The Road to Reality: A Complete Guide")? */
export function same(a, b) { const x = words(a), y = new Set(words(b)); if (!x.length || !y.size) return true; const n = x.filter((w) => y.has(w)).length; return n >= Math.ceil(0.5 * Math.min(new Set(x).size, y.size)); }
let list = null; const hear = new Set(), bc = "BroadcastChannel" in self ? new BroadcastChannel("bsum-read") : null;
if (bc) bc.onmessage = () => load().then(() => { for (const f of hear) f(); });
export async function load() { try { list = (await kv()) || {}; } catch (e) { list = list || {}; } return list; }
export const onChange = (f) => hear.add(f);
export const isRead = (n, t) => { const x = list && list[n]; return !!x && same(x.t, t); };
export async function setRead(n, t, on) { list = await kv((l) => { if (on) l[n] = { t: String(t).slice(0, 160), at: Date.now() }; else delete l[n]; return l; }); if (bc) bc.postMessage(1); for (const f of hear) f(); }
/** His first ticks, once: the books he had said he finished. */
export async function first(books, nums) { await kv((l) => { if (l.v) return l; l.v = 1; for (const b of books) if (nums.includes(b.n) && !l[b.n]) l[b.n] = { t: b.t, at: Date.now() }; return l; }).then((l) => { list = l; }); }
/** The round button: empty ring, or a full green one with its tick. */
export function button(n, t) {
  const b = document.createElement("button"), on = isRead(n, t); b.type = "button"; b.className = "tick" + (on ? " on" : ""); b.textContent = on ? "✓" : ""; b.setAttribute("aria-pressed", String(on));
  b.setAttribute("aria-label", (on ? "قريته: " : "ما قريته للحين: ") + n + ". " + t); b.title = on ? "قريته. اضغط تشيل الصح" : "اضغط إذا خلصت قراءته";
  b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); b.disabled = true; setRead(n, t, !on).catch((x) => { b.disabled = false; b.title = "ما انحفظ: " + x.message; }); };
  return b;
}
const css = document.createElement("style"); css.textContent = ".tick{flex:0 0 auto;width:30px;height:30px;min-height:30px;padding:0;border-radius:50%;border:2px solid var(--line);background:transparent;color:#fff;font-size:17px;font-weight:700;line-height:1;display:inline-grid;place-items:center;vertical-align:middle;margin-inline-end:8px}.tick:hover{border-color:#1f9d55}.tick.on{background:#1f9d55;border-color:#1f9d55}";
document.head && document.head.append(css);
