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
/** Links that lie under this page's own address, in order (a section's articles). */
export function under(html, base) {
  const doc = new DOMParser().parseFromString(html, "text/html"), B = new URL(base), dir = B.pathname.replace(/\/$/, "") + "/", out = new Map();
  for (const a of doc.querySelectorAll("a[href]")) {
    let u; try { u = new URL(a.getAttribute("href"), base); } catch (e) { continue; } const t = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (u.origin !== B.origin || !u.pathname.startsWith(dir) || !t || t.length > 200 || /\.\w{3,4}$/.test(u.pathname)) continue; u.hash = ""; u.search = ""; if (!out.has(u.href)) out.set(u.href, t);
  }
  return [...out].map(([u, t]) => ({ u, t }));
}
/** The pages of one branch: a site's contents page also links the author, the shop, the news. */
export function branch(list) {
  const key = (x) => new URL(x.u).pathname.split("/").slice(0, 3).join("/"), n = {}; for (const x of list) n[key(x)] = (n[key(x)] || 0) + 1;
  const top = Object.entries(n).sort((a, b) => b[1] - a[1])[0]; return top && top[1] >= list.length * 0.6 ? list.filter((x) => key(x) === top[0]) : list;
}
/** One web page as clean book text: no scripts, menus or styles, every address made whole. */
export function clean(buf, headers, url, many) {
  const doc = new DOMParser().parseFromString(decode(buf, headers), "text/html"), e = pick(doc); if (!e) return null;
  e.querySelectorAll(DROP).forEach((x) => x.remove());
  if (many) {   // on a site of many pages each one repeats its title, the list of its neighbours and "previous / next"
    for (const l of e.querySelectorAll("ul,ol")) { const a = [...l.querySelectorAll("a[href]")], n = (l.textContent || "").replace(/\s+/g, "").length; if (a.length >= 4 && a.reduce((s, x) => s + x.textContent.replace(/\s+/g, "").length, 0) > n * 0.8) l.remove(); }
    for (const x of e.querySelectorAll("li,p,div,a,span")) { const t = (x.textContent || "").trim(); if (t.length < 200 && /^(?:previous|next|up)\s*(?:chapter|page|section|article)?\s*:/i.test(t)) x.remove(); }
    const h = e.querySelector("h1"); if (h && many === h.textContent.replace(/\s+/g, " ").trim()) h.remove();
  }
  for (const x of e.querySelectorAll("*")) {
    for (const k of ["data-src", "data-lazy-src", "data-original"]) if (x.tagName === "IMG" && x.getAttribute(k)) x.setAttribute("src", x.getAttribute(k));
    if (x.hasAttribute("src")) { try { const u = new URL(x.getAttribute("src"), url); if (/^https?:$/.test(u.protocol) || /^data:image\//.test(u.href)) x.setAttribute("src", u.href); else x.removeAttribute("src"); } catch (err) { x.removeAttribute("src"); } }
  }
  return e;
}
