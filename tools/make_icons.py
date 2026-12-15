"""Draw Setbook's flexed-arm mark: the home-screen PNG icons and icons/mark.svg (the favicon).

The header in index.html uses the same drawing inline; if you change LAYERS, copy the new paths there too.
Standard library only. Run from the gym-log folder:  python tools/make_icons.py
"""
import os
import re
import struct
import zlib

BG = (0x15, 0x18, 0x1B)       # dark concrete, same as the dark theme background
POP = (0xE8, 0xEA, 0xEC)      # the three "flex" lines; currentColor in the header

ARM = ('M5 56 C18 58 34 58 46 56.5 C53 55.5 56 51 55.6 45 C55.2 37 54 29 52.4 23 C55 20 56 15 54.5 11.5 '
       'C53 7.5 48 6 43.5 7 C39.5 8 38 11 38.6 14.5 C39 17.5 40.6 20 42.4 22 C42.6 27 42 32 40.4 36.5 '
       'C38 30 33 23 26 23.5 C20 24 16.5 28 15 31 C13.5 29.5 10 29.5 7.5 32 C4.5 36 4 46 5 56 Z')

# Painted in order on a 64 x 64 canvas: (kind, path, colour, stroke width)
LAYERS = [
    ('stroke', 'M20 16 L18 10 M27 14.5 L27.5 8.5 M13 20 L8.5 16.5', 'pop', 2.4),
    ('fill', ARM, '#c8102e', 0),
    ('fill', 'M5 56 C18 58 34 58 46 56.5 C53 55.5 56 51 55.6 45 C55.2 37 54 29 52.4 23 C51 30 50.5 40 47 46 '
             'C42 50.5 34 51 24 50.5 C16 50 9.5 48.5 4.7 47 C4.7 50 4.8 53 5 56 Z', '#8e0b21', 0),
    ('fill', 'M18 31 C20.5 27 24 25.2 28.5 25.4 C26 26.6 22.5 28.8 20.6 32 Z '
             'M8 36.5 C9 34.2 10.5 33 12 32.8 C11 34.2 10.2 35.6 9.8 37.2 Z', '#f2687a', 0),
    ('stroke', 'M45.5 9.4 C48 9.8 50.6 11 51.8 13.4', '#f2687a', 1.5),
    ('stroke', 'M15 31 C14 34.5 13.6 38 14 41 M17 44 C24 46 33 45.5 39.5 41.5 M40.4 36.5 C40 39.5 41 42 43 43.5 '
               'M51 26 C49 31 48.5 36 49 41 M42.4 22 C46 23.4 50 23.6 52.4 23 M39.4 12.4 C42 11.8 45 12.2 47 13.6 '
               'M39.3 15.8 C41.8 15.2 44.6 15.6 46.6 16.8 M40.6 19.2 C43 18.8 45.4 19.2 47 20.2', '#4a0712', 1.3),
    ('stroke', ARM, '#4a0712', 2),
]


def rgb(c):
    if c == 'pop':
        return POP
    return tuple(int(c[i:i + 2], 16) for i in (1, 3, 5))


def subpaths(d, steps=16):
    """Absolute M/L/C/Z paths only. Returns a list of (points, closed)."""
    toks = re.findall(r'[MLCZ]|-?\d*\.?\d+', d)
    out, cur, i, cmd = [], None, 0, None
    while i < len(toks):
        t = toks[i]
        if t in 'MLCZ':
            cmd = t
            i += 1
            if cmd == 'Z':
                out.append((cur, True))
                cur = None
            continue
        if cmd == 'M':
            if cur:
                out.append((cur, False))
            cur = [(float(toks[i]), float(toks[i + 1]))]
            i += 2
            cmd = 'L'
        elif cmd == 'L':
            cur.append((float(toks[i]), float(toks[i + 1])))
            i += 2
        elif cmd == 'C':
            p0 = cur[-1]
            p1, p2, p3 = [(float(toks[i + k]), float(toks[i + k + 1])) for k in (0, 2, 4)]
            for s in range(1, steps + 1):
                u = s / steps
                a, b, c, e = (1 - u) ** 3, 3 * u * (1 - u) ** 2, 3 * u * u * (1 - u), u ** 3
                cur.append((a * p0[0] + b * p1[0] + c * p2[0] + e * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + e * p3[1]))
            i += 6
    if cur:
        out.append((cur, False))
    return out


def render(size, mark_frac):
    """mark_frac: the mark's larger side as a share of the icon. Maskable icons keep it in the central safe zone."""
    ss = 4
    n = size * ss
    # Bounds of the drawing (including stroke widths) so it can be centred
    xs, ys = [], []
    for kind, d, _, w in LAYERS:
        for pts, _ in subpaths(d):
            xs += [p[0] - w / 2 for p in pts] + [p[0] + w / 2 for p in pts]
            ys += [p[1] - w / 2 for p in pts] + [p[1] + w / 2 for p in pts]
    bw, bh = max(xs) - min(xs), max(ys) - min(ys)
    k = size * mark_frac / max(bw, bh) * ss
    ox = (n - bw * k) / 2 - min(xs) * k
    oy = (n - bh * k) / 2 - min(ys) * k

    palette = [BG] + [rgb(c) for _, _, c, _ in LAYERS]
    buf = bytearray(n * n)  # palette index per subsample; later layers paint over earlier ones

    def span(row, x0, x1, idx):
        a, b = max(0, int(x0 + 0.5)), min(n, int(x1 + 0.5))
        if b > a:
            buf[row * n + a:row * n + b] = bytes([idx]) * (b - a)

    for li, (kind, d, _, w) in enumerate(LAYERS, start=1):
        polys = [[(x * k + ox, y * k + oy) for x, y in pts] for pts, _ in subpaths(d)]
        if kind == 'fill':
            edges = []
            for pts in polys:
                for j in range(len(pts)):
                    edges.append((pts[j], pts[(j + 1) % len(pts)]))
            y0 = max(0, int(min(p[1] for pts in polys for p in pts)))
            y1 = min(n - 1, int(max(p[1] for pts in polys for p in pts)) + 1)
            for row in range(y0, y1 + 1):
                y = row + 0.5
                xs_ = []
                for (ax, ay), (bx, by) in edges:
                    if (ay <= y) != (by <= y):
                        xs_.append(ax + (y - ay) * (bx - ax) / (by - ay))
                xs_.sort()
                for j in range(0, len(xs_) - 1, 2):
                    span(row, xs_[j], xs_[j + 1], li)
        else:
            r = w / 2 * k
            for pts in polys:
                for (ax, ay), (bx, by) in zip(pts, pts[1:]):
                    dx, dy = bx - ax, by - ay
                    ln = (dx * dx + dy * dy) ** 0.5 or 1e-9
                    nx, ny = -dy / ln * r, dx / ln * r
                    quad = [(ax + nx, ay + ny), (bx + nx, by + ny), (bx - nx, by - ny), (ax - nx, ay - ny)]
                    top = max(0, int(min(ay, by) - r))
                    bot = min(n - 1, int(max(ay, by) + r) + 1)
                    for row in range(top, bot + 1):
                        y = row + 0.5
                        hits = []
                        for cx, cy in ((ax, ay), (bx, by)):  # round caps and joins
                            h = r * r - (y - cy) ** 2
                            if h >= 0:
                                h **= 0.5
                                hits += [cx - h, cx + h]
                        for j in range(4):  # the straight body
                            (px, py), (qx, qy) = quad[j], quad[(j + 1) % 4]
                            if (py <= y) != (qy <= y):
                                hits.append(px + (y - py) * (qx - px) / (qy - py))
                        if hits:
                            span(row, min(hits), max(hits), li)

    rows = []
    for j in range(size):
        line = bytearray([0])
        base = j * ss * n
        for i in range(size):
            r_ = g_ = b_ = 0
            for sj in range(ss):
                o = base + sj * n + i * ss
                for idx in buf[o:o + ss]:
                    c = palette[idx]
                    r_ += c[0]; g_ += c[1]; b_ += c[2]
            q = ss * ss
            line += bytes((r_ // q, g_ // q, b_ // q))
        rows.append(bytes(line))
    return b''.join(rows)


def png(size, raw):
    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF)
    return (b'\x89PNG\r\n\x1a\n'
            + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw, 9))
            + chunk(b'IEND', b''))


def svg():
    """Favicon: the mark on a dark rounded tile, so it reads on light and dark browser tabs."""
    parts = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">',
             '<rect width="64" height="64" rx="14" fill="#15181b"/>',
             '<g transform="translate(5 5) scale(.84)" stroke-linecap="round" stroke-linejoin="round">']
    for kind, d, c, w in LAYERS:
        col = '#e8eaec' if c == 'pop' else c
        if kind == 'fill':
            parts.append(f'<path d="{d}" fill="{col}"/>')
        else:
            parts.append(f'<path d="{d}" fill="none" stroke="{col}" stroke-width="{w}"/>')
    parts.append('</g></svg>\n')
    return ''.join(parts)


def main():
    os.makedirs('icons', exist_ok=True)
    jobs = [
        ('icon-192.png', 192, 0.70),
        ('icon-512.png', 512, 0.70),
        ('icon-maskable-512.png', 512, 0.56),
        ('apple-touch-icon.png', 180, 0.66),
    ]
    for name, size, frac in jobs:
        with open(os.path.join('icons', name), 'wb') as f:
            f.write(png(size, render(size, frac)))
        print('wrote icons/' + name)
    with open(os.path.join('icons', 'mark.svg'), 'w', encoding='utf-8') as f:
        f.write(svg())
    print('wrote icons/mark.svg')


if __name__ == '__main__':
    main()
