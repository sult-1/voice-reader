"""Turn the summary text (Markdown with LaTeX math and figure markers) into a
PDF with the book's original figures, and check that every figure got in."""
import html
import io
import re

import markdown
import matplotlib
import pymupdf
from matplotlib.font_manager import FontProperties
from matplotlib.mathtext import math_to_image

matplotlib.rcParams["mathtext.fontset"] = "cm"

MARKER = re.compile(
    r"\[\s*(?:FIGURE|FIG\.?|الشكل|شكل)\s*[:#]?\s*([^\]\n]{1,30}?)\s*\]", re.I)
END_LINE = re.compile(r"^\s*\[\[\s*(?:BATCH|PART)\s+\d+\s+(?:START|END)\s*\]\]\s*$", re.I | re.M)
ARABIC = re.compile(r"[\u0600-\u06FF]")
LATIN = re.compile(r"[A-Za-z]")
DPI = 300
BODY_PT = 11


# ------------------------------------------------------------------- clean --

def clean_reply(text, book_file=""):
    """Remove what the chat adds around the summary: code fences, source chips
    (the book's file name on its own line), and our batch marker lines."""
    text = text.replace("\r\n", "\n").replace("\u200b", "")
    text = re.sub(r"^```[a-zA-Z]*\s*$", "", text, flags=re.M)
    lines = []
    stem = book_file.lower()
    for ln in text.split("\n"):
        s = ln.strip()
        low = s.lower()
        if s and (low.endswith(".pdf") and len(s) < 120 and " " not in s.strip("0123456789")
                  or (stem and low == stem)):
            continue
        lines.append(ln)
    text = "\n".join(lines)
    text = END_LINE.sub("", text)
    return text.strip() + "\n"


def looks_copied_rendered(text):
    """True when math was copied from the screen (one symbol per line)
    instead of with the reply's copy button."""
    lines = [l.strip() for l in text.split("\n") if l.strip()]
    if len(lines) < 40:
        return False
    tiny = sum(1 for l in lines if len(l) <= 2)
    return tiny > 0.25 * len(lines)


# -------------------------------------------------------------------- math --

_REPL = [
    (r"\\(?:displaystyle|textstyle|nonumber|notag|limits)", ""),
    (r"\\label\{[^}]*\}", ""),
    (r"\\[dt]frac", r"\\frac"),
    (r"\\(?:boldsymbol|bm|pmb)\b", r"\\mathbf"),
    (r"\\(?:Big|big|bigg|Bigg)[lrm]?(?![a-zA-Z])", ""),
    (r"\\operatorname\*?", r"\\mathrm"),
    (r"\\textrm|\\textnormal|\\textup", r"\\text"),
    (r"\\mathbb\{1\}", r"\\mathbf{1}"),
    (r"\\coloneqq|:=", r"\\equiv"),
    (r"\\eqqcolon", r"\\equiv"),
    (r"\\qquad", r"\\quad\\quad"),
    (r"\\middle", ""),
    (r"\\tfrac", r"\\frac"),
    (r"\\varPhi", r"\\Phi"),
    (r"\\dddot", r"\\dot"),
    (r"&", " "),
]


def split_math(tex):
    """A display equation can hold several lines (aligned, \\\\). Returns the
    lines and the equation number if it has one."""
    tag = None
    m = re.search(r"\\tag\*?\{([^}]*)\}", tex)
    if m:
        tag = m.group(1)
        tex = tex[:m.start()] + tex[m.end():]
    tex = re.sub(r"\\begin\{(aligned|align\*?|gather\*?|split|eqnarray\*?|multline\*?)\}", "", tex)
    tex = re.sub(r"\\end\{(aligned|align\*?|gather\*?|split|eqnarray\*?|multline\*?)\}", "", tex)
    lines = [l.replace("&", " ").strip() for l in re.split(r"\\\\(?:\[[^\]]*\])?", tex) if l.strip()]
    return lines or [tex.strip()], tag


def tex_to_png(tex, size):
    tries = [tex]
    t = tex
    for a, b in _REPL:
        t = re.sub(a, b, t)
    tries.append(t)
    tries.append(re.sub(r"\\(?:left|right)\s*", "", t))
    tries.append(re.sub(r"\\text\{([^}]*)\}", lambda m: r"\mathrm{" + m.group(1).replace(" ", r"\ ") + "}", tries[-1]))
    for cand in tries:
        try:
            buf = io.BytesIO()
            math_to_image("$" + cand + "$", buf, prop=FontProperties(size=size), dpi=DPI, format="png")
            return buf.getvalue()
        except Exception:
            continue
    return None


# --------------------------------------------------------------- markdown --

class Builder:
    def __init__(self, figures, edges=None):
        self.edges = edges
        self.archive = pymupdf.Archive()
        self.figs = {f["id"]: f for f in figures}
        self.fig_order = [f["id"] for f in figures]
        self.n = 0
        self.math_ok = 0
        self.math_failed = []
        self.placed = []          # figure ids in the order they appear
        self.unknown_markers = []

    def _img(self, png, scale=1.0):
        self.n += 1
        name = f"i{self.n}.png"
        self.archive.add(png, name)
        pix = pymupdf.Pixmap(png)
        w, h = pix.width * 72 / DPI * scale, pix.height * 72 / DPI * scale
        return name, w, h

    def math_html(self, tex, display):
        if not display:
            png = tex_to_png(tex.strip(), BODY_PT)
            if png is None:
                self.math_failed.append(tex)
                return f'<code>{html.escape(tex)}</code>'
            self.math_ok += 1
            name, w, h = self._img(png)
            return f'<img src="{name}" width="{w:.1f}" height="{h:.1f}"/>'
        lines, tag = split_math(tex)
        parts = []
        for j, ln in enumerate(lines):
            png = None
            if tag and j == len(lines) - 1:
                png = tex_to_png(ln + r"\qquad\mathrm{(" + tag + ")}", BODY_PT + 2)
                if png is not None:
                    tag = None
            if png is None:
                png = tex_to_png(ln, BODY_PT + 2)
            if png is None:
                self.math_failed.append(ln)
                parts.append(f'<p class="eqsrc"><code>{html.escape(ln)}</code></p>')
                continue
            self.math_ok += 1
            name, w, h = self._img(png)
            w = min(w, 440)
            parts.append(f'<p class="eq"><img src="{name}" width="{w:.1f}"/></p>')
        if tag:
            parts.append(f'<p class="eqno">({html.escape(tag)})</p>')
        return "".join(parts)

    def figure_html(self, fid, chapter_hint=""):
        f = self.figs[fid]
        self.placed.append(fid)
        pix = pymupdf.Pixmap(f["png"])
        name = f"fig_{len(self.placed)}.png"
        self.archive.add(f["png"], name)
        w = pix.width * 72 / f.get("dpi", 200)
        w = min(w, 470)
        cap = html.escape(f["caption"])
        return (f'<div class="fig" id="F{len(self.placed)}"><p class="figimg">'
                f'<img src="{name}" width="{w:.1f}"/></p>'
                + (f'<p class="cap">{cap}</p>' if cap else "") + '</div>')


def resolve_marker(raw, figs, lo=None, hi=None, edges=None, placed=()):
    """Turn what Gemini wrote inside [FIGURE ...] into one of our figure ids.
    lo/hi are the part's PDF pages (1-based): when a figure number repeats
    in the book (numbered per chapter), the one inside the part wins.
    A page is a PDF page, or a printed label like 6-22 when edges (the
    words at the top and bottom of each page) are given."""
    s = raw.strip().strip(".:#").strip()
    s = re.sub(r"^(?:figure|fig\.?|الشكل|شكل)\s*", "", s, flags=re.I)
    m = re.match(r"^p\.?\s*([0-9]+(?:[-–][0-9]+)?)\s*(?:#\s*(\d+))?$", s, re.I)
    if m:
        token, k, page = m.group(1).replace("–", "-"), int(m.group(2) or 1), None
        if "-" in token and edges:
            hits = [i + 1 for i, w in enumerate(edges) if token in w]
            inside = [pg for pg in hits if lo is None or lo <= pg <= hi]
            page = (inside or hits or [None])[0]
        if page is None:
            a, _, b = token.partition("-")
            page, k = int(a), (int(b) if b else k)
        on_page = sorted((f for f in figs.values() if f["page"] == page), key=lambda f: f["y"])
        if on_page:
            return on_page[min(k, len(on_page)) - 1]["id"]
        return None
    s = s.replace("–", ".").replace("-", ".").replace(" ", "")
    cands = [fid for fid in figs if fid == s or fid.split("-")[0] == s]
    if lo is not None:
        inside = [fid for fid in cands if lo <= figs[fid]["page"] <= hi]
        if inside:
            cands = inside
    fresh = [fid for fid in cands if fid not in placed]
    return (fresh or cands or [None])[0]


def batch_html(b, text, lo=None, hi=None):
    """Markdown of one batch to HTML; math and figures as images."""
    store = {}

    def keep(kind, payload):
        key = f"ZZ{kind}{len(store)}QQ"
        store[key] = (kind, payload)
        return key

    # display math first, then inline math
    text = re.sub(r"\$\$(.+?)\$\$", lambda m: "\n\n" + keep("D", m.group(1)) + "\n\n", text, flags=re.S)
    text = re.sub(r"\\\[(.+?)\\\]", lambda m: "\n\n" + keep("D", m.group(1)) + "\n\n", text, flags=re.S)
    text = re.sub(r"\\begin\{(equation|align|gather)\*?\}(.+?)\\end\{\1\*?\}",
                  lambda m: "\n\n" + keep("D", m.group(2)) + "\n\n", text, flags=re.S)
    text = re.sub(r"\\\((.+?)\\\)", lambda m: keep("I", m.group(1)), text)
    text = re.sub(r"(?<![\\$\w])\$(?!\s)([^$\n]{1,300}?)(?<![\s\\])\$(?![\w$])",
                  lambda m: keep("I", m.group(1)), text)
    text = MARKER.sub(lambda m: "\n\n" + keep("F", m.group(1)) + "\n\n", text)

    body = markdown.markdown(text, extensions=["tables", "sane_lists"])

    def put(m):
        kind, payload = store[m.group(0)]
        if kind == "I":
            return b.math_html(payload, False)
        if kind == "D":
            return b.math_html(payload, True)
        fid = resolve_marker(payload, b.figs, lo, hi, b.edges, b.placed)
        if fid is None or fid in b.placed:
            if fid is None:
                b.unknown_markers.append(payload)
            return ""
        out = b.figure_html(fid)
        return out

    body = re.sub(r"<p>\s*(ZZ[DF]\d+QQ)\s*</p>", lambda m: m.group(1), body)
    body = re.sub(r"ZZ[DIF]\d+QQ", put, body)
    return body


CSS = """
body {font-family: sans-serif; font-size: %(pt)spt; line-height: 1.45;}
h1 {font-size: 19pt; margin-top: 14pt; margin-bottom: 8pt; color: #7a1730;}
h2 {font-size: 15pt; margin-top: 12pt; margin-bottom: 6pt; color: #7a1730;}
h3 {font-size: 12.5pt; margin-top: 10pt; margin-bottom: 4pt;}
h4, h5, h6 {font-size: 11.5pt; margin-top: 8pt; margin-bottom: 3pt;}
p {margin-top: 0; margin-bottom: 6pt; text-align: justify;}
li {margin-bottom: 3pt;}
p.eq, p.figimg {text-align: center; margin-top: 4pt; margin-bottom: 4pt;}
p.eqno {text-align: right; margin-top: -2pt; font-size: 10pt; color: #555;}
p.eqsrc {text-align: center; font-size: 9.5pt;}
p.cap {font-size: 9.5pt; color: #444; text-align: center; font-style: italic; margin-bottom: 10pt;}
code {font-family: monospace; font-size: 9.5pt;}
table {border-collapse: collapse; margin-bottom: 8pt;}
td, th {border: 1px solid #999; padding: 3pt; font-size: 10pt;}
"""


def build_pdf(batches, texts, figures, out_path, title, edges=None):
    """batches: plan entries; texts: {index: cleaned markdown}. Returns report."""
    b = Builder(figures, edges)
    rtl = sum(len(ARABIC.findall(t)) for t in texts.values()) > \
        sum(len(LATIN.findall(t)) for t in texts.values())
    parts = [f'<h1 class="booktitle">{html.escape(title)}</h1>']
    for bt in batches:
        t = texts.get(bt["index"])
        if not t:
            parts.append(f'<h2>[{html.escape(bt["title"])} — '
                         f'{"الجزء ناقص" if rtl else "part missing"} {bt["index"]}]</h2>')
            continue
        h = batch_html(b, t, bt["start"] + 1, bt["end"] + 1)
        # figures of this batch that Gemini did not mark go after the
        # nearest earlier figure, so the book's order is kept
        own = [f["id"] for f in figures if bt["start"] + 1 <= f["page"] <= bt["end"] + 1]
        for fid in own:
            if fid in b.placed:
                continue
            snippet = b.figure_html(fid)
            anchor = None
            for x in reversed(own[:own.index(fid)]):
                if x in b.placed[:-1]:
                    anchor = x
                    break
            if anchor:
                k = b.placed.index(anchor) + 1
                m = re.search(rf'<div class="fig" id="F{k}">.*?</div>', h, flags=re.S)
                if m:
                    h = h[:m.end()] + snippet + h[m.end():]
                    continue
            # no earlier figure: after the first paragraph that ends a heading block
            m = re.search(r"</h[1-4]>\s*<p>.*?</p>", h, flags=re.S)
            if m:
                h = h[:m.end()] + snippet + h[m.end():]
            else:
                h = snippet + h
        parts.append(h)
    page_html = "".join(parts)
    if rtl:
        page_html = f'<div dir="rtl" style="text-align:right">{page_html}</div>'

    css = CSS % {"pt": BODY_PT}
    story = pymupdf.Story(page_html, user_css=css, archive=b.archive)
    mediabox = pymupdf.paper_rect("a4")
    where = mediabox + (54, 54, -54, -60)
    positions = []

    def rectfn(rect_num, filled):
        return mediabox, where, None

    def posfn(pos):
        positions.append((pos.page_num, pos.heading, pos.id, pos.text, pos.open_close))

    doc = story.write_with_links(rectfn, positionfn=posfn)

    # bookmarks for headings, page numbers at the bottom
    toc = []
    for page_num, heading, _id, text, oc in positions:
        if heading and (oc & 1) and text and heading <= 3:
            toc.append([heading, " ".join(text.split())[:120], page_num])
    if toc:
        first = toc[0][0]
        fixed, last = [], 0
        for lvl, t, p in toc:
            lvl = max(1, lvl - first + 1)
            lvl = min(lvl, last + 1)
            fixed.append([lvl, t, p])
            last = lvl
        doc.set_toc(fixed)
    for i, page in enumerate(doc):
        page.insert_text((mediabox.width / 2 - 8, mediabox.height - 30), str(i + 1),
                         fontsize=9, color=(0.4, 0.4, 0.4))
    doc.set_metadata({"title": title})
    doc.save(out_path, garbage=3, deflate=True)
    doc.close()

    fig_pages = {}
    for page_num, heading, _id, text, oc in positions:
        if _id and _id.startswith("F") and _id[1:].isdigit() and (oc & 1):
            fig_pages[int(_id[1:])] = page_num
    return {
        "placed": b.placed, "unknown_markers": b.unknown_markers,
        "math_ok": b.math_ok, "math_failed": b.math_failed, "fig_pages": fig_pages,
    }


def verify_pdf(out_path, figures, report):
    """Open the finished PDF and confirm each figure's picture is really inside,
    on the page where it was placed, and in the book's order."""
    want = {f["id"]: f for f in figures}
    doc = pymupdf.open(out_path)
    embedded = {}
    for pno in range(doc.page_count):
        for img in doc[pno].get_images(full=True):
            try:
                pix = pymupdf.Pixmap(doc, img[0])
                embedded.setdefault((pix.width, pix.height), []).append(pno + 1)
            except Exception:
                pass
    problems = []
    for k, fid in enumerate(report["placed"], 1):
        pix = pymupdf.Pixmap(want[fid]["png"])
        pages = embedded.get((pix.width, pix.height), [])
        page = report["fig_pages"].get(k)
        if not pages:
            problems.append(f"{fid}: not found inside the PDF")
        elif page and page not in pages:
            problems.append(f"{fid}: expected on page {page}, found on {pages}")
    missing = [fid for fid in want if fid not in report["placed"]]
    for fid in missing:
        problems.append(f"{fid}: never placed")
    order = [list(want).index(fid) for fid in report["placed"]]
    out_of_order = sum(1 for a, c in zip(order, order[1:]) if c < a)
    doc.close()
    return {"problems": problems, "out_of_order": out_of_order,
            "embedded_figures": len(report["placed"]) - len([p for p in problems if "not found" in p])}
