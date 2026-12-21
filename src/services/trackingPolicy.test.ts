import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveCadence, SceneMode, faceWindow, placeFace, acceptFace, videoStamp } from './trackingPolicy';

test('start broad, narrow only after consistent evidence and keep searching for new people', () => {
  const scene = new SceneMode();
  for (let i = 0; i < 5; i++) {
    assert.ok(scene.scan(i * 33));
    scene.observe(i * 33, 1);
  }
  assert.equal(scene.scan(180), false);
  assert.ok(scene.scan(700));
  scene.observe(700, 2);
  assert.ok(scene.scan(733));
  for (let i = 0; i < 5; ++i) scene.observe(800 + i * 33, 1);
  assert.equal(scene.scan(975), false);
  scene.observe(975, 0);
  assert.ok(scene.scan(1000));
  scene.reset();
  assert.ok(scene.scan(1001));
});

test('video timestamps strictly advance even inside one millisecond', () => {
  assert.equal(videoStamp(33333, 12), 33);
  assert.equal(videoStamp(33334, 33), 34);
  assert.equal(videoStamp(0, -1), 0);
});

test('a face search is square in pixels and maps x, y and depth to the full frame', () => {
  const box = faceWindow([{ x: 0.75, y: 0.35, visibility: 0.95 }], 640, 360)!;
  assert.equal(box.size, 200);
  assert.ok(Math.abs(box.left - 380) < 1 && Math.abs(box.top - 26) < 1);
  const p = placeFace({ x: 0.5, y: 0.5, z: 0.2 }, box);
  assert.ok(Math.abs(p.x - 0.75) < 1e-6 && Math.abs(p.y - 0.35) < 1e-6);
  assert.equal(p.z, 0.0625);
  assert.equal(faceWindow([{ x: 0.6, y: 0.8, visibility: 0.18 }], 640, 360), null);
  const edge = faceWindow([{ x: 0.99, y: 0.01, visibility: 1 }], 360, 640)!;
  assert.equal(edge.left + edge.size, 360);
  assert.equal(edge.top, 0);
});

test('never recover a neighboring face, duplicate, or ambiguous crossing', () => {
  const point = { x: 0.7, y: 0.4, visibility: 0.9 };
  const box = { x: 0.65, y: 0.32, w: 0.1, h: 0.16 };
  assert.equal(acceptFace(box, point, [point], []), true);
  assert.equal(acceptFace(box, point, [point], [box]), false);
  assert.equal(acceptFace(box, point, [point, { ...point, x: 0.73 }], []), false);
  assert.equal(acceptFace({ ...box, x: 0.51 }, point, [point], []), false);
});


test('live tracking survives a slow first frame and avoids repeated costly profile switches', () => {
  const live = new LiveCadence();
  live.completed(1200, false);
  assert.equal(live.interrupted(1250), false);
  assert.equal(live.keepGroup, false);
  live.completed(450, true);
  assert.equal(live.interrupted(500), false);
  assert.equal(live.keepGroup, true);
  live.completed(75, false);
  assert.equal(live.interrupted(500), true);
  assert.equal(new LiveCadence().keepGroup, false);
});
