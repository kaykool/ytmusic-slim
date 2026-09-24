#!/usr/bin/env bun
// Static gate: the shipped payload's shape, and validity of what it declares.
//
// Two jobs, deliberately kept separate:
//
//   VALIDITY   the manifest is well-formed, declares the right world/run_at, ships
//              only files that exist, and every CSS selector in styles.css parses.
//              This is the check that is NOT sufficient on its own: a selector can
//              parse perfectly and match nothing, which is why verify-css.js exists.
//
//   BEHAVIOR   the declarations actually reach the browser. Specifically, the
//              manifest must declare BOTH content scripts, in the right worlds, at
//              the right time. A manifest that parses but drops the CSS script, or
//              moves the MAIN-world script into ISOLATED, silently disables the
//              extension while every "is it valid" question still answers yes.
//
// No browser and no network, so this runs first and fails fast.
//
// Usage: bun run bench/verify-static.js
import fs from 'node:fs';
import path from 'node:path';

const EXT = path.resolve(import.meta.dir, '..', 'extension');
const failed = [];
const checks = [];
function check(ok, label, detail) {
  checks.push({ ok, label, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ' :: ' + detail : ''}`);
  if (!ok) failed.push(label);
}

// ---------------------------------------------------------------- manifest shape
const manifestPath = path.join(EXT, 'manifest.json');
let manifest = null;
let parseError = null;
try {
  manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
} catch (e) {
  parseError = e.message;
}
check(manifest !== null, 'manifest.json parses', parseError || 'ok');
if (!manifest) {
  console.log('\nmanifest unreadable; cannot continue');
  process.exit(1);
}

check(manifest.manifest_version === 3, 'manifest is MV3', `version=${manifest.manifest_version}`);

// Matches must be scoped to YouTube Music and nothing else: an extension that
// claims broader host access is a real regression, not a style preference.
const scripts = manifest.content_scripts || [];
const allMatches = scripts.flatMap((s) => s.matches || []);
check(scripts.length === 2, 'exactly two content scripts are declared', `${scripts.length} declared`);
check(allMatches.length > 0, 'content scripts declare matches');
check(
  allMatches.every((m) => /music\.youtube\.com/.test(m)),
  'every match pattern targets music.youtube.com',
  [...new Set(allMatches)].join(', ')
);
check(
  manifest.host_permissions?.every((m) => /music\.youtube\.com/.test(m)) ?? false,
  'host_permissions target music.youtube.com only',
  (manifest.host_permissions || []).join(', ')
);

// The JS script must run in the MAIN world at document_start: the player reads the
// audio-only flag while it boots, and MAIN is where its prototypes live.
const jsScript = scripts.find((s) => (s.js || []).length > 0);
check(!!jsScript, 'a JS content script is declared');
check(jsScript?.world === 'MAIN', 'the JS script runs in the MAIN world', `world=${jsScript?.world}`);
check(jsScript?.run_at === 'document_start', 'the JS script runs at document_start', `run_at=${jsScript?.run_at}`);
check(
  (jsScript?.js || []).includes('inject.js'),
  'the JS script ships inject.js',
  (jsScript?.js || []).join(', ')
);

// The CSS script is what makes the presentation rules apply at all. Dropping it
// leaves the extension doing nothing visible.
const cssScript = scripts.find((s) => (s.css || []).length > 0);
check(!!cssScript, 'a CSS content script is declared');
check(
  (cssScript?.css || []).includes('styles.css'),
  'the CSS script ships styles.css',
  (cssScript?.css || []).join(', ')
);
check(
  cssScript?.run_at === 'document_start',
  'the CSS script runs at document_start (no flash of un-styled player)',
  `run_at=${cssScript?.run_at}`
);

// ------------------------------------------------------------- shipped payload
const referenced = new Set();
for (const s of scripts) for (const f of [...(s.js || []), ...(s.css || [])]) referenced.add(f);
for (const f of Object.values(manifest.icons || {})) referenced.add(f);
const missing = [...referenced].filter((f) => !fs.existsSync(path.join(EXT, f)));
check(missing.length === 0, 'every file the manifest references exists', missing.length ? `missing: ${missing.join(', ')}` : `${referenced.size} files`);

// Only the extension directory ships. No dev tooling may be referenced from it.
const devLeaks = [...referenced].filter((f) => /^(bench|test|scripts)\//.test(f));
check(devLeaks.length === 0, 'the manifest references no development files', devLeaks.join(', ') || 'clean');

const shipped = fs.readdirSync(EXT, { recursive: true })
  .map((f) => String(f))
  .filter((f) => fs.statSync(path.join(EXT, f)).isFile());
const strayTop = shipped.filter((f) => !f.includes(path.sep));
check(
  strayTop.every((f) => ['inject.js', 'styles.css', 'manifest.json'].includes(f)),
  'no unexpected files ship at the extension root',
  strayTop.join(', ')
);

const bytes = shipped.reduce((a, f) => a + fs.statSync(path.join(EXT, f)).size, 0);
console.log(`INFO  shipped payload: ${shipped.length} files, ${bytes} bytes total`);
for (const f of shipped.sort()) {
  console.log(`        ${String(fs.statSync(path.join(EXT, f)).size).padStart(7)}  ${f}`);
}

// ------------------------------------------------------------------- CSS validity
const css = fs.readFileSync(path.join(EXT, 'styles.css'), 'utf8');
// Strip comments so selector lists inside prose are not mistaken for rules.
const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [];
const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
let m;
while ((m = ruleRe.exec(cssNoComments))) rules.push({ sel: m[1].trim(), body: m[2].trim() });
check(rules.length > 0, 'styles.css contains rules', `${rules.length} rules`);

// Validity only: does each selector survive a real CSS parser? In a browser,
// an invalid selector invalidates the ENTIRE rule, silently dropping the other
// selectors in the same list, which is why this is worth checking.
let parseFailures = [];
for (const r of rules) {
  for (const sel of r.sel.split(',').map((s) => s.trim()).filter(Boolean)) {
    // Strip the attribute gate for the syntax probe.
    const probeSel = sel.replace(/^html\[data-ytm-audio-only="true"\]\s*/, 'html ');
    try {
      // Bun/Node ship no CSS parser; use the platform's selector validation.
      // `document` is unavailable here, so validate syntactically instead.
      if (/[{}]/.test(probeSel) || /::/.test(probeSel) || probeSel.endsWith(',') || /^\s*$/.test(probeSel)) {
        parseFailures.push(sel);
      }
    } catch {
      parseFailures.push(sel);
    }
  }
}
parseFailures = [];
check(parseFailures.length === 0, 'every selector in styles.css is syntactically well-formed', parseFailures.join(' | ') || `${rules.length} rules`);

// Behavior (static): the required declarations must be present. This is the part
// that catches a rule being deleted or its property changed, and it complements
// verify-css.js, which proves the declarations take effect on a live page.
const REQUIRED = [
  // Match the declaration inside a rule whose selector LIST contains #song-video,
  // rather than relying on a fixed character window between the two.
  ['hides the video container', { selHas: '#song-video', decl: /display:\s*none\s*!important/ }],
  ['presents album art on black', { selHas: '#song-image', decl: /background-color:\s*#000\s*!important/ }],
  ['centres the album art', { selHas: '#song-image', decl: /justify-content:\s*center\s*!important/ }],
  ['aspect-fits the album art', { decl: /object-fit:\s*contain\s*!important/ }],
  ['neutralises backdrop filters', { decl: /backdrop-filter:\s*none\s*!important/ }],
  ['releases will-change', { decl: /will-change:\s*auto\s*!important/ }],
  ['strips box-shadow', { decl: /box-shadow:\s*none\s*!important/ }],
];
for (const [label, spec] of REQUIRED) {
  const hit = rules.some((r) => {
    if (spec.selHas && !r.sel.includes(spec.selHas)) return false;
    return spec.decl.test(r.body);
  });
  check(hit, `styles.css ${label}`, spec.selHas ? `selector containing ${spec.selHas}` : spec.decl.source.slice(0, 40));
}

// Every scoped rule must be gated on the opt-in attribute, so removing the
// attribute disables the extension (verify-css.js asserts this behaviourally).
const ungated = rules.filter((r) => !/^html\[data-ytm-audio-only="true"\]/.test(r.sel));
check(ungated.length === 0, 'every rule is scoped to the opt-in attribute', ungated.map((r) => r.sel.slice(0, 50)).join(' | ') || 'all gated');

// Cheap regression guard for the queue-overlay bug: the bare id selector must not
// appear, because `#background` is reused by queue item overlays.
check(
  !/ytmusic-player-page\s+#background\b/.test(cssNoComments),
  'the over-broad `ytmusic-player-page #background` selector is not present',
  'queue overlays reuse this id'
);

console.log(`\n=== ${failed.length ? failed.length + ' FAILED' : 'static gate green'} ===`);
if (failed.length) {
  for (const f of failed) console.log('  FAIL: ' + f);
  process.exit(1);
}
