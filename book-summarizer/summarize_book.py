"""Gemini chat writes the summary, this script adds the book's figures.

  1. Drop the book on build.bat (or: python summarize_book.py "My Book.pdf").
     With no replies yet, it plans the summary: 30% of the book's words, cut
     into replies of about words_per_reply (config.json) at chapter or
     section starts. Everything it writes goes in ONE work folder next to
     the book, "My Book - عمل": "My Book - برومت.txt" with one ready message
     per reply, "My Book - خطة جيميناي.json" for the userscript, an empty
     "My Book - ردود جيميناي.txt" for pasted replies, and the book as a few
     text files (subfolder "ملفات لجيميناي"),
     each small enough that Gemini reads all of it: Gemini chat reads only
     the first part of a big attachment (a 645-page PDF: the first 161 pages)
     and quietly summarizes what it saw.
  2. In ONE Gemini chat: attach all of those files together. Either press
     "ابدأ" in gemini-auto.user.js and pick "My Book - خطة جيميناي.json" (it sends
     every message, redoes short replies once and saves
     "My Book - ردود جيميناي.txt" to Downloads), or send the messages by hand
     and paste every reply (copy button) at the end of the replies file in
     the work folder. The newest copy of a part wins.
  3. Drop the book on build.bat again. It takes the newest replies file:
     the one in the work folder, or "My Book - ردود جيميناي.txt" in
     Downloads (older tool versions saved "My Book.txt"; still read). It
     checks each reply (length against 30% of its pages, gaps, overlaps,
     missing headings, cut-off replies), puts the book's own figures at the
     [FIGURE ...] markers, writes ONE new file next to the book,
     "My Book Short.pdf", and opens it again to confirm every figure is
     inside. The report goes in the work folder.

It never changes, moves or deletes the book or any file it did not write
(Downloads is only read).

Nothing is sent to the internet.
"""
import argparse
import html
import os
import re
import sys
import unicodedata

import pymupdf

import book_pdf
import render_pdf

SHORT_SUFFIX = " Short"           # summary = "<book> Short.pdf", next to the book
WORK_SUFFIX = " - عمل"             # every helper file goes in "<book> - عمل"
GEMINI_SUBDIR = "ملفات لجيميناي"   # the book as text files, inside the work folder
REPLIES_SUFFIX = " - ردود جيميناي"  # "<book> - ردود جيميناي.txt" (userscript download)


def work_dir(folder, stem):
    d = os.path.join(folder, stem + WORK_SUFFIX)
    os.makedirs(d, exist_ok=True)
    return d
# Pages are PDF page numbers ("12-40"), or the book's printed labels ("6-22 → 6-30").
HEAD = re.compile(r"\[\[\s*PART\s+(\d+)\s*\|\s*PAGES?\s*([^\]\s→]+?)\s*(?:→|->|[-–])\s*([^\]\s→]+?)\s*\]\]", re.I)
TAIL = re.compile(r"\[\[\s*END\s+PART\s+(\d+)\s*\|\s*(?:NEXT\s+PAGE\s*([^\]\s]+)|BOOK\s+FINISHED)\s*\]\]", re.I)
STOP = re.compile(r"\[\[\s*STOP\s*:?(.*?)\]\]", re.S)


def say(msg=""):
    try:
        print(msg, flush=True)
    except UnicodeEncodeError:
        print(msg.encode("utf-8", "replace").decode("ascii", "replace"), flush=True)


def fmt(n):
    return f"{n:,}"


def _norm(s):
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", s).lower())


# ------------------------------------------------------------------- parse --

def split_replies(raw):
    """Cut the pasted file into parts by their header lines. A part pasted
    again later replaces the earlier copy (that's how a redo works)."""
    raw = raw.replace("\r\n", "\n")
    heads = list(HEAD.finditer(raw))
    if not heads:
        return []
    parts = {}
    for i, m in enumerate(heads):
        end = heads[i + 1].start() if i + 1 < len(heads) else len(raw)
        chunk = raw[m.end():end]
        tail = TAIL.search(chunk)
        parts[int(m.group(1))] = {
            "index": int(m.group(1)), "start_label": m.group(2), "end_label": m.group(3),
            "text": chunk[:tail.start()] if tail else chunk,
            "complete": bool(tail),
            "finished": bool(tail and not tail.group(2)),
        }
    return [parts[k] for k in sorted(parts)]


def _label_pages(doc):
    """Words in the first and last lines of each page, where printed page
    numbers sit."""
    out = []
    for i in range(doc.page_count):
        lines = [l.strip() for l in doc[i].get_text().split("\n") if l.strip()]
        edge = lines[:3] + lines[-3:]
        out.append({w.strip(".,;:()") for l in edge for w in l.split()})
    return out


def resolve_pages(parts, doc):
    """Turn each part's page labels into PDF page indexes. A plain number is
    a PDF page; anything else is looked up as a printed number at the top
    or bottom of a page, in order."""
    edges = None
    floor = 0

    def find(label, lo):
        nonlocal edges
        if label.isdigit():
            return int(label) - 1
        if edges is None:
            edges = _label_pages(doc)
        hits = [i for i, words in enumerate(edges) if label in words]
        after = [i for i in hits if i >= lo]
        return (after or hits or [None])[0]

    for p in parts:
        a = find(p["start_label"], floor)
        b = find(p["end_label"], a if a is not None else floor)
        if a is None or b is None:
            p["start"], p["end"] = -1, -1   # check() reports it
        else:
            p["start"], p["end"] = a, b
            floor = b
    return parts


def toc_headings(doc):
    return [(lvl, t.strip(), p - 1) for lvl, t, p in doc.get_toc(simple=True)
            if t.strip() and not book_pdf.SKIP_TITLES.match(t) and not NOT_CONTENT.match(t)]


# ------------------------------------------------- pages that aren't content --
# Only the book's scientific material is summarized. Contents, index, notes,
# references, acknowledgments, copyright, praise, about the author and the
# like get no words in the plan and are left out of the text files for Gemini.

NOT_CONTENT = re.compile(
    r"^\s*(?:\d+[.)]?\s*)?(?:selected\s+|general\s+|chapter\s+)?"
    r"(table of contents|contents|brief contents|detailed contents|index(?:es)?(?: of [\w ]+)?|subject index|name index|"
    r"notes(?: and (?:references|sources|further reading))?|notes on (?:sources|the text|contributors)|endnotes|"
    r"bibliography|references(?: and notes| and further reading)?|further reading|suggested reading|recommended reading|"
    r"sources(?: and notes)?|works cited|citations|glossary|acknowledge?ments?|about the authors?|about the publisher|"
    r"also by\b.*|by the same author.*|copyright(?: page)?|dedication|epigraph|permissions|"
    r"(?:illustration|picture|photo(?:graph)?|image|art|figure) credits|credits|praise(?: for\b.*)?|"
    r"title page|half[- ]title(?: page)?|cover|front ?matter|back ?matter|list of (?:figures|tables|illustrations|plates|abbreviations)|"
    r"المحتويات|فهرس(?: المحتويات)?|الفهرس|المراجع|مراجع|المصادر|الهوامش|الحواشي|شكر وتقدير|كلمة شكر|عن المؤلفين?|حقوق النشر|الإهداء)"
    r"\s*[:.]?\s*$", re.I)
# Headings that start the book's real material (used to find where front matter ends).
CONTENT_START = re.compile(
    r"^\s*(?:chapter\s+(?:\d+|[ivxlc]+|one|two|1st)\b|part\s+(?:\d+|[ivxlc]+|one)\b|prologue|introduction|preface|foreword|"
    r"\d{1,2}\s*[.:]?\s+[A-Z]|الفصل|الباب|مقدمة|المقدمة|تمهيد)", re.I)
# Headings after the back matter that bring the material back (rare).
CONTENT_AGAIN = re.compile(r"^\s*(?:chapter\s+\w+|epilogue|afterword|appendix|conclusion|الفصل|خاتمة|ملحق)\b", re.I)
_CITE = re.compile(r"(\(\s*(?:19|20)\d\d[a-z]?\s*\)|\b(?:19|20)\d\d[a-z]?[.;,)]|\bet al\b|\bdoi\b|\bpp?\.\s*\d|"
                   r"\bvol\.|\bjournal\b|\bproc\.|\buniversity press\b|\bibid\b|\bop\. cit\b|https?://|www\.)", re.I)
_INDEX_LINE = re.compile(r"[A-Za-z\u0600-\u06FF].*?,\s*\d{1,4}(?:\s*[-–]\s*\d{1,4})?(?:\s*,\s*\d{1,4}(?:\s*[-–]\s*\d{1,4})?)*[a-z]?\s*$")
_TOC_LINE = re.compile(r"\S.*?(?:\.{2,}|\s)\s*(?:\d{1,4}|[ivxlc]{1,6})\s*$", re.I)


def _lines(text):
    return [l.strip() for l in text.split("\n") if l.strip()]


def _page_heading(lines):
    """A back/front-matter heading at the top of the page, if any."""
    for l in lines[:4]:
        if len(l) < 60 and NOT_CONTENT.match(l):
            return l
    return None


def _looks_like(lines, rx, share):
    if len(lines) < 8:
        return False
    return sum(1 for l in lines if rx.search(l)) >= share * len(lines)


def _cites(lines):
    return len(lines) >= 8 and sum(1 for l in lines if _CITE.search(l)) >= 0.4 * len(lines)


def find_non_content(doc, texts, counts):
    """Which pages are not the book's material, and why. Uses the PDF's own
    outline when it has one, and the page text either way."""
    n = doc.page_count
    skip = [None] * n
    lines = [_lines(t) for t in texts]
    outline = sorted(((p - 1, lvl, t.strip()) for lvl, t, p in doc.get_toc(simple=True)
                      if t.strip() and 1 <= p <= n), key=lambda x: (x[0], x[1]))

    # 1) Outline sections with a non-content title, up to the next heading at its level or above.
    for i, (pg, lvl, t) in enumerate(outline):
        if not NOT_CONTENT.match(t):
            continue
        end = n
        for pg2, lvl2, _ in outline[i + 1:]:
            if lvl2 <= lvl and pg2 > pg:
                end = pg2
                break
        for q in range(pg, end):
            skip[q] = skip[q] or t
    real = [pg for pg, _, t in outline if not NOT_CONTENT.match(t)]

    # 2) Front matter: everything before the first real heading.
    start = None
    if real:
        start = min(real)
    else:
        for p in range(min(n, max(12, n // 6))):
            if any(CONTENT_START.match(l) and len(l) < 80 for l in lines[p][:4]) and not _page_heading(lines[p]) \
                    and counts[p] > 120:
                start = p
                break
            if any(CONTENT_START.match(l) and len(l) < 80 for l in lines[p][:4]) and counts[p] <= 120 \
                    and p + 1 < n and counts[p + 1] > 120 and not _page_heading(lines[p]):
                start = p
                break
    if start:
        for q in range(start):
            skip[q] = skip[q] or "صفحات قبل بداية الكتاب (غلاف، حقوق، محتويات...)"

    # 3) Page text: headings like Notes / Index / Bibliography, and pages that read
    #    like a reference list, an index or a table of contents.
    back = None
    for p in range(n):
        h = _page_heading(lines[p])
        if h and skip[p] is None:
            skip[p] = h
            if p >= 0.6 * n and re.search(r"notes|index|bibliograph|references|sources|reading|works cited|"
                                          r"acknowledg|about the|credits|glossary|الهوامش|المراجع|الفهرس|المصادر", h, re.I):
                back = p if back is None else back
        elif skip[p] is None:
            if _cites(lines[p]):
                skip[p] = "قائمة مراجع"
            elif _looks_like(lines[p], _INDEX_LINE, 0.55) and p >= 0.6 * n:
                skip[p] = "فهرس"
            elif _looks_like(lines[p], _TOC_LINE, 0.5) and p < max(15, 0.12 * n):
                skip[p] = "محتويات"
    #    After a back-matter heading near the end, the rest is back matter
    #    unless a chapter, epilogue or appendix heading brings the material back.
    if back is not None:
        for p in range(back + 1, n):
            if any(CONTENT_AGAIN.match(l) and len(l) < 80 for l in lines[p][:3]) and not _page_heading(lines[p]) \
                    and counts[p] > 120 and not _cites(lines[p]):
                break
            skip[p] = skip[p] or "آخر الكتاب (هوامش، مراجع، فهرس...)"
    #    Notes / references continue over pages with no heading of their own.
    for p in range(1, n):
        if skip[p] is None and skip[p - 1] and NOT_CONTENT.match(skip[p - 1] or "") \
                and re.search(r"notes|references|bibliograph|index|sources|reading|المراجع|الهوامش|الفهرس", skip[p - 1], re.I) \
                and (_cites(lines[p]) or _looks_like(lines[p], _INDEX_LINE, 0.4)):
            skip[p] = skip[p - 1]
    return skip


NUM_WORDS = r"one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty"


def chapter_list(doc, skip, titles=()):
    """[(title, first page, last page, pages)] for the book's chapters, from
    the PDF outline, from "Chapter N" lines at the top of pages, or from the
    summary's own chapter headings (titles) found at the top of pages."""
    n = doc.page_count
    outline = [(lvl, t.strip(), p - 1) for lvl, t, p in doc.get_toc(simple=True)
               if t.strip() and 1 <= p <= n and not NOT_CONTENT.match(t) and not skip[p - 1]]
    rows = []
    if outline:
        levels = sorted({l for l, _, _ in outline})
        lvl = next((l for l in levels if sum(1 for x in outline if x[0] == l) >= 3), levels[0])
        rows = [(t, pg) for l, t, pg in outline if l == lvl]
    else:
        for q in range(n):
            if skip[q]:
                continue
            top = _lines(doc[q].get_text())[:3]
            hit = next((l for l in top if len(l) < 80 and re.match(
                r"^\s*(chapter\s+\w+|prologue|introduction|epilogue|afterword|الفصل\s+\S+|مقدمة|المقدمة|خاتمة)\b", l, re.I)), None)
            if not hit and len(top) > 1 and len(top[1]) < 70 and re.match(
                    rf"^\s*(?:\d{{1,2}}|{NUM_WORDS})\s*$", top[0], re.I):
                hit = top[0]
            if hit:
                nxt = top[top.index(hit) + 1] if top.index(hit) + 1 < len(top) else ""
                title = hit if len(hit) > 14 or not nxt or len(nxt) > 70 else f"{hit} {nxt}"
                rows.append((title, q))
        if len(rows) < 3 and titles:
            rows = []
            tops = {q: _norm(" ".join(_lines(doc[q].get_text())[:4])) for q in range(n) if not skip[q]}
            for t in titles:
                key = _norm(re.sub(r"^\s*(?:chapter\s+)?[\divxlc]+\s*[.:]?\s*", "", t, flags=re.I)) or _norm(t)
                q = next((q for q in sorted(tops) if key and key[:30] in tops[q]
                          and (not rows or q > rows[-1][1])), None)
                if q is not None:
                    rows.append((t, q))
    seen, uniq = set(), []
    for t, pg in sorted(rows, key=lambda r: r[1]):
        if pg not in seen:
            seen.add(pg)
            uniq.append((t, pg))
    content = [q for q in range(n) if not skip[q]]
    if not uniq or not content:
        return []
    last_page = content[-1]
    out = []
    for i, (t, pg) in enumerate(uniq):
        end = (uniq[i + 1][1] - 1) if i + 1 < len(uniq) else last_page
        end = min(end, last_page)
        pages = sum(1 for q in range(pg, end + 1) if not skip[q])
        if pages:
            out.append((t, pg, end, pages))
    return out


def overview_html(chapters, parts):
    """One page at the start of the summary: each chapter, how many pages it has
    in the book and how many words it got in the summary."""
    if not chapters:
        return ""
    body = "\n".join(p["clean"] for p in parts if p.get("clean"))
    heads = [(m.start(), _norm(m.group(1))) for m in re.finditer(r"^#\s+(.+)$", body, re.M)]
    words = {}
    for i, (t, a, b, _) in enumerate(chapters):
        key = _norm(t)
        num = re.match(r"\D*?(\d+)", t)
        hit = next((pos for pos, h in heads if key and (key[:30] in h or h[:30] in key)), None)
        if hit is None and num:
            hit = next((pos for pos, h in heads if re.match(rf"\D*?{num.group(1)}(?!\d)", h)), None)
        words[i] = hit
    starts = sorted(v for v in words.values() if v is not None)
    rows = []
    total_pages = sum(c[3] for c in chapters)
    for i, (t, a, b, pages) in enumerate(chapters):
        w = ""
        if words[i] is not None:
            later = [x for x in starts if x > words[i]]
            w = fmt(book_pdf.count_words(body[words[i]:later[0] if later else len(body)]))
        rows.append(f"<tr><td>{i + 1}</td><td>{html.escape(t)}</td><td>{pages}</td>"
                    f"<td>{round(100 * pages / total_pages) if total_pages else 0}%</td><td>{w}</td></tr>")
    return ('<div style="page-break-after: always"><h2>Overview</h2>'
            f"<p>{len(chapters)} chapters, {total_pages} pages of material in the book.</p>"
            "<table><tr><th>#</th><th>Chapter</th><th>Pages in book</th><th>Share</th><th>Words in summary</th></tr>"
            + "".join(rows) + "</table></div>")


def skipped_ranges(skip):
    """[(first, last, why)] runs of skipped pages, 0-based."""
    out, p = [], 0
    while p < len(skip):
        if skip[p]:
            q = p
            while q + 1 < len(skip) and skip[q + 1] == skip[p]:
                q += 1
            out.append((p, q, skip[p]))
            p = q + 1
        else:
            p += 1
    return out


# ----------------------------------------------------------- page weights --

# Headings whose pages get the light ratio whatever they hold.
LIGHT_ALWAYS = re.compile(
    r"(exercises?|references|bibliography|further reading|suggested reading|(?<!sample )(?<!worked )problems\s*$|"
    r"questions\s*$|تمارين|المراجع|مراجع|أسئلة|مسائل)", re.I)
# Headings that are light unless the page is full of math.
LIGHT_SOFT = re.compile(
    r"^\s*(?:chapter\s+\w+\s*[:.\-]?\s*|[\d.]+\s*)?"
    r"(introduction|preface|foreword|prologue|epilogue|history|historical|overview|"
    r"acknowledg|about this book|how to use|مقدمة|المقدمة|تمهيد|تاريخ|نبذة)", re.I)
MATH_CHARS = set("=±√∫∑∏∂∞≈≠≤≥×÷→⇒∝′″αβγδεζηθικλμνξπρστυφχψωΓΔΘΛΞΠΣΦΨΩ²³⁴ⁿ₀₁₂")
WORKED = re.compile(r"(sample problem|worked example|example\s+\d|solution\b|proof\b|derivation|"
                    r"\bbox\s+\d|objection\s+\d|مثال\s*\d|الحل\b|برهان|اشتقاق)", re.I)
EQ_LINE = re.compile(r"^[^A-Za-z\u0600-\u06FF]{0,6}\S{0,30}\s*=\s*\S", re.M)


def _math_density(text, words):
    """Math signals per 100 words: symbols, equation-like lines and worked examples."""
    sym = sum(1 for c in text if c in MATH_CHARS)
    return 100.0 * (sym + 4 * len(EQ_LINE.findall(text)) + 15 * len(WORKED.findall(text))) / max(words, 40)


def page_ratios(doc, toc, cfg):
    """Summary ratio for every page: more for equations, derivations and worked
    examples, less for introductions, history, references and exercise lists,
    scaled so the whole book still comes to cfg['ratio']."""
    n = doc.page_count
    texts = [doc[p].get_text() for p in range(n)]
    skip = find_non_content(doc, texts, [book_pdf.count_words(t) for t in texts])
    counts = [0 if skip[p] else book_pdf.count_words(texts[p]) for p in range(n)]
    marks = sorted((pg, t) for _, t, pg in toc)
    title, j = [""] * n, 0
    for p in range(n):
        while j < len(marks) and marks[j][0] <= p:
            j += 1
        title[p] = marks[j - 1][1] if j else ""
    dens = [_math_density(texts[p], counts[p]) for p in range(n)]
    real = sorted(d for p, d in enumerate(dens) if counts[p] > 80)
    cut = real[int(len(real) * 0.6)] if real else 0
    cut = max(cut, cfg.get("dense_min", 3.0))
    kinds = []
    for p in range(n):
        if skip[p]:
            kinds.append("skip")
        elif LIGHT_ALWAYS.search(title[p]):
            kinds.append("light")
        elif dens[p] >= cut:
            kinds.append("dense")
        elif LIGHT_SOFT.search(title[p]):
            kinds.append("light")
        else:
            kinds.append("normal")
    base = {"dense": cfg.get("dense_ratio", 0.38), "normal": cfg["ratio"],
            "light": cfg.get("light_ratio", 0.12)}
    # Keep the dense and light ratios as set and let the ordinary pages make up
    # the difference; only if that is not enough, scale everything a little.
    tot = {k: sum(c for kk, c in zip(kinds, counts) if kk == k) for k in base}
    want = cfg["ratio"] * sum(counts)
    if tot["normal"]:
        rest = (want - base["dense"] * tot["dense"] - base["light"] * tot["light"]) / tot["normal"]
        base["normal"] = min(cfg["ratio"] + 0.06, max(cfg["ratio"] - 0.08, rest))
    got = sum(base[k] * tot[k] for k in base) or 1
    f = want / got
    lo, hi = cfg.get("min_ratio", 0.10), cfg.get("max_ratio", 0.42)
    ratios = [0.0 if k == "skip" else min(hi, max(lo, base[k] * f)) for k in kinds]
    page_ratios.skip = skip
    return ratios, kinds, counts


def check(parts, doc, toc, weights, book_file):
    """Fill in words, target and problems for every part, plus book-level notes."""
    n = doc.page_count
    notes = []
    prev_end = None
    for p in parts:
        probs = []
        if p["start"] < 0 or p["end"] >= n or p["end"] < p["start"]:
            probs.append(f"أرقام الصفحات غلط ({p['start'] + 1}-{p['end'] + 1}، الكتاب {n} صفحة)")
            p["start"] = max(0, min(p["start"], n - 1))
            p["end"] = max(p["start"], min(p["end"], n - 1))
        stop = STOP.search(p["text"])
        if stop:
            probs.append("جيميناي وقف: " + stop.group(1).strip()[:100])
        if render_pdf.looks_copied_rendered(p["text"]):
            probs.append("المعادلات منسوخة من الشاشة. انسخ الرد بزر النسخ تحته")
        p["clean"] = render_pdf.clean_reply(p["text"], book_file)
        p["words"] = book_pdf.count_words(p["clean"])
        ratios, _, counts = weights
        p["source_words"] = sum(counts[p["start"]:p["end"] + 1])
        p["target_words"] = int(sum(c * r for c, r in zip(counts[p["start"]:p["end"] + 1],
                                                          ratios[p["start"]:p["end"] + 1])))
        if not p["complete"]:
            probs.append("ما فيه سطر النهاية، الرد انقطع أو ما انسخ كامل")
        if p["words"] < int(p["target_words"] * 0.85):
            probs.append(f"قصير: {fmt(p['words'])} كلمة والمطلوب {fmt(p['target_words'])}")
        if prev_end is not None:
            if p["start"] > prev_end + 1:
                gap = f"{prev_end + 2}" if p["start"] == prev_end + 2 else f"{prev_end + 2}-{p['start']}"
                probs.append(f"فيه صفحات ناقصة قبله: {gap}")
                p["redo_from"] = prev_end + 1
            elif p["start"] < prev_end:
                probs.append(f"يعيد صفحات من الجزء اللي قبله ({p['start'] + 1}-{prev_end + 1})")
        heads = [(lvl, t) for lvl, t, pg in toc if p["start"] <= pg <= p["end"]]
        if heads:
            top = min(l for l, _ in heads)
            want = [t for l, t in heads if l <= top + 1]
            got = {_norm(l.lstrip("#").strip()) for l in p["clean"].split("\n") if l.strip().startswith("#")}
            body = _norm(p["clean"])
            miss = [t for t in want if _norm(t) not in got and _norm(t)[:40] not in body]
            if len(miss) > max(1, 0.3 * len(want)):
                probs.append("ناقص عناوين: " + "، ".join(miss[:3]) + (" ..." if len(miss) > 3 else ""))
        p["problems"] = probs
        prev_end = max(prev_end if prev_end is not None else -1, p["end"])

    if parts:
        last_content = max([pg for _, _, pg in toc] + [0])
        if not any(p["finished"] for p in parts) and parts[-1]["end"] < last_content:
            notes.append(f"الملخص واقف عند صفحة {parts[-1]['end'] + 1} والكتاب يكمل: "
                         "أرسل لجيميناي سطر التكملة.")
        idx = [p["index"] for p in parts]
        holes = [i for i in range(1, max(idx) + 1) if i not in idx]
        if holes:
            notes.append("أرقام أجزاء ناقصة في الملف: " + "، ".join(map(str, holes)))
    return notes


def redo_line(p):
    start = p.get("redo_from", p["start"]) + 1
    return (f"أعد الجزء {p['index']} كامل من صفحة {start} إلى {p['end'] + 1} بنفس الشروط، "
            f"ولا يقل عن {fmt(p['target_words'])} كلمة. أول سطر "
            f"[[PART {p['index']} | PAGES {start}-{p['end'] + 1}]] "
            + ("وآخر سطر [[END PART {} | BOOK FINISHED]]".format(p["index"]) if p.get("finished")
               else f"وآخر سطر [[END PART {p['index']} | NEXT PAGE {p['end'] + 2}]]"))



# -------------------------------------------------------------------- plan --

RULES = r"""ممنوع:
- لا تشغّل أي كود أو أداة، ولا تصنع PDF ولا صور ولا Canvas، ولا ترسل أو تنزّل أي صورة. نص فقط، والصور أضيفها أنا من الكتاب.
- لا مقدمة ولا تعليق ولا أسئلة.
- لو ما قدرت تكمل لأي سبب، اكتب سطر واحد [[STOP: السبب]] ولا تكتب ملخص بديل.

الشروط:
1. اللغة: نفس لغة الكتاب، بدون ترجمة.
2. الطول: كل جزء له عدد كلمات في الخطة، ونسبته من صفحاته مكتوبة جنبه. النسبة تختلف حسب المحتوى: الصفحات اللي فيها معادلات واشتقاقات وأمثلة محلولة تاخذ 35-40%، والمقدمات والتاريخ والمراجع والتمارين 10-15%، والباقي حوالي 30%. داخل الجزء وزّع الكلمات بنفس الطريقة: تفصيل أكثر للمعادلات والاشتقاقات والأمثلة، واختصار للسرد التاريخي والمقدمات. لا تنزل عن عدد كلمات الجزء. لا تقصّر عشان تغطي صفحات أكثر: التزم بصفحات الجزء بس.
3. لا تحذف: الأفكار الأساسية، الأمثلة، التجارب، المعادلات والاشتقاقات خطوة بخطوة، المسائل المحلولة، الصناديق (Boxes)، الاعتراضات والردود عليها، الحوارات، التشبيهات، والملاحظات الختامية. خذ من كل وحدة بنسبتها.
4. الترتيب: نفس ترتيب الكتاب وعناوينه الفرعية بالضبط. كل عنوان من الكتاب يكون عنوان Markdown بنفس نصه ورقمه (# للفصل، ## للقسم، ### للقسم الفرعي).
5. المعادلات: LaTeX فقط. داخل السطر بين $...$، والمعادلة المستقلة في سطر لحالها بين $$...$$ ورقمها داخلها هكذا \tag{1.2.3}.
6. الأشكال: مكان كل شكل اكتب سطر لحاله فيه [FIGURE رقم الشكل] مثل [FIGURE 2.4]. الشكل اللي ما له رقم: [FIGURE p.رقم الصفحة] مثل [FIGURE p.37].
7. أرقام الصفحات: الرقم اللي في سطر === PAGE رقم === قبل كل صفحة في الملفات المرفقة، مو الرقم المطبوع في الكتاب.
8. أول سطر في كل رد: [[PART رقم الجزء | PAGES من-إلى]] وآخر سطر: [[END PART رقم الجزء | NEXT PAGE رقم]]، وفي آخر جزء: [[END PART رقم الجزء | BOOK FINISHED]]
9. المادة العلمية فقط: لا تكتب فهرس ولا محتويات ولا قوائم مراجع ولا هوامش ولا مصادر ولا شكر ولا إهداء ولا معلومات عن المؤلف أو الناشر أو حقوق النشر أو مديح الكتاب، ولا تذكر أسماء الأبحاث والمراجع في نهاية الفقرات. هذي الصفحات محذوفة من الملفات أصلاً، ولو لقيت شي منها داخل صفحات الجزء تجاهله. التمارين (EXERCISES) لخّص فكرة كل تمرين بسطر.
قبل ما ترسل: عدّ كلماتك تقريباً، وإذا أقل من المطلوب كمّل قبل الإرسال."""

SHORT_RULES = ("المادة العلمية فقط بدون فهرس ولا محتويات ولا مراجع ولا هوامش ولا شكر ولا معلومات المؤلف والنشر، نفس لغة الكتاب، تفصيل أكثر للمعادلات والاشتقاقات والأمثلة المحلولة واختصار للمقدمات والتاريخ والمراجع والتمارين، لا تحذف أمثلة ولا اشتقاقات ولا مسائل محلولة ولا Boxes ولا اعتراضات ولا حوارات، "
               "نفس ترتيب العناوين كعناوين Markdown، المعادلات LaTeX بين $ و $$، مكان كل شكل [FIGURE رقمه]، "
               "بدون كود ولا صور ولا PDF، وبدون مقدمة")


def load_config():
    cfg = {"words_per_reply": 4300, "ratio": 0.30}
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "config.json")
    try:
        import json
        with open(path, encoding="utf-8") as fh:
            cfg.update(json.load(fh))
    except (OSError, ValueError):
        pass
    return cfg


def make_plan(doc, toc, weights, per_reply):
    """Cut the book into replies of about per_reply summary words each,
    at chapter or section starts when one is close."""
    n = doc.page_count
    ratios, kinds, counts = weights
    # Only the material: from the first to the last page that isn't contents,
    # notes, references, index and the like (those pages count 0 words).
    keep = [p for p in range(n) if kinds[p] != "skip" and counts[p] > 0] or list(range(n))
    first, last = keep[0], keep[-1]
    words = [counts[p] * ratios[p] for p in range(n)]
    total = sum(words[first:last + 1])
    replies = max(1, round(total / per_reply + 0.4))
    goal = total / replies
    heads = {}
    for lvl, t, pg in toc:
        if first <= pg <= last and pg not in heads:
            heads[pg] = (lvl, t)

    parts, s = [], first
    while s <= last and len(parts) < replies - 1:
        acc, e = 0, s
        while e <= last and acc + words[e] <= goal:
            acc += words[e]
            e += 1
        # e is the first page past the goal; choose a heading start near it
        window = [pg for pg in heads if s < pg <= last and abs(sum(words[s:pg]) - goal) <= 0.2 * goal]
        if window:
            cut = min(window, key=lambda pg: (heads[pg][0], abs(sum(words[s:pg]) - goal)))
        else:
            cut = max(s + 1, e)
        parts.append((s, cut - 1))
        s = cut
    if s <= last:
        parts.append((s, last))

    plan = []
    for i, (a, b) in enumerate(parts, 1):
        head = heads.get(a) or next(((l, t) for pg, (l, t) in sorted(heads.items(), reverse=True) if pg <= a), None)
        src_w = sum(counts[a:b + 1]) or 1
        gaps = [(x, y) for x, y, _ in skipped_ranges(["s" if kinds[q] == "skip" else None for q in range(n)])
                if a <= x and y <= b]
        plan.append({"index": i, "start": a, "end": b, "words": int(round(sum(words[a:b + 1]) / 50.0) * 50),
                     "skipped": gaps,
                     "pct": round(100 * sum(words[a:b + 1]) / src_w),
                     "from": head[1] if head else "", "finished": i == len(parts)})
    return plan, int(total)


GEMINI_FILE_BYTES = 250_000   # Gemini chat read ~380 KB of one text file; stay well under


def export_for_gemini(doc, toc, work, stem, max_bytes=GEMINI_FILE_BYTES, skip=None):
    """Write the book as text files Gemini reads whole, each page led by
    '=== PAGE n ===' (PDF page number). Cut between chapters when one fits.
    Only our own folder inside the work folder is cleared."""
    out_dir = os.path.join(work, GEMINI_SUBDIR)
    os.makedirs(out_dir, exist_ok=True)
    for old in os.listdir(out_dir):
        if old.lower().endswith(".txt"):
            os.remove(os.path.join(out_dir, old))
    chapters = {pg for lvl, _, pg in toc if lvl == 1}
    skip = skip or [None] * doc.page_count
    # Pages that aren't the material (contents, notes, references, index...)
    # are left out, so Gemini can't summarize them.
    pages = ["" if skip[i] else f"=== PAGE {i + 1} ===\n{doc[i].get_text().strip()}\n" for i in range(doc.page_count)]
    sizes = [len(t.encode("utf-8")) for t in pages]
    files, s = [], 0
    while s < len(pages):
        e, acc = s, 0
        while e < len(pages) and acc + sizes[e] <= max_bytes:
            acc += sizes[e]
            e += 1
        e = max(e, s + 1)
        if e < len(pages):
            # back up to a chapter start if one is in the last quarter of this file
            back = [pg for pg in chapters if s + 3 * (e - s) // 4 < pg < e]
            if back:
                e = max(back)
        files.append((s, e - 1))
        s = e
    files = [(a, b) for a, b in files if any(pages[a:b + 1])]
    paths = []
    for i, (a, b) in enumerate(files, 1):
        path = os.path.join(out_dir, f"{stem} - {i}.txt")
        with open(path, "w", encoding="utf-8") as fh:
            fh.write("".join(pages[a:b + 1]))
        paths.append((path, a, b))
    return out_dir, paths


def part_line(p):
    first_line = f"[[PART {p['index']} | PAGES {p['start'] + 1}-{p['end'] + 1}]]"
    last_line = (f"[[END PART {p['index']} | BOOK FINISHED]]" if p["finished"]
                 else f"[[END PART {p['index']} | NEXT PAGE {p['end'] + 2}]]")
    where = f" (يبدأ من «{p['from']}»)" if p["from"] else ""
    gaps = p.get("skipped") or []
    gap = ("، والصفحات " + "، ".join(f"{a + 1}-{b + 1}" if a != b else f"{a + 1}" for a, b in gaps)
           + " محذوفة من الملفات لأنها مو مادة علمية") if gaps else ""
    return (f"الجزء {p['index']}: صفحات {p['start'] + 1}-{p['end'] + 1}{where}{gap}، "
            f"حوالي {fmt(p['words'])} كلمة ({p['pct']}% من صفحاته). أول سطر {first_line} وآخر سطر {last_line}")


def write_prompt(book_path, doc, toc, cfg, work):
    stem = os.path.splitext(os.path.basename(book_path))[0]
    weights = page_ratios(doc, toc, cfg)
    plan, total = make_plan(doc, toc, weights, cfg["words_per_reply"])
    out_dir, files = export_for_gemini(doc, toc, work, stem, skip=page_ratios.skip)
    n = len(files)
    book = f"الملفات {n} المرفقة" if n > 1 else "الملف المرفق"
    out = [
        "=" * 60, f"الرسالة 1: محادثة جديدة، أرفق الملفات {n} اللي في مجلد «{os.path.basename(out_dir)}» كلها مرة وحدة، وأرسل هذي", "=" * 60, "",
        f"{book} كتاب واحد ({stem}) بالترتيب، وكل صفحة تبدأ بسطر === PAGE رقمها ===.",
        f"لخّص الكتاب على {len(plan)} أجزاء، جزء في كل رد، كنص فقط.",
        f"الملخص كله حوالي {fmt(total)} كلمة ({round(cfg['ratio'] * 100)}% من الكتاب). الخطة:",
        *[part_line(p) for p in plan], "",
        RULES, "",
        "اكتب الحين الجزء 1 فقط ووقف.", "",
    ]
    for p in plan[1:]:
        out += ["=" * 60, f"الرسالة {p['index']}: أرسلها بعد ما يخلص الجزء {p['index'] - 1}", "=" * 60, "",
                f"نفس الكتاب المرفق ({stem}، {book} بالترتيب). "
                f"اكتب {part_line(p)}. بس هذي الصفحات، ولا تنزل عن {fmt(int(p['words'] * 0.9))} كلمة. "
                f"نفس الشروط: {SHORT_RULES}.", ""]
    path = os.path.join(work, stem + " - برومت.txt")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(out))
    write_auto_plan(work, stem, plan, out, book)
    return path, plan, total, out_dir, files


def write_auto_plan(work, stem, plan, out, book):
    """The same messages as a file for gemini-auto.user.js, which sends them
    one by one and asks once for a redo when a reply is short or cut."""
    import json
    first = "\n".join(out[4:out.index("اكتب الحين الجزء 1 فقط ووقف.") + 1])
    parts = []
    for p in plan:
        if p["index"] == 1:
            message = first
        else:
            message = (f"نفس الكتاب المرفق ({stem}، {book} بالترتيب). "
                       f"اكتب {part_line(p)}. بس هذي الصفحات، ولا تنزل عن {fmt(int(p['words'] * 0.9))} كلمة. "
                       f"نفس الشروط: {SHORT_RULES}.")
        redo = (f"ردك على الجزء {p['index']} طلع أقصر من المطلوب أو ناقص. نفس الكتاب المرفق ({stem}، {book} بالترتيب). "
                f"أعد كتابة {part_line(p)} كامل من جديد، ولا تنزل عن {fmt(int(p['words'] * 0.9))} كلمة. "
                f"نفس الشروط: {SHORT_RULES}.")
        parts.append({"index": p["index"], "target": p["words"], "pct": p["pct"],
                      "message": message, "redo": redo})
    path = os.path.join(work, stem + " - خطة جيميناي.json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump({"stem": stem, "parts": parts}, fh, ensure_ascii=False, indent=1)
    return path


def find_replies(folder, work, stem):
    """The newest file with Gemini's replies: the one in the work folder, or
    "<book> - ردود جيميناي.txt" (also "... (1).txt") that the userscript saved
    in Downloads. Older versions used "<book>.txt" next to the book or in
    Downloads; those are still read. Files are only read, never changed."""
    places = [work, folder, os.path.join(os.path.expanduser("~"), "Downloads")]
    names = re.escape(stem) + r"(?:" + re.escape(REPLIES_SUFFIX) + r")?"
    pat = re.compile(r"^" + names + r"(?: \(\d+\))?\.txt$", re.I)
    found = []
    seen = set()
    for d in places:
        try:
            entries = os.listdir(d)
        except OSError:
            continue
        for n in entries:
            f = os.path.abspath(os.path.join(d, n))
            if f in seen or not pat.match(n):
                continue
            seen.add(f)
            try:
                with open(f, encoding="utf-8-sig") as fh:
                    if HEAD.search(fh.read()):
                        found.append((os.path.getmtime(f), f))
            except (OSError, UnicodeDecodeError):
                pass
    return max(found)[1] if found else None


# ------------------------------------------------------------------- build --

def build(book_path, cfg):
    book_path = os.path.abspath(book_path)
    name = os.path.basename(book_path)
    stem = os.path.splitext(name)[0]
    folder = os.path.dirname(book_path)
    if stem.lower().endswith(SHORT_SUFFIX.lower()):
        say("هذا ملف الملخص (Short). أفلت الكتاب الأصلي على build.bat")
        return 2
    work = work_dir(folder, stem)
    replies = os.path.join(work, stem + REPLIES_SUFFIX + ".txt")

    doc = pymupdf.open(book_path)
    toc = toc_headings(doc)
    raw = ""
    got = find_replies(folder, work, stem)
    if got:
        raw = open(got, encoding="utf-8-sig").read()
        if os.path.abspath(got) != os.path.abspath(replies):
            say(f"أخذت ردود جيميناي من: {got}")
            # keep a copy in the work folder so pasted redos have a home
            cur = open(replies, encoding="utf-8-sig").read() if os.path.exists(replies) else ""
            if not HEAD.search(cur):
                with open(replies, "w", encoding="utf-8") as fh:
                    fh.write(raw)
    if not raw.strip():
        if not os.path.exists(replies):
            open(replies, "w", encoding="utf-8").close()
        prompt_path, plan, total, gem_dir, files = write_prompt(book_path, doc, toc, cfg, work)
        say(f"الكتاب {doc.page_count} صفحة. الملخص المطلوب حوالي {fmt(total)} كلمة = {len(plan)} ردود من جيميناي:")
        for p in plan:
            say(f"  الجزء {p['index']}: صفحات {p['start'] + 1}-{p['end'] + 1}، حوالي {fmt(p['words'])} كلمة ({p['pct']}%)")
        rng = skipped_ranges(page_ratios.skip)
        if rng:
            say("\nصفحات تركتها لأنها مو مادة علمية (ما تروح لجيميناي):")
            for a, b, why in rng:
                say(f"  {a + 1}-{b + 1}: {why}" if a != b else f"  {a + 1}: {why}")
        say(f"\nالكتاب كنص في {len(files)} ملفات، أرفقها كلها مرة وحدة في محادثة جيميناي: {gem_dir}")
        if len(files) > 10:
            say("تنبيه: جيميناي ياخذ 10 ملفات بالرسالة. أرفق أول 10 مع الرسالة 1، والباقي مع الرسالة 2.")
        say(f"الرسائل الجاهزة لجيميناي في: {prompt_path}")
        say(f"والصق ردوده بالترتيب في: {replies}")
        say("وبعدها أفلت الكتاب على build.bat مرة ثانية.")
        say(f"\nأو بالإرسال التلقائي: محادثة جديدة في جيميناي، أرفق الملفات، اضغط «ابدأ» واختر «{stem} - خطة جيميناي.json» من مجلد «{os.path.basename(work)}».")
        say(f"كل ملفات الأداة في مجلد واحد: {work}")
        if sys.platform == "win32":
            os.startfile(gem_dir)
            os.startfile("https://gemini.google.com/app")
        return 0

    parts = resolve_pages(split_replies(raw), doc)
    lines = []
    if not parts:
        lines.append("ما لقيت سطور [[PART ...]] في الملف، فاعتبرته كله ملخص للكتاب كامل.")
        parts = [{"index": 1, "start": 0, "end": doc.page_count - 1, "text": raw,
                  "complete": True, "finished": True}]
    notes = check(parts, doc, toc, page_ratios(doc, toc, cfg), name)

    say("أطلّع الأشكال من الكتاب...")
    figures = book_pdf.find_figures(doc)
    out_path = os.path.join(folder, stem + SHORT_SUFFIX + ".pdf")
    say("أبني الـPDF...")
    batches = [{"index": p["index"], "title": f"PART {p['index']}",
                "start": p["start"], "end": p["end"]} for p in parts]
    texts = {p["index"]: p["clean"] for p in parts if p["clean"].strip()}
    # One overview page first: chapters, their pages in the book, their words here.
    heads = [m.group(1).strip() for p in parts for m in re.finditer(r"^#\s+(.+)$", p.get("clean", ""), re.M)]
    ov = overview_html(chapter_list(doc, page_ratios.skip, heads), parts)
    if ov and texts:
        k = min(texts)
        texts[k] = ov + "\n\n" + texts[k]
    labelled = any(not p["start_label"].isdigit() for p in parts if "start_label" in p)
    report = render_pdf.build_pdf(batches, texts, figures, out_path, stem,
                                  _label_pages(doc) if labelled else None)
    result = render_pdf.verify_pdf(out_path, figures, report)

    expected = [f["id"] for f in figures
                if any(p["start"] + 1 <= f["page"] <= p["end"] + 1 for p in parts)]
    problems = [x for x in result["problems"] if x.split(":")[0] in expected]

    total = sum(p["words"] for p in parts)
    src = sum(p["source_words"] for p in parts)
    bad = [p for p in parts if p["problems"]]
    for p in parts:
        status = "تمام" if not p["problems"] else " | ".join(p["problems"])
        lines.append(f"الجزء {p['index']} (صفحات {p['start'] + 1}-{p['end'] + 1}، "
                     f"{fmt(p['words'])} من {fmt(p['target_words'])} كلمة): {status}")
    lines += notes
    lines += [
        "",
        f"الملخص: {fmt(total)} كلمة، يعني {total / src * 100 if src else 0:.0f}% من الصفحات اللي غطاها",
        f"الأشكال: {len(expected) - len(problems)} من {len(expected)} داخل الملف"
        + ("" if not problems else " — " + "؛ ".join(problems[:5])),
        f"المعادلات: {report['math_ok']}" + (f"، و {len(report['math_failed'])} طلعت كنص" if report["math_failed"] else ""),
        f"الملف: {out_path}",
    ]
    if bad:
        lines.append(f"\nللإعادة: أرسل هذا السطر لجيميناي في نفس المحادثة، والصق رده في آخر «{os.path.basename(replies)}» "
                     f"في مجلد «{os.path.basename(work)}»، وشغّلني مرة ثانية:")
        lines += ["  " + redo_line(p) for p in bad]
    with open(os.path.join(work, stem + " - تقرير.txt"), "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")
    say("\n".join(lines))
    return 1 if bad or problems else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("book", help="ملف الكتاب الأصلي PDF")
    ap.add_argument("--ratio", type=float, help="نسبة الاختصار (من config.json، عادة 0.30)")
    ap.add_argument("--words-per-reply", type=int, help="كم كلمة يقدر جيميناي يكتب في رد واحد (من config.json)")
    args = ap.parse_args()
    cfg = load_config()
    if args.ratio:
        cfg["ratio"] = args.ratio
    if args.words_per_reply:
        cfg["words_per_reply"] = args.words_per_reply
    if not (os.path.isfile(args.book) and args.book.lower().endswith(".pdf")):
        say("اسحب ملف الكتاب الأصلي PDF وأفلته على build.bat")
        sys.exit(2)
    sys.exit(build(args.book, cfg))


if __name__ == "__main__":
    main()
