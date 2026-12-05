import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

export const EXT_DIR = path.resolve(import.meta.dir, '..', 'extension');
export const BRAVE_BIN = process.env.BRAVE_BIN || '/usr/bin/brave-origin';
export const PROFILE_DIR = process.env.BRAVE_USER_DATA_DIR || '/home/sw/.config/BraveSoftware/Brave-Origin';

export const argOf = (name, dflt, argv = process.argv.slice(2)) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };

export function makeChecker() {
  const failed = [], notes = [];
  const check = (ok, label, detail) => {
    const line = `${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ' :: ' + detail : ''}`;
    (ok ? notes : failed).push(line);
    console.log(line);
    return ok;
  };
  return { check, failed, notes };
}

export function assertSafeProfile(dir) {
  const resolved = path.resolve(dir);
  if (!resolved.includes('BraveSoftware') || resolved.startsWith('/tmp')) {
    throw new Error(`refusing to launch: profile "${dir}" is not a real Brave profile.`);
  }
}

export function assertProfileUsable(dir) {
  assertSafeProfile(dir);
  if (!fs.existsSync(dir)) throw new Error(`profile directory does not exist: ${dir}`);
  const probe = path.join(dir, '.ytm-write-probe');
  try { fs.writeFileSync(probe, ''); fs.unlinkSync(probe); }
  catch (err) { throw new Error(`profile directory is not writable: ${dir} (${err.code || err.message}).`); }
  if (!fs.existsSync(BRAVE_BIN)) throw new Error(`brave binary not found: ${BRAVE_BIN}`);
}

export async function launchBrave({ extensionDir = null, windowSize = '1280,900' } = {}) {
  assertProfileUsable(PROFILE_DIR);
  const args = [
    '--no-first-run', '--no-default-browser-check', '--noerrdialogs', '--hide-crash-restore-bubble',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio', `--window-size=${windowSize}`,
    '--window-position=32000,32000', '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
  ];
  if (extensionDir) args.push(`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`);
  return puppeteer.launch({
    executablePath: BRAVE_BIN, userDataDir: PROFILE_DIR, headless: false, args, defaultViewport: null, protocolTimeout: 180000,
    ignoreDefaultArgs: ['--disable-extensions', '--password-store=basic', '--use-mock-keychain', '--enable-automation', '--disable-sync'],
  });
}

export async function freshPage(browser) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 }).catch(() => {});
  return page;
}

export async function openAndPlay(page, url, { timeout = 60000 } = {}) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
  await page.waitForSelector('video, audio', { timeout });
  return page.waitForFunction(() => {
    const el = document.querySelector('video, audio');
    if (!el) return false;
    if (el.paused) el.play().catch(() => {});
    return el.readyState >= 2 && !el.paused;
  }, { timeout: 45000, polling: 500 }).then(() => true).catch(() => false);
}

export async function samplePlayback(page, seconds, expr, minSteps = 1) {
  const steps = Math.max(minSteps, Math.round((seconds * 1000) / 2000)), stepMs = (seconds * 1000) / steps, samples = [];
  for (let i = 0; i < steps; i++) { await new Promise((r) => setTimeout(r, stepMs)); samples.push(await page.evaluate(expr)); }
  return samples;
}

export async function processCpu(browser) {
  const session = await browser.target().createCDPSession();
  try {
    const { processInfo } = await session.send('SystemInfo.getProcessInfo');
    const byType = {};
    let total = 0;
    for (const p of processInfo) {
      const t = p.type || 'other', cpu = p.cpuTime || 0;
      byType[t] = (byType[t] || 0) + cpu;
      total += cpu;
    }
    return { byType, total };
  } finally { await session.detach().catch(() => {}); }
}

export function cpuDelta(before, after) {
  const byType = {};
  for (const k of new Set([...Object.keys(before.byType), ...Object.keys(after.byType)])) byType[k] = (after.byType[k] || 0) - (before.byType[k] || 0);
  return { byType, total: after.total - before.total };
}

export const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return NaN;
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
