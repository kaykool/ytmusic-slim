import { EXT_DIR, argOf, launchBrave, freshPage, openAndPlay, samplePlayback, processCpu, cpuDelta, median } from './browser.js';
import { PROBE_SOURCE, SNAPSHOT } from './probe.js';

const RUNS = Number(argOf('--runs', 3)), SECONDS = Number(argOf('--seconds', 16)), URL_ARG = argOf('--url', null);
const IDS = URL_ARG ? [URL_ARG] : argOf('--ids', '9bZkp7q19f0,dQw4w9WgXcQ,kJQP7kiw5Fk').split(',');
const AS_JSON = process.argv.includes('--json');

async function one({ withExtension, id, seconds }) {
  const browser = await launchBrave({ extensionDir: withExtension ? EXT_DIR : null });
  let page;
  try {
    page = await freshPage(browser);
    await page.evaluateOnNewDocument(PROBE_SOURCE);
    const started = await openAndPlay(page, /^https?:/.test(id) ? id : `https://music.youtube.com/watch?v=${id}`);
    await new Promise((r) => setTimeout(r, 3000));
    const b = await processCpu(browser), t0 = Date.now(), samples = await samplePlayback(page, seconds, SNAPSHOT), wall = (Date.now() - t0) / 1000;
    const dCpu = cpuDelta(b, await processCpu(browser)), f = samples[samples.length - 1] || {}, m = f.media || {};
    const inc = samples.slice(1).filter((s, i) => (s.media?.currentTime ?? 0) > (samples[i].media?.currentTime ?? 0)).length;
    const sumBy = (p) => Object.entries(f.appendedBytes || {}).filter(([t]) => t.startsWith(p)).reduce((x, [, y]) => x + y, 0);
    return {
      id, ext: withExtension ? 'ON' : 'OFF', started, elem: m.tag, frames: m.totalVideoFrames,
      audioSec: +((m.currentTime ?? 0) - (samples[0]?.media?.currentTime ?? 0)).toFixed(2), wall,
      inc: `${inc}/${Math.max(1, samples.length - 1)}`, sb: (f.sbTypes || []).map((s) => s.split(';')[0]).join('+') || '(none)',
      videoBytes: sumBy('video/'), audioBytes: sumBy('audio/'), waiting: f.events?.waiting ?? 0,
      stalled: f.events?.stalled ?? 0, errors: f.events?.error ?? 0, totalCpuS: +dCpu.total.toFixed(2),
      gpuCpuS: +(dCpu.byType.gpu ?? dCpu.byType.GPU ?? 0).toFixed(2), rendererCpuS: +(dCpu.byType.renderer ?? 0).toFixed(2), cpuPerAudioSec: null,
    };
  } finally { await page?.close().catch(() => {}); await browser.close().catch(() => {}); }
}

const raw = [];
for (const id of IDS) for (const withExtension of [false, true]) for (let r = 0; r < RUNS; r++) {
  try { raw.push(await one({ withExtension, id, seconds: SECONDS })); }
  catch (err) { raw.push({ id, ext: withExtension ? 'ON' : 'OFF', ERROR: String(err).slice(0, 100) }); }
}
const ok = raw.filter((r) => !r.ERROR);
for (const r of ok) r.cpuPerAudioSec = r.audioSec > 0 ? +(r.totalCpuS / r.audioSec).toFixed(3) : null;
if (AS_JSON) { console.log(JSON.stringify({ runs: RUNS, seconds: SECONDS, results: raw }, null, 2)); process.exit(0); }

console.log(`\n=== raw runs (${RUNS} per config, ${SECONDS}s window) ===\n`);
console.table(ok);
if (raw.some((r) => r.ERROR)) console.log('errors:', raw.filter((r) => r.ERROR));

const summary = [];
for (const id of IDS) for (const ext of ['OFF', 'ON']) {
  const g = ok.filter((r) => r.id === id && r.ext === ext);
  if (!g.length) continue;
  const cpus = g.map((r) => r.totalCpuS);
  summary.push({
    id, ext, n: g.length, elem: g[0].elem, framesMed: median(g.map((r) => (r.frames == null ? -1 : r.frames))),
    totalCpuMed: median(cpus), totalCpuRange: `${Math.min(...cpus)}..${Math.max(...cpus)}`, gpuCpuMed: median(g.map((r) => r.gpuCpuS)),
    cpuPerAudioSecMed: median(g.map((r) => r.cpuPerAudioSec).filter((v) => v != null)), videoBytesMed: median(g.map((r) => r.videoBytes)),
    audioSecMed: median(g.map((r) => r.audioSec)), stalls: g.reduce((a, r) => a + r.waiting + r.stalled, 0), errs: g.reduce((a, r) => a + r.errors, 0),
  });
}
console.log('\n=== medians by content type ===\n');
console.table(summary);
console.log('\n=== per-content CPU verdict ===');
for (const id of IDS) {
  const off = summary.find((s) => s.id === id && s.ext === 'OFF'), on = summary.find((s) => s.id === id && s.ext === 'ON');
  if (!off || !on) continue;
  const saved = +(off.totalCpuMed - on.totalCpuMed).toFixed(2), pct = off.totalCpuMed > 0 ? +((saved / off.totalCpuMed) * 100).toFixed(1) : 0;
  console.log(`${id}: OFF=${off.totalCpuMed}s ON=${on.totalCpuMed}s saved=${saved}s (${pct}%) | ranges OFF ${off.totalCpuRange} vs ON ${on.totalCpuRange}`);
}
