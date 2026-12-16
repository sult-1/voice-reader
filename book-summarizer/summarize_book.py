"""Gemini chat writes the summary, this script adds the book's figures.

  1. In ONE Gemini chat: attach the whole book and paste the prompt from
     "برومت جيميناي.txt". For every next reply send the one fixed line from
     the same file.
  2. Copy each reply with Gemini's copy button and paste it at the end of one
     text file next to the book, with the book's name:  My Book.txt
     (to redo a part, just paste the new reply at the end; the newest wins).
  3. Run:  python summarize_book.py "My Book.pdf"   (or drag the book onto build.bat)

The script checks each reply (length against 30% of its pages, gaps and
overlaps between replies, missing headings, cut-off replies), puts the
book's own figures at the [FIGURE ...] markers, writes one PDF with exactly
the book's file name in the folder "ملخصات" next to the book, then opens it
again to confirm every figure is inside. Nothing is sent to the internet.
"""
import argparse
import os
import re
import subprocess
import sys
import unicodedata

import pymupdf

import book_pdf
import render_pdf

OUT_DIR = "ملخصات"
HEAD = re.compile(r"\[\[\s*PART\s+(\d+)\s*\|\s*PAGES?\s*(\d+)\s*[-–]\s*(\d+)\s*\]\]", re.I)
TAIL = re.compile(r"\[\[\s*END\s+PART\s+(\d+)\s*\|\s*(?:NEXT\s+PAGE\s*(\d+)|BOOK\s+FINISHED)\s*\]\]", re.I)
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
            "index": int(m.group(1)), "start": int(m.group(2)) - 1, "end": int(m.group(3)) - 1,
            "text": chunk[:tail.start()] if tail else chunk,
            "complete": bool(tail),
            "finished": bool(tail and not tail.group(2)),
        }
    return [parts[k] for k in sorted(parts)]


def toc_headings(doc):
    return [(lvl, t.strip(), p - 1) for lvl, t, p in doc.get_toc(simple=True)
            if t.strip() and not book_pdf.SKIP_TITLES.match(t)]


def check(parts, doc, toc, ratio, book_file):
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
        p["source_words"] = book_pdf._words(doc, p["start"], p["end"])
        p["target_words"] = int(p["source_words"] * ratio)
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


# ------------------------------------------------------------------- build --

def build(book_path, ratio):
    book_path = os.path.abspath(book_path)
    name = os.path.basename(book_path)
    stem = os.path.splitext(name)[0]
    folder = os.path.dirname(book_path)
    replies = os.path.join(folder, stem + ".txt")

    raw = open(replies, encoding="utf-8-sig").read() if os.path.exists(replies) else ""
    if not raw.strip():
        if not os.path.exists(replies):
            open(replies, "w", encoding="utf-8").close()
        say(f"ملف الردود فاضي: {replies}")
        say("الصق فيه ردود جيميناي بالترتيب واحفظه، ثم شغّلني مرة ثانية.")
        if sys.platform == "win32":
            subprocess.Popen(["notepad.exe", replies])
        return 0

    doc = pymupdf.open(book_path)
    toc = toc_headings(doc)
    parts = split_replies(raw)
    lines = []
    if not parts:
        lines.append("ما لقيت سطور [[PART ...]] في الملف، فاعتبرته كله ملخص للكتاب كامل.")
        parts = [{"index": 1, "start": 0, "end": doc.page_count - 1, "text": raw,
                  "complete": True, "finished": True}]
    notes = check(parts, doc, toc, ratio, name)

    say("أطلّع الأشكال من الكتاب...")
    figures = book_pdf.find_figures(doc)
    out_dir = os.path.join(folder, OUT_DIR)
    os.makedirs(out_dir, exist_ok=True)
    out_path = os.path.join(out_dir, name)
    say("أبني الـPDF...")
    batches = [{"index": p["index"], "title": f"PART {p['index']}",
                "start": p["start"], "end": p["end"]} for p in parts]
    texts = {p["index"]: p["clean"] for p in parts if p["clean"].strip()}
    report = render_pdf.build_pdf(batches, texts, figures, out_path, stem)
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
        lines.append("\nللإعادة: أرسل هذا السطر لجيميناي في نفس المحادثة، والصق رده في آخر ملف الردود، وشغّلني مرة ثانية:")
        lines += ["  " + redo_line(p) for p in bad]
    with open(os.path.join(out_dir, stem + " - تقرير.txt"), "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")
    say("\n".join(lines))
    return 1 if bad or problems else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("book", help="ملف الكتاب الأصلي PDF")
    ap.add_argument("--ratio", type=float, default=0.30, help="نسبة الاختصار (0.30)")
    args = ap.parse_args()
    if not (os.path.isfile(args.book) and args.book.lower().endswith(".pdf")):
        say("اسحب ملف الكتاب الأصلي PDF وأفلته على build.bat")
        sys.exit(2)
    sys.exit(build(args.book, args.ratio))


if __name__ == "__main__":
    main()
