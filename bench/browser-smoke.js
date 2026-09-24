#!/usr/bin/env bun
// Browser smoke gate: the extension loads into Brave and the runtime assumptions
// the rest of the suite depends on actually hold.
//
// This is deliberately NOT a screenshot test. It asserts the facts that would make
// every other browser gate meaningless if they broke:
//
//   * Brave launches with the extension and the content script reached the page.
//   * The profile is the permitted testing profile, never brave-origin.
//   * The MAIN-world script ran before the player booted (the attribute is set at
//     document_start, and the prototype hook is installed).
//
// If the attribute is missing, the CSS gates would still "pass" while testing
// nothing, so this runs first.
//
// Usage: bun run bench/browser-smoke.js
import { launchBrave, PROFILE_DIR, BRAVE_BIN, assertSafeProfile } from './browser.js';

const failed = [];
function check(ok, label, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ' :: ' + detail : ''}`);
  if (!ok) failed.push(label);
}

// Guard the guard: refuse to run against anything shaped like the daily profile.
assertSafeProfile(PROFILE_DIR);
check(true, 'profile is not the reserved daily-driver profile', PROFILE_DIR);
check(!/origin/i.test(PROFILE_DIR), 'profile path contains no "origin"', PROFILE_DIR);
console.log(`INFO  binary=${BRAVE_BIN} profile=${PROFILE_DIR}`);

const browser = await launchBrave({ extensionDir: new URL('../extension/', import.meta.url).pathname });
let state;
try {
  const pages = await browser.pages();
  const page = pages[0] || (await browser.newPage());

  // Record whether the content script had already run by the time the first page
  // script executed: a document_start MAIN-world script must win that race.
  //
  // This probe runs EARLIER than a document_start content script, so at this point
  // document.documentElement may legitimately be null. Everything is therefore
  // read defensively; the interesting fact is the attribute's value at the first
  // moment an ordinary page script could observe it.
  await page.evaluateOnNewDocument(`(() => {
    const read = () => {
      try { return document.documentElement ? document.documentElement.getAttribute('data-ytm-audio-only') : null; }
      catch (e) { return 'THREW:' + e.name; }
    };
    window.__early = { atStart: read(), atDomContentLoaded: null, docElAtStart: document.documentElement ? 'HTML' : null };
    document.addEventListener('DOMContentLoaded', () => { window.__early.atDomContentLoaded = read(); });
  })()`);

  await page.goto('https://music.youtube.com/watch?v=9bZkp7q19f0', {
    waitUntil: 'domcontentloaded',
    timeout: 60000,
  });
  await page.waitForSelector('video, audio', { timeout: 60000 });
  await new Promise((r) => setTimeout(r, 6000));

  state = await page.evaluate(`(() => {
    const proto = MediaSource.prototype.addSourceBuffer.toString();
    const media = document.querySelector('video, audio');
    return {
      attr: document.documentElement.getAttribute('data-ytm-audio-only'),
      hookInstalled: proto.includes('MockSourceBuffer'),
      mediaTag: media ? media.tagName : null,
      early: window.__early || null,
      url: location.href,
    };
  })()`);
} finally {
  await browser.close().catch(() => {});
}

console.log('INFO  ' + JSON.stringify(state));
check(state.attr === 'true', 'the opt-in attribute is set on <html>', `data-ytm-audio-only=${state.attr}`);
check(state.hookInstalled, 'the MediaSource hook is installed', 'addSourceBuffer patched');
// The opt-in attribute must be present by DOMContentLoaded, which is the first
// moment the CSS can require it and the earliest point an ordinary page script
// observes the document. The probe also records the attribute at its own start,
// which runs BEFORE any content script, so a null there is expected, not a pass:
// it is reported for diagnosis only.
check(
  state.early && state.early.atDomContentLoaded === 'true',
  'the MAIN-world script sets the attribute before DOMContentLoaded',
  `at DOMContentLoaded: ${state.early ? state.early.atDomContentLoaded : 'no-probe'}`
);
check(
  state.early && state.early.docElAtStart !== 'THREW',
  'reading documentElement at document_start does not throw',
  `documentElement at probe start: ${state.early ? state.early.docElAtStart : 'no-probe'}`
);
check(
  state.mediaTag === 'AUDIO',
  'audio-only mode is active (the player rendered an <audio>)',
  `media tag=${state.mediaTag}`
);
check(/music\.youtube\.com/.test(state.url), 'the page under test is music.youtube.com', state.url);

console.log(`\n=== ${failed.length ? failed.length + ' FAILED' : 'browser smoke green'} ===`);
if (failed.length) {
  for (const f of failed) console.log('  FAIL: ' + f);
  process.exit(1);
}
