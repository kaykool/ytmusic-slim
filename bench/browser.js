// Brave launcher for the live gates.
//
// Policy (AGENTS.md): the testing profile is the ONLY profile used here.
// `brave-origin` is reserved for the user's daily tasks and is never touched.
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

export const BRAVE_BIN = process.env.BRAVE_BIN || '/usr/bin/brave';
export const PROFILE_DIR =
  process.env.BRAVE_USER_DATA_DIR || '/home/sw/.config/BraveSoftware/Brave-Browser';
export const FORBIDDEN_PROFILES = ['brave-origin', 'Brave-Origin'];

export function assertSafeProfile(dir) {
  const base = path.basename(path.resolve(dir)).toLowerCase();
  if (base.includes('origin')) {
    throw new Error(
      `refusing to launch: profile "${dir}" looks like the reserved daily-driver profile. ` +
        `AGENTS.md reserves brave-origin; use ${PROFILE_DIR}.`
    );
  }
}

// A cryptic "browser is already running" from puppeteer is what a read-only
// profile directory produces, because Brave cannot create SingletonLock. Diagnose
// it up front so the gate fails loudly with an actionable message instead of
// appearing to be a browser conflict.
export function assertProfileUsable(dir) {
  assertSafeProfile(dir);
  if (!fs.existsSync(dir)) {
    throw new Error(`profile directory does not exist: ${dir}`);
  }
  const probe = path.join(dir, '.ytm-write-probe');
  try {
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
  } catch (err) {
    throw new Error(
      `profile directory is not writable: ${dir} (${err.code || err.message}). ` +
        `Brave needs to create SingletonLock here. If this runs under a read-only ` +
        `sandbox mount, re-run with write access to that path.`
    );
  }
  if (!fs.existsSync(BRAVE_BIN)) {
    throw new Error(`brave binary not found: ${BRAVE_BIN}`);
  }
}

export async function launchBrave({ extensionDir = null, windowSize = '1280,900' } = {}) {
  assertProfileUsable(PROFILE_DIR);

  const args = [
    '--no-first-run',
    '--no-default-browser-check',
    '--noerrdialogs',
    '--hide-crash-restore-bubble',
    '--autoplay-policy=no-user-gesture-required',
    '--mute-audio',
    `--window-size=${windowSize}`,
    '--window-position=32000,32000',
    // Measurement integrity: a throttled or occluded renderer decodes fewer
    // frames for reasons unrelated to the extension.
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
  ];
  if (extensionDir) {
    args.push(`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`);
  }

  const browser = await puppeteer.launch({
    executablePath: BRAVE_BIN,
    userDataDir: PROFILE_DIR,
    headless: false,
    args,
    defaultViewport: null,
    protocolTimeout: 180000,
    ignoreDefaultArgs: ['--disable-extensions'],
  });

  return browser;
}

// CPU seconds of the processes that actually do media work.
export async function processCpu(browser) {
  const session = await browser.target().createCDPSession();
  try {
    const { processInfo } = await session.send('SystemInfo.getProcessInfo');
    const byType = {};
    for (const p of processInfo) {
      const t = p.type || 'other';
      byType[t] = (byType[t] || 0) + (p.cpuTime || 0);
    }
    const total = Object.values(byType).reduce((a, b) => a + b, 0);
    return { byType, total };
  } finally {
    await session.detach().catch(() => {});
  }
}

export function cpuDelta(before, after) {
  const keys = new Set([...Object.keys(before.byType), ...Object.keys(after.byType)]);
  const byType = {};
  for (const k of keys) byType[k] = (after.byType[k] || 0) - (before.byType[k] || 0);
  return { byType, total: after.total - before.total };
}

export const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return NaN;
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

// A fresh page, always.
//
// Reusing `browser.pages()[0]` across launches is a live-fire bug: Brave restores
// the previous session, so the first target can be a leftover tab from the prior
// run that is already being torn down. Touching it throws
// "Attempted to use detached Frame". Opening our own page makes every run start
// from a page this process owns, and closing only that page at the end keeps the
// session stable for the next launch.
export async function freshPage(browser) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 }).catch(() => {});
  return page;
}

// Navigates and waits until a media element is present and playing. Returns
// whether playback actually started, and never throws on a slow or absent player:
// the caller decides what a failure means.
export async function openAndPlay(page, url, { timeout = 60000 } = {}) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
  await page.waitForSelector('video, audio', { timeout });
  return page
    .waitForFunction(
      () => {
        const el = document.querySelector('video, audio');
        if (!el) return false;
        if (el.paused) el.play().catch(() => {});
        return el.readyState >= 2 && !el.paused;
      },
      { timeout: 45000, polling: 500 }
    )
    .then(() => true)
    .catch(() => false);
}
