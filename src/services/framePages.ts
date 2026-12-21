import type { AssetGeometryTrack, FrameGeometrySample, FramePage, MediaProperties } from '../domain/schema';
import { COMPACT_FACE_INDICES, meshPoint } from '../domain/faceMesh';
import { movementActivity } from '../domain/movement';

export const PAGE_FRAMES = 240;
const MESH_LENGTH = 478 * 3;

// Write a page as a JSON index followed by packed xyz coordinates. Blob storage
// avoids cloning every point into the workspace transaction or back on reopen.
async function encode(rows: FrameGeometrySample[]): Promise<Blob> {
  const meshes: Int16Array<ArrayBuffer>[] = [];
  const index = rows.map((row) => ({
    ...row,
    persons: row.persons.map((p) => {
      if (p.face_mesh?.length !== MESH_LENGTH) return p;
      const i = meshes.push(new Int16Array(p.face_mesh)) - 1;
      return { ...p, face_mesh: i, face_landmarks: null };
    }),
  }));
  const header = new TextEncoder().encode(JSON.stringify(index));
  const length = new Uint32Array([header.length]);
  const blob = new Blob([length, header, ...meshes]);
  if (typeof CompressionStream === 'undefined' || typeof DecompressionStream === 'undefined') return blob;
  const stream = blob.stream().pipeThrough(new CompressionStream('gzip'));
  return new Response(stream, { headers: { 'Content-Type': 'application/gzip' } }).blob();
}

export async function readFramePage({ payload }: FramePage): Promise<FrameGeometrySample[]> {
  const data =
    payload.type === 'application/gzip'
      ? await new Response(payload.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
      : await payload.arrayBuffer();
  const end = new Uint32Array(data, 0, 1)[0] + 4;
  const frames: FrameGeometrySample[] = JSON.parse(
    new TextDecoder().decode(new Uint8Array(data, 4, end - 4)),
  );
  for (const row of frames)
    for (const p of row.persons) {
      if (typeof p.face_mesh !== 'number') continue;
      const offset = end + p.face_mesh * MESH_LENGTH * 2;
      const mesh = new Int16Array(data.slice(offset, offset + MESH_LENGTH * 2));
      if (mesh.length !== MESH_LENGTH) throw Error('Incomplete face mesh in the saved recording.');
      p.face_mesh = mesh;
      p.face_landmarks = COMPACT_FACE_INDICES.map((i) => meshPoint(mesh, i));
    }
  return frames;
}

export function pageContaining(pages: FramePage[], us: number) {
  let lo = 0,
    hi = pages.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (pages[mid].start_us <= us) lo = mid + 1;
    else hi = mid;
  }
  const page = pages[lo - 1];
  return page && us < page.end_us ? page : undefined;
}

// Detection and shot history continue across pages. Event extraction needs only
// the measured features below, not thousands of coordinates for every face.
export function measurementRow(row: FrameGeometrySample): FrameGeometrySample {
  return {
    ...row,
    persons: row.persons.map((person) => {
      const bs = person.mediapipe_blendshapes;
      // The body and wrist rules use shoulder, elbow and wrist indices 11–16.
      const pose = person.pose_landmarks;
      const joints: typeof pose = pose && [];
      if (joints && pose) for (let i = 11; i < Math.min(17, pose.length); i++) joints[i] = pose[i];
      return {
        ...person,
        face_mesh: undefined,
        face_landmarks: null,
        hand_landmarks: null,
        pose_landmarks: joints,
        mediapipe_blendshapes: bs && {
          eyeBlinkLeft: bs.eyeBlinkLeft,
          eyeBlinkRight: bs.eyeBlinkRight,
          jawOpen: bs.jawOpen,
        },
      };
    }),
  };
}

export function pageMovement(track: AssetGeometryTrack, ids: string[] | null, duration: number) {
  const levels = Array<number | null>(Math.min(240, Math.ceil(duration / 100000))).fill(null);
  for (const [id, row] of Object.entries(track.movement_by_track ?? {})) {
    if (ids && !ids.includes(id)) continue;
    for (const [at, level] of Object.entries(row)) levels[+at] = Math.max(levels[+at] ?? 0, level);
  }
  return levels;
}

export function pageWriter(preview: AssetGeometryTrack, media: MediaProperties) {
  const pages: FramePage[] = (preview.pages = []);
  const movements: NonNullable<AssetGeometryTrack['movement_by_track']> = (preview.movement_by_track = {});
  let tail: FrameGeometrySample[] = [];
  return async (rows: FrameGeometrySample[]) => {
    const last = rows.at(-1);
    if (!last) return;
    const end = last.timestamp_us + (last.frame_duration_us ?? 0);
    const payload = await encode(rows);
    const samples = tail.concat(rows);
    // Overlap only this display calculation to preserve the comparison window.
    movementActivity(samples, media.duration_us, media, null, undefined, (id, i, v) => {
      const lane = (movements[id] ??= {});
      lane[i] = Math.max(lane[i] ?? 0, v);
    });
    tail = samples.filter((s) => end - s.timestamp_us <= 600000);
    pages.push({
      start_us: rows[0].timestamp_us,
      end_us: end,
      payload,
      people: rows.some((s) => s.persons.length > 0),
    });
    for (const sample of rows) {
      const people = sample.persons.filter((p) => p.licensed_facs_aus || p.au_failure_reason);
      if (people.length) (preview.au_samples ??= []).push(measurementRow({ ...sample, persons: people }));
    }
  };
}
