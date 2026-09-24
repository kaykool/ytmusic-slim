#!/usr/bin/env bun
// Repeat study with real statistics.
//
// Single runs cannot support a CPU claim: the observed spread between runs of the
// same configuration is larger than the effect being claimed. This runs N repeats
// per configuration and reports the median and full range.
//
// Usage: bun run bench/stats.js [--runs 3] [--seconds 16] [--ids a,b,c]
import path from 'node:path';
import { launchBrave, processCpu, cpuDelta, median } from './browser.js';
import { PROBE_SOURCE, SNAPSHOT } from './probe.js';

const EXT_DIR = path.resolve(import.meta.dir, '..', 'extension');
const args = process.argv.slice(2);
const argOf = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const RUNS = Number(argOf('--runs', 3));
const SECONDS = Number(argOf('--seconds', 16));
const IDS = argOf('--ids', '9bZkp7q19f0,dQw4w9WgXcQ,kJQP7kiw5Fk').split(',');

async function one({ withExtension, id, seconds }) {
  const browser = await launchBrave({ extensionDir: withExtension ? EXT_DIR : null });
  try {
    const pages = await browser.pages();
    const page = pages[0] || (await browser.newPage());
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
    // Settle before measuring so startup cost is excluded from steady state.
    await new Promise((r) => setTimeout(r, 3000));
    const b = await processCpu(browser);
    const t0 = Date.now();
    const samples = [];
    const steps = Math.max(1, Math.round((seconds * 1000) / 2000));
    for (let i = 0; i < steps; i++) {
      await new Promise((r) => setTimeout(r, (seconds * 1000) / steps));
      samples.push(await page.evaluate(SNAPSHOT));
    }
    const wall = (Date.now() - t0) / 1000;
    const a = await processCpu(browser);
    const f = samples[samples.length - 1] || {};
    const m = f.media || {};
    const firstT = samples[0]?.media?.currentTime ?? 0;
    const inc = samples.slice(1).filter((s, i) => (s.media?.currentTime ?? 0) > (samples[i].media?.currentTime ?? 0)).length;
    return {
      id,
      ext: withExtension ? 'ON' : 'OFF',
      started,
      elem: m.tag,
      frames: m.totalVideoFrames,
      hasQualityApi: m.hasGetVideoPlaybackQuality,
      audioSec: +((m.currentTime ?? 0) - firstT).toFixed(2),
      wall,
      inc: `${inc}/${Math.max(1, samples.length - 1)}`,
      sb: (f.sbTypes || []).map((s) => s.split(';')[0]).join('+') || '(none)',
      videoBytes: Object.entries(f.appendedBytes || {}).filter(([t]) => t.startsWith('video/')).reduce((x, [, y]) => x + y, 0),
      audioBytes: Object.entries(f.appendedBytes || {}).filter(([t]) => t.startsWith('audio/')).reduce((x, [, y]) => x + y, 0),
      waiting: f.events?.waiting ?? 0,
      stalled: f.events?.stalled ?? 0,
      errors: f.events?.error ?? 0,
      err: m.error,
      totalCpuS: +cpuDelta(b, a).total.toFixed(2),
      gpuCpuS: +cpuDelta(b, a).byType.GPU.toFixed(2),
      rendererCpuS: +cpuDelta(b, a).byType.renderer.toFixed(2),
      cpuPerAudioSec: null,
    };
  } finally {
    await browser.close().catch(() => {});
  }
}

const raw = [];
for (const id of IDS) {
  for (const withExtension of [false, true]) {
    for (let r = 0; r < RUNS; r++) {
      try {
        raw.push(await one({ withExtension, id, seconds: SECONDS }));
      } catch (err) {
        raw.push({ id, ext: withExtension ? 'ON' : 'OFF', ERROR: String(err).slice(0, 100) });
      }
    }
  }
}

const ok = raw.filter((r) => !r.ERROR);
for (const r of ok) r.cpuPerAudioSec = r.audioSec > 0 ? +(r.totalCpuS / r.audioSec).toFixed(3) : null;

console.log(`\n=== raw runs (${RUNS} per config, ${SECONDS}s window) ===\n`);
console.table(ok.map(({ cpuPerAudioSec, ...rest }) => ({ ...rest, cpuPerAudioSec })));
if (raw.some((r) => r.ERROR)) console.log('errors:', raw.filter((r) => r.ERROR));

console.log('\n=== medians by content type ===\n');
const summary = [];
for (const id of IDS) {
  for (const ext of ['OFF', 'ON']) {
    const g = ok.filter((r) => r.id === id && r.ext === ext);
    if (!g.length) continue;
    summary.push({
      id,
      ext,
      n: g.length,
      elem: g[0].elem,
      framesMed: median(g.map((r) => (r.frames == null ? -1 : r.frames))),
      framesRange: `${Math.min(...g.map((r) => (r.frames == null ? -1 : r.frames)))}..${Math.max(...g.map((r) => (r.frames == null ? -1 : r.frames)))}`,
      totalCpuMed: median(g.map((r) => r.totalCpuS)),
      totalCpuRange: `${Math.min(...g.map((r) => r.totalCpuS))}..${Math.max(...g.map((r) => r.totalCpuS))}`,
      gpuCpuMed: median(g.map((r) => r.gpuCpuS)),
      cpuPerAudioSecMed: median(g.map((r) => r.cpuPerAudioSec).filter((v) => v != null)),
      videoBytesMed: median(g.map((r) => r.videoBytes)),
      audioSecMed: median(g.map((r) => r.audioSec)),
      stalls: g.reduce((a, r) => a + r.waiting + r.stalled, 0),
      errs: g.reduce((a, r) => a + r.errors, 0),
    });
  }
}
console.table(summary);

console.log('\n=== per-content CPU verdict ===');
for (const id of IDS) {
  const off = summary.find((s) => s.id === id && s.ext === 'OFF');
  const on = summary.find((s) => s.id === id && s.ext === 'ON');
  if (!off || !on) continue;
  const saved = +(off.totalCpuMed - on.totalCpuMed).toFixed(2);
  const pct = off.totalCpuMed > 0 ? +((saved / off.totalCpuMed) * 100).toFixed(1) : 0;
  console.log(`${id}: OFF=${off.totalCpuMed}s ON=${on.totalCpuMed}s saved=${saved}s (${pct}%) | ranges OFF ${off.totalCpuRange} vs ON ${on.totalCpuRange}`);
}
