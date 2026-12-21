import test from 'node:test';
import assert from 'node:assert/strict';
import { clearPreferences, readAutoTrack, readAutoWords, saveAutoTrack, saveAutoWords } from './preferences';

function memory(): Storage {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k) } as unknown as Storage;
}

test('automatic local reports default on and respect either saved preference', () => {
  globalThis.localStorage = memory();
  assert.equal(readAutoTrack(), true);
  saveAutoTrack(false);
  assert.equal(readAutoTrack(), false);
  saveAutoTrack(true);
  assert.equal(readAutoTrack(), true);
});

test('clearing the workspace resets the choice', () => {
  globalThis.localStorage = memory();
  saveAutoTrack(false);
  clearPreferences();
  assert.equal(readAutoTrack(), true);
});

test('transcription starts on by default and remembers an explicit opt-out', () => {
  globalThis.localStorage = memory();
  assert.equal(readAutoWords(), true);
  saveAutoWords(true);
  assert.equal(readAutoWords(), true);
  saveAutoWords(false);
  assert.equal(readAutoWords(), false);
  saveAutoWords(true);
  clearPreferences();
  assert.equal(readAutoWords(), true);
});

test('blocked browser storage does not stop the app', () => {
  const blocked = () => { throw new Error('denied'); };
  globalThis.localStorage = { getItem: blocked, setItem: blocked, removeItem: blocked } as unknown as Storage;
  assert.equal(readAutoTrack(), false);
  assert.equal(readAutoWords(), false);
  assert.doesNotThrow(() => { saveAutoTrack(false); saveAutoWords(true); clearPreferences(); });
});
