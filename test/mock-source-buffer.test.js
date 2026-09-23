// Behavioral tests for the MockSourceBuffer fallback in extension/inject.js.
//
// Why this exists: the extension suppresses video two independent ways. The
// document_start `deviceIsAudioOnly` property makes YouTube Music never request a
// video stream at all. If that fails (a refactor that gives the player config an
// own property, or a null-prototype object), the player DOES request a
// `video/*` SourceBuffer, and the addSourceBuffer hook diverts it to
// MockSourceBuffer. A bench variant with the property removed still played with
// zero video bytes and zero video frames, so the fallback is load-bearing and its
// state machine has to behave.
//
// These run the real extension source through the shim, not a copy.
import { describe, expect, test, beforeEach } from 'bun:test';
import { runInject, resetObservers } from './shim.js';

// Installs the hook by running the real inject.js, then hands back a live mock.
function mockSourceBuffer() {
  resetObservers();
  const { context } = runInject({ readyState: 'interactive' });
  const ms = new context.MediaSource();
  return { mock: ms.addSourceBuffer('video/webm; codecs="vp9"'), ms, context };
}

beforeEach(() => resetObservers());

describe('MockSourceBuffer', () => {
  test('diverts video/* and leaves audio/* to the real implementation', () => {
    const { context } = runInject({ readyState: 'interactive' });
    const ms = new context.MediaSource();

    const video = ms.addSourceBuffer('video/webm; codecs="vp9"');
    const audio = ms.addSourceBuffer('audio/webm; codecs="opus"');

    expect(video.constructor.name).toBe('MockSourceBuffer');
    expect(audio.constructor.name).toBe('SourceBuffer');
    expect(video).not.toBeInstanceOf(context.SourceBuffer);
    expect(audio).toBeInstanceOf(context.SourceBuffer);
  });

  test('the diversion is what removes video, not a coincidence of the type check', () => {
    // Negative control: a non-video MIME must NOT be diverted. If this ever fails,
    // the hook is swallowing audio too and playback would break.
    const { context } = runInject({ readyState: 'interactive' });
    const ms = new context.MediaSource();
    for (const type of ['audio/mp4', 'audio/webm', 'application/x-mpegurl']) {
      expect(ms.addSourceBuffer(type).constructor.name).toBe('SourceBuffer');
    }
  });

  test('appendBuffer reports buffering, then settles asynchronously', async () => {
    const { mock } = mockSourceBuffer();
    const events = [];
    for (const name of ['updatestart', 'update', 'updateend']) {
      mock.addEventListener(name, () => events.push(name));
    }

    mock.appendBuffer(new Uint8Array([1, 2, 3, 4]));
    expect(mock.updating).toBe(true);
    expect(events).toEqual(['updatestart']);

    await new Promise((r) => setTimeout(r, 0));
    expect(mock.updating).toBe(false);
    expect(events).toEqual(['updatestart', 'update', 'updateend']);
  });

  test('appendBuffer while updating throws InvalidStateError', () => {
    // MSE 2 section 5.5.4 step 2: "If the updating attribute equals true, then
    // throw an InvalidStateError exception and abort these steps."
    const { mock } = mockSourceBuffer();
    mock.appendBuffer(new Uint8Array([1]));

    expect(mock.updating).toBe(true);
    expect(() => mock.appendBuffer(new Uint8Array([2]))).toThrow();
  });

  test('abort cancels the pending update instead of emitting update after it', async () => {
    // The shipped bug: abort() cleared `updating` but the queued microtask still
    // fired `update` and `updateend`, so the page saw updateend twice and an
    // `update` after `abort`.
    const { mock } = mockSourceBuffer();
    const events = [];
    for (const name of ['updatestart', 'update', 'updateend', 'abort']) {
      mock.addEventListener(name, () => events.push(name));
    }

    mock.appendBuffer(new Uint8Array([1, 2]));
    mock.abort();
    await new Promise((r) => setTimeout(r, 0));

    expect(events.filter((e) => e === 'updateend').length).toBe(1);
    expect(events).not.toContain('update');
    expect(events).toEqual(['updatestart', 'abort', 'updateend']);
  });

  test('abort while idle emits nothing', async () => {
    const { mock } = mockSourceBuffer();
    const events = [];
    for (const name of ['abort', 'updateend', 'updatestart', 'update']) {
      mock.addEventListener(name, () => events.push(name));
    }

    mock.abort();
    await new Promise((r) => setTimeout(r, 0));

    expect(events).toEqual([]);
    expect(mock.updating).toBe(false);
  });

  test('exposes the SourceBuffer surface the player may touch', () => {
    const { mock } = mockSourceBuffer();
    for (const member of ['appendBuffer', 'remove', 'abort', 'changeType', 'mode', 'timestampOffset',
                          'appendWindowStart', 'appendWindowEnd', 'buffered']) {
      expect(member in mock).toBe(true);
    }
    expect(mock.mode).toBe('segments');
    expect(mock.timestampOffset).toBe(0);
    expect(mock.appendWindowEnd).toBe(Infinity);
    expect(mock).toBeInstanceOf(EventTarget);
  });

  test('buffered never reports a range before anything was appended', () => {
    // "Initially empty" is the one part of the buffered lie that is safely fixable:
    // claiming 100000s up front is observable before any append happens. The range
    // reported AFTER an append is deliberately generous and stays that way, because
    // the player uses it to decide whether it still needs video data; see the
    // comment in inject.js.
    const { mock } = mockSourceBuffer();
    expect(mock.buffered.length).toBe(0);
  });

  test('changeType updates the reported type', () => {
    const { mock } = mockSourceBuffer();
    mock.changeType('video/mp4; codecs="avc1.42E01E"');
    expect(mock.type).toBe('video/mp4; codecs="avc1.42E01E"');
  });

  test('remove() reports buffering and settles', async () => {
    const { mock } = mockSourceBuffer();
    const events = [];
    for (const name of ['updatestart', 'updateend']) {
      mock.addEventListener(name, () => events.push(name));
    }

    mock.remove(0, 10);
    expect(mock.updating).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(mock.updating).toBe(false);
    expect(events).toEqual(['updatestart', 'updateend']);
  });
});
