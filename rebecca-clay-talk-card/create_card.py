from pathlib import Path
from xml.sax.saxutils import escape
import math

OUT = Path(__file__).resolve().parent
W_MM, H_MM = 210.0, 148.0
PT_PER_MM = 72.0 / 25.4
W, H = W_MM * PT_PER_MM, H_MM * PT_PER_MM
PANEL = W / 2

CREAM = "#F7F0E6"
PAPER = "#FBF7F0"
INK = "#49352F"
TERRA = "#C96F4A"
TERRA_DARK = "#9F4E35"
SAGE = "#8A9B7A"
SAGE_DARK = "#5F7353"
BLUE = "#7E9AA2"
BLUE_DARK = "#536F78"
MUSTARD = "#D5A64B"
RED = "#B84A3A"
RED_DARK = "#83342C"
ROSE = "#D89A8A"
WHITE = "#FFF9EF"


def rgb(color):
    color = color.lstrip("#")
    return tuple(int(color[i:i + 2], 16) / 255 for i in (0, 2, 4))


def transform_commands(commands, fn):
    result = []
    for command in commands:
        op = command[0]
        if op in ("M", "L"):
            x, y = fn(command[1], command[2])
            result.append((op, x, y))
        elif op == "C":
            x1, y1 = fn(command[1], command[2])
            x2, y2 = fn(command[3], command[4])
            x, y = fn(command[5], command[6])
            result.append((op, x1, y1, x2, y2, x, y))
        else:
            result.append(command)
    return result


def ellipse_commands(cx, cy, rx, ry):
    k = 0.5522847498
    return [
        ("M", cx + rx, cy),
        ("C", cx + rx, cy + k * ry, cx + k * rx, cy + ry, cx, cy + ry),
        ("C", cx - k * rx, cy + ry, cx - rx, cy + k * ry, cx - rx, cy),
        ("C", cx - rx, cy - k * ry, cx - k * rx, cy - ry, cx, cy - ry),
        ("C", cx + k * rx, cy - ry, cx + rx, cy - k * ry, cx + rx, cy),
        ("Z",),
    ]


def heart_commands():
    return [
        ("M", 0, 0.48),
        ("C", -0.18, 0.25, -0.58, 0.02, -0.58, -0.30),
        ("C", -0.58, -0.62, -0.18, -0.76, 0, -0.43),
        ("C", 0.18, -0.76, 0.58, -0.62, 0.58, -0.30),
        ("C", 0.58, 0.02, 0.18, 0.25, 0, 0.48),
        ("Z",),
    ]


class PDFCanvas:
    def __init__(self, width, height):
        self.width = width
        self.height = height
        self.ops = []

    def path(self, commands, fill=None, stroke=None, width=1.0, dash=None):
        data = ["q", "1 J 1 j"]
        if dash:
            data.append("[%s] 0 d" % " ".join(str(v) for v in dash))
        for command in commands:
            op = command[0]
            if op in ("M", "L"):
                data.append("%.3f %.3f %s" % (command[1], self.height - command[2], op.lower()))
            elif op == "C":
                data.append("%.3f %.3f %.3f %.3f %.3f %.3f c" % (
                    command[1], self.height - command[2],
                    command[3], self.height - command[4],
                    command[5], self.height - command[6],
                ))
            elif op == "Z":
                data.append("h")
        if fill:
            data.append("%.4f %.4f %.4f rg" % rgb(fill))
        if stroke:
            data.append("%.4f %.4f %.4f RG %.3f w" % (*rgb(stroke), width))
        data.append("B" if fill and stroke else "f" if fill else "S")
        data.append("Q")
        self.ops.append("\n".join(data).encode("ascii"))

    def ellipse(self, cx, cy, rx, ry, fill=None, stroke=None, width=1.0, rotation=0):
        angle = math.radians(rotation)
        cos_a, sin_a = math.cos(angle), math.sin(angle)

        def fn(x, y):
            dx, dy = x - cx, y - cy
            return cx + dx * cos_a - dy * sin_a, cy + dx * sin_a + dy * cos_a

        self.path(transform_commands(ellipse_commands(cx, cy, rx, ry), fn), fill, stroke, width)

    def rect(self, x, y, w, h, fill=None, stroke=None, width=1.0, rotation=0, center=None):
        commands = [("M", x, y), ("L", x + w, y), ("L", x + w, y + h), ("L", x, y + h), ("Z",)]
        if rotation:
            cx, cy = center if center else (x + w / 2, y + h / 2)
            angle = math.radians(rotation)
            cos_a, sin_a = math.cos(angle), math.sin(angle)

            def fn(px, py):
                dx, dy = px - cx, py - cy
                return cx + dx * cos_a - dy * sin_a, cy + dx * sin_a + dy * cos_a

            commands = transform_commands(commands, fn)
        self.path(commands, fill, stroke, width)

    def line(self, points, color, width=1.0, dash=None):
        commands = [("M", *points[0])] + [("L", *point) for point in points[1:]]
        self.path(commands, None, color, width, dash)

    def text(self, x, y, value, size, font="F1", color=INK, align="center"):
        width = text_width(value, size, font)
        if align == "center":
            x -= width / 2
        elif align == "right":
            x -= width
        escaped = value.encode("cp1252").replace(b"\\", b"\\\\").replace(b"(", b"\\(").replace(b")", b"\\)")
        header = ("q BT /%s %.3f Tf %.4f %.4f %.4f rg 1 0 0 1 %.3f %.3f Tm " % (
            font, size, *rgb(color), x, self.height - y,
        )).encode("ascii")
        self.ops.append(header + b"(" + escaped + b") Tj ET Q")

    def content(self):
        return b"\n".join(self.ops)


class SVGCanvas:
    def __init__(self, width, height):
        self.width = width
        self.height = height
        self.ops = []

    def path(self, commands, fill=None, stroke=None, width=1.0, dash=None):
        parts = []
        for command in commands:
            op = command[0]
            if op in ("M", "L"):
                parts.append("%s %.3f %.3f" % (op, command[1], command[2]))
            elif op == "C":
                parts.append("C %.3f %.3f %.3f %.3f %.3f %.3f" % command[1:])
            elif op == "Z":
                parts.append("Z")
        attrs = " ".join(parts)
        style = 'fill="%s"' % (fill or "none")
        if stroke:
            style += ' stroke="%s" stroke-width="%.3f" stroke-linecap="round" stroke-linejoin="round"' % (stroke, width)
        if dash:
            style += ' stroke-dasharray="%s"' % ",".join(str(v) for v in dash)
        self.ops.append('<path d="%s" %s/>' % (attrs, style))

    def ellipse(self, cx, cy, rx, ry, fill=None, stroke=None, width=1.0, rotation=0):
        commands = ellipse_commands(cx, cy, rx, ry)
        if rotation:
            angle = math.radians(rotation)
            cos_a, sin_a = math.cos(angle), math.sin(angle)

            def fn(x, y):
                dx, dy = x - cx, y - cy
                return cx + dx * cos_a - dy * sin_a, cy + dx * sin_a + dy * cos_a

            commands = transform_commands(commands, fn)
        self.path(commands, fill, stroke, width)

    def rect(self, x, y, w, h, fill=None, stroke=None, width=1.0, rotation=0, center=None):
        commands = [("M", x, y), ("L", x + w, y), ("L", x + w, y + h), ("L", x, y + h), ("Z",)]
        if rotation:
            cx, cy = center if center else (x + w / 2, y + h / 2)
            angle = math.radians(rotation)
            cos_a, sin_a = math.cos(angle), math.sin(angle)

            def fn(px, py):
                dx, dy = px - cx, py - cy
                return cx + dx * cos_a - dy * sin_a, cy + dx * sin_a + dy * cos_a

            commands = transform_commands(commands, fn)
        self.path(commands, fill, stroke, width)

    def line(self, points, color, width=1.0, dash=None):
        commands = [("M", *points[0])] + [("L", *point) for point in points[1:]]
        self.path(commands, None, color, width, dash)

    def text(self, x, y, value, size, font="F1", color=INK, align="center"):
        anchor = {"center": "middle", "right": "end"}.get(align, "start")
        weight = "700" if font == "F2" else "400"
        style = ' font-style="italic"' if font == "F3" else ""
        family = "Georgia,serif" if font == "F3" else "Helvetica,Arial,sans-serif"
        self.ops.append(
            '<text x="%.3f" y="%.3f" fill="%s" font-family="%s" font-size="%.3f" font-weight="%s" text-anchor="%s"%s>%s</text>'
            % (x, y, color, family, size, weight, anchor, style, escape(value))
        )

    def content(self):
        return "\n".join(self.ops)


REGULAR_WIDTHS = {
    " ": 278, "a": 556, "b": 556, "c": 500, "d": 556, "e": 556, "f": 278,
    "g": 556, "h": 556, "i": 222, "j": 222, "k": 500, "l": 222, "m": 833,
    "n": 556, "o": 556, "p": 556, "q": 556, "r": 333, "s": 500, "t": 278,
    "u": 556, "v": 500, "w": 722, "x": 500, "y": 500, "z": 500,
    "A": 667, "B": 667, "C": 722, "D": 722, "E": 667, "F": 611, "G": 778,
    "H": 722, "I": 278, "J": 500, "K": 667, "L": 611, "M": 833, "N": 722,
    "O": 778, "P": 667, "Q": 778, "R": 722, "S": 667, "T": 611, "U": 722,
    "V": 667, "W": 944, "X": 667, "Y": 667, "Z": 611,
    "æ": 889, "ø": 611, "å": 556, "Æ": 889, "Ø": 778, "Å": 667,
    "♥": 600, ".": 278, ",": 278, "-": 333, "!": 278,
}
BOLD_WIDTHS = dict(REGULAR_WIDTHS)
BOLD_WIDTHS.update({
    "a": 556, "b": 611, "c": 556, "d": 611, "e": 556, "f": 333, "g": 611,
    "h": 611, "i": 278, "j": 278, "k": 556, "l": 278, "m": 889, "n": 611,
    "o": 611, "p": 611, "q": 611, "r": 389, "s": 556, "t": 333, "u": 611,
    "v": 556, "w": 778, "x": 556, "y": 556, "z": 500,
})


def text_width(value, size, font):
    widths = BOLD_WIDTHS if font == "F2" else REGULAR_WIDTHS
    units = sum(widths.get(char, 556) for char in value)
    return units * size / 1000


class Motif:
    def __init__(self, canvas, x, y, scale, rotation=0):
        self.canvas = canvas
        self.x = x
        self.y = y
        self.scale = scale
        angle = math.radians(rotation)
        self.cos_a = math.cos(angle)
        self.sin_a = math.sin(angle)

    def point(self, x, y):
        x, y = x * self.scale, y * self.scale
        return self.x + x * self.cos_a - y * self.sin_a, self.y + x * self.sin_a + y * self.cos_a

    def path(self, commands, fill=None, stroke=INK, width=1.2):
        self.canvas.path(transform_commands(commands, self.point), fill, stroke, width)

    def ellipse(self, cx, cy, rx, ry, fill=None, stroke=INK, width=1.2):
        self.path(ellipse_commands(cx, cy, rx, ry), fill, stroke, width)

    def rect(self, x, y, w, h, fill=None, stroke=INK, width=1.2):
        self.path([("M", x, y), ("L", x + w, y), ("L", x + w, y + h), ("L", x, y + h), ("Z",)], fill, stroke, width)

    def line(self, points, color=INK, width=1.2):
        commands = [("M", *points[0])] + [("L", *point) for point in points[1:]]
        self.path(commands, None, color, width)


def vase(c, x, y, s, color=TERRA, rotation=0):
    m = Motif(c, x, y, s, rotation)
    m.path([
        ("M", -0.25, -0.62), ("L", 0.25, -0.62), ("L", 0.22, -0.36),
        ("C", 0.52, -0.12, 0.48, 0.46, 0.18, 0.62),
        ("C", 0.06, 0.69, -0.06, 0.69, -0.18, 0.62),
        ("C", -0.48, 0.46, -0.52, -0.12, -0.22, -0.36), ("Z",),
    ], color)
    m.ellipse(0, -0.62, 0.27, 0.075, WHITE)
    m.line([(-0.34, 0.05), (0.34, 0.05)], WHITE, 2.0)
    m.line([(-0.30, 0.17), (0.30, 0.17)], WHITE, 1.2)
    m.ellipse(0, 0.34, 0.11, 0.11, None, WHITE, 1.4)


def jar(c, x, y, s, color=SAGE, rotation=0):
    m = Motif(c, x, y, s, rotation)
    m.path([
        ("M", -0.28, -0.48), ("L", 0.28, -0.48), ("L", 0.30, -0.30),
        ("C", 0.62, -0.12, 0.58, 0.48, 0.30, 0.62),
        ("C", 0.10, 0.72, -0.10, 0.72, -0.30, 0.62),
        ("C", -0.58, 0.48, -0.62, -0.12, -0.30, -0.30), ("Z",),
    ], color)
    m.rect(-0.34, -0.60, 0.68, 0.14, color)
    m.ellipse(0, -0.60, 0.34, 0.08, WHITE)
    m.path([("M", -0.48, -0.10), ("C", -0.78, -0.10, -0.72, 0.30, -0.48, 0.28)], None, INK, 2.0)
    m.path([("M", 0.48, -0.10), ("C", 0.78, -0.10, 0.72, 0.30, 0.48, 0.28)], None, INK, 2.0)
    m.line([(-0.42, 0.20), (0.42, 0.20)], WHITE, 2.0)
    for dx in (-0.20, 0, 0.20):
        m.ellipse(dx, 0.36, 0.045, 0.045, WHITE, None)


def mug(c, x, y, s, color=BLUE, rotation=0):
    m = Motif(c, x, y, s, rotation)
    m.path([
        ("M", -0.42, -0.48), ("L", 0.34, -0.48), ("L", 0.30, 0.48),
        ("C", 0.28, 0.65, -0.34, 0.65, -0.36, 0.48), ("Z",),
    ], color)
    m.path([("M", 0.36, -0.28), ("C", 0.78, -0.30, 0.78, 0.34, 0.32, 0.30)], None, INK, 3.0)
    m.path([("M", 0.38, -0.16), ("C", 0.62, -0.16, 0.62, 0.18, 0.34, 0.18)], None, color, 3.0)
    m.ellipse(-0.04, -0.48, 0.39, 0.09, WHITE)
    m.line([(-0.28, 0.10), (0.20, 0.10)], WHITE, 2.0)
    m.ellipse(-0.04, 0.30, 0.10, 0.10, None, WHITE, 1.4)


def bowl(c, x, y, s, color=MUSTARD, rotation=0):
    m = Motif(c, x, y, s, rotation)
    m.path([
        ("M", -0.62, -0.18), ("C", -0.54, 0.42, -0.28, 0.58, 0, 0.58),
        ("C", 0.28, 0.58, 0.54, 0.42, 0.62, -0.18), ("Z",),
    ], color)
    m.ellipse(0, -0.18, 0.62, 0.14, WHITE)
    m.ellipse(0, -0.16, 0.48, 0.08, color, None)
    m.rect(-0.20, 0.56, 0.40, 0.10, color)
    m.line([(-0.38, 0.20), (0.38, 0.20)], WHITE, 2.0)


def figure(c, x, y, s, color=ROSE, rotation=0):
    m = Motif(c, x, y, s, rotation)
    m.ellipse(0, 0.12, 0.38, 0.48, color)
    m.ellipse(0.10, -0.36, 0.24, 0.24, color)
    m.path([("M", 0.30, -0.40), ("L", 0.55, -0.30), ("L", 0.30, -0.22), ("Z",)], MUSTARD)
    m.ellipse(0.16, -0.43, 0.025, 0.025, INK, None)
    m.path([("M", -0.24, 0.02), ("C", -0.05, -0.10, 0.18, 0.02, 0.20, 0.26), ("C", 0.02, 0.40, -0.18, 0.30, -0.24, 0.02)], None, WHITE, 1.5)
    m.ellipse(0, 0.60, 0.42, 0.08, color)


def round_figure(c, x, y, s, color=TERRA, rotation=0):
    m = Motif(c, x, y, s, rotation)
    m.ellipse(0, 0.10, 0.46, 0.42, color)
    m.ellipse(0, -0.30, 0.30, 0.28, color)
    m.path([("M", -0.24, -0.48), ("L", -0.34, -0.72), ("L", -0.06, -0.55), ("Z",)], color)
    m.path([("M", 0.24, -0.48), ("L", 0.34, -0.72), ("L", 0.06, -0.55), ("Z",)], color)
    m.ellipse(-0.10, -0.34, 0.025, 0.025, INK, None)
    m.ellipse(0.10, -0.34, 0.025, 0.025, INK, None)
    m.ellipse(0, -0.20, 0.12, 0.08, ROSE)
    m.ellipse(-0.04, -0.20, 0.012, 0.012, INK, None)
    m.ellipse(0.04, -0.20, 0.012, 0.012, INK, None)
    m.ellipse(0, 0.52, 0.46, 0.08, color)


def woven_heart(c, x, y, s, rotation=0, color=RED):
    m = Motif(c, x, y, s, rotation)
    m.path(heart_commands(), color, RED_DARK, 1.4)
    for lx in (-0.25, 0.02, 0.27):
        m.rect(lx - 0.035, -0.40, 0.07, 0.55, WHITE, None)
    for ly in (-0.25, 0.02):
        m.rect(-0.34, ly - 0.035, 0.68, 0.07, WHITE, None)
    for lx, ly in ((-0.25, -0.25), (0.02, 0.02), (0.27, -0.25)):
        m.rect(lx - 0.035, ly - 0.035, 0.07, 0.07, color, None)
    m.path(heart_commands(), None, RED_DARK, 1.4)


def small_heart(c, x, y, s, color=RED, rotation=0):
    m = Motif(c, x, y, s, rotation)
    m.path(heart_commands(), color, RED_DARK, 1.0)


def background(c):
    c.rect(0, 0, W, H, PAPER, None)
    c.rect(10, 10, W - 20, H - 20, None, "#E7DACB", 0.8)


def outside_page(canvas_class):
    c = canvas_class(W, H)
    background(c)

    back_x = PANEL / 2
    vase(c, back_x - 45, 165, 30, SAGE, -5)
    woven_heart(c, back_x + 5, 155, 28, 4)
    mug(c, back_x + 50, 170, 27, BLUE, 5)
    c.text(back_x, 285, "clay talk", 17, "F2", INK)
    c.text(back_x, 308, "HÅNDLAVET MED KÆRLIGHED", 6.8, "F1", TERRA_DARK)
    small_heart(c, back_x, 335, 10, RED)

    front_x = PANEL + PANEL / 2
    small_heart(c, front_x, 38, 12, RED, -4)
    c.text(front_x, 82, "clay talk", 31, "F2", INK)
    c.text(front_x, 105, "TIL REBECCA", 8.5, "F1", TERRA_DARK)

    vase(c, PANEL + 48, 158, 31, SAGE, -7)
    woven_heart(c, front_x, 150, 25, 3)
    mug(c, PANEL + 248, 162, 31, BLUE, 6)

    jar(c, PANEL + 92, 240, 45, TERRA, -4)
    figure(c, PANEL + 202, 228, 34, MUSTARD, 5)
    small_heart(c, PANEL + 255, 245, 18, RED, 8)

    bowl(c, PANEL + 48, 326, 34, MUSTARD, 4)
    vase(c, PANEL + 148, 322, 43, BLUE, -3)
    round_figure(c, PANEL + 240, 330, 31, ROSE, 5)

    woven_heart(c, PANEL + 82, 388, 17, -5)
    small_heart(c, PANEL + 154, 390, 11, TERRA, 3)
    woven_heart(c, PANEL + 222, 386, 18, 5)
    return c


def inside_page(canvas_class):
    c = canvas_class(W, H)
    background(c)

    left_x = PANEL / 2
    woven_heart(c, left_x, 150, 45, -4)
    vase(c, left_x - 62, 245, 30, TERRA, -6)
    figure(c, left_x + 58, 240, 30, SAGE, 5)
    bowl(c, left_x, 320, 34, BLUE, 2)
    c.text(left_x, 382, "clay talk", 12, "F2", INK)

    right_x = PANEL + PANEL / 2
    c.text(right_x, 92, "Glædelig jul,", 22, "F2", INK)
    c.text(right_x, 132, "Rebecca", 28, "F2", TERRA_DARK)
    small_heart(c, right_x, 165, 13, RED)
    c.text(right_x, 205, "Må din jul blive fyldt med", 10.5, "F3", INK)
    c.text(right_x, 224, "ler, latter og kærlighed.", 10.5, "F3", INK)

    mug(c, PANEL + 55, 350, 27, SAGE, -5)
    woven_heart(c, right_x, 340, 25, 3)
    round_figure(c, PANEL + 240, 350, 25, MUSTARD, 5)
    return c


def write_svg(path, canvas):
    svg = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<svg xmlns="http://www.w3.org/2000/svg" width="210mm" height="148mm" viewBox="0 0 %.3f %.3f">\n'
        '<rect width="100%%" height="100%%" fill="%s"/>\n%s\n</svg>\n'
    ) % (canvas.width, canvas.height, PAPER, canvas.content())
    path.write_text(svg, encoding="utf-8")


def write_pdf(path, pages):
    objects = {}

    def add(number, data):
        objects[number] = data if isinstance(data, bytes) else data.encode("cp1252")

    add(1, "<< /Type /Catalog /Pages 2 0 R >>")
    add(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
    add(4, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>")
    add(5, "<< /Type /Font /Subtype /Type1 /BaseFont /Times-Italic /Encoding /WinAnsiEncoding >>")

    page_numbers = []
    next_number = 6
    for page in pages:
        page_number, content_number = next_number, next_number + 1
        next_number += 2
        page_numbers.append(page_number)
        content = page.content()
        add(content_number, b"<< /Length " + str(len(content)).encode("ascii") + b" >>\nstream\n" + content + b"\nendstream")
        add(page_number, (
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %.3f %.3f] "
            "/Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> "
            "/Contents %d 0 R >>"
        ) % (W, H, content_number))

    kids = " ".join("%d 0 R" % number for number in page_numbers)
    add(2, "<< /Type /Pages /Kids [%s] /Count %d >>" % (kids, len(page_numbers)))
    info_number = next_number
    add(info_number, "<< /Title (Rebecca - clay talk) /Author (Vibe Code) /Subject (Folded A6 Christmas card) >>")

    data = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = {0: 0}
    for number in sorted(objects):
        offsets[number] = len(data)
        data.extend(("%d 0 obj\n" % number).encode("ascii"))
        data.extend(objects[number])
        data.extend(b"\nendobj\n")
    xref = len(data)
    max_number = max(objects) + 1
    data.extend(("xref\n0 %d\n" % max_number).encode("ascii"))
    data.extend(b"0000000000 65535 f \n")
    for number in range(1, max_number):
        data.extend(("%010d 00000 n \n" % offsets[number]).encode("ascii"))
    data.extend(("trailer\n<< /Size %d /Root 1 0 R /Info %d 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (max_number, info_number, xref)).encode("ascii"))
    path.write_bytes(data)


def main():
    pdf_out = outside_page(PDFCanvas)
    pdf_in = inside_page(PDFCanvas)
    write_pdf(OUT / "rebecca-clay-talk-card.pdf", [pdf_out, pdf_in])
    write_svg(OUT / "rebecca-clay-talk-card-outside.svg", outside_page(SVGCanvas))
    write_svg(OUT / "rebecca-clay-talk-card-inside.svg", inside_page(SVGCanvas))
    print("Created PDF and two SVG pages")
    print("Page size: %.1f x %.1f mm; folded size: 105 x 148 mm" % (W_MM, H_MM))


if __name__ == "__main__":
    main()
