"""Draw Setbook's home-screen icons (a loaded barbell, the same glyph as the top bar) as PNGs.

Standard library only. Run from the gym-log folder:  python tools/make_icons.py
"""
import os
import struct
import zlib

BG = (0x15, 0x18, 0x1B)       # dark concrete, same as the dark theme background
BAR = (0xC3, 0xC9, 0xCE)      # steel
RED = (0xC8, 0x10, 0x2E)    # 25 kg red
BLUE = (0x1F, 0x4B, 0xC4)    # 20 kg blue

# Glyph in a 28 x 16 box: bar across the middle, a red plate and then a blue one loaded on each side.
SHAPES = [
    (0, 7, 28, 2, 0.5, BAR),
    (5.5, 0, 4, 16, 1.0, RED),
    (18.5, 0, 4, 16, 1.0, RED),
    (2.8, 2.5, 2.5, 11, 0.8, BLUE),
    (22.7, 2.5, 2.5, 11, 0.8, BLUE),
]
GLYPH_W, GLYPH_H = 28, 16


def inside(px, py, x, y, w, h, r):
    if px < x or px > x + w or py < y or py > y + h:
        return False
    cx = min(max(px, x + r), x + w - r)
    cy = min(max(py, y + r), y + h - r)
    return (px - cx) ** 2 + (py - cy) ** 2 <= r * r


def render(size, glyph_frac):
    """glyph_frac: glyph width as a share of the icon. Maskable icons keep it inside the central safe zone."""
    scale = size * glyph_frac / GLYPH_W
    ox = (size - GLYPH_W * scale) / 2
    oy = (size - GLYPH_H * scale) / 2
    ss = 4  # 4x4 supersampling for smooth edges
    rows = []
    for j in range(size):
        row = bytearray([0])
        for i in range(size):
            acc = [0, 0, 0]
            for sj in range(ss):
                for si in range(ss):
                    gx = (i + (si + 0.5) / ss - ox) / scale
                    gy = (j + (sj + 0.5) / ss - oy) / scale
                    col = BG
                    for (x, y, w, h, r, c) in SHAPES:
                        if inside(gx, gy, x, y, w, h, r):
                            col = c
                    acc[0] += col[0]; acc[1] += col[1]; acc[2] += col[2]
            n = ss * ss
            row += bytes((acc[0] // n, acc[1] // n, acc[2] // n))
        rows.append(bytes(row))
    return b''.join(rows)


def png(size, raw):
    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF)
    return (b'\x89PNG\r\n\x1a\n'
            + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw, 9))
            + chunk(b'IEND', b''))


def main():
    os.makedirs('icons', exist_ok=True)
    jobs = [
        ('icon-192.png', 192, 0.66),
        ('icon-512.png', 512, 0.66),
        ('icon-maskable-512.png', 512, 0.54),
        ('apple-touch-icon.png', 180, 0.62),
    ]
    for name, size, frac in jobs:
        with open(os.path.join('icons', name), 'wb') as f:
            f.write(png(size, render(size, frac)))
        print('wrote icons/' + name)


if __name__ == '__main__':
    main()
