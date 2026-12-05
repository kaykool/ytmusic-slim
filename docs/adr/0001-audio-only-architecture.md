# ADR 0001: Audio-Only Decode Suppression Architecture

## Status
Accepted

## Context
YouTube Music (`music.youtube.com`) instantiates a full `<video>` element and `video/*` `SourceBuffer` by default when `WEB_PLAYER_CONTEXT_CONFIGS` lacks `deviceIsAudioOnly: true`. Decoding hidden video consumes substantial CPU/GPU cycles. Any extension suppressing video must also preserve continuous audio playback, keep album cover art synced across SPA track transitions, avoid hiding unrelated UI elements, and minimize steady-state DOM/CSS work.

## Decision
1. **Primary Decode Suppression (`Object.prototype.deviceIsAudioOnly`)**: Define a non-enumerable, configurable getter returning `true` (with a no-op setter) on `Object.prototype` at `document_start` in the `MAIN` world. Because YouTube Music reads `!!P.deviceIsAudioOnly` once from a plain object in `WEB_PLAYER_CONTEXT_CONFIGS`, the player constructs `<audio>` instead of `<video>` and never fetches or decodes video streams.
   - *Trade-off*: Patching `Object.prototype` is broader than mutating `WEB_PLAYER_CONTEXT_CONFIGS` entries directly, which would avoid global prototype surface area. It is retained here because it requires zero coupling to `ytcfg` load timing or minified player initialization symbols, and is guarded by an idempotency symbol (`Symbol.for('ytmAudioOnly')`).
2. **MSE Fallback (`MockSourceBuffer` + `removeSourceBuffer`)**: Wrap `MediaSource.prototype.addSourceBuffer` (case-insensitive `/^\s*video\//i`) to return a spec-aligned `MockSourceBuffer` stub, and wrap `MediaSource.prototype.removeSourceBuffer` so Chromium's native type check does not throw `TypeError` when tearing down a diverted buffer. `EMPTY_RANGES` and `FULL_RANGES` are frozen static objects (zero per-read allocation), `updating` is a readonly getter backed by the pending timer token, `updatestart` fires after `_pending` is armed so re-entrant `abort()` cancels cleanly, and `remove()` never marks an empty buffer as populated.
3. **O(1) Steady-State Album Art Sync**: Instead of full-document `querySelector` calls during bootstrap or broad `ytmusic-player-bar` mutation callbacks during playback UI updates, bootstrap uses O(1) `document.getElementById('song-image')` and `document.getElementsByTagName('ytmusic-player-bar')[0]` only when a host is missing, and the player-bar observer narrows directly to `.thumbnail-image-wrapper` once present, caching connected `<img>` handles and draining `songObs.takeRecords()` after writing `mainImg.src`.
4. **Scoped Declarative CSS**: All rules are gated behind `html[data-ytm-audio-only="true"]` (applied null-safely via `document.documentElement?.setAttribute(...)`), scoped to player containers and `.immersive-background` rather than `#background` (which collides with queue thumbnail overlays).

## Consequences
- Zero `video/*` `SourceBuffer` creation and zero decoded video frames when the primary flag holds; graceful degradation to a non-decoding `MockSourceBuffer` sink if YouTube refactors the config object.
- Zero steady-state observer callbacks from playback timer/progress churn in `ytmusic-player-bar`.
- All runtime state is in-memory and stateless; removing `data-ytm-audio-only` releases every CSS rule.
