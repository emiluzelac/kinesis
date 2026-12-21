import test from 'node:test';
import assert from 'node:assert/strict';
import { deliveryRecorder } from './delivery';
import { readPerson } from './read';
import type { FrameGeometrySample } from './schema';
import type { SoundBin } from './voice';

const usable = () => ({ face: true, body: true });
// Ten frames a second. `tense` seconds press the lips, lower the brows and raise the shoulders.
function recording(secondsLong: number, tense: (s: number) => boolean, jaw = true): FrameGeometrySample[] {
  const frames: FrameGeometrySample[] = [];
  for (let i = 0; i < secondsLong * 10; i++) {
    const s = Math.floor(i / 10);
    const hot = tense(s);
    const wobble = (i % 3) * 0.004;
    frames.push({
      timestamp_us: i * 100000, frame_duration_us: 100000, shot_id: 's1', blur_score: 50, mean_luminance: 90, cut_delta: 0,
      sample_status: 'processed', timestamp_provenance: 'decoded_pts',
      persons: [{
        track_id: 't1', color_hex: '#ffffff', association_status: 'continuous',
        person_box: { x: 0.2, y: 0.1, w: 0.6, h: 0.8 }, face_box: { x: 0.4, y: 0.2, w: 0.2, h: 0.25 },
        face_landmarks: null, hand_landmarks: [], head_pose_deg: { yaw: 2 + wobble * 50, pitch: 1, roll: 0 },
        pose_landmarks: Object.assign([], {
          0: { x: 0.5, y: 0.32, visibility: 0.9 },
          11: { x: 0.65, y: (hot ? 0.5 : 0.56) + wobble, visibility: 0.9 },
          12: { x: 0.35, y: (hot ? 0.5 : 0.56) + wobble, visibility: 0.9 },
        }),
        mediapipe_blendshapes: {
          mouthPressLeft: (hot ? 0.5 : 0.05) + wobble, mouthPressRight: (hot ? 0.5 : 0.05) + wobble,
          browDownLeft: (hot ? 0.4 : 0.06) + wobble, browDownRight: (hot ? 0.4 : 0.06) + wobble,
          mouthSmileLeft: 0.1, mouthSmileRight: 0.1, jawOpen: jaw ? (i % 2) * 0.2 : 0,
        },
        quality_flags: [],
      }],
    });
  }
  return frames;
}
const speech = (secondsLong: number): SoundBin[] =>
  Array.from({ length: secondsLong * 10 }, (_, i) => ({ start_us: i * 100000, end_us: (i + 1) * 100000, db: -20, speech: true, pitch_hz: 200 }));

function run(frames: FrameGeometrySample[], sound: SoundBin[] = []) {
  const recorder = deliveryRecorder(usable);
  for (const frame of frames) recorder.add(frame);
  return recorder.finish(sound);
}

test('a steady person produces a baseline and no moments', () => {
  const [read] = run(recording(40, () => false), speech(40));
  assert.equal(read.seconds, 40);
  assert.equal(read.moments.length, 0);
  assert.ok(read.baseline.lip_press && read.baseline.pitch);
  const person = readPerson(read, 'This person', () => undefined);
  assert.match(person.summary, /Nothing moved clearly away/);
  assert.doesNotMatch([person.summary, ...person.brief].join(' '), /body and voice stayed/);
});

test('a cluster across face and body becomes one tense moment with a testable label', () => {
  const [read] = run(recording(40, (s) => s >= 20 && s < 23), speech(40));
  assert.equal(read.moments.length, 1);
  const person = readPerson(read, 'This person', () => '“We can do that.”');
  const [moment] = person.moments;
  assert.equal(moment.family, 'tense');
  assert.ok(moment.range.start_us >= 19e6 && moment.range.end_us <= 25e6);
  assert.ok(moment.saw.includes('lips pressed together') && moment.saw.includes('shoulders drew up'));
  assert.equal(moment.words, '“We can do that.”');
  // Forty seconds cannot support a strong read.
  assert.notEqual(moment.confidence, 'Strong');
  assert.match(person.limits, /cannot show that a statement is true or false/);
});

test('change in one area alone is not a read', () => {
  const frames = recording(40, () => false);
  for (const f of frames.slice(200, 230)) Object.assign(f.persons[0].mediapipe_blendshapes!, { mouthPressLeft: 0.5, mouthPressRight: 0.5 });
  assert.equal(run(frames)[0].moments.length, 0);
});

test('voice is left out when the visible mouth is not moving', () => {
  const [read] = run(recording(40, () => false, false), speech(40));
  assert.equal(read.spoke_seconds, 0);
  assert.equal(read.baseline.pitch, undefined);
});

test('too little video gives no read at all', () => {
  assert.equal(run(recording(20, () => false)).length, 0);
});

test('a brow lift with a quieter voice is not read as enthusiasm', async () => {
  const { readMoment } = await import('./read');
  const read = { track_id: 't1', seconds: 240, spoke_seconds: 200, baseline: { level: { median: -30, spread: 3 } }, moments: [] };
  const quiet = readMoment({ start_us: 0, end_us: 3e6, cues: [
    { channel: 'brow_raise', z: 4, value: 0.4 }, { channel: 'level', z: -4, value: -43 }, { channel: 'gaze_off', z: 3, value: 0.3 },
  ] }, read);
  assert.equal(quiet.family, 'withdrawn');
  assert.equal(quiet.fit, 'shift');
  const lively = readMoment({ start_us: 0, end_us: 3e6, cues: [
    { channel: 'brow_raise', z: 4, value: 0.4 }, { channel: 'pitch', z: 3, value: 7.6 }, { channel: 'head_motion', z: 3, value: 30 },
  ] }, read);
  assert.equal(lively.fit, 'supports');
  const stress = readMoment({ start_us: 0, end_us: 3e6, cues: [
    { channel: 'brow_raise', z: 4, value: 0.4 }, { channel: 'head_motion', z: 3, value: 30 },
  ] }, read);
  assert.equal(stress.family, 'emphasis');
});

test('shots of a lone person on screen share one baseline across a cut', () => {
  const frames = recording(50, () => false);
  for (const f of frames.slice(250)) f.persons[0].track_id = 't2';
  const reads = run(frames, speech(50));
  assert.equal(reads.length, 1);
  assert.deepEqual(reads[0].track_ids?.sort(), ['t1', 't2']);
  assert.equal(reads[0].seconds, 50);
});

test('repeated readings are explained once and every transcript line gets a mark', () => {
  const [read] = run(recording(60, (s) => (s >= 20 && s < 23) || (s >= 40 && s < 43)), speech(60));
  const lines = [
    { start: 5e6, end: 8e6, text: 'An ordinary line.' },
    { start: 20e6, end: 23e6, text: 'The first hard line.' },
    { start: 41e6, end: 43e6, text: 'The second hard line.' },
    { start: 70e6, end: 72e6, text: 'Said after the face left the frame.' },
  ];
  const person = readPerson(read, 'This person', () => undefined, lines);
  assert.equal(person.groups.length, 1);
  assert.equal(person.groups[0].moments.length, 2);
  assert.deepEqual(person.statements.map((s) => s.mark), ['steady', 'shifted', 'shifted', 'unseen']);
  assert.match(person.summary, /1 of 3 transcript lines were delivered at their normal/);
});

test('the brief retells the read in plain words without units', () => {
  const [read] = run(recording(60, (s) => s >= 20 && s < 23), speech(60));
  const person = readPerson(read, 'This person', () => '“We can do that.”', [{ start: 5e6, end: 8e6, text: 'An ordinary line.' }]);
  assert.match(person.brief[0], /^In this video we watched one person for 60 seconds of clear face video/);
  assert.match(person.brief[1], /At 0:19, around the words “We can do that”: their brows drew down, lips pressed together/);
  assert.match(person.brief.at(-1)!, /None of this shows whether what was said is true/);
  assert.doesNotMatch(person.brief.join(' '), /\d (dB|Hz|°|%)/);
});

test('a slow camera zoom is not read as the person pulling back', () => {
  const frames = recording(60, () => false);
  // The face grows steadily, as it does when a camera zooms in.
  frames.forEach((f, i) => { f.persons[0].face_box!.h = 0.12 + (0.2 * i) / frames.length; });
  const [read] = run(frames, speech(60));
  assert.equal(read.moments.length, 0);
});

test('a hand over the face hides the smile the tracker reports underneath', () => {
  const frames = recording(60, () => false);
  for (const f of frames.slice(300, 330)) {
    const p = f.persons[0];
    p.mediapipe_blendshapes!.mouthSmileLeft = p.mediapipe_blendshapes!.mouthSmileRight = 0.8;
    p.pose_landmarks![15] = { x: 0.5, y: 0.3, visibility: 0.9 };
  }
  const [read] = run(frames, speech(60));
  assert.ok(!read.moments.some((m) => m.cues.some((c) => c.channel === 'smile')));
});

test('gaps between words do not make a voice quieter', () => {
  const sound = speech(60);
  // Half of each tenth-second in seconds 30 to 33 is a gap between words, 20 dB down.
  sound.forEach((b, i) => { if (i >= 300 && i < 330 && i % 2) b.db = -40; });
  const [read] = run(recording(60, () => false), sound);
  assert.ok(!read.moments.some((m) => m.cues.some((c) => c.channel === 'level')));
});

test('a reading never contradicts what was measured', async () => {
  const { readMoment } = await import('./read');
  const read = { track_id: 't1', seconds: 240, spoke_seconds: 200, baseline: { level: { median: -30, spread: 3 } }, moments: [] };
  const quietFrown = readMoment({ start_us: 0, end_us: 3e6, cues: [
    { channel: 'brow_lower', z: 4, value: 0.4 }, { channel: 'level', z: -4, value: -43 }, { channel: 'body_motion', z: 3, value: 0.3 },
  ] }, read);
  assert.notEqual(quietFrown.family, 'forceful');
  const wipe = readMoment({ start_us: 0, end_us: 3e6, cues: [
    { channel: 'hand_face', z: 5, value: 1 }, { channel: 'head_down', z: 3, value: 15 }, { channel: 'level', z: -3, value: -40 },
  ] }, read);
  assert.equal(wipe.family, 'withdrawn');
});

test('one person tracked in pieces is read as one person when the face stays in the same seat', () => {
  // The tracker lost and found the speaker every five seconds, so no single track reaches thirty seconds.
  const frames = recording(60, (s) => s >= 40 && s < 44).map((frame) => ({
    ...frame,
    persons: frame.persons.map((person) => ({ ...person, track_id: 'piece-' + Math.floor(frame.timestamp_us / 5e6) })),
  }));
  const reads = run(frames, speech(60));
  assert.equal(reads.length, 1);
  assert.equal(reads[0].seconds, 60);
  assert.equal(reads[0].track_ids?.length, 12);
  assert.equal(reads[0].shots, undefined);
  assert.ok(reads[0].moments.some((m) => m.start_us <= 41e6 && m.end_us >= 41e6));
  assert.match(readPerson(reads[0], 'This person', () => undefined).limits, /joined from 12 stretches of tracking because the face stayed in the same place/);
});

test('two people in different seats stay two people, and a cut is still counted as a cut', () => {
  const pieces = (frame: FrameGeometrySample) => Math.floor(frame.timestamp_us / 5e6);
  const both = recording(40, () => false).map((frame) => ({
    ...frame,
    persons: [
      { ...frame.persons[0], track_id: 'left-' + pieces(frame), face_box: { ...frame.persons[0].face_box!, x: 0.1 } },
      { ...frame.persons[0], track_id: 'right-' + pieces(frame), face_box: { ...frame.persons[0].face_box!, x: 0.7 } },
    ],
  }));
  const reads = run(both, speech(40));
  assert.equal(reads.length, 2);
  assert.ok(reads.every((read) => read.seconds === 40 && read.track_ids?.length === 8));
  assert.ok(reads[0].track_ids!.every((id) => id.startsWith(reads[0].track_id.split('-')[0])));

  const cut = recording(40, () => false).map((frame) => ({
    ...frame, timestamp_us: frame.timestamp_us + 40e6, shot_id: 's2',
    persons: frame.persons.map((person) => ({ ...person, track_id: 't2' })),
  }));
  const [read] = run([...recording(40, () => false), ...cut], speech(80));
  assert.equal(read.shots, 2);
});
