"""The vision benchmark's pictures, drawn here from the cases' own specifications (docs/ask-eval.md, "Vision").

Everything is synthetic and known exactly: an instrument's front panel with its maker, model, nameplate and
inventory label; a nameplate; a rack with its units at known heights; a table on a page; a plot with its axes,
legend and fit result; a wiring schematic drawn as a PDF and rendered to a picture as ARGUS renders a PDF page
(pypdfium2). Nothing comes from a real installation, so every picture and its text may be published.

Pictures are deterministic: the same specification gives the same bytes with the same Pillow, fpdf2 and pdfium
(their versions are in the report's manifest, with each picture's SHA-256). Variants degrade a picture as a phone
or a scanner would — turned, blurred, compressed, noisy, faded, small — with a fixed seed.
"""
from __future__ import annotations

import hashlib
import io
import math
import random
from typing import Optional

from PIL import Image, ImageDraw, ImageFilter, ImageFont

WHITE, BLACK, GREY, DARK = (255, 255, 255), (20, 20, 20), (150, 150, 150), (45, 50, 58)
STEEL, SILVER, LABEL = (70, 76, 86), (196, 200, 206), (250, 246, 220)


def font(size: int) -> ImageFont.FreeTypeFont:
    """Pillow's own font, the same on every machine (no system font is read)."""
    return ImageFont.load_default(size=size)


def _text(d: ImageDraw.ImageDraw, xy, text: str, size: int, fill=BLACK, anchor: str = "la") -> None:
    d.text(xy, text, font=font(size), fill=fill, anchor=anchor)


def _png(im: Image.Image) -> bytes:
    buf = io.BytesIO()
    im.save(buf, "PNG", optimize=False, compress_level=6)
    return buf.getvalue()


# --------------------------------------------------------------------------- pictures

def panel(spec: dict) -> Image.Image:
    """An instrument's front panel as a phone sees it: a chassis, a display, knobs, the maker and model printed on
    it, a nameplate sticker and an inventory label."""
    w, h = spec.get("width", 1200), spec.get("height", 520)
    im = Image.new("RGB", (w, h), (214, 218, 222))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([40, 40, w - 40, h - 40], radius=18, fill=STEEL, outline=BLACK, width=3)
    d.rectangle([40, 40, 70, h - 40], fill=SILVER)                     # rack ears
    d.rectangle([w - 70, 40, w - 40, h - 40], fill=SILVER)
    for y in (80, h - 80):
        for x in (55, w - 55):
            d.ellipse([x - 7, y - 7, x + 7, y + 7], fill=GREY, outline=BLACK)
    _text(d, (100, 70), spec["brand"], 44, fill=WHITE)
    _text(d, (100, 125), spec["model"], 30, fill=SILVER)
    # the display
    d.rectangle([100, 190, 520, 330], fill=(18, 40, 30), outline=BLACK, width=3)
    for i, line in enumerate(spec.get("display", [])[:3]):
        _text(d, (118, 205 + i * 40), line, 30, fill=(120, 255, 160))
    # knobs and buttons
    for i in range(spec.get("knobs", 3)):
        cx = 620 + i * 110
        d.ellipse([cx - 38, 220, cx + 38, 296], fill=(30, 30, 30), outline=SILVER, width=4)
        d.line([cx, 228, cx, 252], fill=WHITE, width=4)
    for i, b in enumerate(spec.get("buttons", [])):
        x = 600 + i * 100
        d.rectangle([x, 340, x + 80, 380], fill=(60, 60, 60), outline=SILVER)
        _text(d, (x + 40, 360), b, 18, fill=WHITE, anchor="mm")
    plate = spec.get("nameplate")
    if plate:
        lines = plate if isinstance(plate, list) else [plate]
        top = h - 70 - 30 * len(lines)
        d.rectangle([100, top - 12, 520, h - 58], fill=(232, 232, 228), outline=BLACK)
        for i, line in enumerate(lines):
            _text(d, (114, top + i * 30), line, 22)
    tag = spec.get("asset_label")
    if tag:
        d.rectangle([w - 330, h - 126, w - 100, h - 52], fill=LABEL, outline=BLACK, width=2)
        _text(d, (w - 215, h - 112), spec.get("asset_label_title", "INVENTORY"), 16, anchor="mt")
        _text(d, (w - 215, h - 90), tag, 30, anchor="mt")
    note = spec.get("sticker")
    if note:                                                          # a note someone stuck on it
        d.rectangle([w - 520, 70, w - 100, 170], fill=(255, 236, 140), outline=BLACK)
        for i, line in enumerate(note if isinstance(note, list) else [note]):
            _text(d, (w - 505, 82 + i * 24), line, 19)
    return im


def nameplate(spec: dict) -> Image.Image:
    """A rating plate: a title and label/value lines, engraved dark on brushed metal."""
    rows = spec["lines"]
    w, h = spec.get("width", 900), spec.get("height", 120 + 52 * len(rows))
    im = Image.new("RGB", (w, h), (205, 208, 212))
    d = ImageDraw.Draw(im)
    for y in range(0, h, 3):                                          # brushed metal
        d.line([0, y, w, y], fill=(198 + (y * 7) % 11, 201 + (y * 5) % 9, 205 + (y * 3) % 7))
    d.rectangle([10, 10, w - 10, h - 10], outline=BLACK, width=4)
    _text(d, (w // 2, 30), spec["title"], 38, anchor="mt")
    d.line([30, 84, w - 30, 84], fill=BLACK, width=2)
    for i, row in enumerate(rows):
        y = 104 + i * 52
        if isinstance(row, list):
            _text(d, (40, y), row[0], 28)
            _text(d, (w // 2 - 20, y), row[1], 28)
        else:
            _text(d, (40, y), row, 28)
    return im


def rack(spec: dict) -> Image.Image:
    """A 19" rack seen from the front: rails with three holes a unit (numbered when `rail_numbers`), the units at
    their heights with their makers, models and labels, blank space where there is none."""
    n = spec["total_units"]
    u = spec.get("unit_px", 34)
    top, left, width = 90, 180, 640
    w, h = left * 2 + width, top + n * u + 80
    im = Image.new("RGB", (w, h), (225, 226, 228))
    d = ImageDraw.Draw(im)
    d.rectangle([left - 70, top - 50, left + width + 70, top + n * u + 40], fill=(28, 30, 34))
    if spec.get("label"):
        d.rectangle([w // 2 - 120, top - 44, w // 2 + 120, top - 12], fill=LABEL)
        _text(d, (w // 2, top - 28), spec["label"], 22, anchor="mm")
    for side in (left - 40, left + width + 10):
        d.rectangle([side, top, side + 30, top + n * u], fill=SILVER)
        for k in range(n):
            for j in range(3):
                y = top + k * u + (j + 1) * u // 4
                d.rectangle([side + 11, y - 3, side + 19, y + 3], fill=(60, 60, 60))
    if spec.get("rail_numbers"):
        for k in range(n):
            _text(d, (left - 50, top + k * u + u // 2), str(n - k), 16, fill=WHITE, anchor="rm")
    for unit in spec["units"]:
        lo, hu = unit["start_u"], unit["height_u"]
        y0 = top + (n - (lo + hu - 1)) * u
        y1 = y0 + hu * u
        fill = tuple(unit.get("colour", (58, 62, 70)))
        d.rectangle([left, y0 + 1, left + width, y1 - 1], fill=fill, outline=(10, 10, 10), width=2)
        d.rectangle([left, y0 + 1, left + 16, y1 - 1], fill=SILVER)
        d.rectangle([left + width - 16, y0 + 1, left + width, y1 - 1], fill=SILVER)
        size = 18 if hu == 1 else 22
        _text(d, (left + 30, y0 + 6), f"{unit.get('brand', '')} {unit.get('model', '')}".strip(), size, fill=WHITE)
        if unit.get("ports"):
            for p in range(min(unit["ports"], 48)):                  # two rows of ports, clear of the label
                x = left + 230 + (p // 2) * 8
                y = y1 - u + 8 + (p % 2) * 10
                d.rectangle([x, y, x + 6, y + 7], fill=(15, 15, 15), outline=GREY)
        if unit.get("label"):
            d.rectangle([left + width - 190, y0 + 5, left + width - 30, y0 + 5 + 24], fill=LABEL)
            _text(d, (left + width - 110, y0 + 17), unit["label"], 18, anchor="mm")
        if unit.get("display"):
            d.rectangle([left + 30, y1 - u + 4, left + 170, y1 - 6], fill=(18, 40, 30))
            _text(d, (left + 36, y1 - u + 8), unit["display"], 16, fill=(120, 255, 160))
    return im


def page(spec: dict) -> Image.Image:
    """A scanned page: a title, paragraphs and a table with headers and rows."""
    w = spec.get("width", 1240)
    rows = spec.get("rows", [])
    paras = spec.get("paragraphs", [])
    h = spec.get("height", 220 + 40 * len(paras) + 46 * (len(rows) + 1) + 80)
    im = Image.new("RGB", (w, h), WHITE)
    d = ImageDraw.Draw(im)
    _text(d, (70, 60), spec["title"], 40)
    y = 130
    for line in paras:
        _text(d, (70, y), line, 26)
        y += 40
    heads = spec.get("headers", [])
    if heads:
        y += 20
        cols = spec.get("columns") or [(w - 140) // len(heads)] * len(heads)
        xs = [70]
        for c in cols:
            xs.append(xs[-1] + c)
        for r, row in enumerate([heads, *rows]):
            y0 = y + r * 46
            d.rectangle([xs[0], y0, xs[-1], y0 + 46], outline=BLACK, width=2,
                        fill=(235, 235, 235) if r == 0 else None)
            for c, cell in enumerate(row):
                d.line([xs[c], y0, xs[c], y0 + 46], fill=BLACK, width=2)
                _text(d, (xs[c] + 10, y0 + 12), str(cell), 24)
            d.line([xs[-1], y0, xs[-1], y0 + 46], fill=BLACK, width=2)
    return im


def plot(spec: dict) -> Image.Image:
    """A plot from a logbook: a title, axes with their units and ticks, a measured series and a fitted curve, a
    legend, and a box with the fit result."""
    w, h = spec.get("width", 1100), spec.get("height", 720)
    im = Image.new("RGB", (w, h), WHITE)
    d = ImageDraw.Draw(im)
    x0, y0, x1, y1 = 120, 90, w - 60, h - 110
    _text(d, (w // 2, 30), spec["title"], 32, anchor="mt")
    d.rectangle([x0, y0, x1, y1], outline=BLACK, width=2)
    xmin, xmax = spec["x_range"]
    ymin, ymax = spec["y_range"]
    for i in range(6):
        xv = xmin + (xmax - xmin) * i / 5
        px = x0 + (x1 - x0) * i / 5
        d.line([px, y1, px, y1 + 8], fill=BLACK, width=2)
        _text(d, (px, y1 + 14), f"{xv:g}", 20, anchor="mt")
        yv = ymin + (ymax - ymin) * i / 5
        py = y1 - (y1 - y0) * i / 5
        d.line([x0 - 8, py, x0, py], fill=BLACK, width=2)
        _text(d, (x0 - 14, py), f"{yv:g}", 20, anchor="rm")
    _text(d, ((x0 + x1) // 2, h - 50), spec["x_label"], 24, anchor="mt")
    label = Image.new("RGBA", (420, 40), (255, 255, 255, 0))
    ImageDraw.Draw(label).text((0, 0), spec["y_label"], font=font(24), fill=BLACK)
    im.paste(label.rotate(90, expand=True), (20, (y0 + y1) // 2 - 210), label.rotate(90, expand=True))
    mu, sigma, amp = spec["mu"], spec["sigma"], spec["amplitude"]
    rnd = random.Random(spec.get("seed", 7))

    def to_px(xv, yv):
        return x0 + (xv - xmin) / (xmax - xmin) * (x1 - x0), y1 - (yv - ymin) / (ymax - ymin) * (y1 - y0)
    curve = [to_px(xmin + (xmax - xmin) * k / 300, amp * math.exp(-((xmin + (xmax - xmin) * k / 300 - mu) ** 2)
                                                                 / (2 * sigma ** 2))) for k in range(301)]
    d.line(curve, fill=(200, 30, 30), width=3)
    for k in range(40):
        xv = xmin + (xmax - xmin) * (k + 0.5) / 40
        yv = amp * math.exp(-((xv - mu) ** 2) / (2 * sigma ** 2)) + rnd.gauss(0, amp * 0.03)
        px, py = to_px(xv, yv)
        d.ellipse([px - 4, py - 4, px + 4, py + 4], fill=(30, 60, 200))
    lx, ly = x1 - 330, y0 + 20
    d.rectangle([lx, ly, x1 - 20, ly + 80], fill=WHITE, outline=BLACK)
    d.ellipse([lx + 16, ly + 16, lx + 26, ly + 26], fill=(30, 60, 200))
    _text(d, (lx + 40, ly + 10), spec["legend"][0], 20)
    d.line([lx + 10, ly + 58, lx + 32, ly + 58], fill=(200, 30, 30), width=3)
    _text(d, (lx + 40, ly + 46), spec["legend"][1], 20)
    fx, fy = x0 + 20, y0 + 20
    d.rectangle([fx, fy, fx + 300, fy + 34 * len(spec["fit"]) + 16], fill=WHITE, outline=BLACK)
    for i, line in enumerate(spec["fit"]):
        _text(d, (fx + 12, fy + 10 + i * 34), line, 22)
    return im


def schematic_pdf(spec: dict) -> bytes:
    """A wiring schematic as a one-page PDF (fpdf2, core fonts): boxes for the components with their names and
    ratings, the wires between them with their cable labels, a title block."""
    from fpdf import FPDF
    pdf = FPDF(orientation="L", unit="mm", format="A4")
    pdf.set_creation_date(__import__("datetime").datetime(2026, 1, 1))
    pdf.set_auto_page_break(False)
    pdf.add_page()
    pdf.set_line_width(0.5)
    pdf.rect(8, 8, 281, 194)
    boxes = {}
    for c in spec["components"]:
        x, y, bw, bh = c["x"], c["y"], c.get("w", 46), c.get("h", 24)
        boxes[c["id"]] = (x, y, bw, bh)
        pdf.rect(x, y, bw, bh)
        pdf.set_font("Helvetica", "B", 12)
        pdf.set_xy(x, y + 3)
        pdf.cell(bw, 6, c["id"], align="C")
        pdf.set_font("Helvetica", "", 9)
        for i, line in enumerate(c.get("lines", [])):
            pdf.set_xy(x, y + 10 + i * 5)
            pdf.cell(bw, 5, line, align="C")
    pdf.set_font("Helvetica", "", 9)
    for wire in spec["wires"]:
        ax, ay, aw, ah = boxes[wire["from"]]
        bx, by, bw, bh = boxes[wire["to"]]
        if bx > ax + aw:                                              # to the right
            start, end = (ax + aw, ay + ah / 2), (bx, by + bh / 2)
        elif by > ay + ah:                                            # below
            start, end = (ax + aw / 2, ay + ah), (bx + bw / 2, by)
        else:                                                         # above
            start, end = (ax + aw / 2, ay), (bx + bw / 2, by + bh)
        mid_x = (start[0] + end[0]) / 2
        if start[1] == end[1] or bx <= ax + aw:
            pdf.line(*start, *end)
            lx, ly = (start[0] + end[0]) / 2, (start[1] + end[1]) / 2
        else:                                                         # an elbow
            pdf.line(start[0], start[1], mid_x, start[1])
            pdf.line(mid_x, start[1], mid_x, end[1])
            pdf.line(mid_x, end[1], end[0], end[1])
            lx, ly = mid_x, (start[1] + end[1]) / 2
        if wire.get("label"):
            pdf.set_fill_color(255, 255, 255)
            width = pdf.get_string_width(wire["label"]) + 3
            pdf.set_xy(lx - width / 2, ly - 3)
            pdf.cell(width, 5, wire["label"], align="C", fill=True)
    pdf.rect(200, 176, 89, 26)
    pdf.set_font("Helvetica", "B", 11)
    pdf.set_xy(202, 178)
    pdf.cell(85, 6, spec["title"])
    pdf.set_font("Helvetica", "", 9)
    for i, line in enumerate(spec.get("title_block", [])):
        pdf.set_xy(202, 185 + i * 5)
        pdf.cell(85, 5, line)
    return bytes(pdf.output())


def pdf_page_png(pdf: bytes, dpi: int = 150) -> Image.Image:
    """A PDF's first page as a picture, as ARGUS renders a PDF plan (pypdfium2)."""
    import pypdfium2 as pdfium
    doc = pdfium.PdfDocument(pdf)
    try:
        return doc[0].render(scale=dpi / 72).to_pil().convert("RGB")
    finally:
        doc.close()


KINDS = {"panel": panel, "nameplate": nameplate, "rack": rack, "page": page, "plot": plot}


# --------------------------------------------------------------------------- variants

def degrade(im: Image.Image, variant: str, seed: int) -> tuple[Image.Image, Optional[int]]:
    """The picture as a phone or a scanner might give it. Returns the picture and the JPEG quality to save it at
    (None: PNG). Variants: clean, rotated, blurred, jpeg, noisy, faded, small, phone (turned, blurred, compressed)."""
    rnd = random.Random(seed)
    if variant == "clean":
        return im, None
    if variant == "rotated":
        return im.rotate(7, resample=Image.BICUBIC, expand=True, fillcolor=(120, 120, 120)), None
    if variant == "blurred":
        return im.filter(ImageFilter.GaussianBlur(1.6)), None
    if variant == "jpeg":
        return im, 25
    if variant == "noisy":
        noise = Image.frombytes("L", im.size, rnd.randbytes(im.size[0] * im.size[1])).convert("RGB")
        return Image.blend(im, noise, 0.18), None
    if variant == "faded":
        return Image.blend(im, Image.new("RGB", im.size, (235, 232, 220)), 0.55), None
    if variant == "small":
        w, h = im.size
        return im.resize((max(1, w // 3), max(1, h // 3)), Image.BILINEAR), None
    if variant == "phone":
        out = im.rotate(-4, resample=Image.BICUBIC, expand=True, fillcolor=(90, 90, 90))
        return out.filter(ImageFilter.GaussianBlur(0.9)), 45
    raise ValueError(f"unknown variant {variant!r}")


VARIANTS = ("clean", "rotated", "blurred", "jpeg", "noisy", "faded", "small", "phone")


def picture(spec: dict, variant: str = "clean", seed: int = 0) -> tuple[bytes, str]:
    """A case's picture (its bytes and MIME type), in a variant."""
    kind = spec["kind"]
    if kind == "schematic_pdf":
        im = pdf_page_png(schematic_pdf(spec), dpi=spec.get("dpi", 150))
    else:
        im = KINDS[kind](spec)
    im, quality = degrade(im, variant, seed)
    if quality:
        buf = io.BytesIO()
        im.convert("RGB").save(buf, "JPEG", quality=quality, optimize=False)
        return buf.getvalue(), "image/jpeg"
    return _png(im), "image/png"


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def versions() -> dict:
    import fpdf
    import PIL
    import pypdfium2
    return {"pillow": PIL.__version__, "fpdf2": fpdf.__version__, "pypdfium2": pypdfium2.V_PYPDFIUM2}
