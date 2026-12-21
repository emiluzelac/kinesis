import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { IDBFactory } from 'fake-indexeddb';
import { act, createElement } from 'react';
import { createEmptyWorkspaceState, type ValidationAcceptanceCriteria } from '../domain/schema';
import { evaluationWorkspace, relationshipFixture } from '../domain/evaluationFixtures';
import { computeBlobSha256 } from '../services/mediaDecoder';
import { saveMediaBlobToIndexedDB } from '../services/localStore';

// Render the actual components. Only browser media playback is substituted;
// native pause events and asynchronous save completion still reach real React handlers.
const dom = new Window({ url: 'http://localhost:3000' });
const previous = new Map<string, PropertyDescriptor | undefined>();
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'DocumentFragment', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLButtonElement', 'HTMLFieldSetElement', 'MutationObserver', 'ResizeObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  const value = key === 'window' ? dom : (dom as unknown as Record<string, unknown>)[key];
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: typeof value === 'function' && ['getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'].includes(key) ? value.bind(dom) : value });
}
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = await import('react-dom/client');
const { ComparisonWorkspace } = await import('./ComparisonWorkspace');
const { ValidationWorkspace } = await import('./ValidationWorkspace');
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const paused = new WeakMap<object, boolean>();
Object.defineProperty(dom.HTMLMediaElement.prototype, 'paused', { configurable: true, get() { return paused.get(this) ?? true; } });
Object.defineProperty(dom.HTMLMediaElement.prototype, 'play', { configurable: true, value(this: HTMLMediaElement) { paused.set(this, false); return Promise.resolve(); } });
Object.defineProperty(dom.HTMLMediaElement.prototype, 'pause', { configurable: true, value(this: HTMLMediaElement) {
  if (paused.get(this) !== false) return;
  paused.set(this, true);
  this.dispatchEvent(new dom.Event('pause') as unknown as Event);
} });

function button(text: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find((node) => node.textContent?.includes(text));
  assert.ok(found, `Expected button: ${text}`);
  return found as HTMLButtonElement;
}
const notice = () => document.querySelector('[role="status"]')?.textContent ?? '';

after(() => {
  dom.close();
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
});

test('native pause on either synchronized player stops its peer and resets the paired control', async () => {
  globalThis.indexedDB = new IDBFactory();
  const state = evaluationWorkspace();
  state.relationships = [{ ...relationshipFixture('same_event_view'), sync_offset_us: 0 }];
  for (const asset of state.assets) {
    const blob = new Blob([`Recorded source ${asset.asset_id}`], { type: 'video/webm' });
    asset.content_hash = await computeBlobSha256(blob);
    assert.equal((await saveMediaBlobToIndexedDB(asset.asset_id, blob)).ok, true);
  }
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => { root.render(createElement(ComparisonWorkspace, { state, async onAddRelationship() { return true; }, onUpdateRelationshipOffset() {}, onDeleteRelationship() {}, onInspectAsset() {}, onRequestImportVideo() {}, onReanalyzeAsset() {} })); });
    for (let attempt = 0; attempt < 20 && document.querySelectorAll('video').length < 2; attempt++) await act(settle);
    const players = [...document.querySelectorAll('video')];
    assert.equal(players.length, 2, 'Both source hashes must verify before playback');
    for (const video of players) Object.defineProperty(video, 'readyState', {value: 4});
    for (const player of players) {
      await act(async () => { button('Play together').click(); await settle(); });
      assert.equal(players.every((video) => !video.paused), true);
      assert.ok(button('Pause both'));
      await act(async () => { player.pause(); await settle(); });
      assert.equal(players.every((video) => video.paused), true, 'A native pause must stop both players');
      assert.ok(button('Play together'));
    }
  } finally { await act(async () => root.unmount()); container.remove(); }
});

test('threshold saves remain pending until commit, retain a failed draft, and only then report successful retry', async () => {
  const state = createEmptyWorkspaceState();
  const committedPrecision = state.settings.validation_criteria.min_precision;
  const submitted: ValidationAcceptanceCriteria[] = [];
  let finish!: (saved: boolean) => void;
  const onUpdateCriteria = (criteria: ValidationAcceptanceCriteria) => {
    submitted.push(criteria);
    return new Promise<boolean>((resolve) => { finish = resolve; });
  };
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => { root.render(createElement(ValidationWorkspace, { state, onUpdateCriteria })); });
    const input = document.querySelector('#crit-prec') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')!.set!.call(input, '0.65');
      input.dispatchEvent(new dom.Event('input', { bubbles: true }) as unknown as Event);
    });
    const form = document.querySelector('form')!;
    await act(async () => { form.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }) as unknown as Event); await settle(); });
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0].min_precision, 0.65);
    assert.equal(button('Saving Criteria').disabled, true);
    assert.equal(document.querySelector('fieldset')?.disabled, true);
    assert.match(notice(), /Saving thresholds/);
    assert.doesNotMatch(notice(), /thresholds saved/);
    await act(async () => { form.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }) as unknown as Event); finish(false); await settle(); });
    assert.equal(submitted.length, 1, 'A pending save cannot create a second concurrent submission');
    assert.match(notice(), /were not saved/);
    assert.equal(input.value, '0.65');
    assert.equal(state.settings.validation_criteria.min_precision, committedPrecision, 'The previous committed criteria remain unchanged');
    await act(async () => { form.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }) as unknown as Event); await settle(); });
    assert.equal(submitted.length, 2);
    assert.equal(submitted[1].min_precision, 0.65);
    assert.match(notice(), /Saving thresholds/);
    await act(async () => { finish(true); await settle(); });
    assert.match(notice(), /Exploratory thresholds saved/);
    assert.equal(button('Save Criteria').disabled, false);
  } finally { await act(async () => root.unmount()); container.remove(); }
});

test('a rejected threshold save reports failure and leaves the form available for retry', async () => {
  const state = createEmptyWorkspaceState();
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => { root.render(createElement(ValidationWorkspace, { state, onUpdateCriteria: async () => { throw new Error('Storage unavailable'); } })); });
    await act(async () => { document.querySelector('form')!.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }) as unknown as Event); await settle(); });
    assert.match(notice(), /were not saved/);
    assert.equal(button('Save Criteria').disabled, false);
    assert.equal(document.querySelector('fieldset')?.disabled, false);
  } finally { await act(async () => root.unmount()); container.remove(); }
});
