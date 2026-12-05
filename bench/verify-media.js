import { EXT_DIR, argOf, makeChecker, launchBrave, freshPage, openAndPlay, samplePlayback } from './browser.js';
import { PROBE_SOURCE, SNAPSHOT } from './probe.js';

const SECONDS = Number(argOf('--seconds', 12));
const IDS = argOf('--ids', '9bZkp7q19f0,dQw4w9WgXcQ').split(',').filter(Boolean);
const { check, failed, notes } = makeChecker();

async function run({ withExtension, id, seconds }) {
  const browser = await launchBrave({ extensionDir: withExtension ? EXT_DIR : null });
  const page = await freshPage(browser);
  try {
    await page.evaluateOnNewDocument(PROBE_SOURCE);
    const started = await openAndPlay(page, `https://music.youtube.com/watch?v=${id}`);
    const samples = await samplePlayback(page, seconds, SNAPSHOT, 2);
    const final = samples[samples.length - 1] || {}, m = final.media || {}, sb = final.sbTypes || [], bytes = final.appendedBytes || {};
    const sumBy = (p) => Object.entries(bytes).filter(([t]) => t.startsWith(p)).reduce((a, [, v]) => a + v, 0);
    const times = samples.map((s) => s.media?.currentTime ?? 0);
    const increases = times.slice(1).filter((t, i) => t > times[i]).length;
    return {
      started, tag: m.tag, hasQualityApi: m.hasGetVideoPlaybackQuality, videoFrames: m.totalVideoFrames, error: m.error,
      paused: m.paused, ended: m.ended, played: +((m.currentTime ?? 0) - (samples[0]?.media?.currentTime ?? 0)).toFixed(2),
      wall: seconds, monotonic: increases === times.length - 1, increases, expectedIncreases: times.length - 1,
      sbTypes: sb, videoSb: sb.filter((t) => t.startsWith('video/')).length, audioSb: sb.filter((t) => t.startsWith('audio/')).length,
      videoBytes: sumBy('video/'), audioBytes: sumBy('audio/'), mediaErrors: final.events?.error ?? 0,
      probeErrors: final.probeErrors || [], attr: final.attr,
    };
  } finally { await page.close().catch(() => {}); await browser.close().catch(() => {}); }
}

console.log(`\n=== media gate: ${SECONDS}s per run ===\n`);
for (const id of IDS) {
  console.log(`\n--- ${id} ---`);
  const base = await run({ withExtension: false, id, seconds: SECONDS });
  const ext = await run({ withExtension: true, id, seconds: SECONDS });
  check(base.started, `[${id}] baseline playback started`, `paused=${base.paused} error=${base.error}`);
  check(base.videoSb >= 1, `[${id}] CONTROL baseline created a video SourceBuffer`, `sbTypes=[${base.sbTypes.join(', ')}]`);
  check(base.videoBytes > 0, `[${id}] CONTROL baseline appended video bytes`, `${base.videoBytes} bytes`);
  check(base.hasQualityApi && base.videoFrames > 0, `[${id}] CONTROL baseline decoded video frames`, `tag=${base.tag} frames=${base.videoFrames}`);
  check(base.audioSb >= 1, `[${id}] CONTROL baseline had an audio SourceBuffer`, `audioSb=${base.audioSb}`);
  check(ext.started, `[${id}] extension playback started`, `paused=${ext.paused} error=${ext.error}`);
  check(ext.attr === 'true', `[${id}] extension attribute set`, `data-ytm-audio-only=${ext.attr}`);
  check(ext.videoSb === 0, `[${id}] extension created no video SourceBuffer`, `sbTypes=[${ext.sbTypes.join(', ')}]`);
  check(ext.videoBytes === 0, `[${id}] extension appended no video bytes`, `${ext.videoBytes} bytes`);
  check(ext.videoFrames === null || ext.videoFrames === 0, `[${id}] extension decoded no video frames`, `value=${ext.videoFrames}`);
  check(ext.audioSb >= 1, `[${id}] extension kept an audio SourceBuffer`, `audioSb=${ext.audioSb}`);
  check(ext.audioBytes > 0, `[${id}] extension appended audio bytes`, `${ext.audioBytes} bytes`);
  check(ext.played >= SECONDS * 0.6, `[${id}] audio advanced across the window`, `${ext.played}s of ${ext.wall}s wall`);
  check(ext.monotonic, `[${id}] audio position advanced monotonically`, `${ext.increases}/${ext.expectedIncreases} samples`);
  check(!ext.paused && !ext.ended, `[${id}] audio still playing at the end`, `paused=${ext.paused} ended=${ext.ended}`);
  check(ext.mediaErrors === 0, `[${id}] no media error events`, `errors=${ext.mediaErrors}`);
  check(ext.probeErrors.length === 0, `[${id}] instrumentation reported no errors`, JSON.stringify(ext.probeErrors));
  console.log(`\n  baseline: tag=${base.tag} frames=${base.videoFrames} videoBytes=${base.videoBytes} audio=${base.played}s`);
  console.log(`  extension: tag=${ext.tag} frames=${ext.videoFrames} videoBytes=${ext.videoBytes} audio=${ext.played}s\n`);
}
console.log(`\n=== ${notes.length} passed, ${failed.length} failed ===`);
if (failed.length) process.exit(1);
console.log('media gate green: extension suppresses video, audio uninterrupted, attributed against baseline');
