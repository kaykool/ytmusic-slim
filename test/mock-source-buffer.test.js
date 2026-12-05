import { describe, expect, test, beforeEach } from 'bun:test';
import { runInject, resetObservers } from './shim.js';

function mockSourceBuffer(type = 'video/webm; codecs="vp9"') {
  resetObservers();
  const env = runInject({ readyState: 'interactive' });
  const ms = new env.context.MediaSource();
  return { mock: ms.addSourceBuffer(type), ms, ...env };
}
beforeEach(() => resetObservers());

describe('MockSourceBuffer', () => {
  test('diverts video/* case-insensitively and leaves audio/* to the real implementation', () => {
    const { context } = runInject({ readyState: 'interactive' });
    const ms = new context.MediaSource();
    const video = ms.addSourceBuffer('video/webm; codecs="vp9"');
    const videoUpper = ms.addSourceBuffer(' Video/mp4; codecs="avc1"');
    const audio = ms.addSourceBuffer('audio/webm; codecs="opus"');
    expect(video.constructor.name).toBe('MockSourceBuffer');
    expect(videoUpper.constructor.name).toBe('MockSourceBuffer');
    expect(audio.constructor.name).toBe('SourceBuffer');
    expect(video).not.toBeInstanceOf(context.SourceBuffer);
    expect(audio).toBeInstanceOf(context.SourceBuffer);
  });

  test('the diversion is what removes video, not a coincidence of the type check', () => {
    const { context } = runInject({ readyState: 'interactive' });
    const ms = new context.MediaSource();
    for (const type of ['audio/mp4', 'audio/webm', 'application/x-mpegurl']) {
      expect(ms.addSourceBuffer(type).constructor.name).toBe('SourceBuffer');
    }
  });

  test('appendBuffer reports buffering, invokes DOM0 handlers safely, and settles asynchronously', async () => {
    const { mock } = mockSourceBuffer();
    const events = [], dom0 = [];
    for (const name of ['updatestart', 'update', 'updateend']) mock.addEventListener(name, () => events.push(name));
    mock.onupdatestart = () => { dom0.push('onupdatestart'); throw new Error('ignore'); };
    mock.onupdate = () => dom0.push('onupdate');
    mock.onupdateend = () => dom0.push('onupdateend');
    mock.appendBuffer(new Uint8Array([1, 2, 3, 4]));
    expect(mock.updating).toBe(true);
    expect(events).toEqual(['updatestart']);
    await new Promise((r) => setTimeout(r, 0));
    expect(mock.updating).toBe(false);
    expect(events).toEqual(['updatestart', 'update', 'updateend']);
    expect(dom0).toEqual(['onupdatestart', 'onupdate', 'onupdateend']);
  });

  test('updating is readonly and operations while updating throw DOMException InvalidStateError', () => {
    const { mock } = mockSourceBuffer();
    mock.appendBuffer(new Uint8Array([1]));
    expect(mock.updating).toBe(true);
    expect(() => { mock.updating = false; }).toThrow();
    for (const fn of [() => mock.appendBuffer(new Uint8Array([2])), () => mock.remove(0, 1), () => mock.changeType('video/mp4')]) {
      let caught;
      try { fn(); } catch (e) { caught = e; }
      expect(caught?.name).toBe('InvalidStateError');
    }
  });

  test('abort clears pending timer, invokes onabort, resets windows, and suppresses update', async () => {
    const { mock, timers, clearedTimers } = mockSourceBuffer();
    const events = [], dom0 = [];
    for (const name of ['updatestart', 'update', 'updateend', 'abort']) mock.addEventListener(name, () => events.push(name));
    mock.onabort = () => dom0.push('onabort');
    mock.appendWindowStart = 5;
    mock.appendWindowEnd = 20;
    mock.appendBuffer(new Uint8Array([1, 2]));
    mock.abort();
    await new Promise((r) => setTimeout(r, 0));
    expect(clearedTimers).toEqual([timers[0]]);
    expect(events).toEqual(['updatestart', 'abort', 'updateend']);
    expect(dom0).toEqual(['onabort']);
    expect(mock.appendWindowStart).toBe(0);
    expect(mock.appendWindowEnd).toBe(Infinity);
  });

  test('re-entrant abort inside updatestart cancels the scheduled update cleanly', async () => {
    const { mock } = mockSourceBuffer();
    const events = [];
    for (const name of ['updatestart', 'update', 'updateend', 'abort']) {
      mock.addEventListener(name, () => { events.push(name); if (name === 'updatestart') mock.abort(); });
    }
    mock.appendBuffer(new Uint8Array([1, 2]));
    await new Promise((r) => setTimeout(r, 0));
    expect(mock.updating).toBe(false);
    expect(events).toEqual(['updatestart', 'abort', 'updateend']);
  });

  test('abort while idle emits nothing', async () => {
    const { mock } = mockSourceBuffer();
    const events = [];
    for (const name of ['abort', 'updateend', 'updatestart', 'update']) mock.addEventListener(name, () => events.push(name));
    mock.abort();
    await new Promise((r) => setTimeout(r, 0));
    expect(events).toEqual([]);
    expect(mock.updating).toBe(false);
  });

  test('exposes the SourceBuffer surface the player may touch', () => {
    const { mock } = mockSourceBuffer();
    for (const member of ['appendBuffer', 'remove', 'abort', 'changeType', 'mode', 'timestampOffset', 'appendWindowStart', 'appendWindowEnd', 'buffered']) {
      expect(member in mock).toBe(true);
    }
    expect(mock.mode).toBe('segments');
    expect(mock.timestampOffset).toBe(0);
    expect(mock.appendWindowEnd).toBe(Infinity);
    expect(mock).toBeInstanceOf(EventTarget);
  });

  test('buffered starts empty, checks all IndexSizeError bounds, and stays empty after remove()', async () => {
    const { mock } = mockSourceBuffer();
    expect(mock.buffered.length).toBe(0);
    const expectIdxErr = (fn) => { let err; try { fn(); } catch (e) { err = e; } expect(err?.name).toBe('IndexSizeError'); };
    expectIdxErr(() => mock.buffered.start(0));
    expectIdxErr(() => mock.buffered.end(0));
    mock.remove(0, 10);
    await new Promise((r) => setTimeout(r, 0));
    expect(mock.buffered.length).toBe(0);
    mock.appendBuffer(new Uint8Array([1]));
    await new Promise((r) => setTimeout(r, 0));
    expect(mock.buffered.length).toBe(1);
    expect(mock.buffered.start(0)).toBe(0);
    expect(mock.buffered.end(0)).toBe(100000);
    expectIdxErr(() => mock.buffered.start(1));
    expectIdxErr(() => mock.buffered.end(1));
  });

  test('remove() validates ranges and changeType() validates type', async () => {
    const { mock } = mockSourceBuffer();
    expect(() => mock.remove(-1, 5)).toThrow(TypeError);
    expect(() => mock.remove(10, 5)).toThrow(TypeError);
    expect(() => mock.changeType('')).toThrow(TypeError);
    mock.changeType('video/mp4; codecs="avc1.42E01E"');
    expect(mock.type).toBe('video/mp4; codecs="avc1.42E01E"');
    const events = [];
    for (const name of ['updatestart', 'updateend']) mock.addEventListener(name, () => events.push(name));
    mock.remove(0, 10);
    expect(mock.updating).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(mock.updating).toBe(false);
    expect(events).toEqual(['updatestart', 'updateend']);
  });

  test('MediaSource.removeSourceBuffer aborts active updates and guards post-removal calls', async () => {
    const { ms, mock, timers, clearedTimers } = mockSourceBuffer();
    const audio = ms.addSourceBuffer('audio/webm');
    const events = [];
    for (const name of ['updatestart', 'update', 'abort', 'updateend']) mock.addEventListener(name, () => events.push(name));
    mock.appendBuffer(new Uint8Array([1]));
    expect(() => ms.removeSourceBuffer(mock)).not.toThrow();
    expect(() => ms.removeSourceBuffer(audio)).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
    expect(clearedTimers).toEqual([timers[0]]);
    expect(events).toEqual(['updatestart', 'abort', 'updateend']);
    expect(mock.updating).toBe(false);
    for (const fn of [() => mock.appendBuffer(new Uint8Array([1])), () => mock.remove(0, 1), () => mock.changeType('video/mp4'), () => mock.abort()]) {
      let caught;
      try { fn(); } catch (e) { caught = e; }
      expect(caught?.name).toBe('InvalidStateError');
    }
    let doubleErr;
    try { ms.removeSourceBuffer(mock); } catch (e) { doubleErr = e; }
    expect(doubleErr?.name).toBe('NotFoundError');
  });
});
