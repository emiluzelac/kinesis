import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CutAwareMultiPersonTracker,
  associateAnatomyToPersons,
  reliableAnatomy,
  type CandidatePersonInput,
} from './multiPersonTracker';

function makeCandidate(x: number, y = 0.15, w = 0.22, h = 0.7): CandidatePersonInput {
  return {
    person_box: { x, y, w, h },
    face_box: { x: x + 0.04, y: y + 0.04, w: 0.12, h: 0.16 },
    face_landmarks: null,
    pose_landmarks: null,
    hand_landmarks: null,
    head_pose_deg: { yaw: 0, pitch: 0, roll: 0 },
    mediapipe_blendshapes: { eyeBlinkLeft: 0.05, eyeBlinkRight: 0.05, jawOpen: 0.05 },
  };
}

test('replay removes inverted bodies and their hands without altering the saved face or valid poses', () => {
  const face = makeCandidate(.3);
  const point = (x: number, y: number) => ({ x, y, visibility: 1 });
  const pose = Array.from({ length: 25 }, () => point(.4, .27));
  pose[11] = point(.29, .39);
  pose[12] = point(.51, .39);
  pose[23] = point(.31, .72);
  pose[24] = point(.49, .72);
  const upright = { ...face, pose_landmarks: pose, hand_landmarks: [[point(.3, .61)]] };
  const inverted = { ...upright, pose_landmarks: [...pose.slice(0, 24), point(.49, .18)] };
  const body = { ...upright, face_box: null };
  assert.deepEqual(reliableAnatomy([upright, body]), [upright, body]);
  const [clean] = reliableAnatomy([inverted]);
  assert.equal(clean.face_box, face.face_box);
  assert.equal(clean.pose_landmarks, null);
  assert.deepEqual(clean.hand_landmarks, []);
  assert.equal(inverted.pose_landmarks[24].y, .18);
  assert.equal(inverted.hand_landmarks.length, 1);
  const closeUp = { ...face, face_box: { x: .3, y: .1, w: .2, h: .35 } };
  assert.deepEqual(reliableAnatomy([body, closeUp]), [closeUp]);
});

test('close-ups keep shoulders below the chin and reject a short torso even with confident hips', () => {
  const face = { ...makeCandidate(.3), face_box: { x: .3601, y: .1465, w: .1377, h: .3028 } };
  const point = (x: number, y: number) => ({ x, y, visibility: .99 });
  const pose = Array.from({ length: 25 }, () => ({ x: 0, y: 0, visibility: 0 }));
  pose[0] = point(.4138, .294);
  // The software renderer's 2.74 s detection spans the face but cuts across the chin.
  pose[11] = point(.5813, .3968);
  pose[12] = point(.3254, .4286);
  const candidate = { ...face, pose_landmarks: pose };
  assert.equal(reliableAnatomy([candidate])[0].pose_landmarks, null);
  pose[11].y = .49;
  pose[12].y = .51;
  pose[23] = point(.54, .79);
  pose[24] = point(.38, .84);
  assert.equal(reliableAnatomy([candidate])[0].pose_landmarks, null);
  pose[23].y = .97;
  pose[24].y = .99;
  assert.equal(reliableAnatomy([candidate])[0].pose_landmarks, pose);
});

test('a cropped speaker keeps the verified gesture without borrowing an arm behind them', () => {
  // At 188.72 s only one hand is really visible. Both pose wrists score above 90%.
  const pose = Array.from({ length: 33 }, () => ({ x: 0, y: 0, visibility: 0 }));
  const point = (x: number, y: number) => ({ x, y, visibility: .95 });
  pose[0] = point(.52, .34);
  pose[11] = point(.6186, .5019);
  pose[12] = point(.3706, .4903);
  pose[13] = point(.7123, .6487);
  pose[14] = point(.3183, .8193);
  pose[15] = point(.7118, .4031);
  pose[16] = point(.2775, .7848);
  const speaker = { ...makeCandidate(.3), face_box: { x: .4588, y: .1856, w: .141, h: .3008 },
    pose_landmarks: pose, hand_landmarks: [[point(.2846, .808)]] };
  const [clean] = reliableAnatomy([speaker]);
  assert.equal(clean.pose_landmarks?.[13].visibility, 0);
  assert.equal(clean.pose_landmarks?.[15].visibility, 0);
  assert.equal(clean.pose_landmarks?.[16].visibility, .95);
  assert.equal(clean.hand_landmarks?.length, 1);
  assert.equal(pose[15].visibility, .95);
  assert.deepEqual(reliableAnatomy([clean]), [clean]);
  const [unconfirmed] = reliableAnatomy([{ ...speaker, hand_landmarks: [[point(.75, .8)]] }]);
  assert.equal(unconfirmed.pose_landmarks, null);
  assert.equal(unconfirmed.face_box, speaker.face_box);
  assert.deepEqual(unconfirmed.hand_landmarks, []);
});

test('associateAnatomyToPersons links faces and hands spatially to bodies regardless of array order', () => {
  const leftPose = {
    box: { x: 0.1, y: 0.15, w: 0.25, h: 0.7 },
    landmarks: Array.from({ length: 17 }, (_, i) =>
      i === 0
        ? { x: 0.22, y: 0.22, visibility: 1 }
        : i === 15
          ? { x: 0.15, y: 0.5, visibility: 1 }
          : i === 16
            ? { x: 0.28, y: 0.5, visibility: 1 }
            : { x: 0.22, y: 0.4, visibility: 1 },
    ),
  };
  const rightPose = {
    box: { x: 0.65, y: 0.15, w: 0.25, h: 0.7 },
    landmarks: Array.from({ length: 17 }, (_, i) =>
      i === 0
        ? { x: 0.77, y: 0.22, visibility: 1 }
        : i === 15
          ? { x: 0.7, y: 0.5, visibility: 1 }
          : i === 16
            ? { x: 0.84, y: 0.5, visibility: 1 }
            : { x: 0.77, y: 0.4, visibility: 1 },
    ),
  };

  // Deliberately supply faces in REVERSED order relative to poses
  const candidates = associateAnatomyToPersons({
    poses: [leftPose, rightPose],
    faces: [
      {
        box: { x: 0.72, y: 0.16, w: 0.1, h: 0.15 },
        landmarks: [{ x: 0.77, y: 0.22, visibility: 1 }],
        head_pose_deg: { yaw: 20, pitch: 0, roll: 0 },
        mediapipe_blendshapes: null,
      },
      {
        box: { x: 0.17, y: 0.16, w: 0.1, h: 0.15 },
        landmarks: [{ x: 0.22, y: 0.22, visibility: 1 }],
        head_pose_deg: { yaw: -15, pitch: 0, roll: 0 },
        mediapipe_blendshapes: null,
      },
    ],
    hands: [
      {
        box: { x: 0.81, y: 0.47, w: 0.06, h: 0.08 },
        landmarks: [{ x: 0.84, y: 0.5, visibility: 1 }],
      },
    ],
  });

  assert.equal(candidates.length, 2);
  // Left pose should receive the left face (-15 deg) and 0 hands
  assert.equal(candidates[0].head_pose_deg?.yaw, -15);
  assert.equal(candidates[0].hand_landmarks?.length, 0);
  // Right pose should receive the right face (+20 deg) and the right hand
  assert.equal(candidates[1].head_pose_deg?.yaw, 20);
  assert.equal(candidates[1].hand_landmarks?.length, 1);
});

test('CutAwareMultiPersonTracker maintains track IDs independent of detector array order', () => {
  const tracker = new CutAwareMultiPersonTracker('asset-mp');

  const f1 = tracker.update(0, 'shot-1', [makeCandidate(0.1), makeCandidate(0.68)], 50, 120);
  const leftId = f1[0].track_id;
  const rightId = f1[1].track_id;
  assert.notEqual(leftId, rightId);

  // Flip array order on frame 2: right person first, left person second
  const f2 = tracker.update(250_000, 'shot-1', [makeCandidate(0.69), makeCandidate(0.11)], 50, 120);
  assert.equal(f2[0].track_id, rightId);
  assert.equal(f2[1].track_id, leftId);
});

test('CutAwareMultiPersonTracker resets tracks cleanly at camera cuts', () => {
  const tracker = new CutAwareMultiPersonTracker('asset-cut');
  const f1 = tracker.update(0, 'shot-1', [makeCandidate(0.35)], 50, 120);
  const f2 = tracker.update(500_000, 'shot-2', [makeCandidate(0.35)], 50, 120);

  assert.notEqual(f1[0].track_id, f2[0].track_id);
  const finalized = tracker.finalizeTracks(1_000_000);
  assert.equal(finalized.length, 2);
  assert.equal(finalized[0].association_status, 'reset_at_cut');
  assert.equal(finalized[0].shot_id, 'shot-1');
  assert.equal(finalized[1].shot_id, 'shot-2');
});

test('CutAwareMultiPersonTracker flags crossing_unresolved when two people overlap heavily', () => {
  const tracker = new CutAwareMultiPersonTracker('asset-cross');
  tracker.update(0, 'shot-1', [makeCandidate(0.15), makeCandidate(0.65)], 50, 120);

  // Move both boxes onto nearly the same spatial region (high IoU crossing)
  const crossFrame = tracker.update(
    250_000,
    'shot-1',
    [makeCandidate(0.40), makeCandidate(0.42)],
    50,
    120,
  );

  assert.equal(crossFrame[0].association_status, 'crossing_unresolved');
  assert.equal(crossFrame[1].association_status, 'crossing_unresolved');
  assert.ok(crossFrame[0].quality_flags.includes('crossing_unresolved'));
  const finalized = tracker.finalizeTracks(500_000);
  assert.ok(finalized.some((t) => t.association_status === 'crossing_unresolved'));
});

test('unresolved crossing cannot return old identities as continuous after separation', () => {
  const tracker = new CutAwareMultiPersonTracker('asset-cross', 'run-cross');
  const first = tracker.update(0, 'shot-1', [makeCandidate(.1), makeCandidate(.65)], 50, 120, 250_000);
  const oldIds = new Set(first.map((p) => p.track_id));
  tracker.update(250_000, 'shot-1', [makeCandidate(.3), makeCandidate(.45)], 50, 120, 250_000);
  const crossing = tracker.update(500_000, 'shot-1', [makeCandidate(.39), makeCandidate(.36)], 50, 120, 250_000);
  assert.ok(crossing.every((p) => p.association_status === 'crossing_unresolved'));
  assert.ok(crossing.every((p) => !oldIds.has(p.track_id)));
  const separation = tracker.update(750_000, 'shot-1', [makeCandidate(.55), makeCandidate(.2)], 50, 120, 250_000);
  assert.ok(separation.every((p) => p.association_status === 'continuous'));
  assert.ok(separation.every((p) => !oldIds.has(p.track_id)));
  assert.ok(separation.every((p) => crossing.every((prior) => prior.track_id !== p.track_id)));
  const final = tracker.finalizeTracks(1_000_000);
  assert.ok(final.filter((t) => oldIds.has(t.track_id)).every((t) => t.interval.end_us <= 500_000));
  assert.ok(final.every((t) => t.analysis_run_id === 'run-cross'));
});

test('one missed detection closes the old track rather than assuming the returning person has its identity', () => {
  const tracker = new CutAwareMultiPersonTracker('asset-gap', 'run-gap');
  const first = tracker.update(0, 'shot-1', [makeCandidate(.2)], 50, 120, 250_000)[0];
  tracker.update(250_000, 'shot-1', [], 50, 120, 250_000);
  const later = tracker.update(500_000, 'shot-1', [makeCandidate(.2)], 50, 120, 250_000)[0];
  assert.notEqual(first.track_id, later.track_id);
  const old = tracker.finalizeTracks(750_000).find((t) => t.track_id === first.track_id)!;
  assert.equal(old.interval.end_us, 250_000);
  assert.equal(old.association_status, 'occluded_gap');
});

test('reordered rerun detections cannot rebind a retained subject link', () => {
  const runA = new CutAwareMultiPersonTracker('asset', 'run-A');
  const first = runA.update(0, 'shot-A', [makeCandidate(.1), makeCandidate(.65)], 50, 120);
  const retainedSubjectLink = { subject_id: 'person-A', track_id: first[0].track_id };
  const runB = new CutAwareMultiPersonTracker('asset', 'run-B');
  const second = runB.update(0, 'shot-B', [makeCandidate(.65), makeCandidate(.1)], 50, 120);
  assert.ok(second.every((p) => p.track_id !== retainedSubjectLink.track_id));
  assert.ok(runA.finalizeTracks(1_000_000).some((t) => t.track_id === retainedSubjectLink.track_id));
});

test('duplicate timestamps cannot advance identity state', () => {
  const tracker = new CutAwareMultiPersonTracker('asset', 'run');
  tracker.update(0, 'shot', [makeCandidate(.1)], 50, 120);
  assert.throws(() => tracker.update(0, 'shot', [makeCandidate(.6)], 50, 120), /strictly increasing/);
});

test('anatomy ambiguity and hidden wrists cannot create asserted face/body/hand ownership', () => {
  const pose = (x: number) => ({ box: { x: x - .1, y: .1, w: .2, h: .7 },
    landmarks: Array.from({ length: 17 }, (_, i) => ({ x, y: i === 0 ? .2 : .5, visibility: i >= 15 ? 0 : 1 })) });
  const face = (x: number) => ({ box: { x: x - .05, y: .15, w: .1, h: .1 },
    landmarks: [{ x, y: .2 }], head_pose_deg: { yaw: 0, pitch: 0, roll: 0 }, mediapipe_blendshapes: null });
  const candidates = associateAnatomyToPersons({
    poses: [pose(.48), pose(.52)], faces: [face(.5)],
    hands: [{ box: { x: .45, y: .45, w: .1, h: .1 }, landmarks: [{ x: .5, y: .5 }] }],
  });
  assert.ok(candidates.filter((c) => c.pose_landmarks).every((c) => c.face_box === null));
  assert.ok(candidates.every((c) => c.anatomy_ambiguous));
  assert.ok(candidates.every((c) => c.hand_landmarks?.length === 0));
  const single = associateAnatomyToPersons({ poses: [pose(.2)], faces: [face(.2)],
    hands: [{ box: { x: .15, y: .45, w: .1, h: .1 }, landmarks: [{ x: .2, y: .5 }] }] });
  assert.equal(single[0].hand_landmarks?.length, 0);
});

const spot = (x: number, y: number) => ({ x, y, visibility: 1 });
const personPose = { box: { x: .3359, y: .2104, w: .5068, h: .7896 },
  landmarks: Array.from({ length: 17 }, (_, i) => i === 0 ? spot(.608, .263) : spot(.6, .6)) };
const faceAt = (x: number, y: number, w: number, h: number) => ({ box: { x, y, w, h }, landmarks: [spot(x, y)],
  head_pose_deg: { yaw: 0, pitch: 0, roll: 0 }, mediapipe_blendshapes: null });

test('one face reported twice stays one person', () => {
  // Boxes measured at 17.317 s in the camera 1 pilot clip, which shows a single person.
  const faces = [faceAt(.5462, .1244, .1238, .2771), faceAt(.5421, .1165, .1292, .3113)];
  for (const order of [faces, [...faces].reverse()]) {
    const candidates = associateAnatomyToPersons({ poses: [personPose], faces: order, hands: [] });
    assert.equal(candidates.length, 1);
    assert.ok(candidates[0].face_box && candidates[0].pose_landmarks);
    assert.ok(!candidates[0].anatomy_ambiguous);
  }
  assert.equal(associateAnatomyToPersons({ poses: [], faces, hands: [] }).length, 1);
});

test('two neighbouring faces that partly overlap stay two people', () => {
  const faces = [faceAt(.3, .2, .12, .28), faceAt(.35, .2, .12, .28)];
  assert.equal(associateAnatomyToPersons({ poses: [], faces, hands: [] }).length, 2);
});

const FRAME = 33_367;
test('a detection missed for a few frames keeps the track when the person is still in place', () => {
  const tracker = new CutAwareMultiPersonTracker('asset-gap', 'run-gap');
  const before = tracker.update(0, 'shot-1', [makeCandidate(.2)], 50, 120, FRAME)[0];
  for (const i of [1, 2, 3]) assert.deepEqual(tracker.update(i * FRAME, 'shot-1', [], 50, 120, FRAME), []);
  const after = tracker.update(4 * FRAME, 'shot-1', [makeCandidate(.205)], 50, 120, FRAME)[0];
  assert.equal(after.track_id, before.track_id);
  const tracks = tracker.finalizeTracks(5 * FRAME);
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].association_status, 'continuous');
  assert.match(tracks[0].split_merge_notes!, /brief detection gap/i);
});

test('a brief gap does not join a person who appears somewhere else', () => {
  const tracker = new CutAwareMultiPersonTracker('asset-gap', 'run-gap');
  const before = tracker.update(0, 'shot-1', [makeCandidate(.2)], 50, 120, FRAME)[0];
  tracker.update(FRAME, 'shot-1', [], 50, 120, FRAME);
  const other = tracker.update(2 * FRAME, 'shot-1', [makeCandidate(.35)], 50, 120, FRAME)[0];
  assert.notEqual(other.track_id, before.track_id);
  assert.equal(tracker.finalizeTracks(1_000_000).find((t) => t.track_id === before.track_id)!.interval.end_us, FRAME);
});

test('a track whose person never returns ends at the last detection', () => {
  const tracker = new CutAwareMultiPersonTracker('asset-gap', 'run-gap');
  tracker.update(0, 'shot-1', [makeCandidate(.2)], 50, 120, FRAME);
  tracker.update(FRAME, 'shot-1', [], 50, 120, FRAME);
  const [track] = tracker.finalizeTracks(2 * FRAME);
  assert.equal(track.association_status, 'occluded_gap');
  assert.equal(track.interval.end_us, FRAME);
});

test('a seated speaker keeps one track while people sit close behind', () => {
  // The speaker's face is clear of everyone else's. A faceless body behind overlaps the speaker's outline in every frame.
  const speaker = (dx: number): CandidatePersonInput => ({ ...makeCandidate(0.3 + dx, 0.2, 0.4, 0.75), face_box: { x: 0.44 + dx, y: 0.25, w: 0.12, h: 0.18 } });
  const behind: CandidatePersonInput = { ...makeCandidate(0.4, 0.0, 0.4, 0.8), face_box: null, anatomy_ambiguous: true };
  const neighbour: CandidatePersonInput = { ...makeCandidate(0.05, 0.05, 0.3, 0.8), face_box: { x: 0.12, y: 0.08, w: 0.1, h: 0.14 } };
  const tracker = new CutAwareMultiPersonTracker('asset-hearing', 'run-hearing');
  const ids = new Set<string>();
  for (let frame = 0; frame < 60; frame++) {
    const people = tracker.update(frame * 33_000, 'shot-1', [speaker((frame % 5) * 0.004), behind, neighbour], 50, 120, 33_000);
    assert.equal(people[0].association_status, 'continuous');
    ids.add(people[0].track_id);
  }
  assert.equal(ids.size, 1);
});

test('a skeleton lying over a visible person is left out, and shoulders above the face never join it', () => {
  const landmarks = (nose: { x: number; y: number }, shoulderY: number) =>
    Array.from({ length: 17 }, (_, i) => (i === 0 ? { ...nose, visibility: 1 } : i === 11 || i === 12 ? { x: nose.x + (i === 11 ? 0.1 : -0.1), y: shoulderY, visibility: 1 } : { x: nose.x, y: 0.7, visibility: 0 }));
  const face = { box: { x: 0.44, y: 0.3, w: 0.12, h: 0.18 }, landmarks: [{ x: 0.5, y: 0.39 }], head_pose_deg: { yaw: 0, pitch: 0, roll: 0 }, mediapipe_blendshapes: null };
  const own = { box: { x: 0.3, y: 0.3, w: 0.4, h: 0.7 }, landmarks: landmarks({ x: 0.5, y: 0.4 }, 0.55) };
  // Someone behind: their head is out of frame, so no face is found for this body.
  const behind = { box: { x: 0.35, y: 0.0, w: 0.4, h: 0.8 }, landmarks: landmarks({ x: 0.55, y: 0.02 }, 0.2).map((p, i) => (i === 0 ? { ...p, visibility: 0 } : p)) };
  const people = associateAnatomyToPersons({ faces: [face], poses: [own, behind], hands: [] });
  assert.equal(people.length, 1);
  assert.ok(people[0].face_box && people[0].pose_landmarks);

  const misfit = { box: { x: 0.3, y: 0.2, w: 0.4, h: 0.7 }, landmarks: landmarks({ x: 0.5, y: 0.4 }, 0.33) };
  const alone = associateAnatomyToPersons({ faces: [face], poses: [misfit], hands: [] });
  assert.equal(alone.length, 1);
  assert.ok(alone[0].face_box);
  assert.equal(alone[0].pose_landmarks, null);
});
