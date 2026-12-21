import test from 'node:test';
import assert from 'node:assert/strict';
import { acquireMediaForSession, finishRecording, SessionLifecycle, stopMediaTracks } from './sessionLifecycle';

test('a late camera permission grant is stopped after cancellation and cannot be reused by a later session', async () => {
  const lifecycle = new SessionLifecycle();
  const first = lifecycle.begin();
  let grant!: (value: MediaStream) => void;
  let stopped = 0;
  const stream = { getTracks: () => [{ stop: () => { stopped++; } }, { stop: () => { stopped++; } }] } as unknown as MediaStream;
  const pending = acquireMediaForSession(() => new Promise((resolve) => { grant = resolve; }), first.signal);
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  lifecycle.cancel();
  const second = lifecycle.begin();
  grant(stream);
  await rejected;
  assert.equal(stopped, 2);
  assert.equal(lifecycle.isCurrent(first), false);
  assert.equal(lifecycle.isCurrent(second), true);
});

test('every media track is released even if one device stop throws', () => {
  let stopped = false;
  stopMediaTracks({ getTracks: () => [{ stop() { throw new Error('Device disconnected'); } }, { stop() { stopped = true; } }] } as unknown as MediaStream);
  assert.equal(stopped, true);
});

test('recording finalization has a bounded deadline and responds to cancellation', async () => {
  class Recorder extends EventTarget { state = 'recording'; mimeType = 'video/webm'; stop() { this.state = 'inactive'; } }
  const rec = new Recorder() as unknown as MediaRecorder;
  await assert.rejects(finishRecording(rec, [new Blob(['sample'])], new AbortController().signal, 10), /deadline/);
  const controller = new AbortController();
  const another = new Recorder() as unknown as MediaRecorder;
  const pending = finishRecording(another, [], controller.signal, 1000);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});
