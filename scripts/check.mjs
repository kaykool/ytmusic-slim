import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url)), quick = process.argv.includes('--quick');
const GATES = [
  { name: 'static', cmd: ['bun', 'bench/verify-static.js'], why: 'manifest shape, shipped payload, and CSS declarations are present and scoped', browser: false },
  { name: 'unit', cmd: ['bun', 'test', 'test/'], why: 'runs the unmodified extension source under a DOM shim', browser: false },
  { name: 'analyzer control', cmd: ['bun', 'bench/pixels-control.js'], why: 'the pixel analyzer distinguishes artwork from absence, so its verdicts can fail', browser: true },
  { name: 'browser smoke', cmd: ['bun', 'bench/browser-smoke.js'], why: 'Brave launches with the extension and the profile is the permitted one', browser: true },
  { name: 'css behavior', cmd: ['bun', 'bench/verify-css.js'], why: 'computed style and real behaviour on a live page', browser: true },
  { name: 'media suppression', cmd: ['bun', 'bench/verify-media.js'], why: 'differential: baseline must decode video, extension must remove it', browser: true },
];

const results = [];
for (const gate of GATES) {
  if (quick && gate.browser) { results.push({ name: gate.name, status: 'skipped', why: gate.why }); console.log(`\n=== SKIP  ${gate.name} (${gate.why}) ===`); continue; }
  console.log(`\n=== RUN   ${gate.name}: ${gate.cmd.join(' ')} ===\n    ${gate.why}`);
  const code = await Bun.spawn(gate.cmd, { cwd: root, stdout: 'inherit', stderr: 'inherit' }).exited;
  results.push({ name: gate.name, status: code === 0 ? 'pass' : 'FAIL', why: gate.why });
  if (code !== 0) { console.error(`\n=== FAIL  ${gate.name} exited ${code} ===`); process.exit(code || 1); }
  console.log(`=== PASS  ${gate.name} ===`);
}

console.log('\n================ check summary ================');
for (const r of results) console.log(`  ${(r.status === 'pass' ? 'PASS' : r.status === 'skipped' ? 'SKIP' : 'FAIL').padEnd(5)} ${r.name.padEnd(18)} ${r.why}`);
console.log(`\n${results.filter((r) => r.status !== 'skipped').length}/${GATES.length} gates ran, all green.`);
if (quick) console.log('NOTE: browser gates were skipped (--quick); this is not a release check.');
