#!/usr/bin/env bun
// Mutation testing for the extension.
//
// Copies the repo into a scratch dir, injects ONE realistic bug into the shipped
// extension, runs the gates, and records whether the bug is caught. A mutant that
// survives means the gates do not actually constrain that behaviour.
//
// Mutants are written as textual patches against the real shipped files, so a
// mutant that fails to apply is reported as BROKEN rather than counted as a kill.
//
// Usage:
//   bun run bench/mutate.js                 # unit gate only (fast, no browser)
//   bun run bench/mutate.js --browser       # include the browser gates (slow)
//   bun run bench/mutate.js --only M03
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dir, '..');
const argv = process.argv.slice(2);
const WITH_BROWSER = argv.includes('--browser');
const ONLY = (() => { const i = argv.indexOf('--only'); return i >= 0 ? argv[i + 1] : null; })();

// ---------------------------------------------------------------------------
// The mutants. Each is a small, plausible mistake someone could actually make,
// not a synthetic syntax break. `cat` names the behaviour class it attacks.
// ---------------------------------------------------------------------------
const MUTANTS = [
  {
    id: 'M01',
    cat: 'album art',
    why: 'revert to reading .src instead of the raw attribute (the empty-src page-URL trap)',
    file: 'extension/inject.js',
    find: `    const art = realArt(document.querySelector(BAR_IMG));`,
    replace: `    const art = document.querySelector(BAR_IMG) ? document.querySelector(BAR_IMG).src : null;`,
  },
  {
    id: 'M02',
    cat: 'album art',
    why: 'accept a data: placeholder as if it were real art',
    file: 'extension/inject.js',
    find: `    if (!raw || raw.startsWith('data:')) return null;`,
    replace: `    if (!raw) return null;`,
  },
  {
    id: 'M03',
    cat: 'album art',
    why: 'drop the observers and re-sync only once at DOMContentLoaded',
    file: 'extension/inject.js',
    find: `      new MutationObserver(syncAlbumArt).observe(host, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['src']
      });`,
    replace: `      void host;`,
  },
  {
    id: 'M04',
    cat: 'album art',
    why: 'treat art we wrote ourselves as page-owned and refuse to refresh it',
    file: 'extension/inject.js',
    find: `    if (current && current !== written) return; // the page rendered its own art`,
    replace: `    if (current) return;`,
  },
  {
    id: 'M05',
    cat: 'video suppression',
    why: 'stop diverting video/* SourceBuffers (the fallback path dies)',
    file: 'extension/inject.js',
    find: `      if (typeof type === 'string' && type.startsWith('video/')) {`,
    replace: `      if (false) {`,
  },
  {
    id: 'M06',
    cat: 'video suppression',
    why: 'divert every SourceBuffer type, including audio',
    file: 'extension/inject.js',
    find: `      if (typeof type === 'string' && type.startsWith('video/')) {`,
    replace: `      if (typeof type === 'string') {`,
  },
  {
    id: 'M07',
    cat: 'deviceIsAudioOnly',
    why: 'return false instead of true, so the player never enters audio-only mode',
    file: 'extension/inject.js',
    find: `      get() {
        return true;
      },`,
    replace: `      get() {
        return false;
      },`,
  },
  {
    id: 'M08',
    cat: 'deviceIsAudioOnly',
    why: 'define the property on a throwaway object instead of Object.prototype',
    file: 'extension/inject.js',
    find: `    Object.defineProperty(Object.prototype, 'deviceIsAudioOnly', {`,
    replace: `    Object.defineProperty({}, 'deviceIsAudioOnly', {`,
  },
  {
    id: 'M09',
    cat: 'MockSourceBuffer',
    why: 'misspell the diverted MIME prefix so real video types are not caught',
    file: 'extension/inject.js',
    find: `type.startsWith('video/')`,
    replace: `type.startsWith('videos/')`,
  },
  {
    id: 'M10',
    cat: 'MockSourceBuffer',
    why: 'never throw while updating (spec violation)',
    file: 'extension/inject.js',
    find: `    appendBuffer() {
      // MSE 2 section 5.5.4 step 2.
      if (this.updating) throw new Error('InvalidStateError');`,
    replace: `    appendBuffer() {
      if (false) throw new Error('InvalidStateError');`,
  },
  {
    id: 'M11',
    cat: 'MockSourceBuffer',
    why: 'let abort leave the pending update in place (update after abort)',
    file: 'extension/inject.js',
    find: `    abort() {
      if (!this.updating) return;
      clearTimeout(this._pending);`,
    replace: `    abort() {
      if (!this.updating) return;`,
  },
  {
    id: 'M12',
    cat: 'MockSourceBuffer',
    why: 'report a populated buffered range before anything was appended',
    file: 'extension/inject.js',
    find: `      if (!this._hasData) {`,
    replace: `      if (false) {`,
  },
  {
    id: 'M13',
    cat: 'attribute',
    why: 'stop setting the opt-in attribute, so every scoped CSS rule goes inert',
    file: 'extension/inject.js',
    find: `  document.documentElement.setAttribute('data-ytm-audio-only', 'true');`,
    replace: `  void 0;`,
  },
  {
    id: 'M14',
    cat: 'CSS',
    why: 'reintroduce the over-broad ambient rule that hides queue overlays',
    file: 'extension/styles.css',
    find: `html[data-ytm-audio-only="true"] .immersive-background,`,
    replace: `html[data-ytm-audio-only="true"] ytmusic-player-page #background,
html[data-ytm-audio-only="true"] .immersive-background,`,
  },
  {
    id: 'M15',
    cat: 'CSS',
    why: 'stop hiding the video container',
    file: 'extension/styles.css',
    // Anchor on the whole suppression rule so the mutant is OBSERVABLE: mutating
    // only the `video.html5-main-video` arm would be an equivalent mutant, because
    // in audio-only mode no <video> element exists for it to match.
    find: `html[data-ytm-audio-only="true"] #song-video,
html[data-ytm-audio-only="true"] #player video,
html[data-ytm-audio-only="true"] video.html5-main-video {
  display: none !important;`,
    replace: `html[data-ytm-audio-only="true"] #song-video,
html[data-ytm-audio-only="true"] #player video,
html[data-ytm-audio-only="true"] video.html5-main-video {
  display: block !important;`,
  },
  {
    id: 'M16',
    cat: 'CSS',
    why: 'drop the black background the album art is presented on',
    file: 'extension/styles.css',
    find: `  background-color: #000 !important;`,
    replace: `  background-color: transparent !important;`,
  },
  {
    id: 'M17',
    cat: 'CSS',
    why: 'stop neutralising backdrop-filter blur in the player',
    file: 'extension/styles.css',
    find: `  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;`,
    replace: `  backdrop-filter: inherit !important;`,
  },
  {
    id: 'M18',
    cat: 'CSS',
    why: 'stop releasing the player page compositing layer',
    file: 'extension/styles.css',
    find: `html[data-ytm-audio-only="true"] ytmusic-player-page,
html[data-ytm-audio-only="true"] ytmusic-player {
  will-change: auto !important;`,
    replace: `html[data-ytm-audio-only="true"] ytmusic-player-page,
html[data-ytm-audio-only="true"] ytmusic-player {
  will-change: transform !important;`,
  },
  {
    id: 'M19',
    cat: 'CSS',
    why: 'leave album art unfitted so it is not aspect-contained',
    file: 'extension/styles.css',
    find: `  object-fit: contain !important;`,
    replace: `  object-fit: fill !important;`,
  },
  {
    id: 'M20',
    cat: 'manifest',
    why: 'drop the CSS content script so no styling ships at all',
    file: 'extension/manifest.json',
    find: `      "css": [
        "styles.css"
      ],`,
    replace: ``,
  },
  {
    id: 'M21',
    cat: 'manifest',
    why: 'load the MAIN-world script in the isolated world instead',
    file: 'extension/manifest.json',
    find: `      "world": "MAIN"`,
    replace: `      "world": "ISOLATED"`,
  },
  {
    id: 'M22',
    cat: 'manifest',
    why: 'run the script at document_idle instead of document_start',
    file: 'extension/manifest.json',
    find: `      "run_at": "document_start",
      "world": "MAIN"`,
    replace: `      "run_at": "document_idle",
      "world": "MAIN"`,
  },
];

// ---------------------------------------------------------------------------
function applyMutant(repoDir, m) {
  const file = path.join(repoDir, m.file);
  const src = fs.readFileSync(file, 'utf8');
  if (!src.includes(m.find)) {
    return { ok: false, reason: `anchor not found in ${m.file}` };
  }
  const count = src.split(m.find).length - 1;
  if (count !== 1) {
    return { ok: false, reason: `anchor matched ${count} times in ${m.file} (needs exactly 1)` };
  }
  fs.writeFileSync(file, src.replace(m.find, m.replace));
  return { ok: true };
}

function copyRepo(dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  // Everything the gates need, excluding heavy/irrelevant trees.
  for (const entry of ['extension', 'test', 'bench', 'scripts', 'package.json']) {
    const from = path.join(ROOT, entry);
    if (!fs.existsSync(from)) continue;
    fs.cpSync(from, path.join(dest, entry), { recursive: true });
  }
  // Reuse the real node_modules rather than copying it.
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dest, 'node_modules'));
  return dest;
}

async function runGate(dir, cmd) {
  const proc = Bun.spawn(cmd, { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
  const out = await new Response(proc.stdout).text();
  const err = await new Response(proc.stderr).text();
  const code = await proc.exited;
  return { code, output: out + err };
}

// The mutation harness runs the SAME gate set as `bun run check`, so a mutant that
// survives here would also survive the real gate. Keep this list in sync with
// scripts/check.mjs.
const STATIC_GATE = ['bun', 'bench/verify-static.js'];
const UNIT_GATE = ['bun', 'test', 'test/'];
const BROWSER_GATES = [
  ['bun', 'bench/browser-smoke.js'],
  ['bun', 'bench/verify-css.js'],
  ['bun', 'bench/verify-media.js', '--seconds', '10'],
];

const selected = ONLY ? MUTANTS.filter((m) => m.id === ONLY) : MUTANTS;
if (!selected.length) {
  console.error(`no mutant matched --only ${ONLY}`);
  process.exit(2);
}

console.log(`\nmutation testing: ${selected.length} mutants, gates = static + unit${WITH_BROWSER ? ' + browser' : ' (use --browser for browser gates)'}\n`);

// Sanity: the UNMUTATED tree must pass the gates, or every "kill" below is suspect.
const baselineDir = copyRepo(path.join(os.tmpdir(), 'ytm-mut-baseline'));
process.stdout.write('baseline (no mutation): ');
const baseStatic = await runGate(baselineDir, STATIC_GATE);
const baseUnit = await runGate(baselineDir, UNIT_GATE);
let baseOk = baseStatic.code === 0 && baseUnit.code === 0;
if (baseStatic.code !== 0) { console.log('\n  baseline FAILED static gate'); console.log(baseStatic.output.slice(-600)); }
if (baseUnit.code !== 0) { console.log('\n  baseline FAILED unit gate'); console.log(baseUnit.output.slice(-600)); }
if (WITH_BROWSER) {
  for (const g of BROWSER_GATES) {
    const r = await runGate(baselineDir, g);
    if (r.code !== 0) { baseOk = false; console.log(`\n  baseline FAILED ${g.join(' ')}`); console.log(r.output.slice(-600)); }
  }
}
console.log(baseOk ? 'PASS' : 'FAIL');
if (!baseOk) {
  console.error('\nBaseline is not green: fix that before trusting any mutation result.');
  process.exit(2);
}
fs.rmSync(baselineDir, { recursive: true, force: true });

const results = [];
for (const m of selected) {
  const dir = copyRepo(path.join(os.tmpdir(), `ytm-mut-${m.id}`));
  const applied = applyMutant(dir, m);
  if (!applied.ok) {
    results.push({ ...m, status: 'BROKEN', detail: applied.reason });
    console.log(`${m.id}  BROKEN   ${m.why}  (${applied.reason})`);
    fs.rmSync(dir, { recursive: true, force: true });
    continue;
  }

  const killers = [];
  const r0 = await runGate(dir, STATIC_GATE);
  if (r0.code !== 0) killers.push('static');
  const r1 = killers.length ? { code: 0 } : await runGate(dir, UNIT_GATE);
  if (r1.code !== 0) killers.push('unit');

  if (WITH_BROWSER && !killers.length) {
    for (const g of BROWSER_GATES) {
      const r = await runGate(dir, g);
      if (r.code !== 0) { killers.push(g[1].replace('bench/', '').replace('.js', '')); break; }
    }
  }

  const status = killers.length ? 'KILLED' : 'SURVIVED';
  results.push({ ...m, status, killers, detail: killers.join(',') });
  console.log(`${m.id}  ${status.padEnd(8)} ${m.cat.padEnd(19)} ${m.why}${killers.length ? '  <- ' + killers.join(',') : ''}`);
  fs.rmSync(dir, { recursive: true, force: true });
}

const killed = results.filter((r) => r.status === 'KILLED').length;
const survived = results.filter((r) => r.status === 'SURVIVED');
const broken = results.filter((r) => r.status === 'BROKEN').length;
const scored = killed + survived.length;

console.log('\n================ mutation summary ================');
const byCat = {};
for (const r of results) {
  byCat[r.cat] ??= { killed: 0, survived: 0, broken: 0 };
  if (r.status === 'KILLED') byCat[r.cat].killed++;
  else if (r.status === 'SURVIVED') byCat[r.cat].survived++;
  else byCat[r.cat].broken++;
}
for (const [cat, c] of Object.entries(byCat)) {
  console.log(`  ${cat.padEnd(20)} killed ${c.killed}/${c.killed + c.survived}${c.broken ? ` (+${c.broken} broken)` : ''}`);
}
console.log(`\n  kill ratio: ${killed}/${scored} = ${scored ? ((killed / scored) * 100).toFixed(0) : 'n/a'}%`);
if (broken) console.log(`  ${broken} mutant(s) could not be applied and are excluded from the ratio.`);
if (survived.length) {
  console.log('\n  SURVIVORS (each needs a decision: coverage gap, or proven equivalent):');
  for (const s of survived) console.log(`    ${s.id}  [${s.cat}] ${s.why}`);
}
fs.writeFileSync(
  path.join(ROOT, '.scratch', 'audit', 'mutation.json'),
  JSON.stringify({ withBrowser: WITH_BROWSER, killed, scored, results }, null, 2)
);
process.exit(survived.length ? 1 : 0);
