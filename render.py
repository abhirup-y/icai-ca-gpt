#!/usr/bin/env python3
"""Render a chat answer written in Markdown into a Word, Excel or PowerPoint file.

Usage:  render.py <docx|xlsx|pptx> <outfile> [--title TITLE]
The Markdown text arrives on stdin. PDF is produced separately by converting the
Word file with headless LibreOffice, so this script never deals with PDF itself.
"""

import argparse
import re
import sys

# ---------- Markdown to blocks ----------

HEADING = re.compile(r'^(#{1,6})\s+(.*)$')
BULLET = re.compile(r'^(\s*)[-*+]\s+(.*)$')
NUMBERED = re.compile(r'^(\s*)\d+[.)]\s+(.*)$')
TABLE_ROW = re.compile(r'^\s*\|(.+)\|\s*$')
TABLE_RULE = re.compile(r'^\s*\|[\s:|-]+\|\s*$')
FENCE = re.compile(r'^\s*```')


def split_row(line):
    """Split one Markdown table row into trimmed cell values."""
    return [c.strip() for c in TABLE_ROW.match(line).group(1).split('|')]


def parse(md):
    """Turn Markdown into a flat list of blocks the renderers can walk."""
    lines = md.replace('\r\n', '\n').replace('\r', '\n').split('\n')
    blocks, i, in_code, code = [], 0, False, []

    while i < len(lines):
        line = lines[i]

        if FENCE.match(line):
            if in_code:
                blocks.append(('code', '\n'.join(code)))
                code, in_code = [], False
            else:
                in_code = True
            i += 1
            continue
        if in_code:
            code.append(line)
            i += 1
            continue

        if not line.strip():
            i += 1
            continue

        # A table is a run of pipe rows; the dashed rule under the header is dropped.
        if TABLE_ROW.match(line) and i + 1 < len(lines) and TABLE_RULE.match(lines[i + 1]):
            rows = [split_row(line)]
            i += 2
            while i < len(lines) and TABLE_ROW.match(lines[i]):
                rows.append(split_row(lines[i]))
                i += 1
            blocks.append(('table', rows))
            continue

        m = HEADING.match(line)
        if m:
            blocks.append(('h', len(m.group(1)), m.group(2).strip()))
            i += 1
            continue

        m = BULLET.match(line)
        if m:
            blocks.append(('bullet', len(m.group(1)) // 2, m.group(2).strip()))
            i += 1
            continue

        m = NUMBERED.match(line)
        if m:
            blocks.append(('num', len(m.group(1)) // 2, m.group(2).strip()))
            i += 1
            continue

        # Consecutive plain lines belong to one paragraph.
        para = [line.strip()]
        i += 1
        while i < len(lines) and lines[i].strip() and not (
            HEADING.match(lines[i]) or BULLET.match(lines[i]) or NUMBERED.match(lines[i])
            or TABLE_ROW.match(lines[i]) or FENCE.match(lines[i])
        ):
            para.append(lines[i].strip())
            i += 1
        blocks.append(('p', ' '.join(para)))

    if in_code and code:
        blocks.append(('code', '\n'.join(code)))
    return blocks


INLINE = re.compile(r'(\*\*.+?\*\*|__.+?__|\*[^*]+?\*|`[^`]+?`)')


def inline_runs(text):
    """Split inline Markdown into (text, bold, italic, mono) pieces."""
    out = []
    for part in INLINE.split(text):
        if not part:
            continue
        if (part.startswith('**') and part.endswith('**')) or (part.startswith('__') and part.endswith('__')):
            out.append((part[2:-2], True, False, False))
        elif part.startswith('*') and part.endswith('*') and len(part) > 2:
            out.append((part[1:-1], False, True, False))
        elif part.startswith('`') and part.endswith('`'):
            out.append((part[1:-1], False, False, True))
        else:
            out.append((part, False, False, False))
    return out or [(text, False, False, False)]


def plain(text):
    """Strip inline markers, for places that cannot carry formatting."""
    return ''.join(t for t, _, _, _ in inline_runs(text))


NUMERIC = re.compile(r'^-?[\d,]+(\.\d+)?$')


def as_number(value):
    """Return a real number for numeric-looking cells so spreadsheets can total them."""
    v = plain(value).strip().replace('\u20b9', '').replace('%', '').strip()
    if NUMERIC.match(v):
        try:
            n = float(v.replace(',', ''))
            return int(n) if n.is_integer() else n
        except ValueError:
            return None
    return None


# ---------- Word ----------

def write_docx(blocks, out, title):
    from docx import Document
    from docx.shared import Pt

    doc = Document()
    if title:
        doc.add_heading(title, 0)

    for b in blocks:
        kind = b[0]
        if kind == 'h':
            doc.add_heading(plain(b[2]), level=min(b[1], 4))
        elif kind == 'p':
            p = doc.add_paragraph()
            for t, bold, ital, mono in inline_runs(b[1]):
                r = p.add_run(t)
                r.bold, r.italic = bold, ital
                if mono:
                    r.font.name = 'Consolas'
        elif kind in ('bullet', 'num'):
            style = 'List Bullet' if kind == 'bullet' else 'List Number'
            p = doc.add_paragraph(style=style)
            if b[1]:
                p.paragraph_format.left_indent = Pt(18 * (b[1] + 1))
            for t, bold, ital, mono in inline_runs(b[2]):
                r = p.add_run(t)
                r.bold, r.italic = bold, ital
        elif kind == 'code':
            p = doc.add_paragraph()
            r = p.add_run(b[1])
            r.font.name = 'Consolas'
            r.font.size = Pt(9)
        elif kind == 'table':
            rows = b[1]
            cols = max(len(r) for r in rows)
            t = doc.add_table(rows=0, cols=cols)
            t.style = 'Table Grid'
            for ri, row in enumerate(rows):
                cells = t.add_row().cells
                for ci in range(cols):
                    text = plain(row[ci]) if ci < len(row) else ''
                    cells[ci].text = text
                    if ri == 0:
                        for par in cells[ci].paragraphs:
                            for run in par.runs:
                                run.bold = True
    doc.save(out)


# ---------- Excel ----------

def write_xlsx(blocks, out, title):
    from openpyxl import Workbook
    from openpyxl.styles import Font, Alignment

    wb = Workbook()
    wb.remove(wb.active)
    tables = [b[1] for b in blocks if b[0] == 'table']

    for n, rows in enumerate(tables, 1):
        ws = wb.create_sheet(f'Table {n}' if len(tables) > 1 else 'Data')
        for row in rows:
            ws.append([as_number(c) if as_number(c) is not None else plain(c) for c in row])
        for cell in ws[1]:
            cell.font = Font(bold=True)
            cell.alignment = Alignment(horizontal='center')
        ws.freeze_panes = 'A2'
        for col in ws.columns:
            width = max((len(str(c.value)) for c in col if c.value is not None), default=8)
            ws.column_dimensions[col[0].column_letter].width = min(max(width + 3, 9), 60)

    # The prose is kept too, so nothing from the answer is silently lost.
    ws = wb.create_sheet('Notes' if tables else 'Answer')
    if title:
        ws.append([title])
        ws['A1'].font = Font(bold=True, size=13)
        ws.append([])
    for b in blocks:
        if b[0] == 'h':
            ws.append([plain(b[2])])
            ws.cell(ws.max_row, 1).font = Font(bold=True, size=12 if b[1] <= 2 else 11)
        elif b[0] == 'p':
            ws.append([plain(b[1])])
        elif b[0] in ('bullet', 'num'):
            ws.append([('    ' * b[1]) + '• ' + plain(b[2])])
        elif b[0] == 'code':
            for line in b[1].split('\n'):
                ws.append([line])
    ws.column_dimensions['A'].width = 110
    for row in ws.iter_rows(min_col=1, max_col=1):
        row[0].alignment = Alignment(wrap_text=True, vertical='top')
    wb.save(out)


# ---------- PowerPoint ----------

BOLD_ONLY = re.compile(r'^\s*\*\*(.{3,90}?)\*\*[\s:.]*$')
SLIDE_PREFIX = re.compile(r'^slide\s*\d+\s*[:.\-\u2013]\s*', re.I)


def slide_heading(block):
    """Return a slide title when a block looks like one.

    Models often write a slide title as a bold line rather than a Markdown heading, so a
    paragraph that is entirely bold starts a new slide as well.
    """
    if block[0] == 'h':
        return SLIDE_PREFIX.sub('', plain(block[2])).strip()
    if block[0] == 'p':
        m = BOLD_ONLY.match(block[1])
        if m:
            return SLIDE_PREFIX.sub('', plain(m.group(1))).strip()
    return None


def write_pptx(blocks, out, title):
    from pptx import Presentation
    from pptx.util import Inches, Pt

    prs = Presentation()
    if title:
        s = prs.slides.add_slide(prs.slide_layouts[0])
        s.shapes.title.text = title
        if len(s.placeholders) > 1:
            s.placeholders[1].text = 'Generated by ICAI CA GPT'

    def new_slide(heading):
        s = prs.slides.add_slide(prs.slide_layouts[1])
        s.shapes.title.text = heading or 'Details'
        body = s.placeholders[1].text_frame
        body.clear()
        body.word_wrap = True
        return s, body, {'used': False}

    # The content slide is only created once something needs to go on it, so a document that
    # opens with a heading does not leave an empty "Overview" slide behind.
    current = {'body': None, 'used': False}

    def add_line(text, level=0):
        if not text.strip():
            return
        if current['body'] is None:
            _, body, _ = new_slide('Overview')
            current['body'], current['used'] = body, False
        body = current['body']
        para = body.paragraphs[0] if not current['used'] else body.add_paragraph()
        current['used'] = True
        para.text = text
        para.level = min(level, 4)
        para.font.size = Pt(18 if level == 0 else 16)

    for b in blocks:
        head = slide_heading(b)
        if head:
            # A heading, or a bold line used as one, starts the next slide.
            _, body, _ = new_slide(head)
            current['body'], current['used'] = body, False
        elif b[0] == 'p':
            add_line(plain(b[1]))
        elif b[0] in ('bullet', 'num'):
            add_line(plain(b[2]), b[1])
        elif b[0] == 'code':
            for line in b[1].split('\n')[:12]:
                add_line(line)
        elif b[0] == 'table':
            rows = b[1][:12]
            cols = max(len(r) for r in rows)
            s = prs.slides.add_slide(prs.slide_layouts[5])
            s.shapes.title.text = 'Table'
            shape = s.shapes.add_table(len(rows), cols, Inches(0.5), Inches(1.6),
                                       Inches(9), Inches(0.4 * len(rows)))
            for ri, row in enumerate(rows):
                for ci in range(cols):
                    cell = shape.table.cell(ri, ci)
                    cell.text = plain(row[ci]) if ci < len(row) else ''
                    for par in cell.text_frame.paragraphs:
                        for run in par.runs:
                            run.font.size = Pt(12)
                            run.font.bold = ri == 0
    prs.save(out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('format', choices=['docx', 'xlsx', 'pptx'])
    ap.add_argument('outfile')
    ap.add_argument('--title', default='')
    a = ap.parse_args()

    md = sys.stdin.read()
    if not md.strip():
        sys.stderr.write('empty document\n')
        sys.exit(2)

    blocks = parse(md)
    {'docx': write_docx, 'xlsx': write_xlsx, 'pptx': write_pptx}[a.format](blocks, a.outfile, a.title.strip())
    print(a.outfile)


if __name__ == '__main__':
    main()
