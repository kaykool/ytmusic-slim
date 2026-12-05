import { EXT_DIR, makeChecker, launchBrave, freshPage, PROFILE_DIR, BRAVE_BIN, assertSafeProfile } from './browser.js';

const { check, failed } = makeChecker();
assertSafeProfile(PROFILE_DIR);
check(/brave-origin/.test(BRAVE_BIN), 'binary targets brave-origin', BRAVE_BIN);
check(/BraveSoftware/.test(PROFILE_DIR), 'profile is a real Brave profile', PROFILE_DIR);
console.log(`INFO  binary=${BRAVE_BIN} profile=${PROFILE_DIR}`);

const browser = await launchBrave({ extensionDir: EXT_DIR });
let state, page;
try {
  page = await freshPage(browser);
  await page.evaluateOnNewDocument(`(() => {
    const read = () => { try { return document.documentElement ? document.documentElement.getAttribute('data-ytm-audio-only') : null; } catch (e) { return 'THREW:' + e.name; } };
    window.__early = { atStart: read(), atDomContentLoaded: null, docElAtStart: document.documentElement ? 'HTML' : null };
    document.addEventListener('DOMContentLoaded', () => { window.__early.atDomContentLoaded = read(); });
  })()`);
  await page.goto('https://music.youtube.com/watch?v=9bZkp7q19f0', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('video, audio', { timeout: 60000 });
  await new Promise((r) => setTimeout(r, 6000));
  state = await page.evaluate(`(() => {
    const media = document.querySelector('video, audio');
    return {
      attr: document.documentElement.getAttribute('data-ytm-audio-only'),
      hookInstalled: MediaSource.prototype.addSourceBuffer.toString().includes('MockSourceBuffer'),
      mediaTag: media ? media.tagName : null,
      early: window.__early || null,
      url: location.href,
    };
  })()`);
} finally { await page?.close().catch(() => {}); await browser.close().catch(() => {}); }

console.log('INFO  ' + JSON.stringify(state));
check(state.attr === 'true', 'the opt-in attribute is set on <html>', `data-ytm-audio-only=${state.attr}`);
check(state.hookInstalled, 'the MediaSource hook is installed', 'addSourceBuffer patched');
check(state.early?.atDomContentLoaded === 'true', 'the MAIN-world script sets the attribute before DOMContentLoaded', `at DOMContentLoaded: ${state.early?.atDomContentLoaded}`);
check(state.early?.docElAtStart !== 'THREW', 'reading documentElement at document_start does not throw', `documentElement at probe start: ${state.early?.docElAtStart}`);
check(state.mediaTag === 'AUDIO', 'audio-only mode is active (the player rendered an <audio>)', `media tag=${state.mediaTag}`);
check(/music\.youtube\.com/.test(state.url), 'the page under test is music.youtube.com', state.url);
console.log(`\n=== ${failed.length ? failed.length + ' FAILED' : 'browser smoke green'} ===`);
if (failed.length) process.exit(1);
