import type { FrameGeometrySample, NormalizedPoint, TrackedPersonFrame } from './schema';
import type { SoundBin } from './voice';

/**
 * Delivery: how one visible person looks and sounds second by second, compared
 * with their own normal in the same recording. This module measures and finds
 * clusters of change. Wording lives in read.ts.
 */
export const DELIVERY_BIN_US = 1_000_000;
export const CHANNELS = [
  'brow_lower', 'brow_raise', 'brow_inner', 'smile', 'lip_press', 'eye_wide', 'eye_narrow',
  'gaze_off', 'blink_rate', 'eyes_closed',
  'head_off', 'head_motion', 'head_down',
  'shoulder_rise', 'body_motion', 'lean', 'hand_face',
  'pitch', 'level', 'pause',
] as const;
export type Channel = (typeof CHANNELS)[number];
export type Group = 'face' | 'eyes' | 'head' | 'body' | 'voice';
export const GROUP: Record<Channel, Group> = {
  brow_lower: 'face', brow_raise: 'face', brow_inner: 'face', smile: 'face', lip_press: 'face', eye_wide: 'face', eye_narrow: 'face',
  gaze_off: 'eyes', blink_rate: 'eyes', eyes_closed: 'eyes',
  head_off: 'head', head_motion: 'head', head_down: 'head',
  shoulder_rise: 'body', body_motion: 'body', lean: 'body', hand_face: 'body',
  pitch: 'voice', level: 'voice', pause: 'voice',
};

export interface DeliveryCue {
  channel: Channel;
  /** Signed distance from this person's normal, in units of their own spread. */
  z: number;
  /** The measured value during the moment, in the channel's unit. */
  value: number;
}
export interface DeliveryMoment {
  start_us: number;
  end_us: number;
  cues: DeliveryCue[];
}
export interface DeliveryRead {
  track_id: string;
  /** Every shot of this person, when cuts split one person into several tracks. */
  track_ids?: string[];
  /** Camera shots the read spans, when more than one. */
  shots?: number;
  /** Seconds of usable face video behind the baseline. */
  seconds: number;
  /** Stretches with a clear enough face to measure. Absent on earlier runs. */
  covered?: { start_us: number; end_us: number }[];
  /** Seconds in which this person's mouth moved while speech was detected. */
  spoke_seconds: number;
  baseline: Partial<Record<Channel, { median: number; spread: number }>>;
  moments: DeliveryMoment[];
}

/** [smallest spread we trust, smallest change worth reporting, directions that count] */
const RULES: Record<Exclude<Channel, 'pause'>, [number, number, 'both' | 'up']> = {
  // A face that is normally still gives a spread near zero. These floors stop a small, ordinary movement from scoring as a large change.
  brow_lower: [0.05, 0.1, 'both'],
  brow_raise: [0.06, 0.15, 'both'],
  brow_inner: [0.06, 0.15, 'up'],
  smile: [0.05, 0.12, 'both'],
  lip_press: [0.05, 0.12, 'up'],
  eye_wide: [0.05, 0.12, 'up'],
  eye_narrow: [0.04, 0.1, 'up'],
  gaze_off: [0.05, 0.15, 'up'],
  blink_rate: [4, 10, 'both'],
  eyes_closed: [0.08, 0.3, 'up'],
  head_off: [3, 10, 'up'],
  head_motion: [3, 8, 'both'],
  head_down: [3, 9, 'up'],
  shoulder_rise: [0.03, 0.06, 'both'],
  body_motion: [0.02, 0.06, 'both'],
  lean: [0.03, 0.06, 'both'],
  hand_face: [0.1, 0.5, 'up'],
  pitch: [0.06, 0.15, 'both'],
  level: [1.5, 5, 'both'],
};
/** Which way the head-pose pitch angle moves when the chin drops. */
const CHIN_DOWN = 1;
/** Seconds either side used to follow slow drift, such as a camera zooming in. */
const DRIFT = 10;
const CUE_Z = 2.2;
const HINT_Z = 1.5;
export const MIN_FACE_BINS = 30;
const MIN_CHANNEL_BINS = 10;
const MIN_STRENGTH = 7;
// A face that reappears within this many seconds, this close to where it left off, is the same person in the same seat.
const SEAT_GAP = 3;
// Measured in face heights, so the same rule holds for a close-up and for a small face in a wide shot.
const SEAT_REACH = 0.5;
const SEAT_SIZE = 0.3;
const STEP = 0.095;

interface Bin {
  face: number;
  body: number;
  sums: Record<string, number>;
  jaw: number;
  jawSq: number;
  blinks: number;
  headMotion: number;
  headSteps: number;
  bodyMotion: number;
  bodySteps: number;
  handFace: number;
  /** Frames with both eyes closed, and the face centre, for long closures and camera moves. */
  closed: number;
  cx: number;
  cy: number;
}
interface TrackState {
  bins: Map<number, Bin>;
  shot?: string;
  /** Other tracks joined into this one because the face stayed in the same seat. */
  parts?: string[];
  blinking: boolean;
  head?: { at: number; yaw: number; pitch: number };
  body?: { at: number; x: number; y: number };
}

const FACE_SUMS = ['brow_lower', 'brow_raise', 'brow_inner', 'smile', 'lip_press', 'eye_wide', 'eye_narrow', 'gx', 'gy', 'yaw', 'pitch', 'lean'];
const mean2 = (bs: Record<string, number>, a: string, b: string) => ((bs[a] ?? 0) + (bs[b] ?? 0)) / 2;
const seen = (p: NormalizedPoint | undefined, min = 0.4) =>
  !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && (p.visibility ?? 0) > min;

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
const round = (v: number) => Math.round(v * 1000) / 1000;

export type FrameUsable = (sample: FrameGeometrySample, person: TrackedPersonFrame) => { face: boolean; body: boolean };

/** Feed every analyzed frame in order, then call finish() once. Memory grows with seconds, not frames. */
export function deliveryRecorder(usable: FrameUsable) {
  const recorded = new Map<string, TrackState>();

  function add(sample: FrameGeometrySample) {
    const at = sample.timestamp_us;
    const index = Math.floor(at / DELIVERY_BIN_US);
    for (const person of sample.persons) {
      const ok = usable(sample, person);
      if (!ok.face && !ok.body) continue;
      let state = recorded.get(person.track_id);
      if (!state) recorded.set(person.track_id, (state = { bins: new Map(), blinking: false, shot: sample.shot_id }));
      let bin = state.bins.get(index);
      if (!bin)
        state.bins.set(
          index,
          (bin = {
            face: 0, body: 0, sums: Object.fromEntries(FACE_SUMS.concat('shoulder_rise').map((k) => [k, 0])),
            jaw: 0, jawSq: 0, blinks: 0, headMotion: 0, headSteps: 0, bodyMotion: 0, bodySteps: 0, handFace: 0, closed: 0, cx: 0, cy: 0,
          }),
        );
      const bs = person.mediapipe_blendshapes;
      const face = person.face_box;
      if (ok.face && bs && face && !person.face_recovered) {
        bin.face++;
        const s = bin.sums;
        s.brow_lower += mean2(bs, 'browDownLeft', 'browDownRight');
        // Outer brows lift for emphasis. Inner brows lifting without them is the worried or pained brow.
        const outer = mean2(bs, 'browOuterUpLeft', 'browOuterUpRight');
        s.brow_raise += outer;
        s.brow_inner += Math.max(0, (bs.browInnerUp ?? 0) - outer);
        s.smile += mean2(bs, 'mouthSmileLeft', 'mouthSmileRight');
        s.lip_press += Math.max(mean2(bs, 'mouthPressLeft', 'mouthPressRight'), mean2(bs, 'mouthRollLower', 'mouthRollUpper'));
        s.eye_wide += mean2(bs, 'eyeWideLeft', 'eyeWideRight');
        s.eye_narrow += mean2(bs, 'eyeSquintLeft', 'eyeSquintRight');
        // Positive x: toward the person's own left. Positive y: up.
        s.gx += ((bs.eyeLookOutLeft ?? 0) - (bs.eyeLookInLeft ?? 0) + (bs.eyeLookInRight ?? 0) - (bs.eyeLookOutRight ?? 0)) / 2;
        s.gy += mean2(bs, 'eyeLookUpLeft', 'eyeLookUpRight') - mean2(bs, 'eyeLookDownLeft', 'eyeLookDownRight');
        s.lean += Math.log(Math.max(face.h, 0.01));
        const jaw = bs.jawOpen ?? 0;
        bin.jaw += jaw;
        bin.jawSq += jaw * jaw;
        const closed = Math.min(bs.eyeBlinkLeft ?? 0, bs.eyeBlinkRight ?? 0) > 0.5;
        if (closed && !state.blinking) bin.blinks++;
        if (closed) bin.closed++;
        bin.cx += face.x + face.w / 2;
        bin.cy += face.y + face.h / 2;
        state.blinking = closed;
        const head = person.head_pose_deg;
        if (head) {
          s.yaw += head.yaw;
          s.pitch += head.pitch;
          // Compare positions a tenth of a second apart. Frame-to-frame jitter is not movement.
          const dt = state.head ? (at - state.head.at) / 1e6 : 1;
          if (state.head && dt >= STEP && dt < 0.5) {
            bin.headMotion += (Math.abs(head.yaw - state.head.yaw) + Math.abs(head.pitch - state.head.pitch)) / dt;
            bin.headSteps++;
          }
          if (dt >= STEP) state.head = { at, yaw: head.yaw, pitch: head.pitch };
        }
      }
      const pose = person.pose_landmarks;
      if (ok.body && pose && seen(pose[11]) && seen(pose[12])) {
        const span = Math.max(0.05, Math.abs(pose[11].x - pose[12].x));
        const x = (pose[11].x + pose[12].x) / 2;
        const y = (pose[11].y + pose[12].y) / 2;
        const headY = face ? face.y + face.h / 2 : seen(pose[0]) ? pose[0].y : null;
        if (headY !== null) {
          bin.body++;
          // Rises toward zero as the shoulders come up toward the head.
          bin.sums.shoulder_rise += (headY - y) / span;
          const dt = state.body ? (at - state.body.at) / 1e6 : 1;
          if (state.body && dt >= STEP && dt < 0.5) {
            bin.bodyMotion += Math.hypot(x - state.body.x, y - state.body.y) / span / dt;
            bin.bodySteps++;
          }
          if (dt >= STEP) state.body = { at, x, y };
          if (face) {
            const pad = face.h * 0.2;
            const near = (p: NormalizedPoint | undefined) =>
              !!p && p.x > face.x - pad && p.x < face.x + face.w + pad && p.y > face.y - pad && p.y < face.y + face.h + pad;
            const wrists = [pose[15], pose[16]].filter((p) => seen(p, 0.45));
            if (wrists.some(near) || person.hand_landmarks?.some((hand) => hand.some(near))) bin.handFace++;
          }
        }
      }
    }
  }

  /**
   * Tracking can lose and find the same person many times, most often when others sit close behind them.
   * Within one shot, a face that picks up within a few seconds where another left off is the same person
   * in the same seat, so the pieces are joined and measured as one. Nothing is joined across a cut.
   */
  function seated(skip: ReadonlySet<string>) {
    const place = (bin: Bin) => ({ x: bin.cx / bin.face, y: bin.cy / bin.face, size: bin.sums.lean / bin.face });
    const pieces = [...recorded].filter(([id]) => !skip.has(id)).flatMap(([id, state]) => {
      const seen = [...state.bins].filter(([, bin]) => bin.face >= 3).sort((a, b) => a[0] - b[0]);
      return seen.length ? [{ id, state, first: seen[0][0], last: seen.at(-1)![0], from: place(seen[0][1]), to: place(seen.at(-1)![1]) }] : [];
    }).sort((a, b) => a.first - b.first);
    const seats: (typeof pieces[number] & { ids: string[] })[] = [];
    const joined = new Map<string, TrackState>([...recorded].filter(([id]) => skip.has(id)));
    for (const piece of pieces) {
      const reach = (seat: (typeof seats)[number]) => Math.hypot(seat.to.x - piece.from.x, seat.to.y - piece.from.y) / Math.exp(piece.from.size);
      const fits = seats.filter((seat) => seat.state.shot === piece.state.shot && piece.first >= seat.last && piece.first - seat.last <= SEAT_GAP
        && reach(seat) <= SEAT_REACH && Math.abs(seat.to.size - piece.from.size) <= SEAT_SIZE)
        .sort((a, b) => reach(a) - reach(b));
      // Two seats equally near is a doubt, and a doubt is never joined.
      if (!fits.length || (fits.length > 1 && reach(fits[0]) * 2 > reach(fits[1]))) {
        seats.push({ ...piece, ids: [piece.id], state: { ...piece.state, bins: new Map([...piece.state.bins].map(([i, bin]) => [i, { ...bin, sums: { ...bin.sums } }])) } });
        continue;
      }
      const seat = fits[0];
      for (const [i, bin] of piece.state.bins) {
        const kept = seat.state.bins.get(i);
        if (!kept) { seat.state.bins.set(i, { ...bin, sums: { ...bin.sums } }); continue; }
        for (const key of Object.keys(bin.sums)) kept.sums[key] = (kept.sums[key] ?? 0) + bin.sums[key];
        for (const key of ['face', 'body', 'jaw', 'jawSq', 'blinks', 'headMotion', 'headSteps', 'bodyMotion', 'bodySteps', 'handFace', 'closed', 'cx', 'cy'] as const) kept[key] += bin[key];
      }
      seat.ids.push(piece.id);
      seat.last = piece.last;
      seat.to = piece.to;
    }
    for (const seat of seats) joined.set(seat.id, { ...seat.state, parts: seat.ids.slice(1) });
    return joined;
  }

  function finish(sound: SoundBin[] = [], pauses: { start_us: number; end_us: number }[] = [], skip: ReadonlySet<string> = new Set(), trace?: (z: Map<number, Record<string, number>>) => void): DeliveryRead[] {
    const tracks = seated(skip);
    // Speech per second: share of the second marked as speech, its pitch and level.
    const voice = new Map<number, { speech: number; pitch: number[]; db: number[] }>();
    for (const b of sound) {
      const i = Math.floor(b.start_us / DELIVERY_BIN_US);
      let v = voice.get(i);
      if (!v) voice.set(i, (v = { speech: 0, pitch: [], db: [] }));
      if (!b.speech) continue;
      v.speech += (b.end_us - b.start_us) / DELIVERY_BIN_US;
      v.db.push(b.db);
      if (b.pitch_hz !== null) v.pitch.push(Math.log2(b.pitch_hz));
    }
    const mouth = (bin: Bin | undefined) =>
      bin && bin.face >= 3 ? Math.sqrt(Math.max(0, bin.jawSq / bin.face - (bin.jaw / bin.face) ** 2)) : 0;
    // A voice belongs to a face only while that mouth is the one moving.
    const speaking = (id: string, i: number) => {
      const own = mouth(tracks.get(id)!.bins.get(i));
      if (own < 0.015 || (voice.get(i)?.speech ?? 0) < 0.6) return false;
      for (const [other, state] of tracks) if (other !== id && mouth(state.bins.get(i)) >= own * 0.6) return false;
      return true;
    };

    type Series = Record<Channel, Map<number, number>>;
    const blank = () => Object.fromEntries(CHANNELS.map((c) => [c, new Map<number, number>()])) as Series;
    // One shot of one person. Position measures are centred within the shot, because a cut can change the framing.
    function measure(id: string, state: TrackState) {
      const indices = [...state.bins.keys()].sort((a, b) => a - b);
      const faceBins = indices.filter((i) => state.bins.get(i)!.face >= 3);
      if (faceBins.length < MIN_CHANNEL_BINS) return null;
      const series = blank();
      const centre = (key: string) => median(faceBins.map((i) => state.bins.get(i)!.sums[key] / state.bins.get(i)!.face));
      const gaze = { x: centre('gx'), y: centre('gy') };
      const head = { yaw: centre('yaw'), pitch: centre('pitch') };
      const size = centre('lean');
      let spoke = 0;
      for (const i of indices) {
        const bin = state.bins.get(i)!;
        if (bin.face >= 3) {
          const avg = (key: string) => bin.sums[key] / bin.face;
          for (const c of ['brow_lower', 'brow_raise', 'brow_inner', 'smile', 'lip_press', 'eye_wide', 'eye_narrow'] as const) series[c].set(i, avg(c));
          series.lean.set(i, avg('lean') - size);
          series.eyes_closed.set(i, bin.closed / bin.face);
          series.head_down.set(i, (avg('pitch') - head.pitch) * CHIN_DOWN);
          series.gaze_off.set(i, Math.hypot(avg('gx') - gaze.x, avg('gy') - gaze.y));
          series.head_off.set(i, Math.hypot(avg('yaw') - head.yaw, avg('pitch') - head.pitch));
          // The first second of a shot carries the cut itself, not the person moving.
          if (bin.headSteps >= 2 && i !== indices[0]) series.head_motion.set(i, bin.headMotion / bin.headSteps);
          // Blinks per minute over five seconds ending here.
          const window = [0, 1, 2, 3, 4].map((back) => state.bins.get(i - back)).filter((b) => b && b.face >= 3) as Bin[];
          if (window.length >= 4) series.blink_rate.set(i, (window.reduce((n, b) => n + b.blinks, 0) * 60) / window.length);
        }
        if (bin.body >= 3) {
          series.shoulder_rise.set(i, bin.sums.shoulder_rise / bin.body);
          series.hand_face.set(i, bin.handFace / bin.body);
          if (bin.bodySteps >= 2 && i !== indices[0]) series.body_motion.set(i, bin.bodyMotion / bin.bodySteps);
        }
        if (speaking(id, i)) {
          spoke++;
          const v = voice.get(i)!;
          if (v.pitch.length >= 4) series.pitch.set(i, median(v.pitch));
          // The louder half of the second: the gaps between words say nothing about how loudly someone spoke.
          if (v.db.length >= 5) {
            const loud = [...v.db].sort((a, b) => b - a).slice(0, Math.ceil(v.db.length / 2));
            series.level.set(i, loud.reduce((a, b) => a + b, 0) / loud.length);
          }
        }
      }
      // Face size and shoulder height drift when the camera zooms or reframes. Measure each second against the seconds around it.
      for (const c of ['lean', 'shoulder_rise'] as const) {
        const from = new Map(series[c]);
        for (const [i, v] of from) {
          const near: number[] = [];
          for (let k = i - DRIFT; k <= i + DRIFT; k++) if (from.has(k)) near.push(from.get(k)!);
          series[c].set(i, v - median(near));
        }
        // At the ends of a shot there is drift on one side only, so a zoom cannot be told from a lean.
        const order = [...from.keys()].sort((a, b) => a - b);
        for (const i of [...order.slice(0, DRIFT / 2), ...order.slice(-DRIFT / 2)]) series[c].delete(i);
      }
      return { id, indices, faces: faceBins.length, size, series, spoke };
    }
    const shots = [...tracks].filter(([id]) => !skip.has(id)).map(([id, state]) => measure(id, state)).filter((m) => m !== null)
      .sort((a, b) => b.faces - a.faces);
    // When only one face is ever on screen, at a similar size, the shots are one person between cuts.
    const counts = new Map<number, number>();
    for (const state of tracks.values()) for (const [i, bin] of state.bins) if (bin.face >= 3) counts.set(i, (counts.get(i) ?? 0) + 1);
    const alone = ![...counts.values()].some((n) => n > 1);
    const people: (typeof shots)[] = [];
    for (const shot of shots) {
      const same = alone && people[0] && Math.abs(shot.size - people[0][0].size) <= 0.3 ? people[0] : undefined;
      if (same) same.push(shot);
      else people.push([shot]);
    }

    const reads: DeliveryRead[] = [];
    for (const person of people) {
      const id = person[0].id;
      const ids = person.flatMap((shot) => [shot.id, ...(tracks.get(shot.id)?.parts ?? [])]);
      const faceBins = { length: person.reduce((n, shot) => n + shot.faces, 0) };
      if (faceBins.length < MIN_FACE_BINS) continue;
      const spoke = person.reduce((n, shot) => n + shot.spoke, 0);
      const indices = [...new Set(person.flatMap((shot) => shot.indices))].sort((a, b) => a - b);
      const series = blank();
      for (const shot of person) for (const c of CHANNELS) for (const [i, v] of shot.series[c]) if (!series[c].has(i)) series[c].set(i, v);

      // Far below this person's usual level is room sound or someone off screen, not their voice.
      if (series.level.size >= MIN_CHANNEL_BINS) {
        const usualLevel = median([...series.level.values()]);
        for (const [i, db] of series.level) if (db < usualLevel - 15) { series.level.delete(i); series.pitch.delete(i); }
      }
      // Outside 4 to 45 blinks a minute, the eyes were too small or soft to count blinks.
      const blinks = series.blink_rate.size ? median([...series.blink_rate.values()]) : 10;
      if (blinks < 4 || blinks > 45) series.blink_rate.clear();
      const zs = new Map<number, Record<string, number>>();
      const baseline: DeliveryRead['baseline'] = {};
      const cues = new Map<number, DeliveryCue[]>();
      // Smaller changes never start a moment. Once one is found, they help say what kind of moment it was.
      const hints = new Map<number, DeliveryCue[]>();
      const cue = (i: number, entry: DeliveryCue, into = cues) => {
        if (!into.has(i)) into.set(i, []);
        into.get(i)!.push(entry);
      };
      for (const channel of CHANNELS) {
        if (channel === 'pause') continue;
        const values = [...series[channel].values()];
        if (values.length < MIN_CHANNEL_BINS) continue;
        const [floor, least, direction] = RULES[channel];
        const mid = median(values);
        const spread = Math.max(floor, 1.4826 * median(values.map((v) => Math.abs(v - mid))));
        baseline[channel] = { median: round(mid), spread: round(spread) };
        // A person who smiles a lot has a wide spread, so their broadest smiles are judged against their own range too.
        const found: [number, DeliveryCue][] = [];
        const high = channel === 'smile' ? [...values].sort((a, b) => a - b)[Math.floor(values.length * 0.9)] : Infinity;
        for (const [i, value] of series[channel]) {
          let z = (value - mid) / spread;
          if (trace) { if (!zs.has(i)) zs.set(i, {}); zs.get(i)![channel] = round(z); }
          if (value >= high && value >= 0.5 && value - mid >= 0.2) z = Math.max(z, 2.5);
          if (direction === 'up' && z < 0) continue;
          const entry = { channel, z: round(Math.max(-6, Math.min(6, z))), value: round(value) };
          if (Math.abs(z) >= CUE_Z && Math.abs(value - mid) >= least) found.push([i, entry]);
          else if (Math.abs(z) >= HINT_Z && Math.abs(value - mid) >= least * 0.6) cue(i, entry, hints);
        }
        // Something this person does in more than one second in eight is part of their normal, such as looking up from notes.
        const habit = found.length > series[channel].size / 8 && channel !== 'hand_face';
        // A habit can still help name a moment, but it is never reported as a change.
        for (const [i, entry] of found) cue(i, habit ? { ...entry, z: Math.sign(entry.z) * Math.min(Math.abs(entry.z), CUE_Z - 0.1) } : entry, habit ? hints : cues);
      }
      // A hand over the face hides it. What the tracker reports for the mouth, brows and gaze underneath is not the person.
      for (const [i, list] of cues)
        if ([i - 1, i, i + 1].some((k) => (series.hand_face.get(k) ?? 0) >= 0.3)) cues.set(i, list.filter((c) => GROUP[c.channel] !== 'face' && c.channel !== 'gaze_off'));
      for (const [i, list] of hints)
        if ([i - 1, i, i + 1].some((k) => (series.hand_face.get(k) ?? 0) >= 0.3)) hints.set(i, list.filter((c) => GROUP[c.channel] !== 'face' && c.channel !== 'gaze_off'));
      // With the chin well down, the tracker sees lowered lids and brows that are only the angle of the face.
      const bowed = (i: number) => (series.head_down.get(i) ?? 0) >= 12;
      const angled = (c: DeliveryCue) => GROUP[c.channel] === 'face' || ['gaze_off', 'eyes_closed', 'blink_rate', 'shoulder_rise', 'lean'].includes(c.channel);
      for (const map of [cues, hints]) for (const [i, list] of map) if (bowed(i)) map.set(i, list.filter((c) => !angled(c)));
      // The shoulder measure is taken against the head, so a moving head cannot tell us about the shoulders.
      for (const [i, list] of cues)
        if (list.some((c) => GROUP[c.channel] === 'head')) cues.set(i, list.filter((c) => c.channel !== 'shoulder_rise'));
      // A pause counts when it is long for this recording and this person spoke on either side of it.
      const lengths = pauses.map((p) => (p.end_us - p.start_us) / 1e6);
      const usual = lengths.length >= 3 ? median(lengths) : 0.6;
      if (lengths.length) baseline.pause = { median: round(usual), spread: 0.3 };
      for (const p of pauses) {
        const length = (p.end_us - p.start_us) / 1e6;
        const before = Math.floor((p.start_us - 1) / DELIVERY_BIN_US), after = Math.floor(p.end_us / DELIVERY_BIN_US);
        if (length < 0.7 || !ids.some((one) => speaking(one, before) || speaking(one, after))) continue;
        const long = length >= (lengths.length >= 3 ? Math.max(0.7, usual * 1.5) : 0.7);
        cue(Math.floor(p.start_us / DELIVERY_BIN_US), { channel: 'pause', z: round(long ? Math.min(6, 2 + (length - usual) / 0.3) : HINT_Z), value: round(length) }, long ? cues : hints);
      }

      trace?.(zs);
      // A moment needs change in at least two areas within two seconds. One twitch is not a read.
      const windowCues = (i: number) => {
        const best = new Map<Channel, DeliveryCue>();
        for (const entry of [...(cues.get(i) ?? []), ...(cues.get(i + 1) ?? []), ...(hints.get(i) ?? []), ...(hints.get(i + 1) ?? [])]) {
          const prior = best.get(entry.channel);
          if (!prior || Math.abs(entry.z) > Math.abs(prior.z)) best.set(entry.channel, entry);
        }
        return [...best.values()];
      };
      const strength = (list: DeliveryCue[]) => {
        const byGroup = new Map<Group, number>();
        for (const c of list) byGroup.set(GROUP[c.channel], Math.max(byGroup.get(GROUP[c.channel]) ?? 0, Math.min(4, Math.abs(c.z))));
        const z = (channel: Channel) => list.find((c) => c.channel === channel)?.z ?? 0;
        // Four things are a moment on their own, and the ones a viewer notices first: a hand held to the face, a broad smile, a voice that rises or sinks in pitch and loudness together, and a long silence.
        const smile = list.find((c) => c.channel === 'smile');
        const alone = z('hand_face') >= 3 || (!!smile && smile.z >= 2.5 && smile.value >= 0.6) || (Math.abs(z('pitch')) >= CUE_Z && Math.abs(z('level')) >= CUE_Z && Math.sign(z('pitch')) === Math.sign(z('level'))) || z('pause') >= 4.5;
        const sum = byGroup.size < 2 ? 0 : [...byGroup.values()].reduce((a, b) => a + b, 0);
        return alone ? Math.max(sum, MIN_STRENGTH) + 4 : sum;
      };
      const found: (DeliveryMoment & { strength: number })[] = [];
      let open: { first: number; last: number } | undefined;
      const close = () => {
        if (!open) return;
        const best = new Map<Channel, DeliveryCue>();
        for (let i = open.first; i <= open.last + 1; i++)
          for (const entry of cues.get(i) ?? []) {
            const prior = best.get(entry.channel);
            if (!prior || Math.abs(entry.z) > Math.abs(prior.z)) best.set(entry.channel, entry);
          }
        for (let i = open.first; i <= open.last + 1; i++) for (const entry of hints.get(i) ?? []) if (!best.has(entry.channel)) best.set(entry.channel, entry);
        const total = strength([...best.values()]);
        const list = [...best.values()].sort((a, b) => Math.abs(b.z) - Math.abs(a.z));
        found.push({ start_us: open.first * DELIVERY_BIN_US, end_us: (open.last + 2) * DELIVERY_BIN_US, cues: list, strength: total });
        open = undefined;
      };
      for (const i of indices) {
        // At least one clear change, backed by change in a second area.
        const hot = !!(cues.get(i)?.length || cues.get(i + 1)?.length) && strength(windowCues(i)) >= MIN_STRENGTH;
        if (hot && open && i === open.last + 1 && i - open.first < 6) open.last = i;
        else {
          if (open && (!hot || i !== open.last + 1 || i - open.first >= 6)) close();
          if (hot) open = { first: i, last: i };
        }
      }
      close();
      const limit = Math.max(3, Math.min(16, Math.round(faceBins.length / 15)));
      const moments = found
        .sort((a, b) => b.strength - a.strength)
        .slice(0, limit)
        .sort((a, b) => a.start_us - b.start_us)
        .map(({ strength: _, ...moment }) => moment);
      const measuredAt = new Set(series.brow_lower.keys());
      const covered: NonNullable<DeliveryRead['covered']> = [];
      for (const i of indices) {
        if (!measuredAt.has(i)) continue;
        const prior = covered.at(-1);
        if (prior && prior.end_us === i * DELIVERY_BIN_US) prior.end_us += DELIVERY_BIN_US;
        else covered.push({ start_us: i * DELIVERY_BIN_US, end_us: (i + 1) * DELIVERY_BIN_US });
      }
      reads.push({ track_id: id, ...(ids.length > 1 && { track_ids: ids }), ...(person.length > 1 && { shots: person.length }), covered, seconds: faceBins.length, spoke_seconds: spoke, baseline, moments });
    }
    return reads;
  }

  return { add, finish };
}
