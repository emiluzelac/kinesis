import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { act, createElement, useState } from 'react';
import type { CompletedLiveSession } from './LiveCaptureDialog';

// This is a real React DOM render. Only browser media/canvas device boundaries
// are substituted; no component hooks, JSX, or lifecycle logic are mocked.
const dom = new Window({ url: 'http://localhost:3000' });
const previous = new Map<string, PropertyDescriptor | undefined>();
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'DocumentFragment', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLButtonElement', 'HTMLFieldSetElement', 'MutationObserver', 'ResizeObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  const value = key === 'window' ? dom : (dom as unknown as Record<string, unknown>)[key];
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: typeof value === 'function' && ['getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'].includes(key) ? value.bind(dom) : value });
}
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = await import('react-dom/client');
const { LiveCaptureDialog } = await import('./LiveCaptureDialog');

Object.defineProperty(dom.HTMLMediaElement.prototype, 'play', { configurable: true, value: () => Promise.resolve() });
Object.defineProperty(dom.HTMLMediaElement.prototype, 'pause', { configurable: true, value: () => undefined });
Object.defineProperty(dom.HTMLCanvasElement.prototype, 'getContext', { configurable: true, value: () => ({ clearRect() {}, drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(160 * 90 * 4) }) }) });

function button(text: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find((node) => node.textContent?.includes(text));
  assert.ok(found, `Expected button: ${text}. Dialog error: ${document.querySelector('[role="alert"]')?.textContent ?? 'none'}`);
  return found as HTMLButtonElement;
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
function streamFixture() {
  let stops = 0;
  const track = new dom.EventTarget() as unknown as MediaStreamTrack;
  Object.assign(track, { stop() { stops++; }, getSettings: () => ({ width: 640, height: 480, frameRate: 25 }) });
  const stream = new dom.MediaStream();
  Object.defineProperties(stream, { getTracks: { value: () => [track] }, getVideoTracks: { value: () => [track] } });
  return { stream: stream as unknown as MediaStream, stopped: () => stops };
}

after(() => {
  dom.close();
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
});

test('closing the actual dialog before camera permission resolves stops the late stream and never starts a recorder', async () => {
  let grant!: (stream: MediaStream) => void;
  Object.defineProperty(dom.navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: () => new Promise<MediaStream>((resolve) => { grant = resolve; }) } });
  let recorders = 0;
  class Recorder {
    static isTypeSupported() { return true; }
    state = 'inactive';
    constructor() { recorders++; }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; }
  }
  const recorderDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder');
  Object.defineProperty(globalThis, 'MediaRecorder', { configurable: true, value: Recorder });
  let completed = 0;
  function Harness() {
    const [open, setOpen] = useState(true);
    return createElement(LiveCaptureDialog, { open, onClose: () => setOpen(false), onCompleteSession: () => { completed++; return true; } });
  }
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  const camera = streamFixture();
  try {
    await act(async () => { root.render(createElement(Harness)); });
    await act(async () => { button('Start recording').click(); await settle(); });
    assert.equal(typeof grant, 'function');
    await act(async () => { button('Close camera').click(); await settle(); });
    await act(async () => { grant(camera.stream); await settle(); });
    assert.equal(camera.stopped(), 1);
    assert.equal(recorders, 0);
    assert.equal(completed, 0);
    assert.equal(Boolean(document.querySelector('[role="dialog"]')), false);
  } finally {
    await act(async () => root.unmount()); container.remove();
    if (recorderDescriptor) Object.defineProperty(globalThis, 'MediaRecorder', recorderDescriptor);
    else Reflect.deleteProperty(globalThis, 'MediaRecorder');
  }
});

test('failed persistence keeps the captured preview for Retry save after releasing the camera', async () => {
  const camera = streamFixture();
  Object.defineProperty(dom.navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => camera.stream } });
  const saved: CompletedLiveSession[] = [];
  let closed = false;
  function Harness() {
    const [open, setOpen] = useState(true);
    return createElement(LiveCaptureDialog, { open, onClose: () => { closed = true; setOpen(false); }, onCompleteSession: (session) => { saved.push(session); return saved.length > 1; } });
  }
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => { root.render(createElement(Harness)); });
    await act(async () => { button('Preview only').click(); });
    const toggle = document.querySelector('[aria-label="Track movement live"]') as HTMLElement;
    assert.ok(toggle);
    assert.equal(toggle.getAttribute('aria-checked'), 'false');
    await act(async () => { button('Start preview').click(); await settle(); });
    await act(async () => { button('Stop and save').click(); await settle(); });
    assert.equal(saved.length, 1);
    assert.equal(camera.stopped(), 1);
    assert.equal(saved[0].nominal_fps, 25);
    assert.equal(saved[0].measured_fps, null);
    assert.equal(saved[0].recording_time_offset_us, null);
    assert.equal(saved[0].liveSamples.length, 0);
    assert.ok(button('Retry save'));
    await act(async () => { button('Retry save').click(); await settle(); });
    assert.equal(saved.length, 2);
    assert.equal(saved[0], saved[1], 'Retry must use the same captured result, not a newly fabricated session');
    assert.equal(camera.stopped(), 1);
    assert.equal(closed, true);
  } finally { await act(async () => root.unmount()); container.remove(); }
});
