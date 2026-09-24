#!/usr/bin/env python3
"""Independent PNG decoder + pixel statistics.

Exists so the extension's visual claims are measured by a decoder that shares NO
code with the in-page JavaScript analyzer. If the two agree, the measurement is
corroborated; if they disagree, the harness is wrong, not the browser.

Pure stdlib (zlib). Handles the 8-bit RGBA/RGB/greyscale, non-interlaced PNGs that
Chromium's screenshot encoder produces.

Usage: python3 bench/png_stats.py FILE.png [FILE2.png ...]
"""
import sys
import zlib
import struct


def read_png(path):
    with open(path, 'rb') as fh:
        data = fh.read()
    assert data[:8] == b'\x89PNG\r\n\x1a\n', f'{path}: not a PNG'
    pos = 8
    idat = bytearray()
    width = height = bit_depth = color_type = interlace = None
    palette = None
    while pos < len(data):
        (length,) = struct.unpack('>I', data[pos:pos + 4])
        ctype = data[pos + 4:pos + 8]
        chunk = data[pos + 8:pos + 8 + length]
        pos += 12 + length
        if ctype == b'IHDR':
            width, height, bit_depth, color_type, _comp, _filt, interlace = struct.unpack('>IIBBBBB', chunk)
        elif ctype == b'PLTE':
            palette = chunk
        elif ctype == b'IDAT':
            idat += chunk
        elif ctype == b'IEND':
            break
    assert interlace == 0, f'{path}: interlaced PNG unsupported'
    assert bit_depth == 8, f'{path}: bit depth {bit_depth} unsupported'

    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[color_type]
    raw = zlib.decompress(bytes(idat))
    stride = width * channels
    out = bytearray(height * stride)
    prev = bytearray(stride)
    p = 0
    for y in range(height):
        ftype = raw[p]
        p += 1
        line = bytearray(raw[p:p + stride])
        p += stride
        if ftype == 1:      # Sub
            for i in range(channels, stride):
                line[i] = (line[i] + line[i - channels]) & 0xFF
        elif ftype == 2:    # Up
            for i in range(stride):
                line[i] = (line[i] + prev[i]) & 0xFF
        elif ftype == 3:    # Average
            for i in range(stride):
                a = line[i - channels] if i >= channels else 0
                line[i] = (line[i] + ((a + prev[i]) >> 1)) & 0xFF
        elif ftype == 4:    # Paeth
            for i in range(stride):
                a = line[i - channels] if i >= channels else 0
                b = prev[i]
                c = prev[i - channels] if i >= channels else 0
                pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                line[i] = (line[i] + pr) & 0xFF
        out[y * stride:(y + 1) * stride] = line
        prev = line

    # Normalise to RGB triples.
    pixels = []
    for i in range(0, len(out), channels):
        if color_type == 6:
            r, g, b = out[i], out[i + 1], out[i + 2]
        elif color_type == 2:
            r, g, b = out[i], out[i + 1], out[i + 2]
        elif color_type == 0:
            r = g = b = out[i]
        elif color_type == 3:
            idx = out[i] * 3
            r, g, b = palette[idx], palette[idx + 1], palette[idx + 2]
        else:  # greyscale + alpha
            r = g = b = out[i]
        pixels.append((r, g, b))
    return width, height, pixels


def stats(path):
    w, h, px = read_png(path)
    n = len(px)
    lum = [0.2126 * r + 0.7152 * g + 0.0722 * b for r, g, b in px]
    near_black = sum(1 for v in lum if v < 12)
    bright = [(i % w, i // w) for i, v in enumerate(lum) if v > 24]
    colours = {}
    for p in px:
        k = (p[0] >> 3, p[1] >> 3, p[2] >> 3)
        colours[k] = colours.get(k, 0) + 1
    top = sorted(colours.items(), key=lambda kv: -kv[1])[:5]
    box = None
    if bright:
        xs = [b[0] for b in bright]
        ys = [b[1] for b in bright]
        box = (min(xs), min(ys), max(xs) - min(xs) + 1, max(ys) - min(ys) + 1)
    return {
        'file': path,
        'size': f'{w}x{h}',
        'meanLuminance': round(sum(lum) / n, 2),
        'nearBlackPct': round(near_black / n * 100, 2),
        'brightPct': round(len(bright) / n * 100, 2),
        'artBox': box,
        'colourBuckets': len(colours),
        'topColours': [
            {'hex': '#%02x%02x%02x' % (k[0] << 3, k[1] << 3, k[2] << 3),
             'pct': round(c / n * 100, 2)}
            for k, c in top
        ],
    }


if __name__ == '__main__':
    import json
    for path in sys.argv[1:]:
        print(json.dumps(stats(path), indent=2))
