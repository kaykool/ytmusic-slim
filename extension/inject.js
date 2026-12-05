(function () {
  'use strict';
  const GUARD = Symbol.for('ytmAudioOnly');
  if (globalThis[GUARD]) return;
  globalThis[GUARD] = true;

  const mark = () => document.documentElement?.setAttribute('data-ytm-audio-only', 'true');
  mark();
  try { Object.defineProperty(Object.prototype, 'deviceIsAudioOnly', { get: () => true, set() {}, configurable: true }); } catch {}

  const domErr = (n) => (typeof DOMException === 'function' ? new DOMException(n, n) : Object.assign(new Error(n), { name: n }));
  const idxErr = () => { throw domErr('IndexSizeError'); };
  const EMPTY_RANGES = Object.freeze({ length: 0, start: idxErr, end: idxErr });
  const FULL_RANGES = Object.freeze({ length: 1, start: (i) => (i === 0 ? 0 : idxErr()), end: (i) => (i === 0 ? 100000 : idxErr()) });

  class MockSourceBuffer extends EventTarget {
    constructor(mediaSource, type) {
      super();
      Object.assign(this, {
        mediaSource, type, mode: 'segments', timestampOffset: 0, appendWindowStart: 0, appendWindowEnd: Infinity,
        trackDefaults: null, onupdatestart: null, onupdate: null, onupdateend: null, onerror: null, onabort: null,
        _pending: null, _hasData: false, _removed: false
      });
    }
    get updating() { return this._pending !== null; }
    get buffered() { return this._hasData ? FULL_RANGES : EMPTY_RANGES; }
    _assertReady() { if (this._removed || this._pending !== null) throw domErr('InvalidStateError'); }
    _fire(name) {
      const evt = new Event(name), h = this['on' + name];
      if (typeof h === 'function') try { h.call(this, evt); } catch {}
      this.dispatchEvent(evt);
    }
    _schedule(events) {
      const token = setTimeout(() => {
        if (this._pending !== token) return;
        this._pending = null;
        for (const name of events) this._fire(name);
      }, 0);
      this._pending = token;
      this._fire('updatestart');
    }
    appendBuffer() { this._assertReady(); this._hasData = true; this._schedule(['update', 'updateend']); }
    remove(start, end) {
      this._assertReady();
      if (arguments.length >= 2 && (typeof start !== 'number' || typeof end !== 'number' || start < 0 || !Number.isFinite(start) || Number.isNaN(end) || end <= start)) throw new TypeError('Invalid remove range');
      this._schedule(['update', 'updateend']);
    }
    abort() {
      if (this._removed) throw domErr('InvalidStateError');
      this.appendWindowStart = 0; this.appendWindowEnd = Infinity;
      if (this._pending === null) return;
      clearTimeout(this._pending); this._pending = null;
      this._fire('abort'); this._fire('updateend');
    }
    changeType(type) {
      this._assertReady();
      if (typeof type !== 'string' || !type) throw new TypeError('Empty MIME type');
      this.type = type;
    }
  }

  if (typeof MediaSource !== 'undefined' && MediaSource.prototype) {
    const origAdd = MediaSource.prototype.addSourceBuffer, origRemove = MediaSource.prototype.removeSourceBuffer;
    MediaSource.prototype.addSourceBuffer = function (type, ...rest) {
      if (typeof type === 'string' && /^\s*video\//i.test(type)) return new MockSourceBuffer(this, type);
      return origAdd.call(this, type, ...rest);
    };
    if (typeof origRemove === 'function') {
      MediaSource.prototype.removeSourceBuffer = function (sb) {
        if (sb instanceof MockSourceBuffer) {
          if (sb._removed) throw domErr('NotFoundError');
          sb.abort(); sb._removed = true;
          return;
        }
        return origRemove.call(this, sb);
      };
    }
  }

  const OBS_OPTS = { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] };
  let songHost = null, barHost = null, barScope = null, mainImg = null, barImg = null, written = null, bootstrapArmed = false;
  const realArt = (img) => { const r = img?.getAttribute('src')?.trim(); return r && /^(?:https?:|blob:|\/)/i.test(r) ? r : null; };
  const findBar = () => document.getElementsByTagName ? document.getElementsByTagName('ytmusic-player-bar')[0] || null : document.querySelector('ytmusic-player-bar');

  function attachBarObserver() {
    if (!barHost?.isConnected) return;
    const nextScope = barHost.querySelector('.thumbnail-image-wrapper') || barHost;
    if (nextScope === barScope) return;
    barObs.disconnect(); barScope = nextScope; barObs.observe(barScope, OBS_OPTS);
  }

  function sync() {
    let detached = false;
    if (songHost && !songHost.isConnected) { songObs.disconnect(); songHost = mainImg = null; detached = true; }
    if (barHost && !barHost.isConnected) { barObs.disconnect(); barHost = barScope = barImg = null; detached = true; }
    if (detached) { if (!attachHosts()) armBootstrap(); return; }
    if (!mainImg?.isConnected) mainImg = songHost?.isConnected ? songHost.querySelector('img#img') || songHost.querySelector('#thumbnail img') : null;
    if (!barImg?.isConnected) {
      if (barHost?.isConnected) {
        if (!barScope?.isConnected || barScope === barHost) attachBarObserver();
        barImg = barScope?.querySelector('img') || barHost.querySelector('img');
      } else barImg = null;
    }
    if (!mainImg) return;
    const current = realArt(mainImg);
    if (current && current !== written) return;
    const art = realArt(barImg);
    if (!art || art === current) return;
    written = art; mainImg.src = art; songObs.takeRecords();
  }

  const songObs = new MutationObserver(sync);
  const barObs = new MutationObserver(() => { if (!barScope?.isConnected || barScope === barHost) attachBarObserver(); sync(); });

  function attachHosts() {
    let found = false;
    if (!songHost?.isConnected) { const h = document.getElementById('song-image'); if (h) { songHost = h; songObs.observe(h, OBS_OPTS); found = true; } }
    if (!barHost?.isConnected) { const h = findBar(); if (h) { barHost = h; attachBarObserver(); found = true; } }
    if (found) sync();
    return Boolean(songHost?.isConnected && barHost?.isConnected);
  }

  const bootstrap = new MutationObserver(() => { if (attachHosts()) { bootstrap.disconnect(); bootstrapArmed = false; } });
  function armBootstrap() {
    if (bootstrapArmed || !document.documentElement) return;
    bootstrapArmed = true;
    bootstrap.observe(document.documentElement, { childList: true, subtree: true });
  }

  if (!attachHosts()) armBootstrap();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      mark();
      if (attachHosts()) { bootstrap.disconnect(); bootstrapArmed = false; } else armBootstrap();
    }, { once: true });
  }
})();
