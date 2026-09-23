import { fileURLToPath } from 'node:url';

let puppeteer;
try {
  puppeteer = (await import('puppeteer-core')).default;
} catch {
  console.error('run: bun install');
  process.exit(2);
}

const extDir = fileURLToPath(new URL('../extension/', import.meta.url));
const userDataDir = process.env.BRAVE_USER_DATA_DIR || '/home/sw/.config/BraveSoftware/Brave-Browser';
const executablePath = process.env.BRAVE_BIN || '/usr/bin/brave';

console.log(`Launching ${executablePath} with profile ${userDataDir}...`);

const browser = await puppeteer.launch({
  executablePath,
  userDataDir,
  headless: false,
  args: [
    `--disable-extensions-except=${extDir}`,
    `--load-extension=${extDir}`,
    '--autoplay-policy=no-user-gesture-required',
    '--mute-audio',
    '--window-position=32000,32000',
  ],
  defaultViewport: null,
  ignoreDefaultArgs: ['--disable-extensions'],
});

try {
  const pages = await browser.pages();
  const page = pages[0] || (await browser.newPage());

  await page.goto('https://music.youtube.com/watch?v=9bZkp7q19f0', {
    waitUntil: 'domcontentloaded',
    timeout: 30000,
  });

  await page.waitForSelector('video, audio', { timeout: 30000 });

  // Ensure playback starts
  const started = await page.waitForFunction(
    () => {
      const el = document.querySelector('video, audio');
      if (!el) return false;
      if (el.paused) el.play().catch(() => {});
      return el.readyState >= 2 && !el.paused;
    },
    { timeout: 30000, polling: 500 }
  ).then(() => true).catch(() => false);

  if (!started) {
    console.error('FAIL: playback did not start');
    process.exit(1);
  }

  // Sample every 2 s for 20 s (10 samples)
  const samples = [];
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const data = await page.evaluate(() => {
      const el = document.querySelector('video, audio');
      if (!el) return null;
      const q = el.getVideoPlaybackQuality ? el.getVideoPlaybackQuality() : null;
      return {
        tag: el.tagName,
        totalVideoFrames: q ? q.totalVideoFrames : 0,
        currentTime: el.currentTime,
      };
    });

    if (!data) {
      console.error('FAIL: media element disappeared during playback');
      process.exit(1);
    }

    if (data.totalVideoFrames > 0) {
      console.error(`FAIL: decoded video frames at t=${data.currentTime}s: ${data.totalVideoFrames}`);
      process.exit(1);
    }

    samples.push(data);
  }

  // currentTime must strictly increase across at least 8 of 10 samples
  let increases = 0;
  for (let i = 1; i < samples.length; i++) {
    if (samples[i].currentTime > samples[i - 1].currentTime) {
      increases++;
    }
  }

  if (increases < 8) {
    console.error(`FAIL: playback stalled (currentTime frozen: ${increases}/9 increases)`);
    process.exit(1);
  }

  console.log('PASS: 0 video frames, audio progressing over 20s');
  process.exit(0);
} finally {
  await browser.close();
}
