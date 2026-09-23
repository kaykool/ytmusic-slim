// Behavioral tests for extension/inject.js: album-art sync.
//
// These run the UNMODIFIED shipped file under the DOM shim in test/shim.js.
//
// Every assertion here is capable of failing. In particular, the shim reproduces
// the browser behaviour that caused the real bug: an <img> whose src attribute is
// the empty string reports the DOCUMENT URL from `.src`. Writing that value into
// the album-art image is exactly what shipped, and the test below fails on it.
import { describe, expect, test, beforeEach } from 'bun:test';
import { runInject, makeSongImageNodes, resetObservers } from './shim.js';

const REAL_ART = 'https://i.ytimg.com/vi/abcd1234/hqdefault.jpg';
const PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';

beforeEach(() => resetObservers());

describe('syncAlbumArt', () => {
  test('copies real cover art into the song image when the bar art is ready', () => {
    const { nodes, mainImg } = makeSongImageNodes({ barSrc: REAL_ART, mainSrc: PLACEHOLDER });
    const { document } = runInject({ nodes, readyState: 'interactive' });

    document._emit('yt-navigate-finish');

    expect(mainImg.src).toBe(REAL_ART);
  });

  test('never writes a non-image URL (the empty-src page-URL trap)', () => {
    // The real failure: the player bar <img> exists but its src attribute is still
    // "" at DOMContentLoaded. `barImg.src` then reports the document URL.
    const { nodes, mainImg, barImg } = makeSongImageNodes({ barSrc: '', mainSrc: PLACEHOLDER });
    const { document } = runInject({ nodes, readyState: 'interactive', url: 'https://music.youtube.com/watch?v=TEST' });

    expect(barImg.src).toBe('https://music.youtube.com/watch?v=TEST');

    document._emit('yt-navigate-finish');

    expect(mainImg.src).not.toBe('https://music.youtube.com/watch?v=TEST');
    expect(mainImg.getAttribute('src') ?? '').not.toContain('music.youtube.com/watch');
  });

  test('re-syncs when the bar art arrives later', () => {
    // At boot the player bar has no art yet (src=""), which is the normal case: the
    // page settles well after DOMContentLoaded. A one-shot sync misses it forever.
    // The extension observes the two cover hosts, so the later attribute write is
    // what must trigger the copy.
    const { nodes, mainImg, barImg } = makeSongImageNodes({ barSrc: '', mainSrc: PLACEHOLDER });
    runInject({ nodes, readyState: 'loading' });

    barImg.setAttribute('src', REAL_ART);

    expect(mainImg.src).toBe(REAL_ART);
  });

  test('does not clobber real art that YouTube already rendered', () => {
    const existing = 'https://i.ytimg.com/vi/zzzz9999/hqdefault.jpg';
    const { nodes, mainImg } = makeSongImageNodes({ barSrc: REAL_ART, mainSrc: existing });
    const { document } = runInject({ nodes, readyState: 'interactive' });

    document._emit('yt-navigate-finish');

    expect(mainImg.src).toBe(existing);
  });

  test('tolerates a page with no player bar image', () => {
    const { nodes, mainImg } = makeSongImageNodes({ barExists: false, mainSrc: PLACEHOLDER });
    const { document } = runInject({ nodes, readyState: 'interactive' });

    expect(() => document._emit('yt-navigate-finish')).not.toThrow();
    expect(mainImg.src).toBe(PLACEHOLDER);
  });

  test('tolerates a page with no song image', () => {
    const { nodes } = makeSongImageNodes({ mainExists: false, barSrc: REAL_ART });
    const { document } = runInject({ nodes, readyState: 'interactive' });

    expect(() => document._emit('yt-navigate-finish')).not.toThrow();
  });

  test('re-syncs on the next track without any navigation event', () => {
    // music.youtube.com fires none of yt-navigate-finish / yt-page-data-updated /
    // state-navigateend, so re-sync must not depend on them. This drives the track
    // change the way the page actually does it: it rewrites the two images.
    const { nodes, mainImg, barImg } = makeSongImageNodes({ barSrc: REAL_ART, mainSrc: PLACEHOLDER });
    runInject({ nodes, readyState: 'interactive' });
    expect(mainImg.src).toBe(REAL_ART);

    // Next track: YouTube Music swaps the bar art and resets the cover to the placeholder.
    const SECOND = 'https://i.ytimg.com/vi/second00/hqdefault.jpg';
    mainImg.setAttribute('src', PLACEHOLDER);
    barImg.setAttribute('src', SECOND);

    expect(mainImg.src).toBe(SECOND);
  });

  test('re-syncs when the page overwrites the cover with its placeholder', () => {
    // Measured on the real page: YouTube Music writes the 1x1 GIF into the cover a
    // few hundred ms after the extension's first successful copy.
    const { nodes, mainImg } = makeSongImageNodes({ barSrc: REAL_ART, mainSrc: PLACEHOLDER });
    runInject({ nodes, readyState: 'interactive' });
    expect(mainImg.src).toBe(REAL_ART);

    mainImg.setAttribute('src', PLACEHOLDER);

    expect(mainImg.src).toBe(REAL_ART);
  });

  test('does not depend on lifecycle events that never fire', () => {
    // Regression guard: re-assert that the events the old implementation relied on
    // are not what drives the sync. If someone reintroduces event-driven syncing,
    // the previous test still passes but this one documents the expectation.
    const { nodes, mainImg, barImg } = makeSongImageNodes({ barSrc: '', mainSrc: PLACEHOLDER });
    const { document } = runInject({ nodes, readyState: 'loading' });

    // Notify with the events the old code listened for, while the bar has no art.
    document._emit('yt-navigate-finish');
    document._emit('yt-page-data-updated');
    document._emit('state-navigateend');
    expect(mainImg.src).toBe(PLACEHOLDER);

    // The art arrives with no event at all; that alone must fix the cover.
    barImg.setAttribute('src', REAL_ART);
    expect(mainImg.src).toBe(REAL_ART);
  });
});
