import test from 'node:test';
import assert from 'node:assert/strict';
import { movementActivity } from './movement';
import type { FrameGeometrySample, TrackedPersonFrame } from './schema';

const shape = { width: 1000, height: 1000 };
const STEP = 100_000;
const person = (x: number, track = 'a', extra: Partial<TrackedPersonFrame> = {}): TrackedPersonFrame => ({
  track_id: track, color_hex: '#fff', association_status: 'continuous',
  person_box: { x: x - 0.1, y: 0.1, w: 0.2, h: 0.8 }, face_box: { x: x - 0.05, y: 0.2, w: 0.1, h: 0.1 },
  face_landmarks: [{ x, y: 0.2 }, { x, y: 0.3 }], pose_landmarks: null, hand_landmarks: null,
  head_pose_deg: null, mediapipe_blendshapes: null, quality_flags: [], ...extra,
});
const sample = (i: number, persons: TrackedPersonFrame[], extra: Partial<FrameGeometrySample> = {}): FrameGeometrySample => ({
  timestamp_us: i * STEP, shot_id: 's', blur_score: 0, mean_luminance: 0, cut_delta: 0, persons,
  sample_status: 'processed', frame_duration_us: STEP, ...extra,
});
const clip = (position: (i: number) => TrackedPersonFrame[]) => Array.from({ length: 20 }, (_, i) => sample(i, position(i)));
// Slice i covers the time from frame i to frame i + 1. Nothing follows the last frame.
const lane = (samples: FrameGeometrySample[], tracks: string[] | null = null) =>
  movementActivity(samples, 20 * STEP, shape, tracks, 20);

test('a still person reads as measured and quiet, including small landmark jitter', () => {
  const bars = lane(clip((i) => [person(0.5 + (i % 2) * 0.001)]));
  assert.ok(bars.slice(1, 19).every((v) => v === 0), JSON.stringify(bars));
});

test('movement appears at the time it happened', () => {
  const bars = lane(clip((i) => [person(i < 10 ? 0.4 : Math.min(0.6, 0.4 + (i - 9) * 0.04))]));
  assert.ok(bars.slice(1, 9).every((v) => v === 0), JSON.stringify(bars));
  assert.ok(bars.slice(9, 14).every((v) => v !== null && v > 0.2 && v <= 1), JSON.stringify(bars));
  assert.ok(bars.slice(16, 19).every((v) => v === 0), JSON.stringify(bars));
});

test('missing people, failed frames, unresolved crossings and cuts are unknown, not still', () => {
  assert.ok(lane(clip(() => [])).every((v) => v === null));
  assert.ok(lane(clip((i) => [person(0.5)]).map((s) => ({ ...s, sample_status: 'model_failure' as const }))).every((v) => v === null));
  assert.ok(lane(clip(() => [person(0.5, 'a', { association_status: 'crossing_unresolved' })])).every((v) => v === null));
  const cut = clip((i) => [person(i < 10 ? 0.2 : 0.8)]).map((s, i) => ({ ...s, shot_id: i < 10 ? 'one' : 'two' }));
  assert.ok(lane(cut).every((v) => v === null || v === 0));
  assert.equal(lane(cut)[10], null);
});

test('the lane follows the visible tracks', () => {
  const samples = clip((i) => [person(0.2), person(0.5 + (i % 4) * 0.05, 'b')]);
  assert.ok(lane(samples).some((v) => v !== null && v > 0));
  assert.ok(lane(samples, ['a']).every((v) => !v));
  assert.ok(lane(samples, []).every((v) => v === null));
});

test('hands are matched by position, so a swapped detection order is not movement', () => {
  const hand = (x: number) => Array.from({ length: 21 }, () => ({ x, y: 0.6 }));
  const bars = lane(clip((i) => [person(0.5, 'a', { hand_landmarks: i % 2 ? [hand(0.3), hand(0.7)] : [hand(0.7), hand(0.3)] })]));
  assert.ok(bars.slice(1, 19).every((v) => v === 0), JSON.stringify(bars));
});

// 33 pose points, hidden unless given a position.
const pose = (points: Record<number, [number, number]>) => Array.from({ length: 33 }, (_, i) =>
  points[i] ? { x: points[i][0], y: points[i][1], visibility: 1 } : { x: 0, y: 0, visibility: 0 });

test('joints guessed at or beyond the edge of the picture are not movement', () => {
  const bars = lane(clip((i) => [person(0.5, 'a', {
    pose_landmarks: pose({ 13: [0.6 + (i % 4) * 0.02, 1.01], 15: [0.6 + (i % 4) * 0.02, 0.98] }) })]));
  assert.ok(bars.slice(1, 19).every((v) => v === 0), JSON.stringify(bars));
});

test('a wrist moving in view counts when no hand was detected, and gives way to steadier hand points', () => {
  const wrist = (i: number) => pose({ 15: [0.6 + (i % 4) * 0.02, 0.5] });
  assert.ok(lane(clip((i) => [person(0.5, 'a', { pose_landmarks: wrist(i) })])).some((v) => v !== null && v > 0.2));
  const hand = Array.from({ length: 21 }, () => ({ x: 0.6, y: 0.5 }));
  const bars = lane(clip((i) => [person(0.5, 'a', { pose_landmarks: wrist(i), hand_landmarks: [hand] })]));
  assert.ok(bars.slice(1, 19).every((v) => v === 0), JSON.stringify(bars));
});
