#!/usr/bin/env bun
// Behavioral CSS gate.
//
// A validity check is not enough: every selector in a broken stylesheet still
// PARSES, and a rule rewritten to a class that never matches keeps "100% of
// selectors valid" while the feature silently stops working. This gate asserts
// COMPUTED STYLE and real behaviour on a live YouTube Music page instead.
//
// It also guards the opposite failure, which the shipped stylesheet had: a rule
// that over-matches. `ytmusic-player-page #background` was written to kill the
// ambient layer, but on the live page it matched 51
// `ytmusic-background-overlay-renderer#background` elements inside QUEUE items and
// set them to `display:none`, removing the queue thumbnail overlay. That is a
// regression the extension caused, so it is asserted against here.
//
// Usage: bun run bench/verify-css.js [url]
import path from 'node:path';
import { launchBrave } from './browser.js';

const EXT_DIR = path.resolve(import.meta.dir, '..', 'extension');
const URL_ = process.argv.find((a) => a.startsWith('http')) || 'https://music.youtube.com/watch?v=9bZkp7q19f0';

// Probes for rules whose live targets are absent or gated, so the rule is still
// exercised. Each probe is a class/id the shipped stylesheet names.
const INSPECT = `(() => {
  const out = {};
  const cs = (el) => el ? getComputedStyle(el) : null;
  const desc = (e) => e ? e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') : null;

  // --- video suppression
  const songVideo = document.querySelector('#song-video');
  out.songVideo = songVideo ? cs(songVideo).display : null;
  out.songVideoExists = !!songVideo;
  const media = document.querySelector('video, audio');
  out.mediaTag = media ? media.tagName : null;

  // --- album art presentation
  const songImage = document.querySelector('#song-image');
  const si = cs(songImage);
  out.songImage = si ? { display: si.display, background: si.backgroundColor, visibility: si.visibility, opacity: si.opacity } : null;
  const art = document.querySelector('#song-image img#img, #song-image #thumbnail img');
  out.art = art ? {
    natural: art.naturalWidth + 'x' + art.naturalHeight,
    isReal: art.naturalWidth > 2 && art.naturalHeight > 2,
    srcKind: art.src.startsWith('data:') ? 'data-uri(placeholder)' : 'remote',
    maxWidth: cs(art).maxWidth, maxHeight: cs(art).maxHeight, objectFit: cs(art).objectFit,
    rendered: Math.round(art.getBoundingClientRect().width) + 'x' + Math.round(art.getBoundingClientRect().height),
  } : null;
  out.attribute = document.documentElement.getAttribute('data-ytm-audio-only');

  // --- REGRESSION GUARD: queue item overlays must stay visible.
  // These are ytmusic-background-overlay-renderer#background nodes inside queue
  // items. The old ambient rule matched them and hid them.
  const queueItems = [...document.querySelectorAll('ytmusic-player-queue-item')];
  const overlays = queueItems
    .map((it) => it.querySelector('ytmusic-background-overlay-renderer#background'))
    .filter(Boolean);
  out.queue = {
    items: queueItems.length,
    overlays: overlays.length,
    hidden: overlays.filter((o) => cs(o).display === 'none').length,
    sampleDisplay: overlays.length ? cs(overlays[0]).display : null,
    sampleBgImage: overlays.length ? cs(overlays[0]).backgroundImage.slice(0, 60) : null,
  };

  // --- ambient: the real immersive layer must be hidden IF it is the ambient one,
  // and the rule must not reach unrelated elements.
  const immersive = document.querySelector('#background.immersive-background');
  out.immersive = immersive ? { display: cs(immersive).display, rect: Math.round(immersive.getBoundingClientRect().width) + 'x' + Math.round(immersive.getBoundingClientRect().height) } : null;

  // --- backdrop-filter neutralisation
  const blurUsers = [];
  for (const el of document.querySelectorAll('*')) {
    const v = cs(el).backdropFilter;
    if (v && v !== 'none') blurUsers.push({ d: desc(el), v, inPlayerPage: !!el.closest('ytmusic-player-page') });
  }
  out.blurUsers = { count: blurUsers.length, inPlayerPage: blurUsers.filter((b) => b.inPlayerPage).length, samples: blurUsers.slice(0, 4) };

  // --- will-change release
  out.willChange = [...document.querySelectorAll('ytmusic-player-page, ytmusic-player')]
    .map((el) => desc(el) + '=' + cs(el).willChange);

  out.elementCount = document.getElementsByTagName('*').length;
  return out;
})()`;

// Probe rules that have no live target, and prove the attribute scoping: with the
// attribute removed, no suppression rule may apply.
//
// The probe uses `.immersive-background`, which is what ambient means in current
// YouTube Music builds. The legacy ids (`#blurred-background` and friends) are
// deliberately NOT probed here: they match nothing on any live page and were
// removed from the stylesheet, so asserting them would be asserting dead code.
const PROBE = (classes) => `(() => {
  const results = { injected: {}, unscoped: {} };
  const made = [];
  for (const cls of ${JSON.stringify(classes)}) {
    const el = document.createElement('div');
    el.className = cls;
    document.body.appendChild(el);
    made.push([cls, el]);
  }
  for (const [cls, el] of made) {
    results.injected[cls] = getComputedStyle(el).display;
  }
  // Remove the opt-in attribute: every scoped rule must stop applying.
  const html = document.documentElement;
  const had = html.getAttribute('data-ytm-audio-only');
  html.removeAttribute('data-ytm-audio-only');
  const songVideo = document.querySelector('#song-video');
  results.unscoped.songVideoAfterRemoval = songVideo ? getComputedStyle(songVideo).display : null;
  // The ambient rule must ALSO be scoped: removing the attribute must release an
  // injected ambient element, proving the rule is opt-in rather than global.
  results.unscoped.ambientAfterRemoval = made.length ? getComputedStyle(made[0][1]).display : null;
  // A queue overlay must never be hidden by the ambient rule, attribute or not.
  const ov = document.querySelector('ytmusic-player-queue-item ytmusic-background-overlay-renderer#background');
  results.unscoped.queueOverlayAfterRemoval = ov ? getComputedStyle(ov).display : null;
  if (had !== null) html.setAttribute('data-ytm-audio-only', had);
  for (const [, el] of made) el.remove();
  return results;
})()`;

const PROBE_CLASSES = ['immersive-background'];

const browser = await launchBrave({ extensionDir: EXT_DIR });
let data;
let probes;
try {
  const pages = await browser.pages();
  const page = pages[0] || (await browser.newPage());
  await page.setViewport({ width: 1280, height: 900 });
  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('video, audio', { timeout: 60000 });
  await page.waitForFunction(() => {
    const el = document.querySelector('video, audio');
    if (!el) return false;
    if (el.paused) el.play().catch(() => {});
    return el.readyState >= 2 && !el.paused;
  }, { timeout: 45000, polling: 500 }).catch(() => {});
  await new Promise((r) => setTimeout(r, 9000));
  data = await page.evaluate(INSPECT);
  probes = await page.evaluate(PROBE(PROBE_CLASSES));
  // Re-read the queue after the probe restored the attribute.
  await new Promise((r) => setTimeout(r, 300));
  data.afterProbe = await page.evaluate(`(() => {
    const ov = document.querySelector('ytmusic-player-queue-item ytmusic-background-overlay-renderer#background');
    const sv = document.querySelector('#song-video');
    return { queueOverlay: ov ? getComputedStyle(ov).display : null, songVideo: sv ? getComputedStyle(sv).display : null, attr: document.documentElement.getAttribute('data-ytm-audio-only') };
  })()`);
} finally {
  await browser.close().catch(() => {});
}

console.log(JSON.stringify({ ...data, probes }, null, 2));

const failed = [];
function check(ok, label, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ' :: ' + detail : ''}`);
  if (!ok) failed.push(label);
}

console.log('\n-- css behavior --');

// Feature 1: video suppression.
check(data.songVideoExists, 'the video container the stylesheet targets exists', `#song-video present`);
check(data.songVideo === 'none', 'video container is hidden', `#song-video display=${data.songVideo}`);

// Feature 2: album art presentation. This asserts the FEATURE, not just the CSS:
// the strongest CSS cannot make a 1x1 placeholder into album art.
check(!!data.songImage, 'the song-image host exists');
check(data.songImage?.display === 'flex', 'song image is a flex container', `display=${data.songImage?.display}`);
check(
  data.songImage?.background === 'rgb(0, 0, 0)',
  'song image background is pure black',
  `background=${data.songImage?.background}`
);
check(data.songImage?.opacity === '1', 'song image is fully opaque', `opacity=${data.songImage?.opacity}`);
check(!!data.art, 'an album art image is present');
check(data.art?.isReal === true, 'the album art image is real artwork, not the placeholder', `natural=${data.art?.natural} src=${data.art?.srcKind} rendered=${data.art?.rendered}`);
check(data.art?.objectFit === 'contain', 'album art is aspect-fit', `object-fit=${data.art?.objectFit}`);

// Feature 3: ambient suppression must not reach queue items (the regression).
check(data.queue?.overlays > 0, 'CONTROL the page has queue item background overlays to protect', `${data.queue?.overlays} overlays in ${data.queue?.items} items`);
check(
  data.queue?.hidden === 0,
  'queue item overlays are NOT hidden',
  `hidden=${data.queue?.hidden}/${data.queue?.overlays} sampleDisplay=${data.queue?.sampleDisplay}`
);

// Feature 4: backdrop blur neutralised.
check(data.blurUsers?.inPlayerPage === 0, 'no backdrop-filter blur remains in the player page', `inPlayerPage=${data.blurUsers?.inPlayerPage}`);
check(data.blurUsers?.count === 0, 'no backdrop-filter blur remains on the page', `total=${data.blurUsers?.count} ${JSON.stringify(data.blurUsers?.samples)}`);

// Feature 6: the compositing layer is actually released.
// This value was collected from the start but never asserted, so removing the
// will-change rule survived every gate. $player-page carries
// `will-change: transform` in the shipped app, so this is a real assertion.
check(
  Array.isArray(data.willChange) && data.willChange.length > 0,
  'CONTROL the will-change targets exist on the page',
  JSON.stringify(data.willChange)
);
check(
  data.willChange?.every((w) => w.endsWith('=auto')),
  'player page will-change is released (no promoted compositing layer)',
  JSON.stringify(data.willChange)
);

// Feature 7: the album art must be fitted, not stretched or cropped.
check(data.art?.objectFit === 'contain', 'album art is aspect-fitted', `object-fit=${data.art?.objectFit}`);
check(
  data.art?.maxWidth === '100%' && data.art?.maxHeight === '100%',
  'album art is bounded by its container',
  `max-width=${data.art?.maxWidth} max-height=${data.art?.maxHeight}`
);

// Feature 5: attribute scoping. With the opt-in attribute removed, nothing applies.
check(data.attribute === 'true', 'the opt-in attribute is set', `data-ytm-audio-only=${data.attribute}`);
check(
  probes.unscoped.songVideoAfterRemoval !== 'none',
  'removing the attribute releases the video container (rules are scoped, not global)',
  `#song-video display=${probes.unscoped.songVideoAfterRemoval}`
);
check(
  data.afterProbe?.queueOverlay === 'block' || data.afterProbe?.queueOverlay === 'flex' || data.afterProbe?.queueOverlay === 'inline',
  'queue overlay survives the probe and attribute restore',
  `display=${data.afterProbe?.queueOverlay} attr=${data.afterProbe?.attr}`
);

// Probe-driven rule exercises: injected elements named by the shipped rules.
check(
  probes.injected['immersive-background'] === 'none',
  'an injected .immersive-background is suppressed (ambient rule reachable)',
  `display=${probes.injected['immersive-background']}`
);
check(
  probes.unscoped.ambientAfterRemoval !== 'none',
  'removing the attribute releases the ambient rule (it is scoped, not global)',
  `display=${probes.unscoped.ambientAfterRemoval}`
);

console.log(`\n=== ${failed.length ? failed.length + ' FAILED' : 'css gate green'} ===`);
if (failed.length) {
  for (const f of failed) console.log('  FAIL: ' + f);
  process.exit(1);
}
