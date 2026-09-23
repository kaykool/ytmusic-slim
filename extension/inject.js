(function () {
  'use strict';

  // Set attribute on <html> to immediately engage declarative CSS hiding
  document.documentElement.setAttribute('data-ytm-audio-only', 'true');

  // 1. Enforce deviceIsAudioOnly on YouTube player prototypes and ytcfg
  try {
    Object.defineProperty(Object.prototype, 'deviceIsAudioOnly', {
      get() {
        return true;
      },
      set(nv) {
        return true;
      },
      enumerable: false,
      configurable: true
    });
  } catch (e) {}

  // 2. Synthetic MockSourceBuffer for video streams
  //
  // This is the FALLBACK path. Normally the document_start `deviceIsAudioOnly`
  // property stops YouTube Music from requesting a video stream at all, and this
  // class is never constructed. Keeping it means a player refactor that defeats the
  // property (an own config property, or a null-prototype object) degrades to
  // "video diverted" rather than "video decodes".
  //
  // Fidelity notes, so the deliberate deviations are not mistaken for oversights:
  //
  //   * `buffered` reports a large fixed range ONCE something has been appended. It
  //     does not reflect what was actually appended, which the MSE spec requires of
  //     a real SourceBuffer. That is intentional: the player uses this range to
  //     decide whether it still needs to fetch video, so reporting the truth would
  //     make it fetch and append video purely to fill a buffer nobody renders. The
  //     honest part is kept: an empty buffer reports length 0.
  //   * `updating` is a plain writable property, where the real one is readonly.
  class MockSourceBuffer extends EventTarget {
    constructor(mediaSource, type) {
      super();
      this.mediaSource = mediaSource;
      this.type = type;
      this.updating = false;
      this.mode = 'segments';
      this.timestampOffset = 0;
      this.appendWindowStart = 0;
      this.appendWindowEnd = Infinity;
      this.trackDefaults = null;
      this.onupdatestart = null;
      this.onupdate = null;
      this.onupdateend = null;
      this.onerror = null;
      this.onabort = null;
      this._pending = null;
      this._hasData = false;
    }

    // Empty until something is appended; generous afterwards, by design (see above).
    get buffered() {
      if (!this._hasData) {
        return {
          length: 0,
          start() {
            throw new Error('IndexSizeError');
          },
          end() {
            throw new Error('IndexSizeError');
          }
        };
      }
      return {
        length: 1,
        start(i) {
          if (i !== 0) throw new Error('IndexSizeError');
          return 0;
        },
        end(i) {
          if (i !== 0) throw new Error('IndexSizeError');
          return 100000;
        }
      };
    }

    _dispatch(name, handler) {
      const evt = new Event(name);
      if (typeof handler === 'function') {
        try { handler.call(this, evt); } catch (e) {}
      }
      this.dispatchEvent(evt);
    }

    _schedule(events) {
      this.updating = true;
      this._hasData = true;
      this._dispatch('updatestart', this.onupdatestart);
      // setTimeout, not queueMicrotask: the real updateend lands in a later task,
      // and a microtask one lets page code observe `updating === false` in the same
      // task it appended from, which the spec does not allow.
      const token = setTimeout(() => {
        if (this._pending !== token) return; // superseded by abort()
        this._pending = null;
        this.updating = false;
        for (const name of events) this._dispatch(name, this['on' + name]);
      }, 0);
      this._pending = token;
    }

    appendBuffer() {
      // MSE 2 section 5.5.4 step 2.
      if (this.updating) throw new Error('InvalidStateError');
      this._schedule(['update', 'updateend']);
    }

    abort() {
      if (!this.updating) return;
      clearTimeout(this._pending);
      this._pending = null;
      this.updating = false;
      this._dispatch('abort', this.onabort);
      this._dispatch('updateend', this.onupdateend);
    }

    remove() {
      if (this.updating) throw new Error('InvalidStateError');
      this._schedule(['update', 'updateend']);
    }

    changeType(type) {
      if (this.updating) throw new Error('InvalidStateError');
      this.type = type;
    }
  }

  // 3. Hook MediaSource.prototype.addSourceBuffer to divert video streams
  if (typeof MediaSource !== 'undefined' && MediaSource.prototype) {
    const origAddSourceBuffer = MediaSource.prototype.addSourceBuffer;
    MediaSource.prototype.addSourceBuffer = function (type, ...rest) {
      if (typeof type === 'string' && type.startsWith('video/')) {
        return new MockSourceBuffer(this, type);
      }
      return origAddSourceBuffer.call(this, type, ...rest);
    };
  }

  // 4. Album Art Presentation
  //
  // Two traps this code has to avoid, both measured in Brave:
  //
  //   * The player-bar <img> exists for a few hundred ms with src="". Reading
  //     `.src` off an <img> whose src attribute is "" resolves to the DOCUMENT URL,
  //     so copying it writes "https://music.youtube.com/" into the cover image.
  //     Read the raw attribute and validate it instead.
  //   * YouTube Music writes a 1x1 transparent GIF into the cover image *after* the
  //     page settles, so a single sync at DOMContentLoaded always loses the race.
  //     The cover image must be re-synced whenever either image changes.
  //
  // The page fires none of the yt-navigate-finish / yt-page-data-updated /
  // state-navigateend events this used to listen for on music.youtube.com, so
  // re-syncing is driven by attribute observers on the two images instead. There
  // are no timers and no polling: two observers on two narrow subtrees.
  const MAIN_IMG = '#song-image img#img, #song-image #thumbnail img';
  const BAR_IMG = 'ytmusic-player-bar .thumbnail-image-wrapper img, ytmusic-player-bar img';
  const COVER_HOSTS = ['#song-image', 'ytmusic-player-bar'];

  function rawSrc(img) {
    const raw = img && img.getAttribute('src');
    return raw && raw.length ? raw : null;
  }

  // Real cover art only. A data: URI is YouTube Music's 1x1 placeholder, and the
  // document URL (from the empty-src trap above) is not an image at all.
  function realArt(img) {
    const raw = rawSrc(img);
    if (!raw || raw.startsWith('data:')) return null;
    if (raw.startsWith('/') || raw.startsWith('http:') || raw.startsWith('https:') || raw.startsWith('blob:')) return raw;
    return null;
  }

  // The last URL this code wrote. Needed to tell "art we put there" from "art the
  // page rendered": on a track change the page resets the cover to its placeholder
  // and the player bar updates slightly later, so the copy we made on the previous
  // track must be treated as ours and refreshable, while art the page owns must not
  // be touched.
  let written = null;

  function syncAlbumArt() {
    const mainImg = document.querySelector(MAIN_IMG);
    if (!mainImg) return;

    const current = realArt(mainImg);
    if (current && current !== written) return; // the page rendered its own art

    const art = realArt(document.querySelector(BAR_IMG));
    if (!art || art === current) return; // nothing new to copy yet

    written = art;
    mainImg.src = art;
  }

  const observed = new WeakSet();
  let bootstrap = null;

  function watchCoverHosts() {
    let missing = 0;
    for (const sel of COVER_HOSTS) {
      const host = document.querySelector(sel);
      if (!host) {
        missing++;
        continue;
      }
      if (observed.has(host)) continue;
      observed.add(host);
      new MutationObserver(syncAlbumArt).observe(host, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['src']
      });
    }
    syncAlbumArt();
    return missing === 0;
  }

  // YouTube Music fires none of yt-navigate-finish / yt-page-data-updated /
  // state-navigateend, so re-syncing is driven by observers on the two cover hosts.
  // No timers and no polling: this bootstrap observer disconnects as soon as both
  // hosts exist, and the per-host observers are narrow (two subtrees, src only).
  bootstrap = new MutationObserver(() => {
    if (watchCoverHosts()) bootstrap.disconnect();
  });
  bootstrap.observe(document.documentElement, { childList: true, subtree: true });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', watchCoverHosts);
  }
  watchCoverHosts();
})();
