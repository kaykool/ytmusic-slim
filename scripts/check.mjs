import { fileURLToPath } from 'node:url';

// Entry point for `bun run check`.
//
// The previous implementation could not fail: it read `totalVideoFrames` from
// `document.querySelector('video, audio')`, and once the extension works YouTube
// Music renders an <audio> element, which has no getVideoPlaybackQuality, so the
// value coerced to 0 and `totalVideoFrames > 0` was compared against a constant.
// It asserted "an audio element reports no video frames", not "video decoding was
// suppressed". The replacement is differential: it runs the page with the extension
// off and on, refuses to score unless the BASELINE actually decoded video, and only
// then asserts the extension removed it.
//
// Gates, in order of cost:
//   1. unit      - the real inject.js under a DOM shim, no browser
//   2. css       - computed style and behaviour on a live page
//   3. media     - differential video-suppression, with the baseline as control
//   4. controls  - the pixel analyzer must be able to fail
//
// Usage: bun run check [--quick]   (--quick skips the browser gates)

const root = fileURLToPath(new URL('../', import.meta.url));
const quick = process.argv.includes('--quick');

const GATES = [
  {
    name: 'static',
    cmd: ['bun', 'bench/verify-static.js'],
    why: 'manifest shape, shipped payload, and CSS declarations are present and scoped',
    browser: false,
  },
  {
    name: 'unit',
    cmd: ['bun', 'test', 'test/'],
    why: 'runs the unmodified extension source under a DOM shim',
    browser: false,
  },
  {
    name: 'analyzer control',
    cmd: ['bun', 'bench/pixels-control.js'],
    why: 'the pixel analyzer distinguishes artwork from absence, so its verdicts can fail',
    browser: true,
  },
  {
    name: 'browser smoke',
    cmd: ['bun', 'bench/browser-smoke.js'],
    why: 'Brave launches with the extension and the profile is the permitted one',
    browser: true,
  },
  {
    name: 'css behavior',
    cmd: ['bun', 'bench/verify-css.js'],
    why: 'computed style and real behaviour on a live page',
    browser: true,
  },
  {
    name: 'media suppression',
    cmd: ['bun', 'bench/verify-media.js'],
    why: 'differential: baseline must decode video, extension must remove it',
    browser: true,
  },
];

const results = [];
for (const gate of GATES) {
  if (quick && gate.browser) {
    results.push({ name: gate.name, status: 'skipped', why: gate.why, note: '--quick' });
    console.log(`\n=== SKIP  ${gate.name} (${gate.why}) ===`);
    continue;
  }
  console.log(`\n=== RUN   ${gate.name}: ${gate.cmd.join(' ')} ===`);
  console.log(`    ${gate.why}`);
  const proc = Bun.spawn(gate.cmd, { cwd: root, stdout: 'inherit', stderr: 'inherit' });
  const code = await proc.exited;
  results.push({ name: gate.name, status: code === 0 ? 'pass' : 'FAIL', why: gate.why, code });
  if (code !== 0) {
    console.error(`\n=== FAIL  ${gate.name} exited ${code} ===`);
    console.error('Aborting: a failing gate means the extension is not verified.');
    process.exit(code || 1);
  }
  console.log(`=== PASS  ${gate.name} ===`);
}

console.log('\n================ check summary ================');
for (const r of results) {
  const mark = r.status === 'pass' ? 'PASS' : r.status === 'skipped' ? 'SKIP' : 'FAIL';
  console.log(`  ${mark.padEnd(5)} ${r.name.padEnd(18)} ${r.why}`);
}
const ran = results.filter((r) => r.status !== 'skipped').length;
console.log(`\n${ran}/${GATES.length} gates ran, all green.`);
if (quick) console.log('NOTE: browser gates were skipped (--quick); this is not a release check.');
