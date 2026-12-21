# Draws the app's lettering: single-stroke draughtsman's capitals, as written on layouts and timing
# sheets. Each letter is a skeleton; this gives it the weight of a soft pencil, three slightly
# different hands, and packs the lot as a font.   python scripts/lettering.py
import math, random, sys
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

CAP, PEN, SMALL = 700, 88, 0.80

S = {
'A': (470, 'M0 0 L238 705 L470 0|M78 222 L402 244'),
'B': (385, 'M0 0 L4 700|M4 698 C230 735 330 655 318 555 C306 440 180 392 6 372|M6 372 C250 396 395 320 385 190 C375 45 215 -14 0 0'),
'C': (440, 'M436 585 C385 685 295 716 215 702 C70 672 0 520 0 348 C0 148 92 -10 240 -5 C330 0 398 48 440 122'),
'D': (455, 'M0 0 L4 700|M4 700 C270 722 455 590 455 360 C455 120 270 -12 0 0'),
'E': (365, 'M4 700 L0 0 L360 16|M4 694 L365 714|M2 366 L292 384'),
'F': (355, 'M0 0 L4 700|M4 694 L355 714|M2 352 L280 370'),
'G': (460, 'M440 588 C388 690 298 714 222 700 C72 675 0 520 0 345 C0 140 95 -12 250 -6 C345 0 425 55 458 135|M262 286 L460 300 L456 60'),
'H': (430, 'M0 0 L4 700|M430 0 L428 704|M2 356 L430 380'),
'I': (0, 'M0 0 L3 700'),
'J': (255, 'M252 702 L255 190 C253 50 185 -10 108 -5 C40 0 0 48 0 122'),
'K': (400, 'M0 0 L4 700|M382 704 L4 292|M112 408 L400 0'),
'L': (335, 'M4 700 L0 0 L335 16'),
'M': (560, 'M0 0 L52 702 L282 130 L512 704 L560 0'),
'N': (430, 'M0 0 L4 702 L428 0 L430 704'),
'O': (520, 'M286 702 C110 716 0 560 0 350 C0 140 110 -6 262 -6 C418 -6 520 145 520 350 C520 560 408 706 250 700'),
'P': (365, 'M0 0 L4 700|M4 698 C260 736 375 640 365 512 C354 372 190 308 4 322'),
'Q': (520, 'M286 702 C110 716 0 560 0 350 C0 140 110 -6 262 -6 C418 -6 520 145 520 350 C520 560 408 706 250 700|M318 178 L530 -56'),
'R': (405, 'M0 0 L4 700|M4 698 C250 736 362 645 352 525 C342 395 185 335 4 345|M158 350 L405 0'),
'S': (380, 'M358 602 C312 690 238 714 168 702 C68 686 18 610 28 526 C44 400 334 380 376 230 C402 100 300 -10 182 -5 C92 0 34 46 0 118'),
'T': (460, 'M0 686 L460 712|M232 698 L228 0'),
'U': (420, 'M2 702 L0 230 C0 70 88 -8 210 -8 C336 -8 420 70 420 230 L420 704'),
'V': (455, 'M0 702 L228 0 L455 706'),
'W': (660, 'M0 702 L165 0 L328 560 L490 0 L660 706'),
'X': (425, 'M0 0 L412 706|M16 702 L425 0'),
'Y': (445, 'M0 702 L218 338 L445 706|M218 338 L214 0'),
'Z': (425, 'M8 686 L408 708 L0 0 L425 18'),
'0': (390, 'M214 702 C82 712 0 555 0 350 C0 145 82 -6 196 -6 C312 -6 390 145 390 350 C390 560 308 704 190 700'),
'1': (390, 'M92 560 L222 704 L218 0'),
'2': (390, 'M18 560 C40 668 118 714 202 702 C306 690 366 610 346 500 C322 372 120 200 4 4 L390 20'),
'3': (390, 'M34 688 L352 706 L162 430 C300 442 386 350 380 220 C370 70 270 -8 160 -5 C90 0 30 40 4 102'),
'4': (390, 'M276 0 L280 704 L4 204 L390 224'),
'5': (390, 'M350 708 L62 690 L36 398 C122 462 376 468 378 230 C380 60 250 -10 142 -5 C82 0 32 34 4 86'),
'6': (390, 'M306 702 C122 590 10 400 10 220 C10 60 98 -8 198 -8 C308 -8 384 80 384 205 C384 330 308 414 204 414 C112 414 42 350 14 250'),
'7': (390, 'M4 686 L386 708 L130 0'),
'8': (390, 'M200 385 C90 420 42 480 46 560 C50 650 120 706 204 706 C290 706 348 645 348 560 C348 470 280 420 196 385 C80 340 2 270 6 175 C10 60 90 -8 196 -8 C304 -8 386 65 386 180 C386 280 310 345 196 388'),
'9': (390, 'M378 448 C350 350 282 290 190 290 C86 290 8 372 8 494 C8 620 86 706 196 706 C300 706 380 636 380 480 C380 300 268 110 84 0'),
'.': (0, 'M0 0 L4 14'), ',': (60, 'M60 24 L16 -110'), ':': (0, 'M0 70 L4 84|M2 400 L6 414'), ';': (60, 'M56 400 L60 414|M60 44 L16 -90'),
'!': (0, 'M2 704 L0 210|M0 0 L3 12'), '?': (330, 'M0 580 C26 670 96 712 170 704 C266 694 330 620 318 528 C300 410 168 380 162 210|M160 0 L164 12'),
"'": (20, 'M20 720 L4 540'), '"': (150, 'M20 720 L4 540|M150 724 L134 544'), '-': (250, 'M0 320 L250 332'), '_': (460, 'M0 -70 L460 -70'),
'(': (150, 'M150 780 C-40 600 -50 120 150 -90'), ')': (150, 'M0 780 C190 600 200 120 0 -90'), '[': (140, 'M140 770 L0 766 L0 -80 L140 -76'), ']': (140, 'M0 770 L140 766 L140 -80 L0 -76'),
'/': (330, 'M0 -60 L330 760'), '\\': (330, 'M0 760 L330 -60'), '|': (0, 'M0 -90 L0 790'), '+': (350, 'M0 330 L350 342|M176 510 L172 160'), '=': (340, 'M0 235 L340 246|M0 425 L340 438'),
'*': (270, 'M135 700 L135 420|M12 630 L258 490|M258 634 L12 486'), '<': (300, 'M300 580 L0 330 L300 90'), '>': (300, 'M0 580 L300 330 L0 90'), '~': (380, 'M0 300 C80 420 150 400 200 340 C250 280 320 270 380 390'),
'%': (560, 'M130 700 C50 705 0 640 0 560 C0 470 50 420 120 420 C200 420 240 480 240 560 C240 650 190 702 115 700|M470 704 L90 0|M440 285 C365 288 318 225 318 140 C318 55 365 0 436 0 C512 0 558 60 558 145 C558 230 508 286 425 284'),
'&': (470, 'M460 0 C330 190 110 400 100 560 C96 660 160 712 230 706 C310 700 350 630 330 556 C300 440 0 380 0 170 C0 60 80 -8 180 -6 C310 -2 410 120 450 300'),
'#': (430, 'M110 60 L190 640|M260 60 L340 640|M10 240 L400 254|M30 440 L420 454'), '@': (620, 'M420 440 C360 500 200 480 190 320 C186 200 310 170 390 270 L430 450 L420 270 C420 190 520 180 570 290 C640 480 520 700 310 700 C120 700 0 540 0 330 C0 120 140 -60 320 -56 C420 -54 500 -20 550 40'),
'\u00d7': (290, 'M0 190 L290 482|M6 486 L284 186'), '\u00b7': (0, 'M0 330 L4 344'), '\u00b0': (180, 'M96 704 C30 708 0 660 0 610 C0 560 34 520 88 520 C146 520 180 560 180 612 C180 664 146 706 84 702'),
'\u2190': (480, 'M480 338 L0 330|M180 500 L0 330 L176 160'), '\u2192': (480, 'M0 330 L480 338|M300 506 L480 338 L304 166'), '\u2191': (340, 'M170 0 L174 690|M0 500 L174 690 L340 506'), '\u2193': (340, 'M174 690 L170 0|M0 190 L170 0 L340 196'),
'\u2194': (560, 'M0 330 L560 338|M160 490 L0 330 L158 172|M400 494 L560 338 L404 176'), '\u2195': (320, 'M160 -10 L164 710|M0 560 L164 710 L320 566|M4 140 L160 -10 L318 144'),
'\u2713': (400, 'M0 330 C60 270 110 180 140 60 C200 320 290 540 400 720'), '\u21b3': (400, 'M0 640 L0 240 L400 252|M260 390 L400 252 L264 110'),
'\u2303': (300, 'M0 220 L152 420 L300 226'), '\u2304': (300, 'M0 430 L150 230 L300 436'),
# marks of our own: an eye open and shut, a loop, a lock
'\ue001': (600, 'M0 330 C130 520 260 590 310 590 C400 590 510 480 600 340 C500 170 400 90 300 90 C190 90 90 190 0 330|M330 450 C260 460 220 400 222 340 C224 280 262 230 316 232 C376 234 408 290 404 346 C400 410 360 452 305 448'),
'\ue002': (600, 'M0 380 C110 210 220 160 300 160 C400 160 510 240 600 390|M110 250 L40 130|M300 160 L298 20|M492 254 L568 136'),
'\ue003': (620, 'M520 600 C400 730 170 720 70 560 C-30 400 0 180 150 60 C300 -50 510 0 590 160|M540 420 L526 606 L340 590'),
'\ue004': (440, 'M0 0 L4 400 L436 408 L440 10 L0 0|M90 400 C80 620 130 720 224 720 C320 720 356 610 350 404'),
}
ALIAS = {'\u2019': "'", '\u2018': "'", '\u201c': '"', '\u201d': '"', '\u2013': '-', '\u2014': '-', '\u2212': '-', '\u2715': '\u00d7'}
MARKS = {'acute': 'M40 800 L190 920', 'grave': 'M0 920 L150 800', 'circumflex': 'M0 800 L105 915 L210 804', 'dieresis': 'M0 850 L4 864|M190 854 L194 868', 'tilde': 'M0 820 C60 920 110 900 140 860 C170 820 210 810 260 890', 'ring': 'M100 930 C50 932 20 900 20 865 C20 825 50 795 92 795 C140 795 168 825 168 865 C168 905 140 932 90 930', 'cedilla': 'M90 0 L60 -80 C150 -90 150 -190 20 -190'}
ACCENTED = {'A': 'ÁÀÂÄÃÅ', 'C': 'Ç', 'E': 'ÉÈÊË', 'I': 'ÍÌÎÏ', 'N': 'Ñ', 'O': 'ÓÒÔÖÕ', 'U': 'ÚÙÛÜ', 'Y': 'Ý'}

def skeleton(d):
    """path text → list of strokes, each a list of (x, y), curves flattened"""
    out = []
    for part in d.split('|'):
        t = part.replace('M', ' M ').replace('L', ' L ').replace('C', ' C ').split()
        pts, i, op = [], 0, ''
        while i < len(t):
            if t[i] in 'MLC': op = t[i]; i += 1
            if op == 'C':
                a = pts[-1]; b, c, e = [(float(t[i + k]), float(t[i + k + 1])) for k in (0, 2, 4)]; i += 6
                n = max(4, int((math.dist(a, b) + math.dist(b, c) + math.dist(c, e)) / 75))
                for k in range(1, n + 1):
                    u = k / n; v = 1 - u
                    pts.append(tuple(v**3 * a[j] + 3 * v * v * u * b[j] + 3 * v * u * u * c[j] + u**3 * e[j] for j in (0, 1)))
            else:
                p = (float(t[i]), float(t[i + 1])); i += 2
                if op == 'L' and pts:  # a drawn straight is never quite straight
                    a = pts[-1]; n = max(1, int(math.dist(a, p) / 240))
                    pts += [(a[0] + (p[0] - a[0]) * k / n, a[1] + (p[1] - a[1]) * k / n) for k in range(1, n)]
                pts.append(p)
        out.append(pts)
    return out

def ribbon(pts, pen, rnd):
    """one pencil stroke as a closed outline: leans in at both ends, a little dry in the middle"""
    L = [0.0]
    for a, b in zip(pts, pts[1:]): L.append(L[-1] + math.dist(a, b))
    total, left, right = max(L[-1], 1), [], []
    for i, (x, y) in enumerate(pts):
        a, b = pts[max(0, i - 1)], pts[min(len(pts) - 1, i + 1)]
        dx, dy = b[0] - a[0], b[1] - a[1]; m = math.hypot(dx, dy) or 1
        # widen the outside of sharp corners so the line keeps its weight
        if 0 < i < len(pts) - 1:
            u = (x - a[0], y - a[1]); v = (b[0] - x, b[1] - y); mu, mv = math.hypot(*u) or 1, math.hypot(*v) or 1
            k = min(1.5, 1 / max(0.45, math.sqrt(max(0.0, (1 + (u[0] * v[0] + u[1] * v[1]) / (mu * mv)) / 2))))
        else: k = 1
        end = abs(L[i] / total * 2 - 1)
        w = pen / 2 * (0.86 + 0.2 * end ** 2) * k * rnd.uniform(0.95, 1.05)
        nx, ny = -dy / m * w, dx / m * w
        left.append((x + nx, y + ny)); right.append((x - nx, y - ny))
    def cap(p, q, at):
        dx, dy = p[0] - q[0], p[1] - q[1]; m = math.hypot(dx, dy) or 1
        dx, dy = dx / m * pen * 0.42, dy / m * pen * 0.42
        return [(at[0] + dx * 0.8 - dy * 0.55, at[1] + dy * 0.8 + dx * 0.55), (at[0] + dx * 0.8 + dy * 0.55, at[1] + dy * 0.8 - dx * 0.55)]
    e1 = cap(pts[-1], pts[-2], pts[-1]); e0 = cap(pts[0], pts[1], pts[0])
    return left + e1 + right[::-1] + e0

def glyph(d, seed, scale=1.0, x0=70, marks=''):
    rnd = random.Random(seed); pen = TTGlyphPen(None)
    lean = rnd.uniform(-0.006, 0.012)
    for path, dx, dy in [(d, 0, 0)] + ([marks] if marks else []):
        for st in skeleton(path):
            j = 7 if seed[1] else 3
            ox, oy = rnd.uniform(-j, j), rnd.uniform(-j, j)
            pts = [((x + dx + ox + rnd.uniform(-j, j) * 0.8) * scale + y * lean, (y + dy + oy + rnd.uniform(-j, j) * 0.8) * scale) for x, y in st]
            r = ribbon(pts, PEN * (1 if scale == 1 else 0.95), rnd)
            area = sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(r, r[1:] + r[:1]))
            if area > 0: r.reverse()  # all the same way round, so crossings stay solid
            r = [(round(x + x0), round(y)) for x, y in r]
            pen.moveTo(r[0]); [pen.lineTo(p) for p in r[1:]]; pen.closePath()
    g = pen.glyph()
    return g

glyphs, adv, cmap = {'.notdef': TTGlyphPen(None).glyph(), 'space': TTGlyphPen(None).glyph()}, {'.notdef': 400, 'space': 300}, {32: 'space', 0xa0: 'space'}
cycle = []
def add(ch, d, w, scale=1.0, marks=''):
    name = f'u{ord(ch):04x}'
    solo = not ch.isalnum()
    side = 78 if ch.isdigit() else 74
    for v in range(1 if solo else 3):
        n = name + ('' if v == 0 else f'.{v}')
        glyphs[n] = glyph(d, f'{ord(ch)}{v}'.ljust(3, '0') if False else (ord(ch), v, scale) and Seed(ord(ch), v), scale, side * (0.9 if scale < 1 else 1), marks)
        adv[n] = round(w * scale + side * 2 * (0.9 if scale < 1 else 1))
    cmap[ord(ch)] = name
    if not solo: cycle.append(name)
class Seed(str):
    def __new__(cls, a, b): s = super().__new__(cls, f'{a}/{b}'); s.v = b; return s
    def __getitem__(self, i): return self.v

for ch, (w, d) in S.items():
    add(ch, d, w)
    if ch.isalpha() and ch.isascii(): add(ch.lower(), d, w, SMALL)
for base, chars in ACCENTED.items():
    w, d = S[base]
    for ch in chars:
        import unicodedata
        m = {'ACUTE': 'acute', 'GRAVE': 'grave', 'CIRCUMFLEX': 'circumflex', 'DIAERESIS': 'dieresis', 'TILDE': 'tilde', 'CEDILLA': 'cedilla'}.get(unicodedata.name(ch).split(' WITH ')[1].split()[0], 'ring')
        mk = (MARKS[m], w / 2 - 100, 0)
        add(ch, d, w, 1.0, mk); add(ch.lower(), d, w, SMALL, mk)
for a, b in ALIAS.items(): cmap[ord(a)] = f'u{ord(b):04x}'

order = list(glyphs)
fb = FontBuilder(1000, isTTF=True)
fb.setupGlyphOrder(order); fb.setupCharacterMap(cmap); fb.setupGlyf(glyphs)
for g in fb.font['glyf'].glyphs.values():
    if getattr(g, 'flags', None) is not None and len(g.flags): g.flags[0] |= 0x40  # overlapping strokes
fb.setupHorizontalMetrics({n: (adv[n], getattr(fb.font['glyf'][n], 'xMin', 0) or 0) for n in order})
fb.setupHorizontalHeader(ascent=930, descent=-230)
fb.setupNameTable({'familyName': 'Inkspire Lettering', 'styleName': 'Regular', 'uniqueFontIdentifier': 'inkspire-lettering', 'fullName': 'Inkspire Lettering', 'psName': 'InkspireLettering'})
fb.setupOS2(sTypoAscender=930, sTypoDescender=-230, sTypoLineGap=0, usWinAscent=1000, usWinDescent=260, sCapHeight=700, sxHeight=560)
fb.setupPost()
c = ' '.join(cycle); c1 = ' '.join(n + '.1' for n in cycle); c2 = ' '.join(n + '.2' for n in cycle)
fb.addOpenTypeFeatures(f'@a=[{c}]; @b=[{c1}]; @c=[{c2}]; feature calt {{ sub @a @a\' by @b; sub @b @a\' by @c; }} calt;')
fb.font.flavor = 'woff2'
out = sys.argv[1] if len(sys.argv) > 1 else 'src/ui/lettering.woff2'
fb.save(out)
import os; print(out, os.path.getsize(out), 'bytes', len(order), 'glyphs')
