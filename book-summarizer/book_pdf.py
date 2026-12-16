"""Read the original book: count its words and find its figures.

Figures are found from the drawings and pictures on each page, matched to their
"Figure 1.2" caption, and rendered at high resolution from the original page,
so vector plots come out as sharp as raster photos.
"""
import re

import pymupdf

SKIP_TITLES = re.compile(
    r"^\s*(table of contents|contents|index|bibliography|references|"
    r"acknowledg|list of (figures|tables)|about the author|"
    r"المحتويات|الفهرس|المراجع|قائمة)", re.I)
CAPTION = re.compile(
    r"^\s*(?:Figure|FIGURE|Fig\.?|Plate|الشكل|شكل)\s*([0-9]+(?:[.\-–][0-9]+)*[a-z]?)")


# ----------------------------------------------------------------- batches --

_WORD = re.compile(r"[^\W\d_]{2,}", re.U)
_MATH = re.compile(r"\$\$.+?\$\$|\$[^$\n]+?\$|\\\[.+?\\\]|\\\(.+?\\\)", re.S)


def count_words(text):
    """Words made of letters only, so equations and numbers don't count.
    Used the same way for the book and for the summary."""
    return len(_WORD.findall(_MATH.sub(" ", text)))


def _words(doc, start, end):
    return sum(count_words(doc[p].get_text()) for p in range(start, end + 1))


# ----------------------------------------------------------------- figures --

def _cluster(rects, gap):
    rects = [pymupdf.Rect(r) for r in rects]
    changed = True
    while changed:
        changed = False
        out = []
        while rects:
            r = rects.pop()
            grown = True
            while grown:
                grown = False
                big = r + (-gap, -gap, gap, gap)
                keep = []
                for q in rects:
                    if big.intersects(q):
                        r |= q
                        grown = changed = True
                    else:
                        keep.append(q)
                rects = keep
            out.append(r)
        rects = out
        if not changed:
            break
    return rects


def _clamp(rect, prect):
    """Clip to the page and give hairlines a little thickness, so lines of a
    plot still touch each other when clustered."""
    r = pymupdf.Rect(rect)
    x0, y0 = max(r.x0, prect.x0), max(r.y0, prect.y0)
    x1, y1 = min(r.x1, prect.x1), min(r.y1, prect.y1)
    if x1 < x0 or y1 < y0 or (x1 - x0 < 1 and y1 - y0 < 1):
        return None
    if x1 - x0 < 1:
        x0, x1 = x0 - 0.5, x1 + 0.5
    if y1 - y0 < 1:
        y0, y1 = y0 - 0.5, y1 + 0.5
    return pymupdf.Rect(x0, y0, x1, y1)


def _norm_id(raw):
    raw = raw.strip().replace("–", ".").replace("-", ".")
    return raw.rstrip(".")


def find_figures(doc, dpi=200, min_w=50, min_h=40):
    """Return figures in book order: id, page (1-based), caption, png."""
    n = doc.page_count
    # pictures repeated on many pages are logos or page decoration
    seen = {}
    for p in range(n):
        for x in {i[0] for i in doc[p].get_images(full=True)}:
            seen[x] = seen.get(x, 0) + 1
    repeated = {x for x, c in seen.items() if c > max(3, 0.3 * n)}

    figures = []
    for pno in range(n):
        page = doc[pno]
        prect = page.rect
        has_img, rects = [], []
        for info in page.get_image_info(xrefs=True):
            if info.get("xref") in repeated:
                continue
            r = _clamp(info["bbox"], prect)
            if r is not None and r.width > 20 and r.height > 20:
                rects.append(r)
                has_img.append(r)
        curves = []
        for d in page.get_drawings():
            r = _clamp(d["rect"], prect)
            if r is None:
                continue
            fill = d.get("fill")
            if d.get("color") is None and fill and min(fill) > 0.97:
                continue  # white background patch behind a plot
            if r.width > 0.85 * prect.width and r.height < 4:
                continue  # header and footer rules
            rects.append(r)
            if any(it[0] in ("c", "qu") for it in d["items"]):
                curves.append(r)
        if not rects:
            continue

        blocks = [b for b in page.get_text("blocks") if b[6] == 0]
        text_lines = [(pymupdf.Rect(l["bbox"]), "".join(sp["text"] for sp in l["spans"]).strip())
                      for bl in page.get_text("dict")["blocks"] if bl.get("type") == 0
                      for l in bl["lines"]]
        caps = []
        for b in blocks:
            m = CAPTION.match(b[4])
            if m:
                caps.append({"rect": pymupdf.Rect(b[:4]), "id": _norm_id(m.group(1)),
                             "text": " ".join(b[4].split())})

        clusters = [c for c in _cluster(rects, 10)
                    if c.width >= min_w and c.height >= min_h
                    and c.get_area() < 0.92 * prect.get_area()]
        if not clusters:
            continue

        figs = [{"rect": c, "cap": None} for c in clusters]
        for cap in caps:
            best, gap = None, 1e9
            cr = cap["rect"]
            for f in figs:
                if f["cap"]:
                    continue
                r = f["rect"]
                if r.y1 <= cr.y0 + 6:
                    g = cr.y0 - r.y1
                elif r.y0 >= cr.y1 - 6:
                    g = r.y0 - cr.y1 + 20
                elif r.x1 <= cr.x0 + 6 or r.x0 >= cr.x1 - 6:
                    g = min(abs(cr.x0 - r.x1), abs(r.x0 - cr.x1))
                else:
                    g = 0
                if g < gap:
                    best, gap = f, g
            if best is not None and gap < 140:
                best["cap"] = cap
        # sub-figures side by side above one caption join that figure
        for f in figs:
            if not f["cap"]:
                continue
            for o in figs:
                if o is f or o["cap"] or o.get("merged"):
                    continue
                ov = min(o["rect"].y1, f["rect"].y1) - max(o["rect"].y0, f["rect"].y0)
                if ov > 0.5 * o["rect"].height and o["rect"].y1 <= f["cap"]["rect"].y0 + 6:
                    f["rect"] |= o["rect"]
                    o["merged"] = True
        figs = [f for f in figs if not f.get("merged")]

        k = 0
        for f in sorted(figs, key=lambda f: (f["rect"].y0, f["rect"].x0)):
            r = f["rect"]
            words_inside = len(page.get_text("words", clip=r))
            img_inside = any(r.intersects(i) for i in has_img)
            curve_inside = any(r.intersects(c) for c in curves)
            # boxed derivations, shaded notes and ruled tables are text, not figures
            if not f["cap"] and not img_inside and (words_inside > 60 or not curve_inside):
                continue
            # pull in short labels just outside the drawing (axis names, letters)
            for _ in range(4):
                near = r + (-16, -16, 16, 16)
                grew = False
                for b in blocks:
                    br = pymupdf.Rect(b[:4])
                    if f["cap"] and br == f["cap"]["rect"]:
                        continue
                    if near.intersects(br) and len(b[4].strip()) < 40 and not br in r:
                        r |= br
                        grew = True
                if not grew:
                    break
            r = (r + (-4, -4, 4, 4)) & prect
            # never cut through a line of body text above or below
            for br, txt in text_lines:
                if len(txt) < 40 or not br.intersects(r):
                    continue
                if f["cap"] and f["cap"]["rect"].contains(br):
                    continue
                if br.y1 > r.y0 and br.y0 < r.y0 and br.y1 - r.y0 < r.height / 3:
                    r.y0 = br.y1 + 1
                elif br.y0 < r.y1 and br.y1 > r.y1 and r.y1 - br.y0 < r.height / 3:
                    r.y1 = br.y0 - 1
            if f["cap"]:
                fid, caption = f["cap"]["id"], f["cap"]["text"]
            else:
                k += 1
                fid, caption = f"p{pno + 1}-{k}", ""
            figures.append({"id": fid, "page": pno + 1, "rect": tuple(r),
                            "y": r.y0, "caption": caption})

    # one id per figure (a figure number can repeat if a caption is split)
    used, out = set(), []
    for f in sorted(figures, key=lambda f: (f["page"], f["y"])):
        base, fid, i = f["id"], f["id"], 2
        while fid in used:
            fid, i = f"{base}-{i}", i + 1
        used.add(fid)
        f["id"] = fid
        out.append(f)
    for f in out:
        f["dpi"] = dpi
        f["png"] = doc[f["page"] - 1].get_pixmap(clip=pymupdf.Rect(f["rect"]), dpi=dpi).tobytes("png")
    return out
