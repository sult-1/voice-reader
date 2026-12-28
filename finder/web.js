// A book that lives only as web pages: gathers its pages, in the order of its contents, into one
// clean page that Chrome's own print window saves as one PDF. Text and pictures only, no scripts.
const { decode } = await import("./check.js" + new URL(import.meta.url).search);
const MAIN = ["#book-content .entry-content", ".entry-content", "article .field-name-body", "article", "main", "#content", "#main", "body"];
const DROP = "script,style,noscript,iframe,form,nav,header,footer,aside,button,input,select,video,audio,.nav,.menu,.sidebar,.breadcrumb,.pager,.comments,#comments,.share,.toc,.region-sidebar-first,.region-sidebar-second,[role=navigation]";
const pick = (doc) => { for (const s of MAIN) { const e = doc.querySelector(s); if (e && (e.textContent || "").trim().length > 300) return e; } return doc.body; };
/** The book's pages: links under the same address as its first page, or those of its contents list. */
export function pagesOf(html, base) {
  const doc = new DOMParser().parseFromString(html, "text/html"), B = new URL(base), dir = B.pathname.replace(/[^/]*$/, ""), out = new Map();
  const toc = doc.querySelector("nav.reading-header__toc, #toc, .toc, .book-toc, .book-navigation") || doc;
  for (const root of toc === doc ? [doc] : [toc, doc]) {
    for (const a of root.querySelectorAll("a[href]")) {
      let u; try { u = new URL(a.getAttribute("href"), base); } catch (e) { continue; }
      const t = (a.textContent || "").replace(/\s+/g, " ").trim();
      if (u.origin !== B.origin || !t || t.length > 200 || /\.(?:pdf|jpg|png|zip|docx?|pptx?|epub)$/i.test(u.pathname) || /login|logout|search|contact|feedback|edit$|\/feed/i.test(u.href)) continue;
      u.hash = ""; u.search = "";
      if (u.pathname.length <= dir.length || !(u.pathname.startsWith(dir) || u.pathname.startsWith(B.pathname))) continue;
      if (u.href !== B.origin + B.pathname && !out.has(u.href)) out.set(u.href, t);
    }
    if (out.size >= 4) break;
  }
  return [...out].map(([u, t]) => ({ u, t }));
}
export async function gather(pages, get, onStep, stopped) {
  const box = document.createElement("div"); let got = 0; const missing = [];
  for (let i = 0; i < pages.length; i++) {
    if (stopped && stopped()) return null;
    onStep && onStep(i + 1, pages.length, pages[i].t);
    const r = await get(pages[i].u, { timeout: 60000 });
    if (r.status !== 200 || !r.buf) { missing.push(pages[i].t); continue; }
    const doc = new DOMParser().parseFromString(decode(r.buf, r.headers), "text/html"), e = pick(doc);
    if (!e) { missing.push(pages[i].t); continue; }
    e.querySelectorAll(DROP).forEach((x) => x.remove());
    for (const x of e.querySelectorAll("*")) {
      for (const at of [...x.attributes]) if (/^on|^style$|^srcset$|^sizes$|^loading$|^id$|^class$/i.test(at.name)) { if (at.name === "srcset" && !x.getAttribute("src")) x.setAttribute("src", at.value.split(/\s/)[0]); x.removeAttribute(at.name); }
      for (const k of ["data-src", "data-lazy-src", "data-original"]) if (x.tagName === "IMG" && x.getAttribute(k)) x.setAttribute("src", x.getAttribute(k));
      for (const k of ["src", "href"]) if (x.hasAttribute(k)) { try { const u = new URL(x.getAttribute(k), r.url || pages[i].u); if (/^https?:$/.test(u.protocol) || (k === "src" && /^data:image\//.test(u.href))) x.setAttribute(k, u.href); else x.removeAttribute(k); } catch (err) { x.removeAttribute(k); } }
    }
    const sec = document.createElement("section"), h = document.createElement("h1"); h.textContent = pages[i].t; sec.append(h, document.importNode(e, true)); box.append(sec); got++;
  }
  return { box, got, missing };
}
/** Shows the gathered book over the page and opens Chrome's print window ("Save as PDF"). */
export async function show(title, box) {
  const w = window.open("", "_blank"); if (!w) throw new Error("كروم منع فتح صفحة الكتاب. اسمح بالنوافذ لهذا الموقع وجرّب مرة ثانية");
  const d = w.document; d.title = title.replace(/[\\/:*?"<>|]+/g, " ").trim(); d.documentElement.lang = "en";
  const st = d.createElement("style"); st.textContent = "body{font:11.5pt/1.5 Georgia,serif;max-width:46rem;margin:2rem auto;padding:0 1rem;color:#111;background:#fff}img,svg{max-width:100%;height:auto}section{break-before:page}section:first-of-type{break-before:auto}h1{font-size:1.6em}table{border-collapse:collapse;max-width:100%}td,th{border:1px solid #bbb;padding:3px 6px}pre{white-space:pre-wrap}a{color:inherit}figure{break-inside:avoid;margin:1em 0}";
  d.head.append(st); d.body.append(d.adoptNode(box));
  await Promise.race([Promise.all([...d.images].map((i) => i.complete || new Promise((r) => { i.onload = i.onerror = r; }))), new Promise((r) => setTimeout(r, 60000))]);
  w.focus(); w.print();
}
