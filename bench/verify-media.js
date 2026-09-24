#!/usr/bin/env bun
// Behavioral media gate: does the extension actually suppress video decoding, and
// is the effect attributable to the extension?
//
// This replaces a check that could not fail. The old gate read
// `totalVideoFrames` from `document.querySelector('video, audio')`; once the
// extension works, YouTube Music renders an <audio> element, which has no
// getVideoPlaybackQuality, so the value coerced to 0 and the assertion
// `> 0 → fail` was compared against a constant. It asserted "an audio element
// reports no video frames", not "video was suppressed".
//
// The differential design used here cannot pass by accident:
//
//   POSITIVE CONTROL  The baseline run (no extension) MUST decode video frames and
//                     MUST create a video SourceBuffer. If it does not, the
//                     harness is not observing video and the run aborts — so
//                     "0 frames" can never be an artefact of a broken measurement.
//   TREATMENT         With the extension, no video SourceBuffer may be created, no
//                     video bytes may be appended, and audio must advance
//                     continuously.
//
// Usage: bun run bench/verify-media.js [--seconds N] [--ids id,id]
import path from 'node:path';
import { launchBrave } from './browser.js';
import { PROBE_SOURCE, SNAPSHOT } from './probe.js';

const EXT_DIR = path.resolve(import.meta.dir, '..', 'extension');
const argv = process.argv.slice(2);
const argOf = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const SECONDS = Number(argOf('--seconds', 12));
// A standard track and a music video: the two content classes the README claims.
const IDS = argOf('--ids', '9bZkp7q19f0,dQw4w9WgXcQ').split(',').filter(Boolean);

const failures = [];
const notes = [];
function check(ok, label, detail) {
  const line = `${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ' :: ' + detail : ''}`;
  (ok ? notes : failures).push(line);
  console.log(line);
}

async function run({ withExtension, id, seconds }) {
  const browser = await launchBrave({ extensionDir: withExtension ? EXT_DIR : null });
  const page = await (async () => {
    const pages = await browser.pages();
    return pages[0] || (await browser.newPage());
  })();
  try {
    await page.evaluateOnNewDocument(PROBE_SOURCE);
    await page.goto(`https://music.youtube.com/watch?v=${id}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('video, audio', { timeout: 60000 });
    const started = await page
      .waitForFunction(() => {
        const el = document.querySelector('video, audio');
        if (!el) return false;
        if (el.paused) el.play().catch(() => {});
        return el.readyState >= 2 && !el.paused;
      }, { timeout: 45000, polling: 500 })
      .then(() => true).catch(() => false);

    const samples = [];
    const steps = Math.max(2, Math.round((seconds * 1000) / 2000));
    for (let i = 0; i < steps; i++) {
      await new Promise((r) => setTimeout(r, (seconds * 1000) / steps));
      samples.push(await page.evaluate(SNAPSHOT));
    }
    const final = samples[samples.length - 1] || {};
    const m = final.media || {};
    const sb = final.sbTypes || [];
    const bytes = final.appendedBytes || {};
    const videoBytes = Object.entries(bytes).filter(([t]) => t.startsWith('video/')).reduce((a, [, v]) => a + v, 0);
    const audioBytes = Object.entries(bytes).filter(([t]) => t.startsWith('audio/')).reduce((a, [, v]) => a + v, 0);
    const times = samples.map((s) => s.media?.currentTime ?? 0);
    const increases = times.slice(1).filter((t, i) => t > times[i]).length;
    const first = samples[0]?.media?.currentTime ?? 0;
    return {
      started,
      tag: m.tag,
      hasQualityApi: m.hasGetVideoPlaybackQuality,
      videoFrames: m.totalVideoFrames,
      error: m.error,
      paused: m.paused,
      ended: m.ended,
      played: +((m.currentTime ?? 0) - first).toFixed(2),
      wall: seconds,
      monotonic: increases === times.length - 1,
      increases,
      expectedIncreases: times.length - 1,
      sampleCount: samples.length,
      sbTypes: sb,
      videoSb: sb.filter((t) => t.startsWith('video/')).length,
      audioSb: sb.filter((t) => t.startsWith('audio/')).length,
      videoBytes,
      audioBytes,
      waiting: final.events?.waiting ?? 0,
      stalled: final.events?.stalled ?? 0,
      mediaErrors: final.events?.error ?? 0,
      probeErrors: final.probeErrors || [],
      attr: final.attr,
    };
  } finally {
    await browser.close().catch(() => {});
  }
}

console.log(`\n=== media gate: ${SECONDS}s per run ===\n`);

for (const id of IDS) {
  console.log(`\n--- ${id} ---`);
  const base = await run({ withExtension: false, id, seconds: SECONDS });
  const ext = await run({ withExtension: true, id, seconds: SECONDS });

  // ---- POSITIVE CONTROL: the baseline must contain video, or nothing below counts.
  check(
    base.started,
    `[${id}] baseline playback started`,
    `paused=${base.paused} error=${base.error}`
  );
  check(
    base.videoSb >= 1,
    `[${id}] CONTROL baseline created a video SourceBuffer`,
    `sbTypes=[${base.sbTypes.join(', ')}]`
  );
  check(
    base.videoBytes > 0,
    `[${id}] CONTROL baseline appended video bytes`,
    `${base.videoBytes} bytes`
  );
  check(
    base.hasQualityApi && base.videoFrames > 0,
    `[${id}] CONTROL baseline decoded video frames`,
    `tag=${base.tag} frames=${base.videoFrames} qualityApi=${base.hasQualityApi}`
  );
  check(base.audioSb >= 1, `[${id}] CONTROL baseline had an audio SourceBuffer`, `audioSb=${base.audioSb}`);

  // ---- TREATMENT: video gone, audio intact.
  check(ext.started, `[${id}] extension playback started`, `paused=${ext.paused} error=${ext.error}`);
  check(ext.attr === 'true', `[${id}] extension attribute set`, `data-ytm-audio-only=${ext.attr}`);
  check(
    ext.videoSb === 0,
    `[${id}] extension created no video SourceBuffer`,
    `sbTypes=[${ext.sbTypes.join(', ')}]`
  );
  check(ext.videoBytes === 0, `[${id}] extension appended no video bytes`, `${ext.videoBytes} bytes`);
  check(
    ext.videoFrames === null || ext.videoFrames === 0,
    `[${id}] extension decoded no video frames`,
    `value=${ext.videoFrames} (null = no video element, quality API absent)`
  );
  check(ext.audioSb >= 1, `[${id}] extension kept an audio SourceBuffer`, `audioSb=${ext.audioSb}`);
  check(ext.audioBytes > 0, `[${id}] extension appended audio bytes`, `${ext.audioBytes} bytes`);
  check(
    ext.played >= SECONDS * 0.6,
    `[${id}] audio advanced across the window`,
    `${ext.played}s of ${ext.wall}s wall`
  );
  check(
    ext.monotonic,
    `[${id}] audio position advanced monotonically`,
    `${ext.increases}/${ext.expectedIncreases} samples`
  );
  check(!ext.paused && !ext.ended, `[${id}] audio still playing at the end`, `paused=${ext.paused} ended=${ext.ended}`);
  check(ext.mediaErrors === 0, `[${id}] no media error events`, `errors=${ext.mediaErrors}`);
  check(ext.probeErrors.length === 0, `[${id}] instrumentation reported no errors`, JSON.stringify(ext.probeErrors));

  console.log(
    `\n  baseline: tag=${base.tag} frames=${base.videoFrames} videoBytes=${base.videoBytes} audio=${base.played}s`
  );
  console.log(`  extension: tag=${ext.tag} frames=${ext.videoFrames} videoBytes=${ext.videoBytes} audio=${ext.played}s\n`);
}

console.log(`\n=== ${notes.length} passed, ${failures.length} failed ===`);
if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  ' + f);
  process.exit(1);
}
console.log('media gate green: extension suppresses video, audio uninterrupted, attributed against baseline');
