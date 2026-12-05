import { describe, expect, test, beforeEach } from 'bun:test';
import { runInject, makeSongImageNodes, resetObservers, ElementShim, Img, flush } from './shim.js';

const REAL_ART = 'https://i.ytimg.com/vi/abcd1234/hqdefault.jpg';
const SECOND = 'https://i.ytimg.com/vi/second00/hqdefault.jpg';
const PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
beforeEach(() => resetObservers());

describe('runtime guards and prototype hooks', () => {
  test('sets opt-in attribute and non-writable deviceIsAudioOnly on Object.prototype', () => {
    const { html, context } = runInject({ readyState: 'loading' });
    expect(html.getAttribute('data-ytm-audio-only')).toBe('true');
    const obj = context.Object.create({});
    expect(obj.deviceIsAudioOnly).toBe(true);
    obj.deviceIsAudioOnly = false;
    expect(obj.deviceIsAudioOnly).toBe(true);
  });

  test('tolerates null documentElement at document_start and recovers on DOMContentLoaded', () => {
    const { nodes, mainImg } = makeSongImageNodes({ barSrc: REAL_ART, mainSrc: PLACEHOLDER });
    const { context, document, body, owner } = runInject({ readyState: 'loading', documentElement: null });
    expect(context.Object.create({}).deviceIsAudioOnly).toBe(true);
    expect(new context.MediaSource().addSourceBuffer('video/webm').constructor.name).toBe('MockSourceBuffer');
    const html = new ElementShim('html', { owner });
    owner.rootEl = html;
    owner.byTag.set('HTML', [html]);
    document.documentElement = html;
    html.appendChild(body);
    body.appendChild(nodes.songImage);
    body.appendChild(nodes.playerBar);
    document._fireDomContentLoaded();
    expect(html.getAttribute('data-ytm-audio-only')).toBe('true');
    expect(mainImg.src).toBe(REAL_ART);
  });

  test('double injection is idempotent', () => {
    const { context, reinject } = runInject({ readyState: 'interactive' });
    const firstFn = context.MediaSource.prototype.addSourceBuffer;
    reinject();
    expect(context.MediaSource.prototype.addSourceBuffer).toBe(firstFn);
  });
});

describe('syncAlbumArt', () => {
  test('copies real cover art into the song image when the bar art is ready', () => {
    const { nodes, mainImg } = makeSongImageNodes({ barSrc: REAL_ART, mainSrc: PLACEHOLDER });
    runInject({ nodes, readyState: 'interactive' });
    expect(mainImg.src).toBe(REAL_ART);
  });

  test('never writes a non-image URL (the empty-src page-URL trap)', () => {
    const { nodes, mainImg, barImg } = makeSongImageNodes({ barSrc: '', mainSrc: PLACEHOLDER });
    runInject({ nodes, readyState: 'interactive', url: 'https://music.youtube.com/watch?v=TEST' });
    expect(barImg.src).toBe('https://music.youtube.com/watch?v=TEST');
    expect(mainImg.src).not.toBe('https://music.youtube.com/watch?v=TEST');
    expect(mainImg.getAttribute('src') ?? '').not.toContain('music.youtube.com/watch');
  });

  test('re-syncs when the bar art arrives later', async () => {
    const { nodes, mainImg, barImg } = makeSongImageNodes({ barSrc: '', mainSrc: PLACEHOLDER });
    runInject({ nodes, readyState: 'loading' });
    barImg.setAttribute('src', REAL_ART);
    await flush();
    expect(mainImg.src).toBe(REAL_ART);
  });

  test('does not clobber real art that YouTube already rendered', () => {
    const existing = 'https://i.ytimg.com/vi/zzzz9999/hqdefault.jpg';
    const { nodes, mainImg } = makeSongImageNodes({ barSrc: REAL_ART, mainSrc: existing });
    runInject({ nodes, readyState: 'interactive' });
    expect(mainImg.src).toBe(existing);
  });

  test('tolerates missing player bar or missing song image', () => {
    const a = makeSongImageNodes({ barExists: false, mainSrc: PLACEHOLDER });
    expect(() => runInject({ nodes: a.nodes, readyState: 'interactive' })).not.toThrow();
    expect(a.mainImg.src).toBe(PLACEHOLDER);
    const b = makeSongImageNodes({ mainExists: false, barSrc: REAL_ART });
    expect(() => runInject({ nodes: b.nodes, readyState: 'interactive' })).not.toThrow();
  });

  test('batches same-tick track changes, refreshes written art directly, and drains self-mutations via takeRecords()', async () => {
    const { nodes, mainImg, barImg } = makeSongImageNodes({ barSrc: REAL_ART, mainSrc: PLACEHOLDER });
    const { observers } = runInject({ nodes, readyState: 'interactive' });
    expect(mainImg.src).toBe(REAL_ART);
    const songObs = observers.find((o) => o.targets.some((t) => t.target === nodes.songImage));
    let songCalls = 0;
    const orig = songObs.cb;
    songObs.cb = (...a) => { songCalls++; return orig(...a); };
    mainImg.setAttribute('src', PLACEHOLDER);
    barImg.setAttribute('src', SECOND);
    await flush();
    expect(mainImg.src).toBe(SECOND);
    expect(songCalls).toBe(1);
    barImg.setAttribute('src', REAL_ART);
    await flush();
    expect(mainImg.src).toBe(REAL_ART);
  });

  test('re-syncs when the page overwrites the cover with its placeholder', async () => {
    const { nodes, mainImg } = makeSongImageNodes({ barSrc: REAL_ART, mainSrc: PLACEHOLDER });
    runInject({ nodes, readyState: 'interactive' });
    expect(mainImg.src).toBe(REAL_ART);
    mainImg.setAttribute('src', PLACEHOLDER);
    await flush();
    expect(mainImg.src).toBe(REAL_ART);
  });

  test('does not depend on lifecycle events that never fire', async () => {
    const { nodes, mainImg, barImg } = makeSongImageNodes({ barSrc: '', mainSrc: PLACEHOLDER });
    const { document } = runInject({ nodes, readyState: 'loading' });
    for (const ev of ['yt-navigate-finish', 'yt-page-data-updated', 'state-navigateend']) document._emit(ev);
    expect(mainImg.src).toBe(PLACEHOLDER);
    barImg.setAttribute('src', REAL_ART);
    await flush();
    expect(mainImg.src).toBe(REAL_ART);
  });

  test('syncs when hosts are inserted dynamically and disconnects bootstrap', async () => {
    const { nodes, mainImg } = makeSongImageNodes({ barSrc: REAL_ART, mainSrc: PLACEHOLDER });
    const { body, observers } = runInject({ readyState: 'loading' });
    body.appendChild(nodes.songImage);
    await flush();
    expect(mainImg.src).toBe(PLACEHOLDER);
    body.appendChild(nodes.playerBar);
    await flush();
    expect(mainImg.src).toBe(REAL_ART);
    expect(observers.some((o) => o.disconnected)).toBe(true);
  });

  test('prefers .thumbnail-image-wrapper img over earlier unrelated img in player bar', () => {
    const { nodes, mainImg, playerBar } = makeSongImageNodes({ barSrc: REAL_ART, mainSrc: PLACEHOLDER });
    const badge = new Img({ className: 'badge' });
    badge.setAttribute('src', 'https://music.youtube.com/badge.png');
    playerBar.children.unshift(badge);
    badge.parentElement = playerBar;
    runInject({ nodes, readyState: 'interactive' });
    expect(mainImg.src).toBe(REAL_ART);
  });

  test('narrows bar observer from playerBar to .thumbnail-image-wrapper once inserted and ignores unrelated churn', async () => {
    const songImage = new ElementShim('div', { id: 'song-image' }), mainImg = new Img({ id: 'img' }), playerBar = new ElementShim('ytmusic-player-bar');
    mainImg.setAttribute('src', PLACEHOLDER);
    songImage.appendChild(mainImg);
    const { observers } = runInject({ nodes: { songImage, playerBar }, readyState: 'interactive' });
    const barObs = observers.find((o) => o.targets.some((t) => t.target === playerBar));
    expect(barObs).toBeDefined();
    const wrapper = new ElementShim('div', { className: 'thumbnail-image-wrapper' }), barImg = new Img({ className: 'image' });
    barImg.setAttribute('src', REAL_ART);
    wrapper.appendChild(barImg);
    playerBar.appendChild(wrapper);
    await flush();
    expect(mainImg.src).toBe(REAL_ART);
    expect(barObs.targets.some((t) => t.target === wrapper)).toBe(true);
    let calls = 0;
    const origCb = barObs.cb;
    barObs.cb = (...a) => { calls++; return origCb(...a); };
    const timer = new ElementShim('span', { className: 'time-info' });
    playerBar.appendChild(timer);
    playerBar.removeChild(timer);
    await flush();
    expect(calls).toBe(0);
    mainImg.setAttribute('src', PLACEHOLDER);
    barImg.setAttribute('src', SECOND);
    await flush();
    expect(calls).toBe(1);
    expect(mainImg.src).toBe(SECOND);
  });

  test('handles replaced img elements, #thumbnail img fallback, and host teardown recovery', async () => {
    const songImage = new ElementShim('div', { id: 'song-image' }), thumb = new ElementShim('yt-img-shadow', { id: 'thumbnail' }), fallbackImg = new Img();
    fallbackImg.setAttribute('src', PLACEHOLDER);
    thumb.appendChild(fallbackImg);
    songImage.appendChild(thumb);
    const playerBar = new ElementShim('ytmusic-player-bar'), wrapper = new ElementShim('div', { className: 'thumbnail-image-wrapper' }), barImg1 = new Img();
    barImg1.setAttribute('src', REAL_ART);
    wrapper.appendChild(barImg1);
    playerBar.appendChild(wrapper);
    const { body } = runInject({ nodes: { songImage, playerBar }, readyState: 'interactive' });
    expect(fallbackImg.src).toBe(REAL_ART);

    wrapper.removeChild(barImg1);
    const barImg2 = new Img();
    barImg2.setAttribute('src', SECOND);
    wrapper.appendChild(barImg2);
    fallbackImg.setAttribute('src', PLACEHOLDER);
    await flush();
    expect(fallbackImg.src).toBe(SECOND);

    body.removeChild(songImage);
    const nextSong = new ElementShim('div', { id: 'song-image' }), nextMain = new Img({ id: 'img' });
    nextMain.setAttribute('src', PLACEHOLDER);
    nextSong.appendChild(nextMain);
    body.appendChild(nextSong);
    barImg2.setAttribute('src', REAL_ART);
    await flush();
    expect(nextMain.src).toBe(REAL_ART);
  });

  test('accepts trimmed or uppercase schemes and rejects invalid schemes', async () => {
    const { nodes, mainImg, barImg } = makeSongImageNodes({ barSrc: '  HTTPS://i.ytimg.com/vi/x/1.jpg  ', mainSrc: PLACEHOLDER });
    runInject({ nodes, readyState: 'interactive' });
    expect(mainImg.getAttribute('src')).toBe('HTTPS://i.ytimg.com/vi/x/1.jpg');
    for (const bad of ['javascript:alert(1)', 'ftp://example.com/a.jpg', '   ', 'data:image/png;base64,AA==']) {
      barImg.setAttribute('src', bad);
      await flush();
      expect(mainImg.getAttribute('src')).toBe('HTTPS://i.ytimg.com/vi/x/1.jpg');
    }
  });
});
