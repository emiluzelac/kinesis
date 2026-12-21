import {
  SCHEMA_VERSION,
  type HeadPoseEstimateDeg,
  type NormalizedBox,
  type NormalizedPoint,
  type Track,
  type TrackAssociationStatus,
  type TrackedPersonFrame,
  type AuEstimateProvenance,
} from './schema';
import { evaluatePersonQualityFlags } from './signalProcessing';

const TRACK_PALETTE = [
  '#3b82f6', // blue
  '#10b981', // emerald
  '#f59e0b', // amber
  '#8b5cf6', // violet
  '#ec4899', // pink
  '#06b6d4', // cyan
];

// The detector sometimes returns two boxes for one face. Neighbouring people never overlap this much.
const DUPLICATE_FACE_IOU = 0.6;
// A trusted track survives a detection gap this short, and only if the person reappears in place.
// Anything longer needs a new identity.
const MAX_GAP_US = 150_000;
const SAME_PLACE_IOU = 0.5;
// Two skeletons over one visible person: the second belongs to someone behind them, or is a double.
const BODY_OVER_PERSON_IOU = 0.25;

/** Two faces with clear space between them belong to two people, however much the bodies behind them overlap. */
export function facesApart(a: NormalizedBox | null | undefined, b: NormalizedBox | null | undefined): boolean {
  return !!a && !!b && computeBoxIoU(a, b) === 0 && centerDistance(a, b) > Math.max(a.w, b.w) * 0.8;
}

export interface CandidatePersonInput {
  person_box: NormalizedBox;
  face_box: NormalizedBox | null;
  face_mesh?: Int16Array;
  face_recovered?: boolean;
  face_landmarks: NormalizedPoint[] | null;
  pose_landmarks: NormalizedPoint[] | null;
  hand_landmarks: NormalizedPoint[][] | null;
  head_pose_deg: HeadPoseEstimateDeg | null;
  mediapipe_blendshapes: Record<string, number> | null;
  licensed_facs_aus?: Record<string, number> | null;
  licensed_facs_provenance?: AuEstimateProvenance | null;
  au_failure_reason?: string | null;
  anatomy_ambiguous?: boolean;
}

export function computeBoxIoU(a: NormalizedBox, b: NormalizedBox): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const interW = Math.max(0, x2 - x1);
  const interH = Math.max(0, y2 - y1);
  const interArea = interW * interH;
  if (interArea <= 0) return 0;
  const areaA = a.w * a.h;
  const areaB = b.w * b.h;
  return interArea / Math.max(1e-6, areaA + areaB - interArea);
}

export function boxCenter(b: NormalizedBox): { cx: number; cy: number } {
  return { cx: b.x + b.w / 2, cy: b.y + b.h / 2 };
}

export function centerDistance(a: NormalizedBox, b: NormalizedBox): number {
  const ca = boxCenter(a);
  const cb = boxCenter(b);
  return Math.hypot(ca.cx - cb.cx, ca.cy - cb.cy);
}

function faceOnlyBox(face: NormalizedBox): NormalizedBox {
  const x = Math.max(0, face.x - face.w * .4);
  const y = Math.max(0, face.y - face.h * .15);
  return { x, y, w: Math.min(1 - x, face.w * 1.8), h: Math.min(1 - y, face.h * 2.2) };
}

const CLOSE_UP_HEIGHT = .25;

function visible(point: NormalizedPoint | undefined): point is NormalizedPoint {
  return !!point && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1
    && Number.isFinite(point.visibility) && point.visibility! > .4;
}

// A pose can be near the face yet put both shoulders across the cheeks.
// Require a visible nose inside the face and a plausible shoulder span below it.
function fitsFace(pose: NormalizedPoint[], face: NormalizedBox): boolean {
  const nose = pose[0], left = pose[11], right = pose[12];
  const closeUp = face.h >= CLOSE_UP_HEIGHT;
  return [nose, left, right].every(visible)
    && nose.x >= face.x && nose.x <= face.x + face.w && nose.y >= face.y && nose.y <= face.y + face.h
    && Math.min(left.x, right.x) <= nose.x && Math.max(left.x, right.x) >= nose.x
    && Math.abs(left.x - right.x) >= face.w
    && (closeUp
      ? Math.min(left.y, right.y) >= face.y + face.h
      : Math.min(left.y, right.y) >= face.y + face.h * .7 && (left.y + right.y) / 2 >= face.y + face.h * .8);
}

// In a cropped torso the pose detector can put a high-confidence wrist on
// the next person. Match the hand detector's wrist (point 0) to one side only.
function croppedArms(face: NormalizedBox, pose: NormalizedPoint[], hands: NormalizedPoint[][] | null) {
  const confirmed = new Set<number>();
  const kept = (hands ?? []).filter(hand => {
    if (!hand[0]) return false;
    const distance = (i: number) => visible(pose[i])
      ? Math.hypot((pose[i].x - hand[0].x) / face.w, (pose[i].y - hand[0].y) / face.h)
      : Infinity;
    const left = distance(15), right = distance(16);
    const wrist = left < right ? 15 : 16;
    if (Math.min(left, right) > .45 || Math.abs(left - right) < .1 || confirmed.has(wrist)) return false;
    confirmed.add(wrist);
    return true;
  });
  if (!confirmed.size && [pose[15], pose[16]].some(visible)) return null;
  // Mark unsupported elbow, wrist and finger joints unavailable for both
  // measurements and drawing. Preserve the original saved frame for replay.
  const joints = pose.map((point, i) => i >= 13 && i <= 22 && !confirmed.has(i % 2 ? 15 : 16)
    ? { ...point, visibility: 0 } : point);
  return { pose_landmarks: joints, hand_landmarks: kept };
}

/** Never pick the first entry in detector order or acquire a face later in the shot. */
export function openingCloseUp(people: CandidatePersonInput[]): NormalizedBox | undefined {
  const faces = people.filter(p => p.face_box);
  if (faces.length !== 1 || faces[0].face_recovered) return;
  const face = faces[0].face_box!;
  if (face.h >= CLOSE_UP_HEIGHT && face.x > 0 && face.y > 0 && face.x + face.w < 1 && face.y + face.h < 1)
    return face;
}

/** Also used on saved frames. A loose pose in a close-up may have a tiny
 * bounding box entirely inside the face, or lie on a bystander outside it.
 * Neither can be rejected reliably by person-box overlap alone. */
export function reliableAnatomy(people: TrackedPersonFrame[]): TrackedPersonFrame[];
export function reliableAnatomy(people: CandidatePersonInput[]): CandidatePersonInput[];
export function reliableAnatomy(people: CandidatePersonInput[]): CandidatePersonInput[] {
  const closeUp = people.some(p => p.face_box && p.face_box.h >= CLOSE_UP_HEIGHT);
  const result: CandidatePersonInput[] = [];
  for (const person of people) {
    const { face_box: face, pose_landmarks: pose } = person;
    if (!face && closeUp) continue;
    if (pose) {
      // A close-up can generate a whole miniature torso on the speaker's
      // jacket. Only test its length when both ends are confidently located.
      const minTorso = face && face.h >= CLOSE_UP_HEIGHT ? 1.5 * face.h : 0;
      const invalidTorso = [11, 12].some(i => (pose[i]?.visibility ?? 0) > .4
        && (pose[i + 12]?.visibility ?? 0) > .4 && pose[i + 12].y - pose[i].y <= minTorso);
      const cropped = face && face.h >= CLOSE_UP_HEIGHT && !(visible(pose[23]) && visible(pose[24]));
      const arms = cropped ? croppedArms(face, pose, person.hand_landmarks) : undefined;
      if (invalidTorso || (face && !fitsFace(pose, face)) || arms === null) {
        if (face) result.push({ ...person, person_box: faceOnlyBox(face), pose_landmarks: null, hand_landmarks: [] });
        continue;
      }
      if (arms) {
        result.push({ ...person, ...arms });
        continue;
      }
    }
    result.push(person);
  }
  return result;
}

/** Follow the chosen opening face within one shot. Never seed a second person.
 * A brief miss can resume in place, but a crossing, cut or lasting absence
 * ends visual measurements. The ordinary tracker still splits track IDs at 150 ms. */
export class SelectedFaceTracker {
  private lastEndUs: number | undefined;
  stoppedAtUs: number | undefined;

  constructor(private previous: NormalizedBox) {}

  select(candidates: CandidatePersonInput[], timeUs: number, durationUs: number, cut: boolean): CandidatePersonInput[] {
    if (this.stoppedAtUs !== undefined) return [];
    const gap = timeUs - (this.lastEndUs ?? timeUs);
    const nearby = candidates.filter(c => c.face_box && computeBoxIoU(this.previous, c.face_box) >= .3);
    if (cut || gap > 2_000_000 || nearby.length > 1) {
      this.stoppedAtUs = this.lastEndUs ?? timeUs;
      return [];
    }
    const match = nearby[0];
    const face = match?.face_box;
    if (!face) return [];
    if (gap > 0) {
      // Turning the head or looking down during an obstruction can shift the
      // box. Require both a similar scale and a return to the same position.
      const a = boxCenter(this.previous), b = boxCenter(face);
      const similar = (x: number, y: number) => Math.min(x, y) >= .75 * Math.max(x, y);
      if (!similar(face.w, this.previous.w) || !similar(face.h, this.previous.h) ||
        Math.hypot((a.cx - b.cx) / this.previous.w, (a.cy - b.cy) / this.previous.h) > .4) return [];
    } else if (computeBoxIoU(this.previous, face) < (this.lastEndUs === undefined ? .6 : SAME_PLACE_IOU)) return [];
    this.previous = face;
    this.lastEndUs = timeUs + durationUs;
    return [match];
  }
}

/**
 * Associates separately detected faces, poses, and hands into unified candidate people
 * using explicit spatial containment & wrist/shoulder proximity — never array index.
 */
export function associateAnatomyToPersons(raw: {
  faces: Array<{
    box: NormalizedBox;
    landmarks: NormalizedPoint[];
    mesh?: Int16Array;
    recovered?: boolean;
    head_pose_deg: HeadPoseEstimateDeg | null;
    mediapipe_blendshapes: Record<string, number> | null;
  }>;
  poses: Array<{
    box: NormalizedBox;
    landmarks: NormalizedPoint[];
  }>;
  hands: Array<{
    box: NormalizedBox;
    landmarks: NormalizedPoint[];
  }>;
}): CandidatePersonInput[] {
  const candidates: CandidatePersonInput[] = [];
  const faces = raw.faces.filter((face, index) =>
    !raw.faces.slice(0, index).some((kept) => computeBoxIoU(kept.box, face.box) >= DUPLICATE_FACE_IOU));
  const faceEdges: Array<{ pose: number; face: number; distance: number }> = [];
  raw.poses.forEach((pose, poseIndex) => {
    const nose = pose.landmarks[0];
    if (!visible(nose)) return;
    faces.forEach((face, faceIndex) => {
      const center = boxCenter(face.box);
      const distance = Math.hypot(center.cx - nose.x, center.cy - nose.y);
      if (distance < .18) faceEdges.push({ pose: poseIndex, face: faceIndex, distance });
    });
  });
  faceEdges.sort((a, b) => a.distance - b.distance);
  const ambiguousPoses = new Set<number>();
  const ambiguousFaces = new Set<number>();
  for (let p = 0; p < raw.poses.length; p++) {
    const edges = faceEdges.filter((edge) => edge.pose === p);
    if (edges.length > 1 && edges[1].distance - edges[0].distance < .05) {
      ambiguousPoses.add(p); ambiguousFaces.add(edges[0].face); ambiguousFaces.add(edges[1].face);
    }
  }
  for (let f = 0; f < faces.length; f++) {
    const edges = faceEdges.filter((edge) => edge.face === f);
    if (edges.length > 1 && edges[1].distance - edges[0].distance < .05) {
      ambiguousFaces.add(f); ambiguousPoses.add(edges[0].pose); ambiguousPoses.add(edges[1].pose);
    }
  }
  const usedFaces = new Set<number>();
  raw.poses.forEach((pose, poseIndex) => {
    const best = faceEdges.find((edge) => edge.pose === poseIndex);
    const reciprocal = best && faceEdges.find((edge) => edge.face === best.face)?.pose === poseIndex;
    const matched = best && reciprocal && !ambiguousPoses.has(poseIndex) && !ambiguousFaces.has(best.face) && !usedFaces.has(best.face);
    const face = matched ? faces[best.face] : null;
    if (matched) usedFaces.add(best.face);
    // Shoulders drawn above the middle of the face are another person's, or a failed fit. Keep the face, leave the body out.
    const shoulders = [pose.landmarks[11], pose.landmarks[12]].filter(visible) as NormalizedPoint[];
    if (face && shoulders.length && Math.min(...shoulders.map((point) => point.y)) < face.box.y + face.box.h / 2) {
      usedFaces.delete(best!.face);
      return;
    }
    candidates.push({
      person_box: pose.box, face_box: face?.box ?? null, face_landmarks: face?.landmarks ?? null, face_mesh: face?.mesh, face_recovered: face?.recovered,
      pose_landmarks: pose.landmarks, hand_landmarks: [], head_pose_deg: face?.head_pose_deg ?? null,
      mediapipe_blendshapes: face?.mediapipe_blendshapes ?? null,
      anatomy_ambiguous: ambiguousPoses.has(poseIndex),
    });
  });
  faces.forEach((face, index) => {
    if (usedFaces.has(index)) return;
    candidates.push({
      person_box: faceOnlyBox(face.box),
      face_box: face.box, face_landmarks: face.landmarks, face_mesh: face.mesh, face_recovered: face.recovered, pose_landmarks: null, hand_landmarks: [],
      head_pose_deg: face.head_pose_deg, mediapipe_blendshapes: face.mediapipe_blendshapes,
      anatomy_ambiguous: ambiguousFaces.has(index),
    });
  });
  // A faceless skeleton lying over someone whose face we can see is a person behind them, or a double.
  // It cannot be read and its lines would be drawn across the visible person, so it is left out.
  const seenPeople = candidates.filter((candidate) => candidate.face_box);
  for (let index = candidates.length - 1; index >= 0; index--) {
    const candidate = candidates[index];
    if (!candidate.face_box && seenPeople.some((person) => computeBoxIoU(person.person_box, candidate.person_box) >= BODY_OVER_PERSON_IOU)) candidates.splice(index, 1);
  }
  // A hand is linked only through an eligible wrist with no near-equal competing person.
  // Missing wrist visibility is not evidence of proximity or ownership.
  for (const hand of raw.hands) {
    const center = boxCenter(hand.box);
    const edges = candidates.flatMap((candidate, index) => {
      const wrists = [candidate.pose_landmarks?.[15], candidate.pose_landmarks?.[16]].filter(visible) as NormalizedPoint[];
      if (!wrists.length || candidate.anatomy_ambiguous) return [];
      const distance = Math.min(...wrists.map((wrist) => Math.hypot(center.cx - wrist.x, center.cy - wrist.y)));
      return distance < .18 ? [{ index, distance }] : [];
    }).sort((a, b) => a.distance - b.distance);
    if (!edges.length || (edges.length > 1 && edges[1].distance - edges[0].distance < .05)) continue;
    const candidate = candidates[edges[0].index];
    if (candidate.hand_landmarks!.length < 2) candidate.hand_landmarks!.push(hand.landmarks);
  }
  return candidates;
}

interface InternalTrackState {
  track_id: string;
  shot_id: string;
  local_label: string;
  color_hex: string;
  first_seen_us: number;
  last_seen_us: number;
  last_end_us: number;
  last_box: NormalizedBox;
  /** The face seen in the latest frame, if any. A face is a firmer anchor than a body outline. */
  last_face_box: NormalizedBox | null;
  had_crossing: boolean;
  had_occlusion_gap: boolean;
  bridged_gap: boolean;
  was_reset_at_cut: boolean;
  unresolved_segment: boolean;
}

/** Spatial continuity only. New identities are required after a lasting detection gap or unresolved crossing. */
export class CutAwareMultiPersonTracker {
  private activeTracks = new Map<string, InternalTrackState>();
  private archivedTracks: InternalTrackState[] = [];
  private nextTrackNumber = 1;
  private currentShotId: string | null = null;
  private previousTimestampUs: number | null = null;
  private analysisRunId: string;

  constructor(private assetId: string, analysisRunId?: string) {
    // A fresh tracker never reuses another run's identifier, even if detector ordering is identical.
    this.analysisRunId = analysisRunId ?? `tracking-${crypto.randomUUID()}`;
  }

  public resetForShot(shotId: string, isCutBoundary: boolean): void {
    if (this.currentShotId === shotId) return;
    for (const track of this.activeTracks.values()) {
      track.was_reset_at_cut ||= isCutBoundary;
      this.archivedTracks.push(track);
    }
    this.activeTracks.clear();
    this.currentShotId = shotId;
    this.previousTimestampUs = null;
  }

  /** Not detected in the previous frame, but still within the permitted gap. */
  private isLost(track: InternalTrackState): boolean {
    return this.previousTimestampUs !== null && track.last_seen_us < this.previousTimestampUs;
  }

  private archive(id: string, reason: 'crossing' | 'missing'): void {
    const track = this.activeTracks.get(id);
    if (!track) return;
    if (reason === 'crossing') track.had_crossing = true;
    else track.had_occlusion_gap = true;
    this.archivedTracks.push(track);
    this.activeTracks.delete(id);
  }

  public update(
    timestampUs: number,
    shotId: string,
    candidates: CandidatePersonInput[],
    frameBlurScore: number,
    frameLuminance: number,
    frameDurationUs = 1,
  ): TrackedPersonFrame[] {
    if (!Number.isSafeInteger(timestampUs) || timestampUs < 0) throw new Error('Tracker requires a nonnegative native frame timestamp.');
    if (this.currentShotId !== shotId) this.resetForShot(shotId, this.currentShotId !== null);
    if (this.previousTimestampUs !== null && timestampUs <= this.previousTimestampUs) {
      throw new Error('Tracker timestamps must be strictly increasing within a shot.');
    }
    for (const [id, track] of this.activeTracks) {
      if (this.isLost(track) && timestampUs - track.last_end_us > MAX_GAP_US) this.archive(id, 'missing');
    }
    const ambiguous = new Set<number>();
    for (let i = 0; i < candidates.length; i++) {
      // Doubt about which body goes with a face leaves the face without a body. It is no doubt about whose face it is.
      if (candidates[i].anatomy_ambiguous && !candidates[i].face_box) ambiguous.add(i);
      for (let j = i + 1; j < candidates.length; j++) {
        // People seated in front of one another overlap as bodies. Their faces still tell them apart.
        if (facesApart(candidates[i].face_box, candidates[j].face_box)) continue;
        // A body with no face cannot be mistaken for a person whose face is in view.
        if (!candidates[i].face_box !== !candidates[j].face_box) continue;
        if (computeBoxIoU(candidates[i].person_box, candidates[j].person_box) >= 0.25
          || centerDistance(candidates[i].person_box, candidates[j].person_box) < 0.11) {
          ambiguous.add(i); ambiguous.add(j);
        }
      }
    }
    const pairs: Array<{ trackId: string; candidate: number; score: number; face?: true }> = [];
    for (const [trackId, track] of this.activeTracks) {
      const lost = this.isLost(track);
      for (let candidate = 0; candidate < candidates.length; candidate++) {
        const face = candidates[candidate].face_box;
        if (track.last_face_box && face) {
          // When both have a face, the face alone decides. It always outranks a match on body outline.
          const iou = computeBoxIoU(track.last_face_box, face);
          if (lost && iou < SAME_PLACE_IOU) continue;
          const distance = centerDistance(track.last_face_box, face);
          if (iou > 0.12 || distance < Math.max(face.w, face.h) * 0.8) pairs.push({ trackId, candidate, score: 2 + iou * 2 - distance, face: true });
          continue;
        }
        const iou = computeBoxIoU(track.last_box, candidates[candidate].person_box);
        if (lost && iou < SAME_PLACE_IOU) continue;
        const distance = centerDistance(track.last_box, candidates[candidate].person_box);
        if (iou > 0.12 || distance < 0.24) pairs.push({ trackId, candidate, score: iou * 2 - distance });
      }
    }
    pairs.sort((a, b) => b.score - a.score);
    // Competition in either direction is unresolved, not a license for a greedy identity guess.
    for (let candidate = 0; candidate < candidates.length; candidate++) {
      const competing = pairs.filter((pair) => pair.candidate === candidate
        && !this.activeTracks.get(pair.trackId)!.unresolved_segment);
      if (competing.length >= 2 && competing[0].score - competing[1].score < 0.18) ambiguous.add(candidate);
    }
    for (const [trackId, track] of this.activeTracks) {
      if (track.unresolved_segment) continue;
      const competing = pairs.filter((pair) => pair.trackId === trackId);
      if (competing.length >= 2 && competing[0].score - competing[1].score < 0.18) {
        ambiguous.add(competing[0].candidate); ambiguous.add(competing[1].candidate);
      }
    }
    // Close every trusted track involved in ambiguity BEFORE updating any location.
    // A track that still has its own face in view is not put in doubt by an uncertain body nearby.
    const anchored = new Set(pairs.filter((pair) => pair.face && !ambiguous.has(pair.candidate)).map((pair) => pair.trackId));
    for (const pair of pairs) {
      if (ambiguous.has(pair.candidate) && !anchored.has(pair.trackId) && !this.activeTracks.get(pair.trackId)?.unresolved_segment) {
        this.archive(pair.trackId, 'crossing');
      }
    }
    const assignedTracks = new Set<string>();
    const assigned = new Map<number, InternalTrackState>();
    for (const pair of pairs) {
      const track = this.activeTracks.get(pair.trackId);
      if (!track || assignedTracks.has(pair.trackId) || assigned.has(pair.candidate)) continue;
      // An unresolved segment can be reused only while explicitly unresolved. It cannot emerge
      // with a trusted identity after the people separate.
      if (track.unresolved_segment !== ambiguous.has(pair.candidate)) continue;
      assignedTracks.add(pair.trackId);
      assigned.set(pair.candidate, track);
    }
    for (const [id, track] of this.activeTracks) {
      if (!assignedTracks.has(id) && track.unresolved_segment) this.archive(id, 'crossing');
    }
    const persons: TrackedPersonFrame[] = [];
    for (let index = 0; index < candidates.length; index++) {
      const candidate = candidates[index];
      const unresolved = ambiguous.has(index);
      let track = assigned.get(index);
      if (!track) {
        const number = this.nextTrackNumber++;
        track = {
          track_id: `track-${this.assetId}-${this.analysisRunId}-t${number}`, shot_id: shotId,
          local_label: unresolved ? `Unresolved segment T${number}` : `Track T${number}`,
          color_hex: TRACK_PALETTE[(number - 1) % TRACK_PALETTE.length],
          first_seen_us: timestampUs, last_seen_us: timestampUs, last_end_us: timestampUs,
          last_box: candidate.person_box, last_face_box: candidate.face_box, had_crossing: unresolved, had_occlusion_gap: false, bridged_gap: false,
          was_reset_at_cut: false, unresolved_segment: unresolved,
        };
        this.activeTracks.set(track.track_id, track);
      }
      track.bridged_gap ||= this.isLost(track);
      track.last_seen_us = timestampUs;
      track.last_end_us = timestampUs + Math.max(1, Math.round(frameDurationUs));
      track.last_box = candidate.person_box;
      track.last_face_box = candidate.face_box;
      const status: TrackAssociationStatus = unresolved ? 'crossing_unresolved' : 'continuous';
      persons.push({
        track_id: track.track_id, color_hex: track.color_hex, association_status: status,
        person_box: candidate.person_box, face_box: candidate.face_box,
        face_mesh: candidate.face_mesh, face_recovered: candidate.face_recovered,
        face_landmarks: candidate.face_landmarks, pose_landmarks: candidate.pose_landmarks,
        hand_landmarks: candidate.hand_landmarks, head_pose_deg: candidate.head_pose_deg,
        mediapipe_blendshapes: candidate.mediapipe_blendshapes,
        licensed_facs_aus: candidate.licensed_facs_aus ?? null,
        licensed_facs_provenance: candidate.licensed_facs_provenance ?? null,
        au_failure_reason: candidate.au_failure_reason ?? null,
        quality_flags: evaluatePersonQualityFlags({ ...candidate, association_status: status }, frameBlurScore, frameLuminance),
      });
    }
    this.previousTimestampUs = timestampUs;
    return persons;
  }

  public finalizeTracks(durationUs: number): Track[] {
    for (const track of this.activeTracks.values()) track.had_occlusion_gap ||= this.isLost(track);
    return [...this.archivedTracks, ...this.activeTracks.values()].map((track) => ({
      schema_version: SCHEMA_VERSION, track_id: track.track_id, asset_id: this.assetId,
      analysis_run_id: this.analysisRunId, shot_id: track.shot_id,
      local_label: track.local_label, color_hex: track.color_hex,
      interval: { start_us: track.first_seen_us, end_us: Math.min(durationUs, track.last_end_us) },
      association_status: track.had_crossing ? 'crossing_unresolved'
        : track.was_reset_at_cut ? 'reset_at_cut' : track.had_occlusion_gap ? 'occluded_gap' : 'continuous',
      split_merge_notes: track.unresolved_segment
        ? 'Unresolved spatial segment only; no person identity is asserted. New track IDs are required after separation.'
        : track.had_crossing ? 'Trusted track ended before unresolved crossing; no outgoing identity was assumed.'
          : track.was_reset_at_cut ? 'Track ended at a camera discontinuity.'
            : track.had_occlusion_gap ? 'Track ended when detection was missing; later detections receive new IDs.'
              : track.bridged_gap
                ? 'Within-run spatial continuity across at least one brief detection gap (up to 150 ms); not biometric identity. Nothing is measured during a gap.'
                : 'Within-run spatial continuity; not biometric identity.',
      unobservable_intervals: [], usable_intervals: [],
    }));
  }
}
