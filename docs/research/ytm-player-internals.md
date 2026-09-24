# YouTube Music player internals: `deviceIsAudioOnly`, audio-only playbook, player DOM, ManagedMediaSource, and MSE append/buffered semantics

Research note for the `ytm` extension (`extension/inject.js`, `extension/styles.css`).

Legend used throughout:

- **[VERIFIED-PRIMARY]** — read from the artifact that owns the fact (spec text, vendor source, or the live first-party page/bundle), with the exact source cited.
- **[VERIFIED-LOCAL]** — reproduced empirically by me in a real Chromium (Brave) renderer against live music.youtube.com, using a throwaway browser profile. Scripts: `/tmp/ytmprobe3.mjs` (baseline vs injected SourceBuffer/MIME capture), `/tmp/ytmprobe5.mjs` (song-mode DOM), `/tmp/ytmprobe6.mjs` (CSS/DOM snapshot), `/tmp/ytmprobe7.mjs` (googlevideo request mix). Each probe is reproducible; numbers below are from those runs.
- **[INFERRED]** — reasoned from verified facts, not directly observed.
- **[UNVERIFIED]** — could not confirm. Stated explicitly, with the search scope that failed.

All live captures were made 2026-09-23 from this machine (Asia/Jakarta egress, `contentRegion: "ID"`, `hl: "en_US"`). Player build in every capture: `/s/player/dac2d7b2/player_es6.vflset/en_US/base.js` (sha256 of the downloaded copy: `a7eca7f9f5a296b4fbca3eae4a5055c7…`). YTM app bundle: `/s/4f85108e/music_polymer_inlined_html.js` (sha256 whitespace-normalized `f565110f216080728c6e26d9d3a0304662bc70c6d2a2e47b0537a59c1fe1fbb3`). YouTube builds are canaried; treat exact minified symbol names as build-specific.

Incidental finding worth recording for future searches: this environment's `web_search` tool is broken (DeepSeek API HTTP 401 on every call). Search work below used `web_fetch` plus direct `curl` against Brave Search, Bing, GitHub's REST search API, Greasy Fork's JSON API, and the first-party sites.

---

## Q1. Is `deviceIsAudioOnly` a real YouTube player property, and where does it come from?

**Answer: real, and read by the player — but it is neither a `ytcfg` key nor a property of the `#movie_player`/HTML5 player object. It is a field of the per-container "web player context config" object that the page bootstraps into the player constructor.**

### 1a. Where it lives on the wire

`ytcfg` has a key `WEB_PLAYER_CONTEXT_CONFIGS`. **(A)**[VERIFIED-PRIMARY] It is emitted by the server on both origins and is what a page config object literally contains:

- `https://www.youtube.com/watch?v=dQw4w9WgXcQ`:
  `…","WEB_PLAYER_CONTEXT_CONFIGS":{"WEB_PLAYER_CONTEXT_CONFIG_ID_KEVLAR_WATCH":{"transparentBackground":true,…`
- `https://music.youtube.com/watch?v=dQw4w9WgXcQ`:
  `…","WEB_PLAYER_CONTEXT_CONFIGS":{"WEB_PLAYER_CONTEXT_CONFIG_ID_MUSIC_WATCH":{"rootElementId":"movie_player",…`

Read at runtime, on the watch page, via `ytcfg.get('WEB_PLAYER_CONTEXT_CONFIGS')`. **(B)**[VERIFIED-LOCAL] On `www.youtube.com`, exactly two of the twelve context configs carry the flag, and both are the dedicated audio players:

```
WEB_PLAYER_CONTEXT_CONFIG_ID_KEVLAR_SFV_AUDIO_ITEM          deviceIsAudioOnly: true   root=sfv-audio-item-player
WEB_PLAYER_CONTEXT_CONFIG_ID_KEVLAR_BACKGROUND_AUDIO_PLAYER deviceIsAudioOnly: true   root=background-audio-player
WEB_PLAYER_CONTEXT_CONFIG_ID_KEVLAR_WATCH                   (absent)                  root=movie_player
WEB_PLAYER_CONTEXT_CONFIG_ID_MUSIC_WATCH                    (absent)                  root=movie_player   ← YTM's own config
```

Cross-check on the raw HTML, same conclusion: brace-matching the two `deviceIsAudioOnly":"true"` occurrences in the watch page puts them inside `WEB_PLAYER_CONTEXT_CONFIG_ID_KEVLAR_SFV_AUDIO_ITEM` and `WEB_PLAYER_CONTEXT_CONFIG_ID_KEVLAR_BACKGROUND_AUDIO_PLAYER`. **(C)**[VERIFIED-PRIMARY]

**No `DEVICE_IS_AUDIO_ONLY` or `IS_AUDIO_ONLY`-style `ytcfg` key exists** in any captured page. Grepping `ytm.html`, `ytmw.html`, `yt.html` for `[A-Z_]*IS_AUDIO_ONLY[A-Z_]*` returns only experiment-flag names such as `html5_onesie_audio_only_playback`, plus the UI experiment `disable_av_switcher_when_audio_only`. Those are experiment flags, not the device flag. **(D)**[VERIFIED-PRIMARY]

### 1b. How the player consumes it

Inside `base.js` (player build `dac2d7b2`) the config object is passed to the player constructor and read once:

```js
this.deviceIsAudioOnly = !!P.deviceIsAudioOnly;
```

where `P` is the web-player-context-config object (`jTh` stores it as `this.webPlayerContextConfig`, later exposed to embedders as `player.getWebPlayerContextConfig()`). **(E)**[VERIFIED-PRIMARY]

Two consumers, both decisive:

1. Media element creation — the player chooses `<audio>` over `<video>`:
   ```js
   P.mediaElement = P.g8.deviceIsAudioOnly ? new g.cQ(g.nU("AUDIO")) : UK.pop() || new g.cQ(g.nU("VIDEO"));
   ```
   **(F)**[VERIFIED-PRIMARY]

2. Format selection / video-track suppression — the internal `YX(videoData)` predicate reads the same flag:
   ```js
   … return P.Zc.deviceIsAudioOnly || P.GM && P.Zc.zt;
   ```
   **(G)**[VERIFIED-PRIMARY]

The sibling `GM` field is the *other* way to reach audio-only: it is the parsed `audio_only` player var (`this.GM = Cz(this.GM, P.audio_only)`), the same input the mobile site and `playAudioOnly` playback config use. So there are two independent inputs — the static per-context device flag and the per-video `audio_only` playback var. **(H)**[VERIFIED-PRIMARY]

### 1c. End-to-end empirical confirmation

A headless Brave renderer, instrumenting `MediaSource.prototype.addSourceBuffer` at `document_start` (before any page script), playing `music.youtube.com/watch?v=dQw4w9WgXcQ`, and reporting the media element tag plus every `addSourceBuffer` MIME argument:

| pass | media element | `addSourceBuffer` calls |
| --- | --- | --- |
| baseline | `VIDEO` (`.video-stream.html5-main-video`) | `audio/webm; codecs="opus"`, `video/webm; codecs="vp09.00.51.08.01.01.01.01.00"` |
| with `Object.prototype.deviceIsAudioOnly` getter → `true` | `AUDIO` (still classed `.video-stream.html5-main-video`) | `audio/webm; codecs="opus"` only |

**[VERIFIED-LOCAL]** The `<audio>` element still carries the `video-stream html5-main-video` classes, and `document.querySelector('video')` returns null in that mode (the extension's CSS rule for `video.html5-main-video` therefore matches nothing — the *element* is an `AUDIO` tag).

Request-level effect over 35 s of playback (response URLs on `*.googlevideo.com`, grouped by `mime=`): **(I)**[VERIFIED-LOCAL]

| pass | `mime=video/webm` | `mime=audio/webm` |
| --- | --- | --- |
| baseline | 8 requests | 7 requests |
| `deviceIsAudioOnly` | 0 requests | 7 requests |

So the flag genuinely removes video streams from the network path, not merely from the DOM.

### 1d. Why the `Object.prototype` trick works — and why it is fragile

`ytcfg.get('WEB_PLAYER_CONTEXT_CONFIGS')` returns a plain object; each context config is a plain object with no own `deviceIsAudioOnly` property. A non-enumerable `Object.prototype` getter therefore satisfies `!!P.deviceIsAudioOnly` and also the `P.mediaElement = … ? new Audio() : new Video()` branch. **[INFERRED]** (from (B), (E), (F), plus the observed behaviour).

Consequences:

- Any refactor of the config object to a null-prototype object, a `Map`, a class instance carrying its own `deviceIsAudioOnly = false`, or a structured-clone/`Object.create(null)` boundary kills the technique silently. A player-side `hasOwnProperty` check would also kill it.
- The trick is global to the process: every other object literal on the page also appears to be audio-only. That already changes unrelated YouTube contexts (`SFV_AUDIO_ITEM`, `BACKGROUND_AUDIO_PLAYER` were *already* true, so no visible delta there) but it is unchecked surface for anything that later reads the property for a different purpose.
- A narrower, behaviour-preserving alternative exists: patch only the context config(s) the page actually plays through, at `document_start`, before the player is constructed — e.g. `Object.defineProperty` on each entry of `ytcfg.get('WEB_PLAYER_CONTEXT_CONFIGS')`, or intercept `yt.player.Application.create` / `ytcfg.set`. The mobile-site userscript below does exactly this class of interception and gets the same end state via `audio_only`.

**Confidence: high** for "real property, read from the web player context config, controls element tag and video SourceBuffer creation". **Unverified:** an official Google document or bug tracker entry naming `deviceIsAudioOnly`. Absent from youtube.com/music.youtube.com HTML as a top-level key, absent from Chromium's public sources, no Google/YouTube issue found.

---

## Q2. How do established audio-only extensions/userscripts actually do it?

Five real projects, three distinct techniques. **None** of them patches `MediaSource.prototype`.

### Technique A — block video-only media requests at the network layer

- **Music Mode for YouTube** (MV3, 91★, still shipping in 2026) — *the current mainstream approach.* Uses `declarativeNetRequest` to block `*://*.googlevideo.com/*mime=video*`, exempting live (`live=1`) requests. Manifest declares `declarativeNetRequest`; rules live in `source/js/background.js`:
  ```js
  const blockingInfo = { videos: { rules: [
    { filter: "*://*.googlevideo.com/*mime=video*", type: "block" },
    { filter: "*://*.googlevideo.com/*live=1*",       type: "allow" } ], … } };
  ```
  https://github.com/Thunderarea/music-mode-for-youtube — `source/manifest_chrome.json`, `source/js/background.js`
  Same project additionally hides the video surface with cosmetic CSS and (optionally) shows the thumbnail, i.e. it substitutes the *presentation* rather than the *stream*. **[VERIFIED-PRIMARY]**
- **Youtube Audio** (MV2 predecessor, `them0ntem/youtube-only-audio`) — same idea with `webRequest`/`webRequestBlocking` on `*://*.googlevideo.com/*`, then receives an audio-only URL from the background page and re-points the element:
  ```js
  const makeSetAudioURL = (videoElement, url) => { if (videoElement.src !== url) { videoElement.src = url; … } };
  ```
  https://github.com/them0ntem/youtube-only-audio — `manifest.json`, `js/content_script.js` **[VERIFIED-PRIMARY]**
- **Audio Only Youtube** (`Ashish-Bansal/audio-only-youtube`, 412★, Plasmo/MV3) — background parses the player response with a bundled `ytdl` (`ytdl/formats.js` keeps an itag→mime table) and picks the first format with `hasAudio && !hasVideo`; the content script rewrites `videoElement.src` to that URL and paints the video element's `background` with the thumbnail. It still monitors a `<video>` element, so it does not avoid creating a video decoder for the container. https://github.com/Ashish-Bansal/audio-only-youtube — `background.ts`, `contents/youtube.tsx` **[VERIFIED-PRIMARY]**

### Technique B — drive YouTube's own audio-only mode

- **YouTube Mobile Audio Only** (`sashokey/youtube-mobile-audio-only`) — the closest published analogue to a `deviceIsAudioOnly`-style hook. It wraps `yt.player.Application.create`/`createAlternate` and injects `audio_only: true` into the player-var object before the player initialises, then rewraps `loadVideoByPlayerVars`/`cueVideoByPlayerVars`/`preloadVideoByPlayerVars` on the returned player so every later navigation keeps it:
  ```js
  const data = initialize ? args[1]?.args : args[0];
  if (data) data.audio_only = true;
  ```
  Its README describes the mechanism as "Enables the native player's `audio_only` and `deviceIsAudioOnly` settings before initialization." https://github.com/sashokey/youtube-mobile-audio-only — `youtube-mobile-audio-only.src.js`, `README.md` **[VERIFIED-PRIMARY]** Note the important design difference: it hooks the *creation call* (`document_start`, before the player exists) instead of polluting `Object.prototype`.

### Technique C — cosmetic suppression only (no stream change)

- **YT Music Audio Only** (`m-maaz-azhar/YT-Music-Audio-Only`) is literally:
  ```js
  let element = document.getElementById('song-video');
  if (element) { element.style.display = 'none'; }
  ```
  Video still downloads and decodes. https://github.com/m-maaz-azhar/YT-Music-Audio-Only — `content.js` **[VERIFIED-PRIMARY]**
- **YouTube Music – Force Audio Only** (`MakotoRyuu/youtube-music-audio-only`) hides `ytmusic-player-page video`, `#movie_player .html5-video-container`, `#song-video`, `.video-stream` via injected CSS, and *clicks the UI's own "Song" button* (matched by text `song` / `歌曲` / `音频` / `曲`) so YTM's native AV-switcher moves to audio mode. Its README is explicit about the limitation: "This script does not block video requests at the network layer." https://github.com/MakotoRyuu/youtube-music-audio-only — `YouTubeMusicForceAudioOnly.js`, `README.md` **[VERIFIED-PRIMARY]**

### What I did *not* find

- No project of any popularity that patches `MediaSource.prototype.addSourceBuffer` to substitute a mock `SourceBuffer` for video MIME types. The repo's `MockSourceBuffer` approach is, as far as this search went, novel. **[UNVERIFIED]** — scope: GitHub repo search API (`youtube audio only`, `userscript youtube audio only`), Greasy Fork JSON API (`youtube audio only`), Brave/Bing queries for `deviceIsAudioOnly` and `audio_only` + `SourceBuffer`/`opus`. Web search tool was unavailable (HTTP 401), and this scope excludes private/enterprise extension stores.
- No uBlock Origin *stock list* rule that blocks YouTube video streams to force audio-only. The filter syntax supports it (`$media` is a supported type; `$mp4` expands to `redirect=noopmp4-1s` + media type — https://github.com/gorhill/uBlock/wiki/Static-filter-syntax), but `googlevideo` appears in uBO's `filters.txt` only once, for `initplayback?source=youtube&*c=TVHTML5&*oad=`, and EasyList's ad-server list has no `googlevideo` entry. So "uBlock-style filters" is a mechanism people *can* use, not an established shipped filter. **[VERIFIED-PRIMARY for the lists; INFERRED that no stock rule exists]**

**Confidence: high.** Caveat: GitHub stars/descriptions retrieved today; the MV3 `declarativeNetRequest` approach is the only one I confirmed is actively shipping in 2026.

---

## Q3. Current DOM structure of the YTM player, and the ambient/blurred background

Verified on live `music.youtube.com/watch?v=dQw4w9WgXcQ` in both video mode and song mode, at 1280×900 and 900×700. **(J)**[VERIFIED-LOCAL]

### Structure (video mode)

```
ytmusic-app
└─ ytmusic-app-layout#layout
   ├─ div#nav-bar-background          fixed, 1440×65,  background rgb(3,3,3)
   ├─ div#nav-bar-divider
   ├─ ytmusic-nav-bar
   ├─ tp-yt-app-drawer#guide
   ├─ div#mini-guide-background       fixed, 241×900, background rgb(3,3,3)
   ├─ div#content
   ├─ ytmusic-player-page#player-page fixed, 1200×764, background rgb(3,3,3)
   │  └─ div.content
   │     └─ div#main-panel
   │        ├─ div.av#av-id
   │        │  └─ ytmusic-av-toggle   playback-mode="OMV_PREFERRED"
   │        └─ div#music-player-wrapper
   │           └─ ytmusic-player#player
   │              ├─ div#song-image                 (display:none in video mode)
   │              │  └─ yt-img-shadow#thumbnail.thumbnail
   │              │     └─ img#img                  (width=1048, src = 1×1 data:gif placeholder)
   │              ├─ div#song-video                 (e.g. 538×303)
   │              │  └─ div.player-wrapper
   │              │     └─ div#movie_player.html5-video-player
   │              │        └─ div.html5-video-container
   │              │           └─ video.video-stream.html5-main-video   (src = blob:…)
   │              ├─ div#song-media-window.song-media-controls
   │              ├─ div#error-wrapper > yt-playability-error-supported-renderers#error-screen
   │              └─ div#bezel
   ├─ div.fullscreen-overlay
   ├─ div#player-bar-background       fixed, 1440×72,  background rgb(33,33,33)
   └─ ytmusic-player-bar
```

Element ids confirmed present: `#player-page`, `#main-panel`, `#av-id`, `#music-player-wrapper`, `#player`, `#song-image`, `#thumbnail`, `#img`, `#song-video`, `#movie_player`, `#song-media-window`, `#error-wrapper`, `#error-screen`, `#bezel`, `#nav-bar-background`, `#mini-guide-background`, `#player-bar-background`, `#content`, `#guide`, `#layout`.

### The AV switcher is the real mode switch

`ytmusic-av-toggle` carries machine-readable state, which is a far better hook than clicking buttons:

| attribute | video mode | song mode |
| --- | --- | --- |
| `playback-mode` | `OMV_PREFERRED` | `ATV_PREFERRED` |
| `is-audio-playback-mode-selected` | `false` | `true` |
| `is-video-playback-mode-selected` | `true` | `false` |

The bundle dispatches the same state through Redux: `SET_PLAYBACK_CONTENT_MODE` with payload `ATV_PREFERRED` / `OMV_PREFERRED` (`onSongAvToggleTap` / `onVideoAvToggleTap` on the AV-switcher component), and `ytmusic-player-page` reads `videoMode` to gate the background layers. **(K)**[VERIFIED-PRIMARY — `music_polymer_inlined_html.js`, `ytmusic-player-page` template + `SET_PLAYBACK_CONTENT_MODE` reducer + the AV-toggle click handlers] / **(J)**[VERIFIED-LOCAL]

### Ambient / blurred background: the old names are gone

| selector | matches today |
| --- | --- |
| `#blurred-background` | **0** |
| `#player-page-blurred-background` | **0** |
| `.canvas-blurred-background` | **0** |
| `.ambient-background` | **0** |
| `ytmusic-player-page canvas` | **0** |
| `canvas` (whole document) | **0** |
| elements with any `blur()` in `filter`/`backdrop-filter` | **2** |

The two blurred elements are YouTube-player chrome, both 0×0 at rest: `.ytp-cards-teaser-text` (`backdrop-filter: blur(16px)`) and `.ytp-button.ytp-suggested-action-badge.ytp-featured-product` (`blur(8px)`). The player page itself has `filter: none`, `backdrop-filter: none`, `background-image: none`, flat `rgb(3,3,3)`.

What replaced it:

- The player page template contains an ambient layer, but it is gated twice — on `isMwebModernizationEnabled` **and** on `hidden$="[[videoMode]]"` — so it does not render on desktop web in either mode today:
  ```html
  <div class="background-image" aria-hidden="true" hidden$="[[videoMode]]">
    <yt-img-shadow class="background-thumbnail" object-fit="COVER" thumbnail="[[backgroundThumbnail]]" …>
  </div>
  <div class="background-gradient" aria-hidden="true" hidden$="[[videoMode]]"></div>
  ```
  Selectors if it ever turns on: `ytmusic-player-page .background-image`, `… .background-thumbnail`, `… .background-gradient`. Current computed values for all three: `null` (no match). **(K)**[VERIFIED-PRIMARY] / **(J)**[VERIFIED-LOCAL]
- The surviving big "immersive" surface is the **browse-response** one: `<div id="background" class="immersive-background style-scope ytmusic-browse-response">` — present in the DOM, but 0×0 with `background-image: none` on a watch page. Same `immersive-background` class is also used by `ytmusic-card-shelf-renderer` and `ytmusic-immersive-carousel-shelf-renderer`. **(J)**[VERIFIED-LOCAL] / **(K)**[VERIFIED-PRIMARY]
- Flat-color app backgrounds are the `ytmusic-app-layout` ids `#nav-bar-background`, `#mini-guide-background`, `#player-bar-background`, `#nav-bar-divider` — these exist, have real size, and are what actually paints the page chrome. **(J)**[VERIFIED-LOCAL]
- The only gradient-bearing large element in the player is `#song-media-window.song-media-controls`: `linear-gradient(rgba(0,0,0,.6) 0%, rgba(0,0,0,0) 25%, rgba(0,0,0,0) 100%)`, 538×303, `opacity: 1e-06`. **(J)**[VERIFIED-LOCAL]

**Implication for `extension/styles.css` §3:** every selector in that block except `#background` (which only matches inside `ytmusic-browse-response`/shelf renderers, and `ytmusic-player-page #background` matches nothing) is dead. The `* { backdrop-filter: none }` rule in §4 still hits exactly two chrome elements.

**Unverified:** whether `#blurred-background` / `.canvas-blurred-background` / `#player-page-blurred-background` ever existed and what replaced them. I found no primary source for those names — they appear only in this repo's own `bench/inspect.js` / `bench/timing.js` / `extension/inject.js` / `extension/styles.css`. Scope attempted: Wayback Machine CDX for `music.youtube.com` assets (timed out / empty), current app bundle grep (`blurred` matches only `ytd-playlist-custom-thumbnail-renderer`'s `.blurred-image(-wrapper)` and a renamed `ytThumbnailViewModelBlurredImage`), and Brave/Bing searches. A definitive history would need archived YTM bundles from ~2018–2022; I could not fetch any.

**Confidence: high** for "these selectors match nothing today" and for the current structure. **Low/none** for the name history.

---

## Q4. Does `ManagedMediaSource` inherit `addSourceBuffer` from `MediaSource.prototype`?

**Answer: yes — the spec defines `addSourceBuffer` once, on `MediaSource`, and `ManagedMediaSource` inherits it. Chromium has no `ManagedMediaSource` at all, so on Chromium (Brave today) the question is moot: the prototype being patched is the only one that exists.**

### Spec

`Media Source Extensions™` (W3C Working Draft, 07 August 2026 / editor's draft https://w3c.github.io/media-source/), § 7 `ManagedMediaSource` interface — the IDL block declares only:

```webidl
[Exposed=(Window,DedicatedWorker)]
interface ManagedMediaSource : MediaSource {
  constructor();
  readonly attribute boolean streaming;
  attribute EventHandler onstartstreaming;
  attribute EventHandler onendstreaming;
};
```
https://www.w3.org/TR/media-source-2/#managedmediasource-interface (anchor `#dom-managedmediasource`) **[VERIFIED-PRIMARY]**

and § 3.7 `addSourceBuffer()` says, in the algorithm body:

> Let buffer be a new instance of a `ManagedSourceBuffer` if this is a `ManagedMediaSource`, or a `SourceBuffer` otherwise, with their respective associated resources.

https://www.w3.org/TR/media-source-2/#dom-mediasource-addsourcebuffer **[VERIFIED-PRIMARY]** — one method, polymorphic return type.

`ManagedSourceBuffer` § 9 is likewise only extra surface: `interface ManagedSourceBuffer : SourceBuffer { attribute EventHandler onbufferedchange; };` **[VERIFIED-PRIMARY]**

### WebKit (the only shipping implementation)

- `MediaSource.idl`: `[NewObject] SourceBuffer addSourceBuffer(DOMString type);`
- `ManagedMediaSource.idl`: `interface ManagedMediaSource : MediaSource { … }` — adds `quality`, `onqualitychange`, `streaming`, `onstartstreaming`, `onendstreaming`, `isTypeSupported`. No `addSourceBuffer`.
- `MediaSource.h`: `ExceptionOr<Ref<SourceBuffer>> addSourceBuffer(const String& type);` — a single non-virtual declaration, with `virtual bool isManaged() const { return false; }`.
- `MediaSource.cpp`: `… isManaged() ? ManagedSourceBuffer::create(…) : SourceBuffer::create(…) …`

https://github.com/WebKit/WebKit/blob/main/Source/WebCore/Modules/mediasource/MediaSource.idl · `ManagedMediaSource.idl` · `ManagedSourceBuffer.idl` · `MediaSource.cpp` · `MediaSource.h` **[VERIFIED-PRIMARY]**

### Chromium

- MDN browser-compat-data: `api.ManagedMediaSource.__compat.support.chrome.version_added === false`; Safari `17`, Safari iOS `17.1`. https://github.com/mdn/browser-compat-data/blob/main/api/ManagedMediaSource.json **[VERIFIED-PRIMARY]**
- `third_party/blink/renderer/modules/mediasource/` (full directory listing) contains `media_source.idl`, `source_buffer.idl`, `source_buffer_list.idl`, … and **no** `managed_media_source.idl` / `managed_source_buffer.idl`. The `Managed` hit in `runtime_enabled_features.json5` is `ManagedConfiguration`, unrelated. `media_source.idl` declares `addSourceBuffer` only on `MediaSource`. **[VERIFIED-PRIMARY]**
- Empirically, in Brave/Chromium on music.youtube.com: `typeof window.ManagedMediaSource === "undefined"`, and `MediaSource.prototype.hasOwnProperty('addSourceBuffer') === true` (i.e. the extension's patch target exists and is an own data property on the prototype today). **(L)**[VERIFIED-LOCAL]

### Practical reading for `extension/inject.js`

- Patching `MediaSource.prototype.addSourceBuffer` is inherited by `ManagedMediaSource` per spec and in WebKit's implementation, so this specific patch is future-proof *in that respect*. **[INFERRED from the spec + WebKit source]**
- It is nonetheless inert on Chromium — there is nothing to inherit into. The extension only actually works with `MediaSource` today. **(L)**[VERIFIED-LOCAL]
- If Safari support is ever attempted, two extra facts matter: (i) `ManagedSourceBuffer.buffered` may shrink **at any time** by design — § 7 "Memory Cleanup": *"For each buffer in this's `sourceBuffers`: Run the buffer's memory cleanup algorithm"*, plus the normative note "developers need to write scripts with the assumption that content is constantly and randomly being evicted … (i.e., code defensibly and listen for the `bufferedchange` event!)"; and (ii) Safari 17+ only activates `ManagedMediaSource` when `HTMLMediaElement.disableRemotePlayback` is `true` or an AirPlay alternative `<source>` exists (MDN). A mock reporting `buffered = [0, 100000]` is exactly the assumption that note forbids. https://www.w3.org/TR/media-source-2/#memory-cleanup · https://developer.mozilla.org/en-US/docs/Web/API/ManagedMediaSource **[VERIFIED-PRIMARY]**

**Confidence: high.**

---

## Q5. `SourceBuffer.appendBuffer` while `updating`, and what `buffered` must report

### 5a. Must `appendBuffer` throw `InvalidStateError` when `updating` is true? — **Yes.**

Normatively, indirectly, through the prepare-append algorithm that `appendBuffer()` runs as its first step:

> **5.2 `appendBuffer(data)`** — *When this method is invoked, the user agent must run the following steps:* 1. Run the prepare append algorithm. 2. Add data to the end of the `[[input buffer]]`. 3. Set the `updating` attribute to true. 4. Queue a task to fire an event named `updatestart`…

> **5.5.4 Prepare Append** — *When an append operation begins, the following steps are run to validate and prepare the `SourceBuffer`.* 1. If the `SourceBuffer` has been removed from the `sourceBuffers` attribute of the parent media source then throw an `InvalidStateError` exception and abort these steps. **2. If the `updating` attribute equals true, then throw an `InvalidStateError` exception and abort these steps.** …

https://www.w3.org/TR/media-source-2/#dom-sourcebuffer-appendbuffer and https://www.w3.org/TR/media-source-2/#sourcebuffer-prepare-append **[VERIFIED-PRIMARY]**

Other throw paths from the same algorithm, for completeness: `TypeError` for an empty type / detached buffer, `QuotaExceededError` when the `[[buffer full flag]]` is true after `coded frame eviction`, and `InvalidStateError` when the parent media source's `readyState` is not `"open"`.

### 5b. Must `buffered` reflect actually-appended data? — **Yes.**

> **5.1 `buffered`** — "Indicates what `TimeRanges` are buffered in the `SourceBuffer`." … read steps MUST: *Let highest end time be the largest track buffer ranges end time across all the track buffers managed by this `SourceBuffer` object.* … *Let new intersection ranges equal the intersection between the intersection ranges and the track ranges.* … *If intersection ranges does not contain the exact same range information as the current value of this attribute, then update the current value of this attribute to intersection ranges.*

https://www.w3.org/TR/media-source-2/#dom-sourcebuffer-buffered **[VERIFIED-PRIMARY]**

The definition of *track buffer ranges* is fed by `coded frame processing` — frames are added to the track buffer ranges as they are parsed out of appended segments — and can only shrink through `coded frame removal`, `coded frame eviction`, or (for managed buffers) UA-initiated memory cleanup. https://www.w3.org/TR/media-source-2/#sourcebuffer-coded-frame-processing · `#sourcebuffer-coded-frame-eviction` · `#dfn-memory-cleanup` **[VERIFIED-PRIMARY]**

The spec's one explicit "actual" MUST, in § 2 definitions:

> Implementations **MUST** report the actual buffered range, regardless of this allowance.

(stated while permitting a UA to start playback slightly before the first range; the point stands: no spec-sanctioned fiction in `buffered`.) **[VERIFIED-PRIMARY]**

### 5c. What this means for the repo's `MockSourceBuffer`

`extension/inject.js` lines 22–96 return a plain `EventTarget` subclass for `video/*` MIME types. Against the two rules above it is knowingly non-conformant:

| spec rule | `MockSourceBuffer` behaviour |
| --- | --- |
| throw `InvalidStateError` on `appendBuffer` while `updating` | never throws; `updating` is set to `false` in a microtask after `appendBuffer` |
| `buffered` derived from actual appended segments | hardcoded `{ length: 1, start: () => 0, end: () => 100000 }`, independent of input |
| `updating` true synchronously after `appendBuffer` | true, then cleared on a microtask (real MSE clears it in a task after the asynchronous buffer append) |
| `update`/`updateend` ordering | both fired from the same microtask, `update` before `updateend` — order matches, timing does not |
| `abort()` semantics | no-op unless updating; real `abort()` also resets parser state and append windows |

This is a *deliberate* violation, and it currently works because the player treats the video SourceBuffer as a best-effort sink. It is not "spec-compliant emulation", and any player code that derives seek ranges, buffer health, eviction decisions, or `SourceBufferList` invariants from `buffered` will observe a lie. The empirically safer alternative is the one that avoids mock objects entirely: leave `addSourceBuffer` alone and let the flag prevent the video `SourceBuffer` from ever being requested (Q1c shows that is exactly what happens).

**Confidence: high** for both spec answers (read directly from the normative text, anchors cited).

---

## Bottom line for this repo

1. `deviceIsAudioOnly` is a legitimate player input, but the current implementation reaches it through `Object.prototype` pollution, which is both broader than necessary and breakable by an ordinary refactor. The narrow equivalents are (a) set the field on the `WEB_PLAYER_CONTEXT_CONFIGS` entries the page will use, at `document_start`; or (b) inject `audio_only: true` into the player-var object by wrapping `yt.player.Application.create` / `loadVideoByPlayerVars` (the pattern `sashokey/youtube-mobile-audio-only` ships).
2. If the `MockSourceBuffer` is kept, its documented job should be "keep the player's download/append plumbing from stalling", not "be a SourceBuffer" — and it should at minimum mirror `updating` timing and produce a `buffered` range consistent with bytes it has been handed, because MSE says `buffered` reports reality.
3. `extension/styles.css` §3 targets five selectors that match nothing and one (`#background`) that matches only on browse pages. The player page currently has zero canvases and zero blurred elements of its own.
4. `MediaSource.prototype.addSourceBuffer` is the correct patch point even in a `ManagedMediaSource` world (spec + WebKit agree); on Chromium today it is also the only one.

## Primary sources

- MSE 2 (W3C WD, 07 Aug 2026): https://www.w3.org/TR/media-source-2/ · editor's draft https://w3c.github.io/media-source/ — `#dom-managedmediasource`, `#dom-mediasource-addsourcebuffer`, `#dom-sourcebuffer-appendbuffer`, `#sourcebuffer-prepare-append`, `#dom-sourcebuffer-buffered`, `#sourcebuffer-coded-frame-processing`, `#sourcebuffer-coded-frame-eviction`, `#memory-cleanup`
- MDN: https://developer.mozilla.org/en-US/docs/Web/API/ManagedMediaSource · compat data https://github.com/mdn/browser-compat-data/blob/main/api/ManagedMediaSource.json
- WebKit: `Source/WebCore/Modules/mediasource/{MediaSource.idl,MediaSource.h,MediaSource.cpp,ManagedMediaSource.idl,ManagedSourceBuffer.idl,SourceBuffer.idl}` — https://github.com/WebKit/WebKit/tree/main/Source/WebCore/Modules/mediasource
- Chromium/Blink: https://chromium.googlesource.com/chromium/src/+/main/third_party/blink/renderer/modules/mediasource/ — `media_source.idl`, `source_buffer.idl`
- Live first-party artifacts (2026-09-23): `https://music.youtube.com/`, `https://music.youtube.com/watch?v=dQw4w9WgXcQ`, `https://www.youtube.com/watch?v=dQw4w9WgXcQ`, `/s/4f85108e/music_polymer_inlined_html.js`, `/s/player/dac2d7b2/player_es6.vflset/en_US/base.js`
- Prior art: https://github.com/Thunderarea/music-mode-for-youtube · https://github.com/them0ntem/youtube-only-audio · https://github.com/Ashish-Bansal/audio-only-youtube · https://github.com/sashokey/youtube-mobile-audio-only · https://github.com/MakotoRyuu/youtube-music-audio-only · https://github.com/m-maaz-azhar/YT-Music-Audio-Only
- Filter syntax: https://github.com/gorhill/uBlock/wiki/Static-filter-syntax (`$media`, `$mp4`) · lists checked: https://github.com/uBlockOrigin/uAssets/blob/master/filters/filters.txt, https://github.com/easylist/easylist
