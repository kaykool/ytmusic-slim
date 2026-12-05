import { launchBrave, freshPage, makeChecker } from './browser.js';

const CONTROL = `(async () => {
  const make = (draw) => { const c = document.createElement('canvas'); c.width = c.height = 400; draw(c.getContext('2d', { willReadFrequently: true }), 400, 400); return c; };
  const fillNoise = (ctx, w, h, seed) => {
    const img = ctx.createImageData(w, h);
    for (let i = 0, s = seed; i < img.data.length; i += 4) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      img.data[i] = s & 255; img.data[i + 1] = (s >> 8) & 255; img.data[i + 2] = (s >> 16) & 255; img.data[i + 3] = 255;
    }
    return img;
  };
  const measure = (canvas) => {
    const { data } = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height);
    const W = canvas.width, H = canvas.height, total = W * H;
    let bright = 0, minX = W, minY = H, maxX = -1, maxY = -1;
    for (let i = 0, p = 0; i < data.length; i += 4, p++) {
      const l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2], x = p % W, y = (p / W) | 0;
      if (l > 24) { bright++; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
    }
    const box = maxX >= 0 ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } : null, distinct = new Set();
    if (box) for (let y = box.y; y < box.y + box.h; y += 3) for (let x = box.x; x < box.x + box.w; x += 3) {
      const i = (y * W + x) * 4;
      distinct.add(((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4));
    }
    return { brightPct: +((bright / total) * 100).toFixed(2), artBox: box, distinctColorsSampled: distinct.size };
  };
  const cases = {
    pureBlack: measure(make((ctx, w, h) => { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h); })),
    centredArt: measure(make((ctx, w, h) => {
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 60; i++) { ctx.fillStyle = 'hsl(' + (i * 6) + ', 80%, 55%)'; ctx.fillRect(60 + i, 60 + i, 280 - 2 * i, 280 - 2 * i); }
    })),
    fullFrame: measure(make((ctx, w, h) => ctx.putImageData(fillNoise(ctx, w, h, 12345), 0, 0))),
    offCentreArt: measure(make((ctx, w, h) => { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h); ctx.putImageData(fillNoise(ctx, 160, 160, 999), 20, 20); })),
  };
  const artPresent = (m) => !!(m.artBox && m.brightPct > 1 && m.distinctColorsSampled > 20);
  const centred = (m) => m.artBox ? Math.abs(m.artBox.x + m.artBox.w / 2 - 200) < 20 && Math.abs(m.artBox.y + m.artBox.h / 2 - 200) < 20 : false;
  return {
    cases,
    verdicts: {
      pureBlack_artPresent: artPresent(cases.pureBlack), centredArt_artPresent: artPresent(cases.centredArt), centredArt_centred: centred(cases.centredArt),
      fullFrame_artPresent: artPresent(cases.fullFrame), offCentreArt_artPresent: artPresent(cases.offCentreArt), offCentreArt_centred: centred(cases.offCentreArt),
    },
  };
})()`;

const browser = await launchBrave({ extensionDir: null });
let out, page;
try { page = await freshPage(browser); await page.goto('about:blank'); out = await page.evaluate(CONTROL); }
finally { await page?.close().catch(() => {}); await browser.close().catch(() => {}); }

console.log(JSON.stringify(out, null, 2));
const { check, failed } = makeChecker();
console.log('\n-- control results --');
check(out.verdicts.pureBlack_artPresent === false, 'black frame reports no art');
check(out.verdicts.centredArt_artPresent === true, 'centred art is detected');
check(out.verdicts.centredArt_centred === true, 'centred art reads as centred');
check(out.verdicts.fullFrame_artPresent === true, 'full-frame video is detected');
check(out.verdicts.offCentreArt_artPresent === true, 'off-centre art is detected');
check(out.verdicts.offCentreArt_centred === false, 'off-centre art is NOT reported centred');
console.log(failed.length ? `\nCONTROL FAILED (${failed.length})` : '\nCONTROL PASSED: analyzer separates art from absence');
if (failed.length) process.exit(1);
