import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildShotsFromCuts,
  computeFramePixelStats,
  computeHistogramDelta,
  evaluatePersonQualityFlags,
  evaluateRegionUsability,
  extractAutomatedObservations,
  extractHeadPoseFromMatrix,
  gapAwareMovingAverage,
} from './signalProcessing';
import type { FrameGeometrySample, TrackedPersonFrame } from './schema';

function makeSolidRgba(r: number, g: number, b: number, width = 32, height = 18): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = 255;
  }
  return buf;
}

function makeSamplePerson(
  overrides: Partial<TrackedPersonFrame> = {},
): TrackedPersonFrame {
  return {
    track_id: 'track-1',
    color_hex: '#3b82f6',
    association_status: 'continuous',
    person_box: { x: 0.25, y: 0.1, w: 0.5, h: 0.8 },
    face_box: { x: 0.4, y: 0.15, w: 0.2, h: 0.25 },
    face_landmarks: null,
    pose_landmarks: null,
    hand_landmarks: null,
    head_pose_deg: { yaw: 0, pitch: 0, roll: 0 },
    mediapipe_blendshapes: { eyeBlinkLeft: 0.05, eyeBlinkRight: 0.05, jawOpen: 0.05 },
    licensed_facs_aus: null,
    quality_flags: [],
    ...overrides,
  };
}

test('computeFramePixelStats and computeHistogramDelta distinguish hard camera cuts from identical frames', () => {
  const darkBlue = computeFramePixelStats(makeSolidRgba(10, 20, 40), 32, 18);
  const brightWarm = computeFramePixelStats(makeSolidRgba(235, 210, 180), 32, 18);

  assert.equal(computeHistogramDelta(darkBlue.histogram, darkBlue.histogram), 0);
  const cutDelta = computeHistogramDelta(darkBlue.histogram, brightWarm.histogram);
  assert.ok(cutDelta >= 1.5, `Expected large cut delta, got ${cutDelta}`);
  assert.ok(darkBlue.mean_luminance < 25);
  assert.ok(brightWarm.mean_luminance > 200);
});

test('buildShotsFromCuts partitions [0, duration) at declared discontinuities without asserting a verified edit', () => {
  const shots = buildShotsFromCuts('asset-1', 10_000_000, [4_000_000, 7_500_000]);
  assert.equal(shots.length, 3);
  assert.deepEqual(shots[0].interval, { start_us: 0, end_us: 4_000_000 });
  assert.equal(shots[0].boundary_reason, 'initial_segment');
  assert.deepEqual(shots[1].interval, { start_us: 4_000_000, end_us: 7_500_000 });
  assert.equal(shots[1].boundary_reason, 'discontinuity');
  assert.deepEqual(shots[2].interval, { start_us: 7_500_000, end_us: 10_000_000 });
});

test('extractHeadPoseFromMatrix returns zero angles for identity and non-zero yaw for Y-rotation', () => {
  const identity = [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ];
  const zeroPose = extractHeadPoseFromMatrix(identity);
  assert.deepEqual(zeroPose, { yaw: 0, pitch: 0, roll: 0 });

  // Column-major rotation around Y axis by +30 deg
  const rad = (30 * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const yawMat = [
    c, 0, -s, 0,
    0, 1, 0, 0,
    s, 0, c, 0,
    0, 0, 0, 1,
  ];
  const yawPose = extractHeadPoseFromMatrix(yawMat);
  assert.ok(yawPose !== null);
  assert.ok(Math.abs(yawPose.yaw - 30) < 0.2, `Expected ~30 deg yaw, got ${yawPose.yaw}`);
});

test('evaluatePersonQualityFlags flags unavailable inputs, too-small, extreme-angle, blurry, and low-light frames', () => {
  const flags = evaluatePersonQualityFlags(
    {
      face_box: { x: 0.4, y: 0.4, w: 0.05, h: 0.05 },
      head_pose_deg: { yaw: 65, pitch: 0, roll: 0 },
      hand_landmarks: null,
      association_status: 'crossing_unresolved',
    },
    5,
    12,
  );
  assert.ok(flags.includes('crossing_unresolved'));
  assert.ok(flags.includes('face_too_small'));
  assert.ok(flags.includes('unsupported_camera_angle'));
  assert.ok(flags.includes('motion_blur'));
  assert.ok(flags.includes('low_illumination'));
  assert.ok(flags.includes('hand_landmarks_not_detected'));
});

function frame(t: number, person: TrackedPersonFrame | null = makeSamplePerson(), extra: Partial<FrameGeometrySample> = {}): FrameGeometrySample {
  return {
    timestamp_us: t, frame_duration_us: 250_000,
    timestamp_provenance: 'decoded_pts', sample_status: 'processed',
    shot_id: 'shot-1', blur_score: 50, mean_luminance: 120, cut_delta: 0,
    persons: person ? [person] : [], ...extra,
  };
}
function extract(samples: FrameGeometrySample[], smoothingWindow = 1, durationUs?: number) {
  return extractAutomatedObservations({
    assetId: 'asset', sourceHash: 'hash', analysisRunId: 'run', samples,
    durationUs: durationUs ?? Math.max(1, ...samples.map((s) => s.timestamp_us + (s.frame_duration_us ?? 0))),
    sampleIntervalUs: 250_000, smoothingWindow, replayAvailable: true,
  });
}
function detections(samples: FrameGeometrySample[], id: string) {
  return extract(samples).observations.filter((o) => o.event_definition_id === id && o.state === 'detected');
}
function pitchFrames(values: number[]): FrameGeometrySample[] {
  return values.map((pitch, i) => frame(i * 250_000, makeSamplePerson({ head_pose_deg: { yaw: 0, pitch, roll: 0 } })));
}
function posePerson(): TrackedPersonFrame {
  const pose = Array.from({ length: 33 }, () => ({ x: .5, y: .6, z: 0, visibility: 1 }));
  pose[11] = { x: .7, y: .5, z: 0, visibility: 1 };
  pose[12] = { x: .3, y: .5, z: 0, visibility: 1 };
  pose[15] = { x: .7, y: .3, z: 0, visibility: 1 };
  pose[16] = { x: .3, y: .7, z: 0, visibility: 1 };
  return makeSamplePerson({ pose_landmarks: pose });
}

test('missing face and hand detections stay neutral and do not suppress usable pose wrists', () => {
  const person = posePerson();
  person.face_box = null;
  person.head_pose_deg = { yaw: 30, pitch: 0, roll: 0 };
  person.mediapipe_blendshapes = { jawOpen: .9 };
  person.quality_flags = evaluatePersonQualityFlags(person, 50, 120);
  assert.deepEqual(person.quality_flags, ['face_not_detected', 'hand_landmarks_not_detected']);
  const eligibility = evaluateRegionUsability(frame(0, person), person);
  assert.equal(eligibility.face, false);
  assert.equal(eligibility.reasons.face, 'face_not_detected');
  assert.equal(eligibility.hands, true, 'Pose wrists can support raising without a hand mesh');
  const result = extract([frame(0, person), frame(250_000, person)]);
  assert.equal(result.observations.filter((o) => o.event_definition_id === 'mouth_opening:v1' && o.state === 'detected').length, 0);
  assert.equal(result.observations.filter((o) => o.event_definition_id === 'hand_raising:v1' && o.state === 'detected').length, 1);
  assert.ok(result.unobservableRegionsByTrack['track-1'].some((gap) => gap.region === 'face' && gap.reason === 'face_not_detected'));
  assert.ok(result.observations.every((o) => !o.reason_codes.includes('face_occluded') && !o.reason_codes.includes('hand_obscured')));
});

test('unavailable required hand inputs are distinguished from explicit occlusion records', () => {
  const noWrists = posePerson();
  noWrists.pose_landmarks![15].visibility = 0;
  noWrists.pose_landmarks![16].visibility = 0;
  const eligibility = evaluateRegionUsability(frame(0, noWrists), noWrists);
  assert.equal(eligibility.body, true);
  assert.equal(eligibility.hands, false);
  assert.equal(eligibility.reasons.hands, 'hand_inputs_unavailable');
  const result = extract([frame(0, noWrists), frame(250_000, noWrists)]);
  assert.ok(result.unobservableRegionsByTrack['track-1'].some((gap) => gap.region === 'hands' && gap.reason === 'hand_inputs_unavailable'));
  assert.equal(result.observations.filter((o) => o.event_definition_id === 'hand_raising:v1' && o.state === 'detected').length, 0);
  const explicitlyOccluded = makeSamplePerson({ quality_flags: ['face_occluded'] });
  assert.equal(evaluateRegionUsability(frame(0, explicitlyOccluded), explicitlyOccluded).reasons.face, 'face_occluded');
});

test('moving average neither fills null nor incorporates values across a single missing frame', () => {
  assert.deepEqual(gapAwareMovingAverage([0, 0, null, 100, 100], 5), [0, 0, null, 100, 100]);
  assert.deepEqual(gapAwareMovingAverage([10, 20, null, null, 30, 40], 3), [15, 15, null, null, 35, 35]);
});

test('absence of detections or complete computation failure never fabricates a person or face-occlusion conclusion', () => {
  for (const status of ['processed', 'model_failure'] as const) {
    const result = extract([frame(0, null, { sample_status: status }), frame(250_000, null, { sample_status: status })]);
    assert.deepEqual(result.observations, []);
    assert.deepEqual(result.usableIntervalsByTrack, {});
    assert.deepEqual(result.unobservableRegionsByTrack, {});
  }
});

test('monotonic pitch and stationary off-axis yaw do not create nods or turns', () => {
  assert.equal(detections(pitchFrames([0, 5, 10, 15, 20, 25, 30, 35, 40]), 'head_nod:v1').length, 0);
  assert.equal(detections(pitchFrames([40, 35, 30, 25, 20, 15, 10, 5, 0]), 'head_nod:v1').length, 0);
  const held = [0, 250_000, 500_000, 750_000].map((t) => frame(t, makeSamplePerson({ head_pose_deg: { yaw: 30, pitch: 0, roll: 0 } })));
  assert.equal(detections(held, 'head_turn:v1').length, 0);
});

test('nod count comes from completed excursions and returns, independently of clip duration', () => {
  for (const values of [[0, 12, 0], [0, 0, 6, 12, 6, 0, 0, 0]]) {
    const nods = detections(pitchFrames(values), 'head_nod:v1');
    assert.equal(nods.reduce((sum, o) => sum + Number(o.value), 0), 1);
    assert.equal(nods[0].calibrated_confidence, null);
    assert.match(nods[0].notes, /not been independently validated/);
  }
  const twice = detections(pitchFrames([0, 12, 0, -12, 0]), 'head_nod:v1');
  assert.equal(twice.reduce((sum, o) => sum + Number(o.value), 0), 2);
  assert.equal(detections(pitchFrames([0, 12, 20, 30]), 'head_nod:v1').length, 0);
});

test('null detection, computation failure, sparse timing, and cuts cannot complete a nod', () => {
  const base = pitchFrames([0, 12, 0]);
  const missing = [...base]; missing[1] = frame(250_000, null);
  assert.equal(detections(missing, 'head_nod:v1').length, 0);
  const failed = base.map((s, i) => i === 1 ? { ...s, sample_status: 'model_failure' as const } : s);
  assert.equal(detections(failed, 'head_nod:v1').length, 0);
  const cut = base.map((s, i) => ({ ...s, shot_id: i === 2 ? 'shot-2' : 'shot-1' }));
  assert.equal(detections(cut, 'head_nod:v1').length, 0);
  const sparse = base.map((s) => ({ ...s, frame_duration_us: 33_333 }));
  assert.equal(detections(sparse, 'head_nod:v1').length, 0);
});

test('actual yaw change creates a turn but cannot borrow its baseline through missingness or a cut', () => {
  const source = [0, 20, 23, 24].map((yaw, i) => frame(i * 250_000, makeSamplePerson({ head_pose_deg: { yaw, pitch: 0, roll: 0 } })));
  assert.equal(detections(source, 'head_turn:v1').length, 1);
  const missing = [...source]; missing[1] = frame(250_000, null);
  assert.equal(detections(missing, 'head_turn:v1').length, 0);
  const cut = source.map((s, i) => ({ ...s, shot_id: i === 0 ? 'shot-1' : 'shot-2' }));
  assert.equal(detections(cut, 'head_turn:v1').length, 0);
});

test('missing-person samples split events and create explicit gaps rather than being discarded', () => {
  const open = makeSamplePerson({ mediapipe_blendshapes: { jawOpen: .8 } });
  const samples = [frame(0, open), frame(250_000, open), frame(500_000, null), frame(750_000, open), frame(1_000_000, open)];
  const result = extract(samples);
  const events = result.observations.filter((o) => o.state === 'detected' && o.event_definition_id === 'mouth_opening:v1');
  assert.equal(events.length, 2);
  assert.ok(events[0].interval.end_us <= 500_000);
  assert.ok(events[1].interval.start_us >= 750_000);
  assert.ok(result.unobservableRegionsByTrack['track-1'].some((g) => g.region === 'face'
    && g.interval.start_us === 500_000 && g.interval.end_us === 750_000));
  const faceUs = result.usableIntervalsByTrack['track-1'].filter((i) => i.region === 'face')
    .reduce((sum, i) => sum + i.interval.end_us - i.interval.start_us, 0);
  assert.equal(faceUs, 1_000_000);
});

test('a clear sample separates blurry intervals; a failing detector yields its own failure reason', () => {
  const result = extract([frame(0, makeSamplePerson(), { blur_score: 1 }), frame(250_000), frame(500_000, makeSamplePerson(), { blur_score: 1 })]);
  const gaps = result.unobservableRegionsByTrack['track-1'].filter((g) => g.region === 'face');
  assert.deepEqual(gaps.map((g) => g.interval), [{ start_us: 0, end_us: 250_000 }, { start_us: 500_000, end_us: 750_000 }]);
  const failed = extract([frame(0), frame(250_000, null, { sample_status: 'model_failure' }), frame(500_000)]);
  assert.ok(failed.unobservableRegionsByTrack['track-1'].some((g) => g.reason === 'model_failure'));
  assert.ok(!failed.observations.some((o) => o.reason_codes.includes('face_occluded')));
});

test('dark face and blurred body are unavailable under the same policy used for positive coverage', () => {
  const person = posePerson();
  person.mediapipe_blendshapes = { jawOpen: 1 };
  const dark = [frame(0, person, { mean_luminance: 1 }), frame(250_000, person, { mean_luminance: 1 })];
  const result = extract(dark);
  assert.equal(result.observations.filter((o) => o.state === 'detected').length, 0);
  assert.deepEqual(result.usableIntervalsByTrack['track-1'], []);
  const usability = evaluateRegionUsability(frame(0, person, { blur_score: 1 }), person);
  assert.equal(usability.body, false);
  assert.equal(usability.hands, false);
});

test('hidden wrists neither contribute coordinates nor create zero-intensity continuity', () => {
  const visible = posePerson();
  const partlyHidden = posePerson();
  partlyHidden.pose_landmarks![16] = { x: .3, y: -.6, z: 0, visibility: 0 };
  const events = detections([frame(0, partlyHidden), frame(250_000, partlyHidden)], 'hand_raising:v1');
  assert.equal(events.length, 1);
  assert.ok(Math.abs(events[0].raw_score! - .2) < .00001);
  const hidden = posePerson();
  hidden.pose_landmarks![15].visibility = 0;
  hidden.pose_landmarks![16].visibility = 0;
  const sequence = [frame(0, visible), frame(250_000, visible), frame(500_000, hidden), frame(750_000, visible), frame(1_000_000, visible)];
  const separated = detections(sequence, 'hand_raising:v1');
  assert.equal(separated.length, 2);
  assert.ok(separated.every((event) => !event.evidence_refs[0].frame_timestamps_us.includes(500_000)));
});

test('frame durations bound event endpoints at high sampling rate and final partial frames', () => {
  const open = makeSamplePerson({ mediapipe_blendshapes: { jawOpen: .8 } });
  const samples = Array.from({ length: 10 }, (_, i) => frame(i * 100_000, {
    ...open, track_id: i < 5 ? 'track-a' : 'track-b',
  }, { frame_duration_us: i === 9 ? 50_000 : 100_000, shot_id: i < 5 ? 'shot-1' : 'shot-2' }));
  const events = detections(samples, 'mouth_opening:v1');
  assert.equal(events.length, 2);
  assert.equal(events[0].interval.end_us, 500_000);
  assert.equal(events[1].interval.start_us, 500_000);
  assert.equal(events[1].interval.end_us, 950_000);
});

test('near-start/end cuts and run namespaces are preserved exactly once', () => {
  const shots = buildShotsFromCuts('a', 2_600_000, [100_000, 2_500_000, 2_500_000], 'run-A');
  assert.equal(shots.length, 3);
  assert.equal(shots[2].interval.start_us, 2_500_000);
  assert.ok(shots.every((shot) => shot.analysis_run_id === 'run-A' && shot.shot_id.includes('run-A')));
  assert.notEqual(shots[0].shot_id, buildShotsFromCuts('a', 2_600_000, [], 'run-B')[0].shot_id);
});

test('legacy or duplicate timing cannot establish positive exposure or detected events', () => {
  const person = makeSamplePerson({ mediapipe_blendshapes: { jawOpen: .9 } });
  const legacy = [frame(0, person, { timestamp_provenance: undefined }), frame(250_000, person, { timestamp_provenance: undefined })];
  const result = extract(legacy);
  assert.equal(result.observations.filter((o) => o.state === 'detected').length, 0);
  assert.deepEqual(result.usableIntervalsByTrack['track-1'], []);
  const duplicate = extract([frame(0, person), frame(0, person), frame(250_000, person)]);
  assert.equal(duplicate.observations.filter((o) => o.state === 'detected').length, 0);
});

test('bilateral closure requires both raw eyelid coefficients, not an average masking one low value', () => {
  const asymmetric = makeSamplePerson({ mediapipe_blendshapes: { eyeBlinkLeft: 1, eyeBlinkRight: .2 } });
  assert.equal(detections([frame(0, asymmetric), frame(250_000, asymmetric)], 'visible_eye_closure:v1').length, 0);
  const bilateral = makeSamplePerson({ mediapipe_blendshapes: { eyeBlinkLeft: .8, eyeBlinkRight: .7 } });
  assert.equal(detections([frame(0, bilateral), frame(250_000, bilateral)], 'visible_eye_closure:v1').length, 1);
});

test('positive region coverage declares only events whose own required inputs were observable', () => {
  const shouldersOnly = posePerson();
  shouldersOnly.pose_landmarks![15].visibility = 0;
  shouldersOnly.pose_landmarks![16].visibility = 0;
  shouldersOnly.head_pose_deg = null;
  shouldersOnly.mediapipe_blendshapes = { jawOpen: .3 };
  const result = extract([frame(0, shouldersOnly), frame(250_000, shouldersOnly)]);
  const eligible = result.usableIntervalsByTrack['track-1'];
  assert.ok(eligible.some((entry) => entry.region === 'body' && entry.event_definition_ids.includes('body_orientation:v1')));
  assert.ok(!eligible.some((entry) => entry.event_definition_ids.includes('arm_cross_position:v1')));
  assert.ok(!eligible.some((entry) => entry.event_definition_ids.includes('head_nod:v1') || entry.event_definition_ids.includes('head_turn:v1')));
  assert.ok(eligible.some((entry) => entry.event_definition_ids.includes('mouth_opening:v1')));
  assert.ok(!eligible.some((entry) => entry.event_definition_ids.includes('visible_eye_closure:v1')));
});

test('trailing missing samples cannot add gaps or evidence beyond the last supported frame', () => {
  for (const sample_status of ['processed','model_failure'] as const) {
    const result = extract([frame(0), frame(250_000), frame(500_000,null,{sample_status})]);
    assert.ok(result.unobservableRegionsByTrack['track-1'].every(g => g.interval.end_us <= 500_000));
    assert.ok(result.observations.every(o => o.interval.end_us <= 500_000));
  }
});

test('head direction weights supported presentation time and skips gaps, bad frames and crossings', () => {
  const looking = (yaw: number) => makeSamplePerson({ head_pose_deg: { yaw, pitch: 0, roll: 0 } });
  const samples = [
    frame(0, looking(-22), {frame_duration_us: 500000}),
    frame(500000, looking(0), {frame_duration_us: 100000}),
    frame(600000, looking(32), {frame_duration_us: 100000}),
    frame(700000, looking(32), {blur_score: 1}),
    frame(1200000, {...looking(22), association_status: 'crossing_unresolved'}),
    frame(1500000, looking(22), {sample_status: 'model_failure'}),
  ];
  assert.deepEqual(extract(samples).directionsByTrack['track-1'], {
    times: {left: 500000, forward: 100000, right: 100000}, at_us: 0, yaw_deg: -22,
  });
  assert.equal(extract(samples.slice(1)).directionsByTrack['track-1'], undefined);
});

test('wrist positions count only observed elevation or two visible low wrists', () => {
  const low = posePerson();
  const pose = low.pose_landmarks!;
  pose[15].y = pose[16].y = .8;
  const hidden = structuredClone(low);
  hidden.pose_landmarks![16].visibility = .02;
  const near = structuredClone(low);
  near.pose_landmarks![15].y = .51;
  const result = extract([frame(0, low), frame(250000, hidden), frame(500000, near), frame(750000, posePerson())]);
  assert.deepEqual(result.wristPositionsByTrack['track-1'], {both_below: 250000, either_above: 250000});
});
