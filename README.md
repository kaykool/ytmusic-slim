# ytmusic-slim

A zero-dependency Chromium extension for YouTube Music (`music.youtube.com`) that
stops video decoding while audio plays uninterrupted.

## What it does

- **No decoded video frames.** Sets `deviceIsAudioOnly` at `document_start` in the `MAIN`
  world so the player constructs an `<audio>` element and requests only an `audio/*`
  `SourceBuffer`.
- **MSE fallback.** Wraps `MediaSource.prototype.addSourceBuffer` (case-insensitive `video/*`)
  and `removeSourceBuffer` to divert video buffers to a zero-allocation `MockSourceBuffer`
  sink if a future player build bypasses `deviceIsAudioOnly`.
- **Album art presentation.** Narrowed `MutationObserver`s on `#song-image` and
  `ytmusic-player-bar .thumbnail-image-wrapper` copy validated cover art URLs over
  YouTube's `1x1` placeholder with zero callbacks on playback progress churn.
- **Zero telemetry, zero configuration.** Always on, `11,684` bytes across 6 shipped files,
  no background service worker, no popup, no timers/polling.

## Architecture

See [docs/adr/0001-audio-only-architecture.md](docs/adr/0001-audio-only-architecture.md)
and [CONTEXT.md](CONTEXT.md).

## Verification

```bash
bun install
bun run check          # full suite: static, unit, pixel control, smoke, css, media
bun run check:quick    # static + unit (27 tests) without launching Brave
bun run mutate         # 30-mutant static+unit mutation suite (add --browser for live gates)
bun run bench          # baseline-vs-extension CPU & playback measurement (--url, --json)
```

| Gate | What it proves |
| --- | --- |
| `verify:static` | Manifest shape, shipped payload, CSS rule syntax and attribute scoping |
| `test` | Unmodified `inject.js` under DOM/MSE shim (`album-art` + `MockSourceBuffer` specs) |
| `control:pixels` | Pixel analyzer separates centred art, off-centre art, and black frames |
| `verify:smoke` | Brave loads `inject.js` at `document_start` in the `MAIN` world |
| `verify:css` | Computed style, black background, `object-fit: contain`, queue overlays intact |
| `verify:media` | Differential: baseline must decode video before extension is scored |

## Requirements

- Chromium 111+ with `MAIN`-world content script support (tested on Brave).

## Install

1. `chrome://extensions` (or `brave://extensions`) -> enable **Developer mode**.
2. **Load unpacked** -> select the `extension/` directory.
3. Open [music.youtube.com](https://music.youtube.com) and play a track.

## Known limitations

- **Video mode cannot be re-enabled at runtime.** Reloading with the extension disabled
  restores video playback.
- Album art uses the player bar's 16:9 thumbnail, so it is letterboxed inside the square
  presentation area.
- Only `music.youtube.com` is targeted.

## License

MIT
