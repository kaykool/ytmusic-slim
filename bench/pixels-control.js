#!/usr/bin/env bun
// Control for the pixel analyzer.
//
// A measurement that reports "no album art" is worthless unless the same code
// reports "album art present" when art IS there. This renders synthetic frames
// with known content and asserts the analyzer separates them.
//
// If this control fails, every pixel conclusion in the audit is void.
//
// Usage: bun run bench/pixels-control.js   (no network, no extension)
import { launchBrave } from './browser.js';

// Synthetic frames drawn in-page, then measured by the SAME metric the audit uses.
const CONTROL = `(async () => {
  const make = (draw) => {
    const c = document.createElement('canvas');
    c.width = 400; c.height = 400;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    draw(ctx, 400, 400);
    return c;
  };

  const measure = (canvas) => {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const W = canvas.width, H = canvas.height;
    let nearBlack = 0, sumLum = 0, bright = 0;
    let minX = W, minY = H, maxX = -1, maxY = -1;
    for (let i = 0, p = 0; i < data.length; i += 4, p++) {
      const l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      sumLum += l;
      if (l < 12) nearBlack++;
      const x = p % W, y = (p / W) | 0;
      if (l > 24) { bright++; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
    }
    const total = W * H;
    const box = maxX >= 0 ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } : null;
    const distinct = new Set();
    if (box) for (let y = box.y; y < box.y + box.h; y += 3) for (let x = box.x; x < box.x + box.w; x += 3) {
      const i = (y * W + x) * 4;
      distinct.add(((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4));
    }
    return {
      meanLuminance: +(sumLum / total).toFixed(2),
      nearBlackPct: +((nearBlack / total) * 100).toFixed(2),
      brightPct: +((bright / total) * 100).toFixed(2),
      artBox: box,
      distinctColorsSampled: distinct.size,
    };
  };

  const cases = {};

  // 1. Pure black: must report art ABSENT.
  cases.pureBlack = measure(make((ctx, w, h) => { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h); }));

  // 2. Colourful centred square (what the claim promises): must report art PRESENT.
  cases.centredArt = measure(make((ctx, w, h) => {
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 60; i++) {
      ctx.fillStyle = 'hsl(' + (i * 6) + ', 80%, 55%)';
      ctx.fillRect(60 + i, 60 + i, 280 - 2 * i, 280 - 2 * i);
    }
  }));

  // 3. Full-frame photo-like noise (baseline video): must report art PRESENT and huge.
  cases.fullFrame = measure(make((ctx, w, h) => {
    const img = ctx.createImageData(w, h);
    let s = 12345;
    for (let i = 0; i < img.data.length; i += 4) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      img.data[i] = s & 255; img.data[i + 1] = (s >> 8) & 255; img.data[i + 2] = (s >> 16) & 255; img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }));

  // 4. Off-centre art: must report art PRESENT but NOT centred. The patch is
  //    noise-filled so this case isolates the CENTRING logic, not the colour-
  //    variety threshold (an earlier version used nested solid rects, which fell
  //    below the variety threshold and made this control fail on the wrong axis).
  cases.offCentreArt = measure(make((ctx, w, h) => {
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);
    const img = ctx.createImageData(160, 160);
    let s = 999;
    for (let i = 0; i < img.data.length; i += 4) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      img.data[i] = s & 255; img.data[i + 1] = (s >> 8) & 255; img.data[i + 2] = (s >> 16) & 255; img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 20, 20);
  }));

  // Verdicts derived from the metric, exactly as the audit derives them.
  const artPresent = (m) => !!(m.artBox && m.brightPct > 1 && m.distinctColorsSampled > 20);
  const centred = (m) => {
    if (!m.artBox) return false;
    const dx = Math.abs((m.artBox.x + m.artBox.w / 2) - 200);
    const dy = Math.abs((m.artBox.y + m.artBox.h / 2) - 200);
    return dx < 20 && dy < 20;
  };

  return {
    cases,
    verdicts: {
      pureBlack_artPresent: artPresent(cases.pureBlack),
      centredArt_artPresent: artPresent(cases.centredArt),
      centredArt_centred: centred(cases.centredArt),
      fullFrame_artPresent: artPresent(cases.fullFrame),
      offCentreArt_artPresent: artPresent(cases.offCentreArt),
      offCentreArt_centred: centred(cases.offCentreArt),
    },
  };
})()`;

const browser = await launchBrave({ extensionDir: null });
let out;
try {
  const pages = await browser.pages();
  const page = pages[0] || (await browser.newPage());
  await page.goto('about:blank');
  out = await page.evaluate(CONTROL);
} finally {
  await browser.close().catch(() => {});
}

console.log(JSON.stringify(out, null, 2));

// The analyzer must PASS the positive controls and FAIL the negative ones.
const checks = [
  ['black frame reports no art', out.verdicts.pureBlack_artPresent === false],
  ['centred art is detected', out.verdicts.centredArt_artPresent === true],
  ['centred art reads as centred', out.verdicts.centredArt_centred === true],
  ['full-frame video is detected', out.verdicts.fullFrame_artPresent === true],
  ['off-centre art is detected', out.verdicts.offCentreArt_artPresent === true],
  ['off-centre art is NOT reported centred', out.verdicts.offCentreArt_centred === false],
];

console.log('\n-- control results --');
let failed = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failed++;
}
console.log(failed ? `\nCONTROL FAILED (${failed})` : '\nCONTROL PASSED: analyzer separates art from absence');
process.exit(failed ? 1 : 0);
