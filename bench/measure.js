#!/usr/bin/env bun
// Baseline-vs-extension measurement for the "0 decoded video frames" claim.
//
// Runs the SAME page, SAME probe, SAME sampling window twice: once with the
// unpacked extension loaded, once without. The baseline run is what makes the
// effect attributable to the extension instead of to the harness.
//
// Usage: bun run bench/measure.js [--url URL] [--seconds N] [--json]
import path from 'node:path';
import { launchBrave, processCpu, cpuDelta } from './browser.js';
import { PROBE_SOURCE, SNAPSHOT, STYLE_COST } from './probe.js';

const EXT_DIR = path.resolve(import.meta.dir, '..', 'extension');
const args = process.argv.slice(2);
const argOf = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const URL_ = argOf('--url', 'https://music.youtube.com/watch?v=9bZkp7q19f0');
const SECONDS = Number(argOf('--seconds', 20));
const AS_JSON = args.includes('--json');

async function runOnce({ withExtension, seconds, url }) {
  const browser = await launchBrave({ extensionDir: withExtension ? EXT_DIR : null });
  try {
    const pages = await browser.pages();
    const page = pages[0] || (await browser.newPage());
    await page.evaluateOnNewDocument(PROBE_SOURCE);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('video, audio', { timeout: 60000 });

    const started = await page
      .waitForFunction(
        () => {
          const el = document.querySelector('video, audio');
          if (!el) return false;
          if (el.paused) el.play().catch(() => {});
          return el.readyState >= 2 && !el.paused;
        },
        { timeout: 45000, polling: 500 }
      )
      .then(() => true)
      .catch(() => false);

    const cpuBefore = await processCpu(browser);
    const t0 = Date.now();
    const samples = [];
    const steps = Math.max(1, Math.round((seconds * 1000) / 2000));
    for (let i = 0; i < steps; i++) {
      await new Promise((r) => setTimeout(r, (seconds * 1000) / steps));
      samples.push(await page.evaluate(SNAPSHOT));
    }
    const wallMs = Date.now() - t0;
    const cpuAfter = await processCpu(browser);
    const styleCost = await page.evaluate(STYLE_COST).catch(() => null);

    return {
      withExtension,
      url,
      started,
      wallMs,
      samples,
      final: samples[samples.length - 1],
      cpu: cpuDelta(cpuBefore, cpuAfter),
      styleCost,
    };
  } finally {
    await browser.close().catch(() => {});
  }
}

function summarize(r) {
  const f = r.final || {};
  const m = f.media || {};
  const first = r.samples[0]?.media || {};
  const deltas = r.samples.slice(1).map((s, i) => (s.media?.currentTime ?? 0) - (r.samples[i].media?.currentTime ?? 0));
  const increases = deltas.filter((d) => d > 0).length;
  const audioOnly = f.sbTypes ? f.sbTypes.filter((t) => t.startsWith('audio/')).length : 0;
  const videoSbs = f.sbTypes ? f.sbTypes.filter((t) => t.startsWith('video/')).length : 0;
  const appendedVideoBytes = f.appendedBytes
    ? Object.entries(f.appendedBytes).filter(([t]) => t.startsWith('video/')).reduce((a, [, v]) => a + v, 0)
    : 0;
  const appendedAudioBytes = f.appendedBytes
    ? Object.entries(f.appendedBytes).filter(([t]) => t.startsWith('audio/')).reduce((a, [, v]) => a + v, 0)
    : 0;
  return {
    ext: r.withExtension ? 'ON ' : 'OFF',
    videoFrames: m.totalVideoFrames,
    dropped: m.droppedVideoFrames,
    audioSec: Number(((m.currentTime ?? 0) - (first.currentTime ?? 0)).toFixed(2)),
    increases: `${increases}/${r.samples.length - 1}`,
    cpuS: Number(r.cpu.total.toFixed(2)),
    gpuProcCpuS: Number((r.cpu.byType.gpu || 0).toFixed(2)),
    rendererCpuS: Number((r.cpu.byType.renderer || 0).toFixed(2)),
    sbTypes: (f.sbTypes || []).join(','),
    audioSb: audioOnly,
    videoSb: videoSbs,
    appendedAudioBytes,
    appendedVideoBytes,
    videoWxH: `${m.videoWidth}x${m.videoHeight}`,
    paused: m.paused,
    ended: m.ended,
    mediaError: m.error,
    eventsWaiting: f.events?.waiting ?? 0,
    eventsStalled: f.events?.stalled ?? 0,
    eventsError: f.events?.error ?? 0,
    playRejected: (f.playRejected || []).join('|'),
  };
}

const out = { url: URL_, seconds: SECONDS, runs: [] };
for (const withExtension of [false, true]) {
  const r = await runOnce({ withExtension, seconds: SECONDS, url: URL_ });
  out.runs.push(r);
}

if (AS_JSON) {
  console.log(JSON.stringify(out, null, 2));
} else {
  const rows = out.runs.map(summarize);
  console.log(`\nURL: ${URL_}   window: ${SECONDS}s\n`);
  console.table(rows);
  for (const r of out.runs) {
    const s = summarize(r);
    console.log(
      `\n[ext ${s.ext.trim()}] sbTypes=${s.sbTypes || '(none)'} audioBytes=${s.appendedAudioBytes} videoBytes=${s.appendedVideoBytes} ` +
        `styleRecalc=${r.styleCost ? r.styleCost.recalcMs.toFixed(1) + 'ms/' + r.styleCost.elements + 'els' : 'n/a'}`
    );
    const f = r.final || {};
    console.log(`  attr=${f.attr} protoPolluted=${f.protoPolluted} hookInstalled=${f.hookInstalled}`);
    console.log(`  probeErrors=${JSON.stringify(f.probeErrors)} mediaSeen=${JSON.stringify(f.mediaSeen)}`);
    console.log(`  css songImage.display=${f.style?.songImageDisplay} songVideo.display=${f.style?.songVideoDisplay} imgSrc=${(f.style?.mainImgSrc || '').slice(0, 60)}`);
    console.log(`  cpuByType=${JSON.stringify(r.cpu.byType)}`);
  }
}
