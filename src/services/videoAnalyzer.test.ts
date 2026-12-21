import { validateAndMigrateWorkspace } from '../domain/workspaceValidation';
import { readReport } from '../domain/reading';
import { buildAssetReportRevision } from '../domain/evidenceRules';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createVideoAnalyzer, type AnalysisDependencies } from './videoAnalyzer';
import { SCHEMA_VERSION, createEmptyWorkspaceState, type AnalysisCheckpoint, type Asset, type MediaProperties } from '../domain/schema';
import type { DecodedAnalysisFrame, VideoWorkerEvent } from './videoWorkerProtocol';

const properties: MediaProperties = {
  duration_us: 4_000_000, width: 640, height: 360, nominal_fps: null, measured_fps: 4,
  frame_count_estimate: 16, rotation_deg: 0, mirrored: false, vfr_detected: false,
  mime_type: 'video/webm', byte_size: 10, timebase_num: 1, timebase_den: 1_000_000, decode_warnings: [],
};
const asset: Asset = {
  schema_version: SCHEMA_VERSION, asset_id: 'asset', recording_event_id: null, filename: 'source.webm',
  content_hash: createHash('sha256').update('synthetic-boundary').digest('hex'), hash_verified: true, origin: 'upload', replayable: true,
  import_date_iso: '2026-01-01T00:00:00.000Z', device_capture_time_iso: null, claimed_recording_date_iso: null,
  claimed_date_verified: false, media_properties: properties,
  segment_condition: { speaking_state: 'unknown', posture_state: 'unknown', camera_view: 'front' },
  validation_split: 'unassigned', rights_notes: '', retention_status: 'retained', deleted_at_iso: null,
};
const auConfig = createEmptyWorkspaceState().settings.au_provider;
function frame(index: number, extra: Partial<DecodedAnalysisFrame> = {}): DecodedAnalysisFrame {
  return {
    kind: 'frame', timestamp_us: index * 250_000, frame_duration_us: 250_000,
    blur_score: 50, mean_luminance: 120, cut_delta: 0, cut_before: false,
    detection: {
      faces: [{ box: { x: .3, y: .2, w: .2, h: .3 }, landmarks: [{ x: .4, y: .3 }],
        head_pose_deg: { yaw: 0, pitch: 0, roll: 0 }, mediapipe_blendshapes: { jawOpen: .8 } }],
      poses: [], hands: [], latency_ms: 3, delegate_used: 'CPU',
    }, ...extra,
  };
}
function source(frames: DecodedAnalysisFrame[], end?: Partial<Extract<VideoWorkerEvent, { kind: 'done' }>>, meta = properties): AnalysisDependencies['events'] {
  return async function* (command) {
    assert.equal(command.mode, 'analyze');
    yield { kind: 'metadata', properties: meta };
    yield* frames;
    yield { kind: 'done', frame_timestamps_us: frames.map((f) => f.timestamp_us), decoded_frames: frames.length,
      skipped_frames: 0, duplicate_timestamps: 0, ...end };
  };
}
function analyzer(events: AnalysisDependencies['events']) {
  const checkpoints: AnalysisCheckpoint[] = [];
  return { checkpoints, analyze: createVideoAnalyzer({ events, saveCheckpoint: async (checkpoint) => { checkpoints.push(checkpoint); } }) };
}
const args = { asset, blob: new Blob(['synthetic-boundary']), auConfig };

test('restart ignores stale samples/counters, uses a new run, and retains track/shot referential integrity', async () => {
  const frames = Array.from({ length: 16 }, (_, i) => frame(i, { cut_before: i === 2 }));
  const { analyze, checkpoints } = analyzer(source(frames));
  const uninterrupted = await analyze(args);
  const oldCheckpoint: AnalysisCheckpoint = {
    asset_id: asset.asset_id, analysis_run_id: uninterrupted.run.analysis_run_id,
    last_timestamp_us: 1_750_000, duration_us: 4_000_000, processed_frames: 8, skipped_frames: 0, model_failures: 0,
    updated_at_iso: '2026-01-01T00:00:00Z', source_hash: asset.content_hash,
  };
  const restarted = await analyze({ ...args, resumeFromCheckpoint: oldCheckpoint, existingSamples: uninterrupted.geometryTrack.samples.slice(0, 10) });
  assert.notEqual(restarted.run.analysis_run_id, uninterrupted.run.analysis_run_id);
  assert.equal(restarted.geometryTrack.samples.length, 16);
  assert.equal(restarted.run.coverage.processed_frames, 16);
  assert.equal(new Set(restarted.geometryTrack.samples.map((s) => s.timestamp_us)).size, 16);
  assert.equal(restarted.shots.length, 2);
  assert.equal(restarted.tracks.length, 2);
  const tracks = new Set(restarted.tracks.map((t) => t.track_id));
  const shots = new Set(restarted.shots.map((s) => s.shot_id));
  assert.ok(restarted.observations.every((o) => tracks.has(o.track_id) && shots.has(o.shot_id)));
  assert.ok(restarted.tracks.every((t) => !uninterrupted.tracks.some((old) => old.track_id === t.track_id)));
  const projection = (result: typeof restarted) => result.observations.map((o) => ({ definition: o.event_definition_id, value: o.value, interval: o.interval, state: o.state }));
  assert.deepEqual(projection(restarted), projection(uninterrupted));
  assert.ok(checkpoints.every((c) => c.restart_required === true));
  assert.equal(restarted.checkpoint, null);
  assert.equal(restarted.run.validation_status, 'research');
});

test('pausing after ten frames returns one consistent partial run and a restart notice', async () => {
  const controller = new AbortController();
  const { analyze } = analyzer(async function* () {
    yield { kind: 'metadata', properties };
    for (let i = 0; i < 10; i++) yield frame(i, { cut_before: i === 2 });
    controller.abort();
  });
  const output = await analyze({ ...args, signal: controller.signal });
  assert.equal(output.cancelled, true);
  assert.equal(output.run.completion_state, 'incomplete');
  assert.equal(output.geometryTrack.samples.length, 10);
  assert.equal(output.run.coverage.processed_frames, 10);
  assert.equal(output.checkpoint?.processed_frames, 10);
  assert.equal(output.checkpoint?.last_timestamp_us, 2_250_000);
  assert.equal(output.checkpoint?.restart_required, true);
  assert.equal(output.tracks.length, 2);
});

test('required model failure after a detected interval keeps a valid provisional report', async () => {
  const { analyze } = analyzer(source([frame(0), frame(1), frame(2, { detection: null, failure_reason: 'inference failed' })]));
  const output = await analyze(args);
  assert.equal(output.run.completion_state, 'incomplete');
  assert.ok(output.observations.length > 0);
  assert.ok(output.observations.every(o => o.finality === 'provisional'));
  const workspace = { ...createEmptyWorkspaceState(), assets: [{ ...asset, current_analysis_run_id: output.run.analysis_run_id }],
    tracks: output.tracks, shots: output.shots, analysis_runs: [output.run], observations: output.observations };
  workspace.report_revisions.push(buildAssetReportRevision(workspace, asset.asset_id, 'partial'));
  const result = validateAndMigrateWorkspace(workspace);
  assert.ok(result.ok, result.ok ? undefined : result.error);
});

test('total detector failure is failed computation, never completed face occlusion', async () => {
  const { analyze } = analyzer(source([frame(0, { detection: null, failure_reason: 'model checksum mismatch' })]));
  const output = await analyze(args);
  assert.equal(output.run.completion_state, 'failed');
  assert.equal(output.run.coverage.decoded_frames, 1);
  assert.equal(output.run.coverage.processed_frames, 0);
  assert.equal(output.run.coverage.model_failures, 1);
  assert.equal(output.run.coverage.unavailable_frames, 1);
  assert.equal(output.run.coverage.usable_face_us, 0);
  assert.equal(output.geometryTrack.samples[0].sample_status, 'model_failure');
  assert.deepEqual(output.tracks, []);
  assert.deepEqual(output.observations, []);
  assert.match(output.run.failure_reason!, /checksum/);
});

test('decoder errors preserve earlier evidence but cannot publish completion', async () => {
  const { analyze } = analyzer(async function* () {
    yield { kind: 'metadata', properties };
    yield frame(0);
    yield { kind: 'error', error: 'truncated bitstream', frame_timestamps_us: [0], decoded_frames: 1, skipped_frames: 0, duplicate_timestamps: 0 };
  });
  const output = await analyze(args);
  assert.equal(output.run.completion_state, 'incomplete');
  assert.match(output.run.failure_reason!, /truncated/);
  assert.equal(output.run.coverage.usable_face_us, 250_000);
  assert.equal(output.checkpoint?.restart_required, true);
});

test('manual and automatic cut at the same native frame create one boundary', async () => {
  const frames = Array.from({ length: 8 }, (_, i) => frame(i, { cut_before: i === 2 }));
  const { analyze } = analyzer(source(frames));
  const output = await analyze({ ...args, manualCutTimestampsUs: [400_000, 500_000, 3_999_999, 4_000_000] });
  assert.equal(output.shots.length, 2);
  assert.equal(output.shots[1].interval.start_us, 500_000);
  assert.match(output.shots[1].camera_view_note, /400000, 500000/);
  assert.ok(output.run.limitations?.some((line) => /not applied/.test(line)));
});

test('short verified duration and native PTS survive without one-second or nominal-rate padding', async () => {
  const short = { ...properties, duration_us: 170_000, frame_count_estimate: 3, vfr_detected: true };
  const frames = [frame(0, { frame_duration_us: 30_000 }), frame(1, { timestamp_us: 30_000, frame_duration_us: 70_000 }), frame(2, { timestamp_us: 100_000, frame_duration_us: 70_000 })];
  const { analyze } = analyzer(source(frames, undefined, short));
  const output = await analyze(args);
  assert.equal(output.run.coverage.total_duration_us, 170_000);
  assert.deepEqual(output.geometryTrack.frame_timestamps_us, [0, 30_000, 100_000]);
  assert.equal(output.geometryTrack.sample_interval_us, 0);
  assert.equal(output.run.coverage.usable_face_us, 170_000);
  assert.equal(output.mediaProperties?.vfr_detected, true);
});

test('sparse decoded frames establish only their own exposure, with no gap-spanning event', async () => {
  const frames = [frame(0, { frame_duration_us: 33_333 }), frame(1, { frame_duration_us: 33_333 }), frame(2, { frame_duration_us: 33_333 })];
  const { analyze } = analyzer(source(frames, { decoded_frames: 16, skipped_frames: 13, frame_timestamps_us: [0, 33_333, 66_666, 250_000, 500_000] }));
  const output = await analyze({ ...args, sampleFps: 4 });
  assert.equal(output.run.coverage.usable_face_us, 99_999);
  assert.equal(output.observations.filter((o) => o.state === 'detected').length, 0);
  assert.equal(output.run.coverage.decoded_frames, 16);
  assert.equal(output.run.coverage.skipped_frames, 13);
});

test('wrong-source checkpoints are rejected before producing evidence', async () => {
  const { analyze } = analyzer(source([frame(0)]));
  await assert.rejects(() => analyze({ ...args, resumeFromCheckpoint: {
    asset_id: 'another-source', analysis_run_id: 'old', last_timestamp_us: 1, duration_us: 1,
    processed_frames: 1, skipped_frames: 0, model_failures: 0, updated_at_iso: '2026-01-01T00:00:00Z',
  } }), /different source/);
});

test('source hash mismatch stops before any worker or recovery write', async () => {
  let called = false;
  const analyze = createVideoAnalyzer({ events: async function* () { called = true; }, saveCheckpoint: async () => { called = true; } });
  await assert.rejects(() => analyze({ ...args, blob: new Blob(['different source bytes']) }), /SHA-256 mismatch/);
  assert.equal(called, false);
});

test('a long recording keeps one clock, genuine cuts, measurements and seekable meshes through page boundaries', async () => {
  const { readFramePage, pageContaining } = await import('./framePages');
  const count = 9001;
  const frames = Array.from({ length: count }, (_, i) =>
    frame(i, {
      timestamp_us: i * 30000,
      frame_duration_us: 30000,
      cut_before: i === 4000,
    }),
  );
  for (let i = 0; i < count; i++) {
    const face = frames[i].detection!.faces[0];
    face.mesh = new Int16Array(1434);
    face.mesh[0] = i;
  }
  const meta = { ...properties, duration_us: count * 30000, frame_count_estimate: count };
  const { analyze } = analyzer(source(frames, {}, meta));
  const {
    run,
    geometryTrack: result,
    shots,
    tracks,
  } = await analyze({ ...args, asset: { ...asset, media_properties: meta } });
  assert.equal(run.completion_state, 'completed', run.failure_reason ?? '');
  assert.equal(run.coverage.processed_frames, count);
  assert.equal(run.coverage.usable_face_us, count * 30000);
  assert.equal(shots.length, 2);
  assert.equal(tracks.length, 2);
  assert.equal(result.samples.length, 0);
  assert.ok(result.pages!.length > 2);
  for (const i of [0, 239, 240, 4000, 8999, 9000]) {
    const page = pageContaining(result.pages!, i * 30000)!;
    const data = await readFramePage(page);
    const person = data.find((row) => row.timestamp_us === i * 30000)?.persons[0];
    assert.equal(person?.face_mesh?.[0], i);
    assert.equal(person?.track_id, tracks[i < 4000 ? 0 : 1].track_id);
  }
  assert.equal(pageContaining(result.pages!, count * 30000), undefined);
});

test('section boundaries preserve the movement graph and filtered playback without bridging a cut', async () => {
  const { pageMovement, pageWriter, readFramePage } = await import('./framePages');
  const { movementActivity } = await import('../domain/movement');
  const frames = Array.from({ length: 16 }, (_, i) => {
    const f = frame(i, { cut_before: i === 10 });
    f.detection!.faces[0].landmarks[0].x += i / 100;
    return f;
  });
  const { geometryTrack, tracks } = await analyzer(source(frames)).analyze(args);
  const rows = geometryTrack.samples;
  const store = pageWriter(geometryTrack, properties);
  for (let i = 0; i < rows.length; i += 5) await store(rows.slice(i, i + 5));
  for (const selection of [null, [], ...tracks.map((t) => [t.track_id])]) {
    assert.deepEqual(
      pageMovement(geometryTrack, selection, properties.duration_us),
      movementActivity(rows, properties.duration_us, properties, selection),
    );
  }
  const part = await readFramePage(geometryTrack.pages![1]);
  assert.deepEqual(part[0].persons[0].face_landmarks, rows[5].persons[0].face_landmarks);
});

test('an unavailable second search is disclosed without hiding successful primary tracking', async () => {
  const f = frame(0);
  f.detection!.recovery_unavailable = true;
  const { run } = await analyzer(source([f])).analyze(args);
  assert.equal(run.completion_state, 'completed');
  assert.ok(run.limitations?.some((text) => text.includes('second face search')));
});

const selectedFace = { x: .3, y: .2, w: .2, h: .3 };

test('selecting a face follows a pan past a larger neighbor and excludes other people from evidence', async () => {
  const frames = Array.from({ length: 6 }, (_, i) => {
    const f = frame(i);
    const { faces, poses } = f.detection!;
    const target = faces[0];
    target.box.x -= .04 * i;
    const other = { ...target, box: { x: .59, y: .1, w: .3, h: .5 } };
    faces.splice(i % 2, 0, other);
    poses.push({ box: { x: .86, y: .65, w: .1, h: .2 }, landmarks: [] });
    return f;
  });
  const { analyze } = analyzer(source(frames));
  const group = await analyze(args);
  // Both real faces remain in group mode. The orphan pose is not a third person.
  assert.deepEqual(group.geometryTrack.samples[0].persons.map(p => p.face_box?.x).sort(), [.3, .59]);
  const result = await analyze({ ...args, selectedFace });
  const { run, tracks, observations, geometryTrack } = result;
  assert.deepEqual(geometryTrack.samples.map(s => s.persons.map(p => p.face_box && Math.round(p.face_box.x * 100))),
    [[30], [26], [22], [18], [14], [10]]);
  assert.equal(tracks.length, 1);
  assert.deepEqual(tracks[0].tracking, { shoulder_pair: false, hand_us: 0 });
  assert.equal(run.coverage.usable_face_us, 1_500_000);
  assert.ok(observations.length && observations.every(o => o.track_id === tracks[0].track_id));
  assert.notEqual(run.config_fingerprint, group.run.config_fingerprint);
  assert.deepEqual(run.selected_face, selectedFace);
  const workspace = { ...createEmptyWorkspaceState(), assets: [{ ...asset, current_analysis_run_id: run.analysis_run_id }],
    tracks, shots: result.shots, analysis_runs: [run], observations };
  workspace.report_revisions.push(buildAssetReportRevision(workspace, asset.asset_id, 'one person'));
  const report = readReport(workspace.report_revisions[0]);
  assert.ok(report.items.some(i => i.notice && /selected person/i.test(i.heading) && /audio/i.test(i.text)));
  const coverage = report.items.find(i => i.coverage)?.coverage;
  assert.deepEqual(coverage?.slice(1), report.coverage.slice(1));
  assert.deepEqual(coverage?.slice(1).map(c => [c.label, c.duration]),
    [['Shoulders', 'Not tracked'], ['Hands', 'None tracked']]);
  const validated = validateAndMigrateWorkspace(workspace);
  assert.ok(validated.ok, validated.ok ? undefined : validated.error);
});

test('a missing face leaves a gap, including for a body or a smaller face behind it, and a cut ends the selection', async () => {
  const frames = Array.from({ length: 6 }, (_, i) => frame(i, { cut_before: i === 4 }));
  frames[1].detection!.faces[0].box = { x: .35, y: .28, w: .1, h: .14 };
  frames[1].detection!.poses.push({ box: { x: .22, y: .15, w: .36, h: .65 }, landmarks: [] });
  const result = await analyzer(source(frames)).analyze({ ...args, selectedFace });
  assert.deepEqual(result.geometryTrack.samples.map(s => s.persons.length), [1, 0, 1, 1, 0, 0]);
  assert.equal(result.run.coverage.usable_face_us, 750_000);
});

test('the selected face returns lower in the same seat after a one-second foreground obstruction', async () => {
  const frames = Array.from({ length: 6 }, (_, i) => frame(i));
  const opening = { x: .437, y: .203, w: .120, h: .265 };
  frames[0].detection!.faces[0].box = opening;
  for (const f of frames.slice(1, 5)) f.detection!.faces = [];
  frames[5].detection!.faces[0].box = { x: .425, y: .259, w: .133, h: .291 };
  const result = await analyzer(source(frames)).analyze({ ...args, selectedFace: opening });
  assert.deepEqual(result.geometryTrack.samples.map(s => s.persons.length), [1, 0, 0, 0, 0, 1]);
  assert.equal(result.run.coverage.usable_face_us, 500_000);
  assert.equal(result.tracks.length, 2);
});

test('a prolonged absence or competing faces cannot hand the selection to someone in the same seat', async () => {
  for (const crossing of [false, true]) {
    const frames = Array.from({ length: 6 }, (_, i) => frame(i));
    if (crossing) {
      const faces = frames[1].detection!.faces;
      faces[0].box.x = .25;
      faces.push({ ...faces[0], box: { ...selectedFace, x: .35 } });
    } else {
      for (const f of frames.slice(1, 5)) f.detection!.faces = [];
      frames[5].timestamp_us = 3_750_000;
    }
    const result = await analyzer(source(frames)).analyze({ ...args, selectedFace });
    assert.deepEqual(result.geometryTrack.samples.map(s => s.persons.length), [1, 0, 0, 0, 0, 0]);
  }
});

test('a selected face that cannot be confirmed on the first frame never starts group tracking', async () => {
  const result = await analyzer(source([frame(0), frame(1)])).analyze({ ...args, selectedFace: { ...selectedFace, x: .7 } });
  assert.equal(result.run.completion_state, 'failed');
  assert.match(result.run.failure_reason!, /selected face/i);
  assert.equal(result.tracks.length, 0);
});

test('restart preserves the selected face when other people are present', async () => {
  const f = frame(0);
  f.detection!.faces.push({ ...f.detection!.faces[0], box: { ...selectedFace, x: .7 } });
  const { analyze, checkpoints } = analyzer(source([f]));
  await analyze({ ...args, selectedFace });
  const restarted = await analyze({ ...args, resumeFromCheckpoint: checkpoints[0] });
  assert.deepEqual(restarted.geometryTrack.samples[0].persons.map(p => p.face_box), [selectedFace]);
});

test('the selected face stays visible without taking a nearby body or a hand from implausible shoulders', async () => {
  const frames = [frame(0), frame(1), frame(2)];
  for (const [i, f] of frames.entries()) {
    const detection = f.detection!;
    const pose = Array.from({ length: 17 }, () => ({ x: .4, y: .35, visibility: 1 }));
    pose[11] = { x: i === 1 ? .43 : .61, y: .55, visibility: 1 };
    pose[12] = { x: i === 1 ? .35 : .19, y: .55, visibility: 1 };
    if (i === 2) pose[0].x = .54;
    pose[15] = { x: .63, y: .67, visibility: 1 };
    detection.poses.push({ box: { x: .14, y: .15, w: .51, h: .8 }, landmarks: pose });
    detection.hands.push({ box: { x: .6, y: .6, w: .08, h: .08 }, landmarks: [{ x: .63, y: .67 }] });
  }
  const result = await analyzer(source(frames)).analyze({ ...args, selectedFace });
  assert.deepEqual(result.geometryTrack.samples.map(s => s.persons.map(p =>
    [!!p.face_box, !!p.pose_landmarks, p.hand_landmarks?.length])),
    [[[true, true, 1]], [[true, false, 0]], [[true, false, 0]]]);
  assert.deepEqual(result.tracks[0].tracking, { shoulder_pair: true, hand_us: 250_000 });
});

test('different opening positions use the same single-person measurement method for comparisons', async () => {
  const f = frame(0);
  const right = { ...selectedFace, x: .68 };
  f.detection!.faces.push({ ...f.detection!.faces[0], box: right });
  const { analyze } = analyzer(source([f]));
  const a = await analyze({ ...args, selectedFace });
  const b = await analyze({ ...args, selectedFace: right });
  assert.notDeepEqual(a.run.selected_face, b.run.selected_face);
  assert.equal(a.run.config_fingerprint, b.run.config_fingerprint);
});

test('automatic import follows one clear opening close-up through background detections and an obstruction', async () => {
  const frames = Array.from({ length: 5 }, (_, i) => frame(i));
  const other = { ...frames[0].detection!.faces[0], box: { x: .86, y: .04, w: .1, h: .21 } };
  for (const f of frames.slice(1)) f.detection!.faces.unshift(other);
  frames[2].detection!.faces.pop();
  const { analyze } = analyzer(source(frames));
  const auto = await analyze({ ...args, autoSelectFace: true });
  assert.deepEqual(auto.run.selected_face, selectedFace);
  assert.deepEqual(auto.geometryTrack.samples.map(s => s.persons.map(p => p.face_box)),
    [[selectedFace], [selectedFace], [], [selectedFace], [selectedFace]]);
  const all = await analyze(args);
  assert.equal(all.geometryTrack.samples[1].persons.length, 2);
  frames[0].detection!.faces.unshift(other);
  const pair = await analyze({ ...args, autoSelectFace: true });
  assert.equal(pair.run.selected_face, undefined);
  assert.equal(pair.geometryTrack.samples[0].persons.length, 2);
});

test('an opening without a clear close-up cannot select a later bystander', async () => {
  for (const opening of [null, { ...selectedFace, h: .10 }, { ...selectedFace, y: 0 }]) {
    const first = frame(0);
    if (opening) first.detection!.faces[0].box = opening;
    else first.detection!.faces = [];
    const { run } = await analyzer(source([first, frame(1)])).analyze({ ...args, autoSelectFace: true });
    assert.equal(run.selected_face, undefined);
  }
});

test('group measurement drops the loose skeletons at 2.40 and 2.74 s and the inverted torso at 5.47 s', async () => {
  // Normalized GPU detections from the hearing. The first two poses competed for the speaker.
  const pose = (coords: number[][]) => {
    const landmarks = Array.from({ length: 33 }, () => ({ x: 0, y: 0, visibility: 0 }));
    [0, 11, 12, 23, 24].forEach((j, i) => {
      const [x, y] = coords[i];
      landmarks[j] = { x, y, visibility: .99 };
    });
    return { box: { x: .39, y: 0, w: .15, h: .25 }, landmarks };
  };
  const rows = [frame(0), frame(1), frame(2)];
  rows[0].detection!.faces[0].box = { x: .3567, y: .1474, w: .1376, h: .2889 };
  rows[0].detection!.poses.push(
    pose([[.414,.209],[.388,.165],[.474,.141],[.424,-.169],[.477,-.178]]),
    pose([[.411,.291],[.505,.306],[.420,.347],[.61,.477],[.561,.515]]),
    { ...pose([[.698,.304],[.756,.366],[.598,.298],[.668,.564],[.603,.533]]), box: {x:.60, y:.24, w:.16, h:.61} },
  );
  rows[1].detection!.faces[0].box = { x: .3601, y: .1525, w: .1362, h: .293 };
  rows[1].detection!.poses.push(pose([[.449,.170],[.385,.162],[.452,.227],[.435,.067],[.469,.110]]));
  rows[2].detection!.faces[0].box = { x: .4199, y: .1789, w: .1373, h: .2939 };
  rows[2].detection!.poses.push(pose([[.494,.391],[.482,.340],[.514,.339],[.475,.130],[.492,.126]]));
  const result = await analyzer(source(rows)).analyze(args);
  assert.deepEqual(result.geometryTrack.samples.map(s => s.persons.map(p =>
    [!!p.face_box, !!p.pose_landmarks, p.hand_landmarks?.length])),
    [[[true, false, 0]], [[true, false, 0]], [[true, false, 0]]]);
  assert.equal(result.run.coverage.usable_body_us, 0);
  assert.equal(result.run.coverage.usable_hand_us, 0);
  assert.equal(result.tracks.length, 1);
});
