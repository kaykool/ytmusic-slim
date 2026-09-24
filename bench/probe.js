// Main-world instrumentation installed with Page.addScriptToEvaluateOnNewDocument.
//
// It runs BEFORE any page script and before the extension's document_start content
// script, so it observes the real MediaSource API. When the extension diverts a
// video SourceBuffer it short-circuits before calling the native addSourceBuffer,
// so that type never reaches this probe: the absence of a `video/*` entry in
// `sbTypes` is itself the signal that the diversion fired.
//
// Nothing here asserts anything. It only records, so the same probe is valid for
// the baseline run (no extension) and the treatment run.
export const PROBE_SOURCE = `(() => {
  if (window.__ytmProbe) return;
  const rec = {
    t0: Date.now(),
    sbTypes: [],
    appendedBytes: {},
    appendedCalls: {},
    events: {},
    errors: [],
    mediaSeen: [],
    playRejected: [],
  };
  window.__ytmProbe = rec;

  const bump = (k) => { rec.events[k] = (rec.events[k] || 0) + 1; };

  try {
    const proto = typeof MediaSource !== 'undefined' && MediaSource.prototype;
    const origAdd = proto && proto.addSourceBuffer;
    if (origAdd) {
      proto.addSourceBuffer = function (type, ...rest) {
        const t = String(type);
        rec.sbTypes.push(t);
        const sb = origAdd.call(this, type, ...rest);
        try {
          const oa = sb.appendBuffer;
          sb.appendBuffer = function (buf) {
            const n = buf && buf.byteLength != null ? buf.byteLength : (buf && buf.length) || 0;
            rec.appendedBytes[t] = (rec.appendedBytes[t] || 0) + n;
            rec.appendedCalls[t] = (rec.appendedCalls[t] || 0) + 1;
            return oa.call(this, buf);
          };
        } catch (e) { rec.errors.push('wrap-append: ' + e.message); }
        return sb;
      };
    }
  } catch (e) { rec.errors.push('wrap-add: ' + e.message); }

  try {
    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...a) {
      const p = origPlay.apply(this, a);
      if (p && p.catch) p.catch((e) => rec.playRejected.push(String(e && e.name)));
      return p;
    };
  } catch (e) { rec.errors.push('wrap-play: ' + e.message); }

  for (const name of ['loadstart', 'waiting', 'stalled', 'error', 'ended', 'playing',
                      'suspend', 'emptied', 'abort', 'canplay', 'canplaythrough', 'seeking']) {
    document.addEventListener(name, (ev) => {
      const el = ev.target;
      if (el && (el.tagName === 'VIDEO' || el.tagName === 'AUDIO')) bump(name);
    }, true);
  }

  const mediaSeen = new Set();
  const scan = () => {
    for (const el of document.querySelectorAll('video, audio')) {
      if (mediaSeen.has(el)) continue;
      mediaSeen.add(el);
      rec.mediaSeen.push({ tag: el.tagName, src: (el.src || '').slice(0, 120), at: Date.now() - rec.t0 });
    }
  };
  document.addEventListener('DOMContentLoaded', scan);
  setInterval(scan, 500);
})()`;

// Everything below is evaluated in the page on demand (not at document creation).
export const SNAPSHOT = `(() => {
  const rec = window.__ytmProbe || null;
  const el = document.querySelector('video, audio');
  const q = el && el.getVideoPlaybackQuality ? el.getVideoPlaybackQuality() : null;
  const html = document.documentElement;
  const songImage = document.querySelector('#song-image');
  const songVideo = document.querySelector('#song-video');
  const mainImg = document.querySelector('#song-image img#img, #song-image #thumbnail img');
  const barImg = document.querySelector('ytmusic-player-bar .thumbnail-image-wrapper img, ytmusic-player-bar img');
  const cs = (n) => (n ? getComputedStyle(n) : null);
  const si = cs(songImage);
  const sv = cs(songVideo);
  return {
    url: location.href,
    title: document.title,
    media: el ? {
      tag: el.tagName,
      paused: el.paused,
      ended: el.ended,
      currentTime: el.currentTime,
      duration: el.duration,
      readyState: el.readyState,
      networkState: el.networkState,
      error: el.error ? (el.error.code + ':' + el.error.message) : null,
      totalVideoFrames: q ? q.totalVideoFrames : null,
      droppedVideoFrames: q ? q.droppedVideoFrames : null,
      hasGetVideoPlaybackQuality: !!(el.getVideoPlaybackQuality),
      videoWidth: el.videoWidth,
      videoHeight: el.videoHeight,
      srcKind: el.src ? (el.src.startsWith('blob:') ? 'blob' : el.src.slice(0, 40)) : (el.currentSrc ? (el.currentSrc.startsWith('blob:') ? 'blob' : 'other') : 'none'),
      bufferedEnd: (() => { try { const b = el.buffered; return b.length ? b.end(b.length - 1) : 0; } catch (e) { return -1; } })(),
    } : null,
    attr: html.getAttribute('data-ytm-audio-only'),
    protoPolluted: ({}).deviceIsAudioOnly !== undefined,
    hookInstalled: typeof MediaSource !== 'undefined' && MediaSource.prototype.addSourceBuffer.toString().includes('MockSourceBuffer'),
    sbTypes: rec ? rec.sbTypes.slice() : null,
    appendedBytes: rec ? { ...rec.appendedBytes } : null,
    appendedCalls: rec ? { ...rec.appendedCalls } : null,
    events: rec ? { ...rec.events } : null,
    probeErrors: rec ? rec.errors.slice() : null,
    mediaSeen: rec ? rec.mediaSeen.slice() : null,
    playRejected: rec ? rec.playRejected.slice() : null,
    style: {
      songImageDisplay: si ? si.display : null,
      songImageBg: si ? si.backgroundColor : null,
      songImageVisibility: si ? si.visibility : null,
      songVideoDisplay: sv ? sv.display : null,
      mainImgDisplay: cs(mainImg) ? cs(mainImg).display : null,
      mainImgSrc: mainImg ? mainImg.src : null,
      barImgSrc: barImg ? barImg.src : null,
      mediaDisplay: el ? cs(el).display : null,
      bodyBackdropFilter: getComputedStyle(document.body).backdropFilter,
    },
  };
})()`;

export const STYLE_COST = `(() => {
  // Force a full style recalculation over the largest subtree the extension's
  // universal selector touches, and time it. This is the cost of rule 4
  // (html[data-ytm-audio-only="true"] * { backdrop-filter: none !important }).
  const root = document.querySelector('ytmusic-app') || document.body;
  let probe = document.getElementById('__ytm_cost_probe');
  if (!probe) {
    probe = document.createElement('div');
    probe.id = '__ytm_cost_probe';
    root.appendChild(probe);
  }
  const t0 = performance.now();
  for (let i = 0; i < 200; i++) {
    probe.style.setProperty('--n', String(i));
    void getComputedStyle(probe).color;
  }
  const t1 = performance.now();
  return { recalcMs: t1 - t0, elements: document.getElementsByTagName('*').length };
})()`;
