import { EXT_DIR, makeChecker, launchBrave, freshPage, openAndPlay } from './browser.js';

const URL_ = process.argv.find((a) => a.startsWith('http')) || 'https://music.youtube.com/watch?v=9bZkp7q19f0';
const INSPECT = `(() => {
  const cs = (el) => el ? getComputedStyle(el) : null;
  const desc = (e) => e ? e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') : null;
  const songVideo = document.querySelector('#song-video'), si = cs(document.querySelector('#song-image'));
  const art = document.querySelector('#song-image img#img') || document.querySelector('#song-image #thumbnail img');
  const queueItems = [...document.querySelectorAll('ytmusic-player-queue-item')];
  const overlays = queueItems.map((it) => it.querySelector('ytmusic-background-overlay-renderer#background')).filter(Boolean);
  const blurUsers = [];
  for (const el of document.querySelectorAll('*')) {
    const v = cs(el).backdropFilter;
    if (v && v !== 'none') blurUsers.push({ d: desc(el), v, inPlayerPage: !!el.closest('ytmusic-player-page') });
  }
  return {
    songVideo: songVideo ? cs(songVideo).display : null, songVideoExists: !!songVideo,
    songImage: si ? { display: si.display, background: si.backgroundColor, visibility: si.visibility, opacity: si.opacity } : null,
    art: art ? { natural: art.naturalWidth + 'x' + art.naturalHeight, isReal: art.naturalWidth > 2 && art.naturalHeight > 2, srcKind: art.src.startsWith('data:') ? 'data-uri(placeholder)' : 'remote', maxWidth: cs(art).maxWidth, maxHeight: cs(art).maxHeight, objectFit: cs(art).objectFit, rendered: Math.round(art.getBoundingClientRect().width) + 'x' + Math.round(art.getBoundingClientRect().height) } : null,
    attribute: document.documentElement.getAttribute('data-ytm-audio-only'),
    queue: { items: queueItems.length, overlays: overlays.length, hidden: overlays.filter((o) => cs(o).display === 'none').length, sampleDisplay: overlays.length ? cs(overlays[0]).display : null },
    blurUsers: { count: blurUsers.length, inPlayerPage: blurUsers.filter((b) => b.inPlayerPage).length, samples: blurUsers.slice(0, 4) },
    willChange: [...document.querySelectorAll('ytmusic-player-page, ytmusic-player')].map((el) => desc(el) + '=' + cs(el).willChange),
  };
})()`;

const PROBE = (classes) => `(() => {
  const results = { injected: {}, unscoped: {} }, made = [];
  for (const cls of ${JSON.stringify(classes)}) {
    const el = document.createElement('div');
    el.className = cls;
    document.body.appendChild(el);
    made.push([cls, el]);
    results.injected[cls] = getComputedStyle(el).display;
  }
  const html = document.documentElement, had = html.getAttribute('data-ytm-audio-only');
  html.removeAttribute('data-ytm-audio-only');
  const songVideo = document.querySelector('#song-video');
  results.unscoped.songVideoAfterRemoval = songVideo ? getComputedStyle(songVideo).display : null;
  results.unscoped.ambientAfterRemoval = made.length ? getComputedStyle(made[0][1]).display : null;
  if (had !== null) html.setAttribute('data-ytm-audio-only', had);
  for (const [, el] of made) el.remove();
  return results;
})()`;

const browser = await launchBrave({ extensionDir: EXT_DIR });
let data, probes, page;
try {
  page = await freshPage(browser);
  await openAndPlay(page, URL_);
  await new Promise((r) => setTimeout(r, 9000));
  data = await page.evaluate(INSPECT);
  probes = await page.evaluate(PROBE(['immersive-background']));
  await new Promise((r) => setTimeout(r, 300));
  data.afterProbe = await page.evaluate(`(() => {
    const ov = document.querySelector('ytmusic-player-queue-item ytmusic-background-overlay-renderer#background');
    return { queueOverlay: ov ? getComputedStyle(ov).display : null, attr: document.documentElement.getAttribute('data-ytm-audio-only') };
  })()`);
} finally { await page?.close().catch(() => {}); await browser.close().catch(() => {}); }

console.log(JSON.stringify({ ...data, probes }, null, 2));
const { check, failed } = makeChecker();
console.log('\n-- css behavior --');
check(data.songVideoExists, 'the video container the stylesheet targets exists', '#song-video present');
check(data.songVideo === 'none', 'video container is hidden', `#song-video display=${data.songVideo}`);
check(!!data.songImage, 'the song-image host exists');
check(data.songImage?.display === 'flex', 'song image is a flex container', `display=${data.songImage?.display}`);
check(data.songImage?.background === 'rgb(0, 0, 0)', 'song image background is pure black', `background=${data.songImage?.background}`);
check(data.songImage?.opacity === '1', 'song image is fully opaque', `opacity=${data.songImage?.opacity}`);
check(!!data.art, 'an album art image is present');
check(data.art?.isReal === true, 'the album art image is real artwork', `natural=${data.art?.natural} src=${data.art?.srcKind} rendered=${data.art?.rendered}`);
check(data.art?.objectFit === 'contain', 'album art is aspect-fitted', `object-fit=${data.art?.objectFit}`);
check(data.art?.maxWidth === '100%' && data.art?.maxHeight === '100%', 'album art is bounded by its container', `max-width=${data.art?.maxWidth} max-height=${data.art?.maxHeight}`);
check(data.queue?.overlays > 0, 'CONTROL page has queue item background overlays', `${data.queue?.overlays} overlays in ${data.queue?.items} items`);
check(data.queue?.hidden === 0, 'queue item overlays are NOT hidden', `hidden=${data.queue?.hidden}/${data.queue?.overlays}`);
check(data.blurUsers?.inPlayerPage === 0, 'no backdrop-filter blur remains in the player page', `inPlayerPage=${data.blurUsers?.inPlayerPage}`);
check(data.blurUsers?.count === 0, 'no backdrop-filter blur remains on the page', `total=${data.blurUsers?.count}`);
check(Array.isArray(data.willChange) && data.willChange.length > 0, 'CONTROL will-change targets exist', JSON.stringify(data.willChange));
check(data.willChange?.every((w) => w.endsWith('=auto')), 'player page will-change is released', JSON.stringify(data.willChange));
check(data.attribute === 'true', 'the opt-in attribute is set', `data-ytm-audio-only=${data.attribute}`);
check(probes.unscoped.songVideoAfterRemoval !== 'none', 'removing the attribute releases the video container', `#song-video display=${probes.unscoped.songVideoAfterRemoval}`);
check(['block', 'flex', 'inline'].includes(data.afterProbe?.queueOverlay), 'queue overlay survives probe and restore', `display=${data.afterProbe?.queueOverlay}`);
check(probes.injected['immersive-background'] === 'none', 'injected .immersive-background is suppressed', `display=${probes.injected['immersive-background']}`);
check(probes.unscoped.ambientAfterRemoval !== 'none', 'removing attribute releases ambient rule', `display=${probes.unscoped.ambientAfterRemoval}`);
console.log(`\n=== ${failed.length ? failed.length + ' FAILED' : 'css gate green'} ===`);
if (failed.length) process.exit(1);
