import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { argOf } from './browser.js';

const ROOT = path.resolve(import.meta.dir, '..'), argv = process.argv.slice(2);
const WITH_BROWSER = argv.includes('--browser'), ONLY = argOf('--only', null, argv);

const MUTANTS = [
  { id: 'M01', cat: 'album art', why: 'revert to reading .src instead of raw attribute', file: 'extension/inject.js', find: 'const art = realArt(barImg);', replace: 'const art = barImg ? barImg.src : null;' },
  { id: 'M02', cat: 'album art', why: 'accept data: placeholder as real art', file: 'extension/inject.js', find: '/^(?:https?:|blob:|\\/)/i.test(r)', replace: 'r.length > 0' },
  { id: 'M03', cat: 'album art', why: 'drop per-host song observer', file: 'extension/inject.js', find: 'songObs.observe(h, OBS_OPTS);', replace: 'void h;' },
  { id: 'M04', cat: 'album art', why: 'treat art we wrote ourselves as page-owned', file: 'extension/inject.js', find: 'if (current && current !== written) return;', replace: 'if (current) return;' },
  { id: 'M05', cat: 'video suppression', why: 'stop diverting video/* SourceBuffers', file: 'extension/inject.js', find: "if (typeof type === 'string' && /^\\s*video\\//i.test(type)) return", replace: 'if (false) return' },
  { id: 'M06', cat: 'video suppression', why: 'divert every SourceBuffer type including audio', file: 'extension/inject.js', find: "if (typeof type === 'string' && /^\\s*video\\//i.test(type)) return", replace: "if (typeof type === 'string') return" },
  { id: 'M07', cat: 'deviceIsAudioOnly', why: 'return false instead of true', file: 'extension/inject.js', find: 'get: () => true,', replace: 'get: () => false,' },
  { id: 'M08', cat: 'deviceIsAudioOnly', why: 'define property on throwaway object', file: 'extension/inject.js', find: "Object.defineProperty(Object.prototype, 'deviceIsAudioOnly', {", replace: "Object.defineProperty({}, 'deviceIsAudioOnly', {" },
  { id: 'M09', cat: 'MockSourceBuffer', why: 'misspell diverted MIME prefix', file: 'extension/inject.js', find: '/^\\s*video\\//i.test(type)', replace: '/^\\s*videos\\//i.test(type)' },
  { id: 'M10', cat: 'MockSourceBuffer', why: 'never throw while updating', file: 'extension/inject.js', find: "if (this._removed || this._pending !== null) throw domErr('InvalidStateError');", replace: "if (false) throw domErr('InvalidStateError');" },
  { id: 'M11', cat: 'MockSourceBuffer', why: 'let remove() mark buffered populated', file: 'extension/inject.js', find: "this._schedule(['update', 'updateend']);\n    }\n    abort()", replace: "this._hasData = true;\n      this._schedule(['update', 'updateend']);\n    }\n    abort()" },
  { id: 'M12', cat: 'MockSourceBuffer', why: 'report populated buffered range before append', file: 'extension/inject.js', find: 'return this._hasData ? FULL_RANGES : EMPTY_RANGES;', replace: 'return FULL_RANGES;' },
  { id: 'M13', cat: 'MockSourceBuffer', why: 'fire updatestart before setting _pending token', file: 'extension/inject.js', find: "this._pending = token;\n      this._fire('updatestart');", replace: "this._fire('updatestart');\n      this._pending = token;" },
  { id: 'M14', cat: 'MockSourceBuffer', why: 'skip removeSourceBuffer hook', file: 'extension/inject.js', find: "if (typeof origRemove === 'function') {", replace: 'if (false) {' },
  { id: 'M15', cat: 'attribute', why: 'stop setting the opt-in attribute', file: 'extension/inject.js', find: "const mark = () => document.documentElement?.setAttribute('data-ytm-audio-only', 'true');", replace: 'const mark = () => {};' },
  { id: 'M16', cat: 'CSS', why: 'reintroduce over-broad ambient rule hiding queue overlays', file: 'extension/styles.css', find: 'html[data-ytm-audio-only="true"] .immersive-background,', replace: 'html[data-ytm-audio-only="true"] ytmusic-player-page #background,\nhtml[data-ytm-audio-only="true"] .immersive-background,' },
  { id: 'M17', cat: 'CSS', why: 'stop hiding the video container', file: 'extension/styles.css', find: 'html[data-ytm-audio-only="true"] video.html5-main-video { display: none !important; }', replace: 'html[data-ytm-audio-only="true"] video.html5-main-video { display: block !important; }' },
  { id: 'M18', cat: 'CSS', why: 'drop black background on song image', file: 'extension/styles.css', find: 'background-color: #000 !important;', replace: 'background-color: transparent !important;' },
  { id: 'M19', cat: 'CSS', why: 'stop neutralising backdrop-filter', file: 'extension/styles.css', find: 'backdrop-filter: none !important;', replace: 'backdrop-filter: inherit !important;' },
  { id: 'M20', cat: 'CSS', why: 'stop releasing will-change layer', file: 'extension/styles.css', find: 'will-change: auto !important;', replace: 'will-change: transform !important;' },
  { id: 'M21', cat: 'CSS', why: 'leave album art unfitted', file: 'extension/styles.css', find: 'object-fit: contain !important;', replace: 'object-fit: fill !important;' },
  { id: 'M22', cat: 'manifest', why: 'drop CSS content script', file: 'extension/manifest.json', find: '"css": ["styles.css"],', replace: '' },
  { id: 'M23', cat: 'manifest', why: 'load MAIN-world script in ISOLATED world', file: 'extension/manifest.json', find: '"world": "MAIN"', replace: '"world": "ISOLATED"' },
  { id: 'M24', cat: 'manifest', why: 'run script at document_idle instead of document_start', file: 'extension/manifest.json', find: '"run_at": "document_start", "world": "MAIN"', replace: '"run_at": "document_idle", "world": "MAIN"' },
  { id: 'M25', cat: 'album art', why: 'stop draining self-mutation records via takeRecords()', file: 'extension/inject.js', find: 'written = art; mainImg.src = art; songObs.takeRecords();', replace: 'written = art; mainImg.src = art;' },
  { id: 'M26', cat: 'album art', why: 'never narrow bar observer to .thumbnail-image-wrapper', file: 'extension/inject.js', find: "const nextScope = barHost.querySelector('.thumbnail-image-wrapper') || barHost;", replace: 'const nextScope = barHost;' },
  { id: 'M27', cat: 'MockSourceBuffer', why: 'skip clearTimeout in abort()', file: 'extension/inject.js', find: 'clearTimeout(this._pending); this._pending = null;', replace: 'this._pending = null;' },
  { id: 'M28', cat: 'MockSourceBuffer', why: 'skip sb.abort() inside removeSourceBuffer', file: 'extension/inject.js', find: 'sb.abort(); sb._removed = true;', replace: 'sb._removed = true;' },
  { id: 'M29', cat: 'MockSourceBuffer', why: 'skip DOM0 on* handler invocation in _fire', file: 'extension/inject.js', find: "if (typeof h === 'function') try { h.call(this, evt); } catch {}", replace: 'void h;' },
  { id: 'M30', cat: 'CSS', why: 'drop immersive ambient suppression rule', file: 'extension/styles.css', find: 'html[data-ytm-audio-only="true"] ytmusic-player-page .background-gradient { display: none !important; }', replace: 'html[data-ytm-audio-only="true"] ytmusic-player-page .background-gradient { display: block !important; }' },
];

function applyMutant(repoDir, m) {
  const file = path.join(repoDir, m.file), src = fs.readFileSync(file, 'utf8'), count = src.split(m.find).length - 1;
  if (count !== 1) return { ok: false, reason: count === 0 ? `anchor not found in ${m.file}` : `anchor matched ${count} times in ${m.file}` };
  fs.writeFileSync(file, src.replace(m.find, m.replace));
  return { ok: true };
}

function copyRepo(dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of ['extension', 'test', 'bench', 'scripts', 'package.json']) {
    const from = path.join(ROOT, entry);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(dest, entry), { recursive: true });
  }
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dest, 'node_modules'));
  return dest;
}

async function runGate(dir, cmd) {
  const proc = Bun.spawn(cmd, { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, output: out + err };
}

const STATIC_GATE = ['bun', 'bench/verify-static.js'], UNIT_GATE = ['bun', 'test', 'test/'];
const BROWSER_GATES = [['bun', 'bench/browser-smoke.js'], ['bun', 'bench/verify-css.js'], ['bun', 'bench/verify-media.js', '--seconds', '10']];
const selected = ONLY ? MUTANTS.filter((m) => m.id === ONLY) : MUTANTS;
if (!selected.length) { console.error(`no mutant matched --only ${ONLY}`); process.exit(2); }

console.log(`\nmutation testing: ${selected.length} mutants, gates = static + unit${WITH_BROWSER ? ' + browser' : ' (use --browser for browser gates)'}\n`);
const baselineDir = copyRepo(path.join(os.tmpdir(), 'ytm-mut-baseline'));
process.stdout.write('baseline (no mutation): ');
const baseStatic = await runGate(baselineDir, STATIC_GATE), baseUnit = await runGate(baselineDir, UNIT_GATE);
let baseOk = baseStatic.code === 0 && baseUnit.code === 0;
if (!baseOk) console.log('\n' + (baseStatic.code ? baseStatic : baseUnit).output.slice(-600));
if (WITH_BROWSER && baseOk) for (const g of BROWSER_GATES) {
  const r = await runGate(baselineDir, g);
  if (r.code !== 0) { baseOk = false; console.log(`\n  baseline FAILED ${g.join(' ')}\n${r.output.slice(-600)}`); }
}
fs.rmSync(baselineDir, { recursive: true, force: true });
console.log(baseOk ? 'PASS' : 'FAIL');
if (!baseOk) process.exit(2);

async function testMutant(m) {
  const dir = copyRepo(path.join(os.tmpdir(), `ytm-mut-${m.id}`));
  try {
    const applied = applyMutant(dir, m);
    if (!applied.ok) return { ...m, status: 'BROKEN', killers: [], detail: applied.reason };
    const killers = [];
    if ((await runGate(dir, STATIC_GATE)).code !== 0) killers.push('static');
    if (!killers.length && (await runGate(dir, UNIT_GATE)).code !== 0) killers.push('unit');
    if (WITH_BROWSER && !killers.length) for (const g of BROWSER_GATES) {
      if ((await runGate(dir, g)).code !== 0) { killers.push(g[1].replace('bench/', '').replace('.js', '')); break; }
    }
    return { ...m, status: killers.length ? 'KILLED' : 'SURVIVED', killers, detail: killers.join(',') };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const results = new Array(selected.length);
let cursor = 0;
await Promise.all(Array.from({ length: WITH_BROWSER ? 1 : Math.min(6, selected.length) }, async () => {
  while (cursor < selected.length) { const i = cursor++; results[i] = await testMutant(selected[i]); }
}));

for (const r of results) console.log(`${r.id}  ${r.status.padEnd(8)} ${r.cat.padEnd(19)} ${r.why}${r.status === 'BROKEN' ? ` (${r.detail})` : r.killers.length ? `  <- ${r.detail}` : ''}`);
const killed = results.filter((r) => r.status === 'KILLED').length, survived = results.filter((r) => r.status === 'SURVIVED'), broken = results.filter((r) => r.status === 'BROKEN').length, scored = killed + survived.length;
console.log('\n================ mutation summary ================');
const byCat = {};
for (const r of results) {
  byCat[r.cat] ??= { killed: 0, survived: 0, broken: 0 };
  byCat[r.cat][r.status === 'KILLED' ? 'killed' : r.status === 'SURVIVED' ? 'survived' : 'broken']++;
}
for (const [cat, c] of Object.entries(byCat)) console.log(`  ${cat.padEnd(20)} killed ${c.killed}/${c.killed + c.survived}${c.broken ? ` (+${c.broken} broken)` : ''}`);
console.log(`\n  kill ratio: ${killed}/${scored} = ${scored ? ((killed / scored) * 100).toFixed(0) : 'n/a'}%`);
if (broken) console.log(`  ${broken} mutant(s) broken.`);
if (survived.length) { console.log('\n  SURVIVORS:'); for (const s of survived) console.log(`    ${s.id}  [${s.cat}] ${s.why}`); }

const auditDir = path.join(ROOT, '.scratch', 'audit');
fs.mkdirSync(auditDir, { recursive: true });
fs.writeFileSync(path.join(auditDir, 'mutation.json'), JSON.stringify({ withBrowser: WITH_BROWSER, killed, scored, results }, null, 2));
process.exit(survived.length || broken ? 1 : 0);
