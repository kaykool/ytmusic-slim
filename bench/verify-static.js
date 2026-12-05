import fs from 'node:fs';
import path from 'node:path';
import { EXT_DIR, makeChecker } from './browser.js';

const { check, failed } = makeChecker();
let manifest = null, parseError = null;
try { manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'manifest.json'), 'utf8')); } catch (e) { parseError = e.message; }
check(manifest !== null, 'manifest.json parses', parseError || 'ok');
if (!manifest) process.exit(1);

check(manifest.manifest_version === 3, 'manifest is MV3', `version=${manifest.manifest_version}`);
const scripts = manifest.content_scripts || [], allMatches = scripts.flatMap((s) => s.matches || []);
check(scripts.length === 2, 'exactly two content scripts are declared', `${scripts.length} declared`);
check(allMatches.length > 0, 'content scripts declare matches');
check(allMatches.every((m) => /music\.youtube\.com/.test(m)), 'every match pattern targets music.youtube.com', [...new Set(allMatches)].join(', '));
check(manifest.host_permissions?.every((m) => /music\.youtube\.com/.test(m)) ?? false, 'host_permissions target music.youtube.com only', (manifest.host_permissions || []).join(', '));

const jsScript = scripts.find((s) => (s.js || []).length > 0);
check(!!jsScript, 'a JS content script is declared');
check(jsScript?.world === 'MAIN', 'the JS script runs in the MAIN world', `world=${jsScript?.world}`);
check(jsScript?.run_at === 'document_start', 'the JS script runs at document_start', `run_at=${jsScript?.run_at}`);
check((jsScript?.js || []).includes('inject.js'), 'the JS script ships inject.js', (jsScript?.js || []).join(', '));

const cssScript = scripts.find((s) => (s.css || []).length > 0);
check(!!cssScript, 'a CSS content script is declared');
check((cssScript?.css || []).includes('styles.css'), 'the CSS script ships styles.css', (cssScript?.css || []).join(', '));
check(cssScript?.run_at === 'document_start', 'the CSS script runs at document_start', `run_at=${cssScript?.run_at}`);

const referenced = new Set(Object.values(manifest.icons || {}));
for (const s of scripts) for (const f of [...(s.js || []), ...(s.css || [])]) referenced.add(f);
const missing = [...referenced].filter((f) => !fs.existsSync(path.join(EXT_DIR, f)));
check(missing.length === 0, 'every file the manifest references exists', missing.length ? `missing: ${missing.join(', ')}` : `${referenced.size} files`);
const devLeaks = [...referenced].filter((f) => /^(bench|test|scripts)\//.test(f));
check(devLeaks.length === 0, 'the manifest references no development files', devLeaks.join(', ') || 'clean');

const shipped = fs.readdirSync(EXT_DIR, { recursive: true }).map(String).filter((f) => fs.statSync(path.join(EXT_DIR, f)).isFile());
const strayTop = shipped.filter((f) => !f.includes(path.sep));
check(strayTop.every((f) => ['inject.js', 'styles.css', 'manifest.json'].includes(f)), 'no unexpected files ship at the extension root', strayTop.join(', '));
const bytes = shipped.reduce((a, f) => a + fs.statSync(path.join(EXT_DIR, f)).size, 0);
console.log(`INFO  shipped payload: ${shipped.length} files, ${bytes} bytes total`);
for (const f of shipped.sort()) console.log(`        ${String(fs.statSync(path.join(EXT_DIR, f)).size).padStart(7)}  ${f}`);

const css = fs.readFileSync(path.join(EXT_DIR, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [];
for (let m, re = /([^{}]+)\{([^{}]*)\}/g; (m = re.exec(css)); ) rules.push({ sel: m[1].trim(), body: m[2].trim() });
check(rules.length > 0, 'styles.css contains rules', `${rules.length} rules`);

const parseFailures = [];
for (const r of rules) {
  for (const sel of r.sel.split(',').map((s) => s.trim())) {
    const br = (sel.match(/\[/g) || []).length === (sel.match(/\]/g) || []).length;
    const par = (sel.match(/\(/g) || []).length === (sel.match(/\)/g) || []).length;
    if (!sel || /[{}]|\.\.|##|\[\]/.test(sel) || /^[+>~]|[+>~]$/.test(sel) || !br || !par) parseFailures.push(sel || '(empty)');
  }
  const decls = r.body.split(';').map((d) => d.trim()).filter(Boolean);
  if (!decls.length || decls.some((d) => !/^[a-z-]+\s*:\s*[^:]+$/i.test(d))) parseFailures.push(`bad decl in: ${r.sel.slice(0, 40)}`);
}
check(parseFailures.length === 0, 'every rule in styles.css has well-formed selectors and declarations', parseFailures.join(' | ') || `${rules.length} rules`);

const REQUIRED = [
  ['hides the video container', { selHas: '#song-video', decl: /display:\s*none\s*!important/ }],
  ['presents album art on black', { selHas: '#song-image', decl: /background-color:\s*#000\s*!important/ }],
  ['centres the album art', { selHas: '#song-image', decl: /justify-content:\s*center\s*!important/ }],
  ['aspect-fits the album art', { decl: /object-fit:\s*contain\s*!important/ }],
  ['suppresses ambient background', { selHas: '.immersive-background', decl: /display:\s*none\s*!important/ }],
  ['neutralises backdrop filters', { decl: /backdrop-filter:\s*none\s*!important/ }],
  ['releases will-change', { decl: /will-change:\s*auto\s*!important/ }],
  ['strips box-shadow and text-shadow', { decl: /box-shadow:\s*none\s*!important.*text-shadow:\s*none\s*!important/s }],
];
for (const [label, spec] of REQUIRED) {
  check(rules.some((r) => (!spec.selHas || r.sel.includes(spec.selHas)) && spec.decl.test(r.body)), `styles.css ${label}`, spec.selHas ? `selector containing ${spec.selHas}` : spec.decl.source.slice(0, 40));
}

const ungated = rules.flatMap((r) => r.sel.split(',').map((s) => s.trim()).filter((s) => !/^html\[data-ytm-audio-only="true"\]/.test(s)));
check(ungated.length === 0, 'every selector arm is scoped to the opt-in attribute', ungated.map((s) => s.slice(0, 50)).join(' | ') || 'all gated');
check(!/ytmusic-player-page\s+#background\b/.test(css), 'the over-broad `ytmusic-player-page #background` selector is not present', 'queue overlays reuse this id');
console.log(`\n=== ${failed.length ? failed.length + ' FAILED' : 'static gate green'} ===`);
if (failed.length) process.exit(1);
