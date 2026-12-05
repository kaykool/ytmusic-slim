export const PROBE_SOURCE = `(() => {
  if (window.__ytmProbe) return;
  const rec = { t0: Date.now(), sbTypes: [], appendedBytes: {}, appendedCalls: {}, events: {}, errors: [], mediaSeen: [], playRejected: [] };
  window.__ytmProbe = rec;
  const bump = (k) => { rec.events[k] = (rec.events[k] || 0) + 1; };
  try {
    const proto = typeof MediaSource !== 'undefined' && MediaSource.prototype, origAdd = proto && proto.addSourceBuffer;
    if (origAdd) proto.addSourceBuffer = function (type, ...rest) {
      const t = String(type), sb = origAdd.call(this, type, ...rest);
      rec.sbTypes.push(t);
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
  } catch (e) { rec.errors.push('wrap-add: ' + e.message); }
  try {
    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...a) {
      const p = origPlay.apply(this, a);
      if (p && p.catch) p.catch((e) => rec.playRejected.push(String(e && e.name)));
      return p;
    };
  } catch (e) { rec.errors.push('wrap-play: ' + e.message); }
  for (const name of ['loadstart', 'waiting', 'stalled', 'error', 'ended', 'playing', 'suspend', 'emptied', 'abort', 'canplay', 'canplaythrough', 'seeking']) {
    document.addEventListener(name, (ev) => { const el = ev.target; if (el && (el.tagName === 'VIDEO' || el.tagName === 'AUDIO')) bump(name); }, true);
  }
  const mediaSeen = new Set(), scan = () => {
    for (const el of document.querySelectorAll('video, audio')) {
      if (mediaSeen.has(el)) continue;
      mediaSeen.add(el);
      rec.mediaSeen.push({ tag: el.tagName, src: (el.src || '').slice(0, 120), at: Date.now() - rec.t0 });
    }
  };
  document.addEventListener('DOMContentLoaded', scan);
  setInterval(scan, 500);
})()`;

export const SNAPSHOT = `(() => {
  const rec = window.__ytmProbe || null, el = document.querySelector('video, audio');
  const q = el && el.getVideoPlaybackQuality ? el.getVideoPlaybackQuality() : null, cs = (n) => (n ? getComputedStyle(n) : null);
  const si = cs(document.querySelector('#song-image')), sv = cs(document.querySelector('#song-video'));
  const mainImg = document.querySelector('#song-image img#img') || document.querySelector('#song-image #thumbnail img');
  const barImg = document.querySelector('ytmusic-player-bar .thumbnail-image-wrapper img') || document.querySelector('ytmusic-player-bar img');
  return {
    url: location.href, title: document.title,
    media: el ? {
      tag: el.tagName, paused: el.paused, ended: el.ended, currentTime: el.currentTime, duration: el.duration,
      readyState: el.readyState, networkState: el.networkState, error: el.error ? (el.error.code + ':' + el.error.message) : null,
      totalVideoFrames: q ? q.totalVideoFrames : null, droppedVideoFrames: q ? q.droppedVideoFrames : null,
      hasGetVideoPlaybackQuality: !!(el.getVideoPlaybackQuality), videoWidth: el.videoWidth, videoHeight: el.videoHeight,
    } : null,
    attr: document.documentElement.getAttribute('data-ytm-audio-only'),
    protoPolluted: ({}).deviceIsAudioOnly !== undefined,
    hookInstalled: typeof MediaSource !== 'undefined' && MediaSource.prototype.addSourceBuffer.toString().includes('MockSourceBuffer'),
    sbTypes: rec ? rec.sbTypes.slice() : null, appendedBytes: rec ? { ...rec.appendedBytes } : null,
    appendedCalls: rec ? { ...rec.appendedCalls } : null, events: rec ? { ...rec.events } : null,
    probeErrors: rec ? rec.errors.slice() : null, mediaSeen: rec ? rec.mediaSeen.slice() : null, playRejected: rec ? rec.playRejected.slice() : null,
    style: { songImageDisplay: si?.display ?? null, songImageBg: si?.backgroundColor ?? null, songVideoDisplay: sv?.display ?? null, mainImgSrc: mainImg?.src ?? null, barImgSrc: barImg?.src ?? null },
  };
})()`;
