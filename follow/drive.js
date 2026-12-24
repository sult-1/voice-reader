// Reads his books straight from Google Drive, piece by piece as they're played. Read only, nothing is saved:
// the permission lasts an hour and lives in this tab alone.
import { CLIENT_ID } from "./config.js?v=1.4";
const SCOPE = "https://www.googleapis.com/auth/drive.readonly", API = "https://www.googleapis.com/drive/v3/";
const FOLDER = "الكتب النهائية", HOME = location.origin + location.pathname.replace(/[^/]*$/, "");
const jget = (s, k) => { try { return JSON.parse(s.getItem(k) || "null"); } catch (e) { return null; } };
const jset = (s, k, v) => { try { s.setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ } };
export const on = () => !!(CLIENT_ID || sessionStorage.getItem("vrf.test"));      // vrf.test: checks with a stand-in for Drive

// ------------------------------------------------------- permission --
let tok = jget(sessionStorage, "vrf.tok"), waiting = [], needed = () => {};
export const minutesLeft = () => (tok ? (tok.exp - Date.now()) / 60000 : 0);
/** Called with true when something is waiting for a new permission, false once it came. */
export const onNeeded = (f) => { needed = f; };
function got(t) { tok = t; jset(sessionStorage, "vrf.tok", t); waiting.splice(0).forEach((f) => f()); needed(false); }
const bc = "BroadcastChannel" in window ? new BroadcastChannel("vrf") : null;
if (bc) bc.onmessage = (e) => { if (e.data?.tok) got(e.data.tok); };

function url(kind, go) {
  const n = [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, "0")).join("");
  jset(localStorage, "vrf.ask", { n, kind, go, at: Date.now() });
  const p = new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: HOME, response_type: "token", scope: SCOPE, state: n, include_granted_scopes: "false" });
  const who = jget(localStorage, "vrf.who"); if (who) p.set("login_hint", who);
  return "https://accounts.google.com/o/oauth2/v2/auth?" + p;
}
/** Leaves for Google and comes back here to open `go`. */
export const signIn = (go) => { location.assign(url("page", go)); };
/** While a book is open: a second tab, so the audio doesn't stop. */
export const renew = () => !!window.open(url("tab", null), "_blank");
/** Without a tap: Google answers in a hidden frame when the browser lets it (he's signed in and said yes before).
 *  Where it doesn't, the button asks for renew(). */
let quiet = false;
export async function silent() {
  if (quiet || !CLIENT_ID || !jget(localStorage, "vrf.who")) return; quiet = true;
  const f = document.createElement("iframe"); f.hidden = true; f.src = url("frame", null) + "&prompt=none"; document.body.append(f);
  await sleep(15000); f.remove(); setTimeout(() => { quiet = false; }, 120000);
}

/** Run first on every load: is this Google sending us back? Returns {go} / {error} / {tab} or null. */
export function back() {
  if (!/[#&](access_token|error)=/.test(location.hash)) return null;
  const p = new URLSearchParams(location.hash.slice(1)), ask = jget(localStorage, "vrf.ask"), framed = window.parent !== window;
  history.replaceState(null, "", HOME);
  try { localStorage.removeItem("vrf.ask"); } catch (e) { /* ignore */ }
  if (framed && (p.get("error") || ask?.n !== p.get("state"))) return { tab: true };
  if (!ask || ask.n !== p.get("state")) return { error: "ما اكتمل الدخول. جرّب مرة ثانية" };
  if (p.get("error")) return { error: "ما عطيت الصفحة إذن Drive، فما أقدر أفتح كتبك منه", go: null };
  if (!(p.get("scope") || "").includes("drive.readonly")) return { error: "لازم تعلّم على إذن قراءة Drive في صفحة قوقل" };
  got({ t: p.get("access_token"), exp: Date.now() + (+p.get("expires_in") || 3600) * 1000 - 60000 });
  if (ask.kind !== "page") { bc?.postMessage({ tok }); setTimeout(() => window.close(), 150); return { tab: true }; }
  return { go: ask.go };
}

// ------------------------------------------------------------ reads --
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(path, headers = {}, alive = () => true) {
  for (let n = 0; ; n++) {
    if (!alive()) throw new DOMException("closed", "AbortError");
    if (minutesLeft() <= 0) { needed(true); await new Promise((r) => waiting.push(r)); continue; }
    let r = null; try { r = await fetch(API + path, { headers: { ...headers, Authorization: "Bearer " + tok.t } }); } catch (e) { /* the net dropped */ }
    if (r?.ok) return r;
    if (r?.status === 401) { tok = null; sessionStorage.removeItem("vrf.tok"); continue; }
    const why = r ? await r.text().catch(() => "") : "";
    if (/accessNotConfigured|SERVICE_DISABLED/.test(why)) throw new Error("خدمة Google Drive API مو مفعّلة في مشروعك بقوقل");
    if (r && r.status !== 429 && r.status < 500 && !/rateLimit/i.test(why)) throw new Error(r.status === 404 ? "الملف ما عاد موجود في Drive. حدّث القائمة" : `Drive رفض الطلب (${r.status})`);
    if (n >= 40) throw new Error("النت مقطوع"); await sleep(Math.min(8000, 400 * 2 ** n));
  }
}
export const bytes = async (id, a, z, alive) => new Uint8Array(await (await call(`files/${encodeURIComponent(id)}?alt=media`, { Range: `bytes=${a}-${z - 1}` }, alive)).arrayBuffer());

const q = async (query, fields) => { let out = [], page = ""; do { const j = await (await call("files?" + new URLSearchParams({ q: query, fields: `nextPageToken,files(${fields})`, pageSize: "1000", ...(page && { pageToken: page }) }))).json(); out = out.concat(j.files || []); page = j.nextPageToken; } while (page); return out; };
/** The books of «الكتب النهائية»: [{key, title, pdf:{id,size}, aud:{id,size}}]. */
export async function list(stem) {
  const dirs = await q(`name = '${FOLDER}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`, "id");
  if (!dirs.length) throw new Error(`ما لقيت مجلد «${FOLDER}» في Drive`);
  let best = [];
  for (const d of dirs) {
    const m = new Map();
    for (const f of await q(`'${d.id}' in parents and trashed = false`, "id,name,size")) {
      const k = /\.vrbook$/i.test(f.name) ? "aud" : /\.pdf$/i.test(f.name) ? "pdf" : null; if (!k) continue;
      const key = stem(f.name), b = m.get(key) || { key, title: f.name.replace(/\.(pdf|vrbook)$/i, "") };
      b[k] = { id: f.id, size: +f.size }; m.set(key, b);
    }
    const ok = [...m.values()].filter((b) => b.pdf && b.aud); if (ok.length > best.length) best = ok;
  }
  jset(localStorage, "vrf.list", best);
  if (!jget(localStorage, "vrf.who")) call("about?fields=user(emailAddress)").then((r) => r.json()).then((j) => jset(localStorage, "vrf.who", j.user?.emailAddress)).catch(() => {});
  return best;
}
export const known = () => (on() ? jget(localStorage, "vrf.list") || [] : []);

// ------------------------------------------------------------ audio --
const PIECE = 1 << 20;
/** The front of a .vrbook: text, pages and times. Its audio starts at `from`. */
export async function head(f) {
  const first = await bytes(f.id, 0, Math.min(f.size, 1 << 19));
  if (String.fromCharCode(...first.slice(0, 4)) !== "VRB1") throw new Error("ملف الصوت في Drive مو سليم");
  const n = new DataView(first.buffer).getUint32(4, true); let all = first;
  if (8 + n > first.length) { const rest = await bytes(f.id, first.length, 8 + n); all = new Uint8Array(8 + n); all.set(first); all.set(rest, first.length); }
  return { rec: JSON.parse(new TextDecoder().decode(all.subarray(8, 8 + n))), from: 8 + n };
}
/** The book's audio for the player: an address our service worker answers from pieces read here. */
export async function audio(f, from) {
  await worker();
  const total = f.size - from, name = Math.random().toString(36).slice(2), have = new Map(); let open = true, want = 0;
  const piece = (i) => { if (!have.has(i)) { const a = i * PIECE, p = bytes(f.id, from + a, from + Math.min(total, a + PIECE), () => open); have.set(i, p); p.catch(() => have.delete(i)); } return have.get(i); };
  const h = async (e) => {
    if (e.data?.stream !== name) return; const { a } = e.data, port = e.ports[0];
    if (a >= total) return port.postMessage({ status: 416 });
    try { const i = Math.floor(a / PIECE), p = await piece(i); port.postMessage({ a, total, buf: p.slice(a - i * PIECE, Math.min(p.length, e.data.z - i * PIECE)).buffer }); }
    catch (x) { port.postMessage({ status: 503 }); }
  };
  navigator.serviceWorker.addEventListener("message", h);
  return {
    url: HOME + "stream/" + name,
    /** Keep `bytes` of audio ready from this second on, and let go of what was heard. */
    async ahead(sec, len) {
      const i0 = Math.floor(sec * 4000 / PIECE), i1 = Math.min(Math.ceil(total / PIECE) - 1, Math.floor((sec * 4000 + len) / PIECE)), me = ++want;
      for (const k of [...have.keys()]) if (k < i0 - 2 || k > i1 + 90) have.delete(k);
      for (let i = i0; i <= i1 && open && me === want; i++) try { await piece(i); } catch (e) { return; }
    },
    close() { open = false; have.clear(); navigator.serviceWorker.removeEventListener("message", h); },
  };
}
let sw = null;
function worker() {
  return sw ||= (async () => {
    if (!("serviceWorker" in navigator)) throw new Error("هذا المتصفح ما يدعم التشغيل من Drive");
    const mine = () => navigator.serviceWorker.controller?.scriptURL.includes("/follow/sw.js");
    await navigator.serviceWorker.register("sw.js"); navigator.serviceWorker.startMessages?.();
    for (let i = 0; i < 100 && !mine(); i++) await sleep(100);
    if (!mine()) { sw = null; throw new Error("حدّث الصفحة مرة وحدة وجرّب"); }
  })();
}
