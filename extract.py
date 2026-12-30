#!/usr/bin/env python3
# Extract text from PDF, DOCX, XLSX, images, or text files.
#
# Default: prints plain UTF-8 text to stdout (unchanged behaviour).
# With --json: prints a JSON list of segments instead:
#   [{"page": 3 or null, "section": "heading or null", "text": "..."}, ...]
# PDF pages come with their page number; DOCX paragraphs carry the last
# Heading style seen as their section. Scanned pages are OCR'd with tesseract (eng+hin).
# Writes "OCR_USED" to stderr when OCR ran, so the server can report it.
import json
import os
import re
import subprocess
import sys
import tempfile

sys.stdout.reconfigure(encoding='utf-8')
args = [a for a in sys.argv[1:] if a != '--json']
JSON_MODE = '--json' in sys.argv
path = args[0]
ext = path.lower().rsplit('.', 1)[-1]
segments = []  # {page, section, text}


def add(text, page=None, section=None):
    text = (text or '').strip()
    if text:
        segments.append({'page': page, 'section': section, 'text': text})


def ocr_pdf_page(pdf, page_no):
    """Render one PDF page to PNG with pdftoppm, then OCR it with tesseract."""
    with tempfile.TemporaryDirectory() as tmp:
        base = os.path.join(tmp, 'p')
        subprocess.run(['pdftoppm', '-png', '-r', '200', '-f', str(page_no), '-l', str(page_no), pdf, base],
                       check=True, capture_output=True, timeout=120)
        imgs = sorted(f for f in os.listdir(tmp) if f.endswith('.png'))
        if not imgs:
            return ''
        res = subprocess.run(['tesseract', os.path.join(tmp, imgs[0]), 'stdout', '-l', 'eng+hin'],
                             capture_output=True, timeout=180)
        return res.stdout.decode('utf-8', errors='replace')


NUMBERED_RE = re.compile(r'^\d+(?:\.\d+)*[.)]?\s+\S')


def heading_blocks(text):
    """Split a page into (heading, body) blocks so each chunk records the section it sits under."""
    section, buf, out = None, [], []
    for line in text.split('\n'):
        stripped = line.strip()
        if not stripped:
            buf.append('')
            continue
        words = stripped.split()
        titled = sum(1 for w in words if w[:1].isupper()) >= max(2, len(words) * 0.6)
        # A wrapped sentence also starts with a capital and has no final stop, so a heading must
        # additionally be short and either numbered, fully upper case, or title cased.
        looks_heading = (
            len(stripped) <= 60
            and len(words) <= 8
            and not stripped.endswith(('.', ',', ';', ':'))
            and (stripped.isupper() or NUMBERED_RE.match(stripped) is not None or titled)
        )
        if looks_heading:
            if any(b.strip() for b in buf):
                out.append((section, '\n'.join(buf)))
                buf = []
            section = stripped
        else:
            buf.append(line)
    if any(b.strip() for b in buf):
        out.append((section, '\n'.join(buf)))
    return out or [(None, text)]


IMAGE_EXT = {'png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff', 'gif'}

if ext in IMAGE_EXT:
    # Images carry no text layer, so they always go through OCR.
    res = subprocess.run(['tesseract', path, 'stdout', '-l', 'eng+hin'],
                         capture_output=True, timeout=180)
    add(res.stdout.decode('utf-8', errors='replace'))
    sys.stderr.write('OCR_USED\n')
elif ext == 'pdf':
    from pypdf import PdfReader
    reader = PdfReader(path)
    ocr_used = False
    for i, page in enumerate(reader.pages, start=1):
        text = (page.extract_text() or '').strip()
        if not text:
            try:
                text = ocr_pdf_page(path, i).strip()
                ocr_used = True
            except Exception:
                text = ''
        for sec, body in heading_blocks(text):
            add(body, page=i, section=sec)
    if ocr_used:
        sys.stderr.write('OCR_USED\n')
elif ext == 'docx':
    import docx
    d = docx.Document(path)
    section = None
    for p in d.paragraphs:
        style = (p.style.name or '') if p.style is not None else ''
        if style.startswith('Heading') or style == 'Title':
            section = p.text.strip() or section
        add(p.text, section=section)
    for t in d.tables:
        for row in t.rows:
            add(' | '.join(c.text.strip() for c in row.cells), section=section)
elif ext == 'xlsx':
    import openpyxl
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    for ws in wb.worksheets:
        rows = []
        for row in ws.iter_rows(values_only=True):
            vals = ['' if v is None else str(v) for v in row]
            if any(v.strip() for v in vals):
                rows.append(' | '.join(vals).rstrip(' |'))
        if not rows:
            continue
        header, body = rows[0], rows[1:]
        # One row per chunk loses the column names and makes the table unreadable, so rows are
        # grouped and the header is repeated in every group. Each chunk then explains itself.
        groups, cur, size = [], [], 0
        for r in body:
            if cur and size + len(r) > 600:
                groups.append(cur)
                cur, size = [], 0
            cur.append(r)
            size += len(r) + 1
        if cur:
            groups.append(cur)
        if not groups:
            groups = [[]]
        for g in groups:
            add('## Sheet: ' + ws.title + '\n' + header + '\n' + '\n'.join(g), section=ws.title)
else:
    with open(path, encoding='utf-8', errors='replace') as f:
        add(f.read())

if JSON_MODE:
    sys.stdout.write(json.dumps(segments, ensure_ascii=False))
else:
    sys.stdout.write('\n\n'.join(s['text'] for s in segments))
