# ytmusic-slim

A zero-dependency Chrome/Brave extension for YouTube Music (`music.youtube.com`) that
stops video decoding while audio plays uninterrupted.

## What it does

- **No decoded video frames.** The extension makes the player treat the device as
  audio-only, so Chromium never creates a video `SourceBuffer` and never appends a
  video byte. No hardware or software video decoder is instantiated.
- **Continuous audio.** Verified on standard tracks and on music videos: audio
  position advances monotonically with no stalls or media errors.
- **Album art presentation.** The video surface is replaced by the track's cover art,
  centred on a black background.
- **Lower CPU.** Measured against a no-extension baseline, median CPU over a 16 s
  window drops from `0.20` to `0.06` CPU-seconds per audio-second on a standard
  track, and from `0.20` to `0.10` on a music video.
- **Zero telemetry, zero configuration.** No analytics, no external requests, no
  background service worker, no popup. Always on.

## How it works

A `document_start` content script in the **MAIN** world makes YouTube's player
believe the device is audio-only. The player then renders an `<audio>` element and
requests a single `audio/*` SourceBuffer.

As a fallback, `MediaSource.prototype.addSourceBuffer` is also wrapped so that a
`video/*` request is diverted to a stub that never reaches the decoder. This
fallback is not currently exercised — the primary mechanism prevents the request —
but it means a player refactor degrades to "video diverted" rather than "video
decodes". `bench/mutate.js` (mutant `M05`) proves the fallback is load-bearing by
confirming the suite catches its removal.

Runtime cost: two narrow `MutationObserver`s (one per cover-art host) plus a
bootstrap observer that disconnects once both hosts exist. No timers, no polling.

## How to verify

DevTools (`F12`) on a playing track:

```javascript
// There is NO <video> element in audio-only mode, so document.querySelector('video')
// returns null and calling getVideoPlaybackQuality() on it throws. Check what the
// player actually built instead:
[...document.querySelectorAll('video, audio')].map(e => e.tagName)
// => ["AUDIO"]
```

Automated:

```bash
bun install
bun run check
```

`bun run check` runs six gates:

| Gate | What it proves |
| --- | --- |
| `verify:static` | Manifest shape, shipped payload, CSS declarations present and scoped |
| `test` | The unmodified `inject.js` under a DOM shim: album art sync, `MockSourceBuffer` state machine |
| `control:pixels` | The pixel analyzer can distinguish artwork from its absence, so its verdicts can fail |
| `verify:smoke` | Brave loads the extension at `document_start` in the MAIN world |
| `verify:css` | Computed style and real behaviour on a live page, including a regression guard for queue overlays |
| `verify:media` | Differential: the **baseline must decode video** before the extension is allowed to claim it removed any |

The media gate is differential on purpose. The original check asserted
`totalVideoFrames === 0` against a single run, which could not fail: audio-only mode
produces an `<audio>` element with no `getVideoPlaybackQuality`, so the value
coerced to `0` and was compared against a constant. The gate now refuses to score
unless the extension-off run actually decoded video frames and appended video bytes.

```bash
bun run check:quick    # static + unit only, no browser
bun run mutate:browser # mutation testing: injects bugs, checks the gates catch them
bun run bench          # baseline-vs-extension CPU measurement, 3 repeats per config
```

## Requirements

- A Chromium build with MAIN-world content script support (111+). Tested on Brave.

## Install

1. `chrome://extensions` (or `brave://extensions`) → enable **Developer mode**.
2. **Load unpacked** → select the `extension/` directory.
3. Open [music.youtube.com](https://music.youtube.com) and play a track.

## Known limitations

- **Video mode cannot be re-enabled at runtime.** The player's own Song/Video toggle
  is inert while the extension is loaded; disabling the extension and reloading the
  page is the way back.
- Album art uses the player bar's 16:9 thumbnail, so it is letterboxed inside the
  square presentation area rather than filling it.
- Only `music.youtube.com` is targeted. Nothing is injected into `youtube.com`.

## License

MIT
