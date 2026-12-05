import json, struct, sys, zlib
from collections import Counter

SHIFT5 = bytes(i >> 3 for i in range(256))

def read_png(path):
    with open(path, 'rb') as fh: data = fh.read()
    assert data[:8] == b'\x89PNG\r\n\x1a\n', f'{path}: not a PNG'
    pos, idat, palette = 8, bytearray(), None
    width = height = bit_depth = color_type = interlace = None
    while pos < len(data):
        (length,) = struct.unpack('>I', data[pos:pos + 4])
        ctype, chunk = data[pos + 4:pos + 8], data[pos + 8:pos + 8 + length]
        pos += 12 + length
        if ctype == b'IHDR': width, height, bit_depth, color_type, _comp, _filt, interlace = struct.unpack('>IIBBBBB', chunk)
        elif ctype == b'PLTE': palette = chunk
        elif ctype == b'IDAT': idat += chunk
        elif ctype == b'IEND': break
    assert interlace == 0, f'{path}: interlaced PNG unsupported'
    assert bit_depth == 8, f'{path}: bit depth {bit_depth} unsupported'
    assert color_type in (0, 2, 3, 4, 6), f'{path}: color type {color_type} unsupported'
    if color_type == 3: assert palette is not None, f'{path}: missing PLTE chunk'

    ch = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[color_type]
    raw, stride = zlib.decompress(bytes(idat)), width * ch
    low_mask, high_mask = int.from_bytes(b'\x7f' * stride, 'little'), int.from_bytes(b'\x80' * stride, 'little')
    out, prev, p = bytearray(height * stride), bytes(stride), 0
    for y in range(height):
        ftype = raw[p]; seg = raw[p + 1:p + 1 + stride]; p += 1 + stride
        if ftype == 0: line = seg
        elif ftype == 2:
            a, b = int.from_bytes(seg, 'little'), int.from_bytes(prev, 'little')
            line = (((a & low_mask) + (b & low_mask)) ^ ((a ^ b) & high_mask)).to_bytes(stride, 'little')
        elif ftype == 1:
            arr = bytearray(seg)
            for i in range(ch, stride): arr[i] = (arr[i] + arr[i - ch]) & 0xFF
            line = bytes(arr)
        elif ftype == 3:
            arr, pv = bytearray(seg), prev
            for i in range(ch): arr[i] = (arr[i] + (pv[i] >> 1)) & 0xFF
            for i in range(ch, stride): arr[i] = (arr[i] + ((arr[i - ch] + pv[i]) >> 1)) & 0xFF
            line = bytes(arr)
        else:
            arr, pv = bytearray(seg), prev
            for i in range(ch): arr[i] = (arr[i] + pv[i]) & 0xFF
            for i in range(ch, stride):
                a, b, c = arr[i - ch], pv[i], pv[i - ch]
                pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - c - c)
                arr[i] = (arr[i] + (a if pa <= pb and pa <= pc else (b if pb <= pc else c))) & 0xFF
            line = bytes(arr)
        out[y * stride:(y + 1) * stride] = line
        prev = line

    if color_type in (2, 6): return width, height, bytes(out[0::ch]), bytes(out[1::ch]), bytes(out[2::ch])
    if color_type in (0, 4): g = bytes(out[0::ch]); return width, height, g, g, g
    return width, height, bytes(palette[i * 3] for i in out), bytes(palette[i * 3 + 1] for i in out), bytes(palette[i * 3 + 2] for i in out)

def stats(path):
    w, h, r_b, g_b, b_b = read_png(path)
    n = w * h
    if n == 0:
        return {'file': path, 'size': '0x0', 'meanLuminance': 0.0, 'nearBlackPct': 0.0, 'brightPct': 0.0, 'artBox': None, 'colourBuckets': 0, 'topColours': []}
    mean_lum = round((0.2126 * sum(r_b) + 0.7152 * sum(g_b) + 0.0722 * sum(b_b)) / n, 2)
    colours = Counter(zip(r_b.translate(SHIFT5), g_b.translate(SHIFT5), b_b.translate(SHIFT5)))
    near_black = bright = max_x = max_y = 0
    max_x = max_y = -1
    min_x, min_y = w, h
    for y in range(h):
        off = y * w
        row_has_bright = False
        for x, (r, g, b) in enumerate(zip(r_b[off:off + w], g_b[off:off + w], b_b[off:off + w])):
            if g > 33 or (0.2126 * r + 0.7152 * g + 0.0722 * b) > 24:
                bright += 1; row_has_bright = True
                if x < min_x: min_x = x
                if x > max_x: max_x = x
            elif g <= 16 and (0.2126 * r + 0.7152 * g + 0.0722 * b) < 12:
                near_black += 1
        if row_has_bright:
            if y < min_y: min_y = y
            max_y = y
    box = [min_x, min_y, max_x - min_x + 1, max_y - min_y + 1] if max_x >= 0 else None
    return {
        'file': path, 'size': f'{w}x{h}', 'meanLuminance': mean_lum,
        'nearBlackPct': round(near_black / n * 100, 2), 'brightPct': round(bright / n * 100, 2),
        'artBox': box, 'colourBuckets': len(colours),
        'topColours': [{'hex': '#%02x%02x%02x' % (k[0] << 3, k[1] << 3, k[2] << 3), 'pct': round(c / n * 100, 2)} for k, c in colours.most_common(5)],
    }

if __name__ == '__main__':
    for path in sys.argv[1:]: print(json.dumps(stats(path), indent=2))
