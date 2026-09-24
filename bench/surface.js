#!/usr/bin/env bun
// CORRECTED visual measurement of the player surface.
//
// An earlier version clipped with a box from getBoundingClientRect() (viewport
// relative) while CDP's clip is DOCUMENT relative, so the numbers were not
// trustworthy: the same configuration measured 99.6% #707070 in one run and
// 99.8% #000000 in another. This version scrolls the player into view, converts
// the box to document coordinates explicitly, and records both the raw box and
// the geometry sanity checks so the frame can be validated rather than assumed.
//
// The baseline run doubles as a positive control: a playing video must measure as
// photographic (hundreds of colour buckets). If it does not, the capture is wrong.
//
// Usage: bun run bench/surface.js [url]
import fs from 'node:fs';
import path from 'node:path';
import { launchBrave } from './browser.js';

const EXT_DIR = path.resolve(import.meta.dir, '..', 'extension');
const OUT = path.resolve(import.meta.dir, '..', '.scratch', 'audit');
const URL_ = process.argv[2] || 'https://music.youtube.com/watch?v=9bZkp7q19f0';

const GEOM = `(() => {
  const el = document.querySelector('ytmusic-player');
  if (!el) return null;
  el.scrollIntoView({ block: 'center', inline: 'center' });
  const r = el.getBoundingClientRect();
  return {
    rect: { x: r.x, y: r.y, w: r.width, h: r.height },
    scrollX: window.scrollX, scrollY: window.scrollY,
    innerW: window.innerWidth, innerH: window.innerHeight,
    dpr: window.devicePixelRatio,
    // Document-relative box for CDP clip.
    docBox: {
      x: Math.round(r.x + window.scrollX),
      y: Math.round(r.y + window.scrollY),
      width: Math.round(r.width),
      height: Math.round(r.height),
    },
    fullyInViewport: r.x >= 0 && r.y >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight,
    playerOpacity: getComputedStyle(el).opacity,
    playerBg: getComputedStyle(el).backgroundColor,
  };
})()`;

// Same metric shape as before, but reported alongside the decoded frame size so a
// mis-sized capture is obvious instead of silently producing a flat reading.
const METRICS = (dataUrl) => `(async () => {
  const img = new Image();
  img.src = ${JSON.stringify(dataUrl)};
  await img.decode();
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const { data } = ctx.getImageData(0, 0, c.width, c.height);
  const W = c.width, H = c.height;
  let sum = 0; const buckets = new Map();
  for (let i = 0; i < data.length; i += 4) {
    sum += 0.2126*data[i] + 0.7152*data[i+1] + 0.0722*data[i+2];
    const k = ((data[i]>>3)<<10)|((data[i+1]>>3)<<5)|(data[i+2]>>3);
    buckets.set(k, (buckets.get(k)||0)+1);
  }
  const top = [...buckets.entries()].sort((a,b)=>b[1]-a[1]).slice(0,4).map(([k,n]) => {
    const r=((k>>10)&31)<<3, g=((k>>5)&31)<<3, b=(k&31)<<3;
    return { hex: '#'+[r,g,b].map(v=>v.toString(16).padStart(2,'0')).join(''), pct: +((n/(W*H))*100).toFixed(2) };
  });
  const topPct = top.length ? top[0].pct : 0;
  return { decoded: W+'x'+H, meanLuminance: +(sum/(W*H)).toFixed(2), colourBuckets: buckets.size, topColours: top, dominantPct: topPct };
})()`;

async function run({ withExtension, tag }) {
  const browser = await launchBrave({ extensionDir: withExtension ? EXT_DIR : null });
  try {
    const pages = await browser.pages();
    const page = pages[0] || (await browser.newPage());
    await page.setViewport({ width: 1280, height: 900 });
    await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('video, audio', { timeout: 60000 });
    await page
      .waitForFunction(() => {
        const el = document.querySelector('video, audio');
        if (!el) return false;
        if (el.paused) el.play().catch(() => {});
        return el.readyState >= 2 && !el.paused;
      }, { timeout: 45000, polling: 500 })
      .catch(() => {});
    await new Promise((r) => setTimeout(r, 10000));

    const geom = await page.evaluate(GEOM);
    if (!geom) return { mode: tag, error: 'no ytmusic-player' };

    // Capture the EXACT element region. Puppeteer's element screenshot resolves the
    // box against the live layout, which avoids the viewport/document mismatch.
    const handle = await page.$('ytmusic-player');
    fs.mkdirSync(OUT, { recursive: true });
    const file = path.join(OUT, `surface-${tag}.png`);
    const shot = await handle.screenshot({ encoding: 'base64' });
    fs.writeFileSync(file, Buffer.from(shot, 'base64'));
    const metrics = await page.evaluate(METRICS(`data:image/png;base64,${shot}`));

    const state = await page.evaluate(`(() => {
      const img = document.querySelector('#song-image img#img, #song-image #thumbnail img');
      const el = document.querySelector('video, audio');
      return {
        mediaTag: el ? el.tagName : null,
        playhead: el ? +el.currentTime.toFixed(2) : null,
        artImgNatural: img ? img.naturalWidth + 'x' + img.naturalHeight : null,
        artImgSrcKind: img ? (img.src.startsWith('data:') ? 'data-uri' : 'remote') : null,
        artImgIsReal: img ? (img.naturalWidth > 2 && img.naturalHeight > 2) : null,
      };
    })()`);
    return { mode: tag, geom, metrics, state, screenshot: file };
  } finally {
    await browser.close().catch(() => {});
  }
}

const baseline = await run({ withExtension: false, tag: 'baseline' });
const extension = await run({ withExtension: true, tag: 'extension' });

console.log(JSON.stringify({ baseline, extension }, null, 2));

console.log('\n-- geometry sanity --');
for (const r of [baseline, extension]) {
  const g = r.geom || {};
  const m = r.metrics || {};
  console.log(`${r.mode}: rect=${g.rect ? `${Math.round(g.rect.w)}x${Math.round(g.rect.h)}` : '?'} inViewport=${g.fullyInViewport} decoded=${m.decoded} opacity=${g.playerOpacity} bg=${g.playerBg}`);
}

console.log('\n-- verdicts --');
const checks = [
  ['baseline video frame is photographic (>300 colour buckets)', (baseline.metrics?.colourBuckets ?? 0) > 300],
  ['baseline capture is a real frame (mean luminance > 40)', (baseline.metrics?.meanLuminance ?? 0) > 40],
  ['extension art image is a real image, not a 1x1 placeholder', extension.state?.artImgIsReal === true],
  ['extension player surface is predominantly one flat colour (>95%)', (extension.metrics?.dominantPct ?? 0) > 95],
];
let failed = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failed++;
}
process.exit(failed ? 1 : 0);
