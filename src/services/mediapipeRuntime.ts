import { COMPACT_FACE_INDICES, packMesh } from '../domain/faceMesh';
import { associateAnatomyToPersons } from '../domain/multiPersonTracker';
import { SceneMode, faceWindow, placeFace, nearFace, acceptFace, LiveCadence } from './trackingPolicy';
import { FaceLandmarker, HandLandmarker, PoseLandmarker } from '@mediapipe/tasks-vision';
import { PINNED_MEDIAPIPE_ASSETS } from '../domain/evidenceRules';
import type { HeadPoseEstimateDeg, NormalizedBox, NormalizedPoint } from '../domain/schema';
import { computeLandmarkBox, extractHeadPoseFromMatrix } from '../domain/signalProcessing';
import { fetchVerifiedAsset, VERIFIED_MODULE_RUNTIME } from './verifiedModelAssets';

export interface RawMediaPipeFrameDetection {
  faces: Array<{
    box: NormalizedBox;
    landmarks: NormalizedPoint[];
    head_pose_deg: HeadPoseEstimateDeg | null;
    mesh?: Int16Array;
    recovered?: boolean;
    /** 52 MediaPipe AR blendshapes — explicitly separated from FACS AUs */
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
  delegate_used: 'GPU' | 'CPU';
  latency_ms: number;
  profile?: 'single' | 'group';
  recovery_unavailable?: boolean;
}

interface LandmarkerBundle {
  face: FaceLandmarker;
  pose: PoseLandmarker;
  hand: HandLandmarker;
  delegate: 'GPU' | 'CPU';
}

let tfliteStderrFilterInstalled = false;

const BENIGN_TFLITE_INFO_RE =
  /^INFO:\s*(Created TensorFlow Lite|Initialized TensorFlow Lite|Replacing \d+ node|Applying \d+ TensorFlow Lite)/;

/**
 * Emscripten's MediaPipe WASM runtime binds `console.error` once at script load
 * and routes C++ stderr (including benign TFLite `INFO:` delegate init messages)
 * through it. Redirect only those known TFLite `INFO:` lines to `console.info`
 * so real runtime errors are never masked while eliminating false console errors.
 */
function ensureTfliteStderrFilter(): void {
  if (tfliteStderrFilterInstalled || typeof console === 'undefined') return;
  tfliteStderrFilterInstalled = true;
  const origError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    if (args.length === 1 && typeof args[0] === 'string' && BENIGN_TFLITE_INFO_RE.test(args[0].trim())) {
      console.info(args[0]);
      return;
    }
    origError(...args);
  };
}

// Reuse verified model bytes across graph resets and the optional crop detector.
async function loadAssets() {
  ensureTfliteStderrFilter();
  if (typeof OffscreenCanvas === 'undefined')
    throw new Error('Worker inference requires OffscreenCanvas support.');
  const [loader, wasm, faceBytes, poseBytes, handBytes] = await Promise.all([
    fetchVerifiedAsset(VERIFIED_MODULE_RUNTIME.loader),
    fetchVerifiedAsset(VERIFIED_MODULE_RUNTIME.binary),
    fetchVerifiedAsset(PINNED_MEDIAPIPE_ASSETS.faceLandmarker),
    fetchVerifiedAsset(PINNED_MEDIAPIPE_ASSETS.poseLandmarker),
    fetchVerifiedAsset(PINNED_MEDIAPIPE_ASSETS.handLandmarker),
  ]);
  return { loader, wasm, faceBytes, poseBytes, handBytes };
}
let assets: ReturnType<typeof loadAssets> | undefined;
async function createBundle(
  runningMode: 'IMAGE' | 'VIDEO',
  single: boolean,
  faceOnly?: false,
): Promise<LandmarkerBundle>;
async function createBundle(runningMode: 'IMAGE', single: boolean, faceOnly: true): Promise<FaceLandmarker>;
async function createBundle(runningMode: 'IMAGE' | 'VIDEO', single: boolean, faceOnly = false) {
  const { loader, wasm, faceBytes, poseBytes, handBytes } = await (assets ??= loadAssets().catch((error) => {
    assets = undefined;
    throw error;
  }));
  const binaryUrl = URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' }));
  // The native module loader sets a temporary global factory. Initialize tasks sequentially,
  // with a fresh module URL per initialization so import caching cannot suppress that assignment.
  const create = async <T>(
    factory: (fileset: { wasmLoaderPath: string; wasmBinaryPath: string }) => Promise<T>,
  ): Promise<T> => {
    const loaderUrl = URL.createObjectURL(new Blob([loader], { type: 'text/javascript' }));
    try {
      return await factory({ wasmLoaderPath: loaderUrl, wasmBinaryPath: binaryUrl });
    } finally {
      URL.revokeObjectURL(loaderUrl);
    }
  };
  const tryCreate = async (delegate: 'GPU' | 'CPU') => {
    const initialized: Array<{ close(): void }> = [];
    try {
      const face = await create((fileset) =>
        FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetBuffer: faceBytes, delegate },
          canvas: new OffscreenCanvas(1, 1),
          runningMode,
          numFaces: single ? 1 : 4,
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: true,
          minFaceDetectionConfidence: 0.45,
          minFacePresenceConfidence: 0.45,
          minTrackingConfidence: 0.45,
        }),
      );
      if (faceOnly) return face;
      initialized.push(face);
      const pose = await create((fileset) =>
        PoseLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetBuffer: poseBytes, delegate },
          canvas: new OffscreenCanvas(1, 1),
          runningMode,
          numPoses: single ? 1 : 4,
          minPoseDetectionConfidence: 0.45,
          minPosePresenceConfidence: 0.45,
          minTrackingConfidence: 0.45,
        }),
      );
      initialized.push(pose);
      const hand = await create((fileset) =>
        HandLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetBuffer: handBytes, delegate },
          canvas: new OffscreenCanvas(1, 1),
          runningMode,
          numHands: single ? 2 : 6,
          minHandDetectionConfidence: 0.45,
          minHandPresenceConfidence: 0.45,
          minTrackingConfidence: 0.45,
        }),
      );
      initialized.push(hand);
      return { face, pose, hand, delegate };
    } catch (error) {
      for (const task of initialized) {
        try {
          task.close();
        } catch {
          /* Release other successfully initialized tasks too. */
        }
      }
      throw error;
    }
  };
  try {
    if (faceOnly || preferCpu()) return await tryCreate('CPU');
    try {
      return await tryCreate('GPU');
    } catch {
      return await tryCreate('CPU');
    }
  } finally {
    URL.revokeObjectURL(binaryUrl);
  }
}

// Software WebGL can take longer than the lifetime of a live frame.
let softwareGraphics: boolean | undefined;
function preferCpu() {
  if (softwareGraphics !== undefined) return softwareGraphics;
  const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
  if (!gl) return (softwareGraphics = true);
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return (softwareGraphics = /swiftshader|llvmpipe|software rasterizer/i.test(renderer ?? ''));
}

type Source = OffscreenCanvas | ImageBitmap;
type Mode = 'IMAGE' | 'VIDEO';
const scene = new SceneMode();
const cadence = new LiveCadence();
// Chromium workers may evict the oldest WebGL context after four. Keep exactly
// one graph per task, plus a stateless crop model, even when switching profiles.
let active: LandmarkerBundle | undefined;
let singleProfile = false;
let resetRequired = false;
let recovery: FaceLandmarker | undefined;
let previousMs: number | undefined;
let recovering = true;
let lastFaces: NormalizedBox[] = [];
let patch: OffscreenCanvas | undefined;

// With no hand to follow, the hand model searches the whole picture on every frame, which costs about as much
// as the face model and finds nothing most of the time. So it runs on every frame only while a hand is in view
// or was a moment ago, and otherwise looks a few times a second. A hand entering the picture is picked up within
// HAND_CHECK_MS. The body model's wrists are no guide here: it places them even when the hands are out of view.
const HAND_KEEP_MS = 1000;
const HAND_CHECK_MS = 300;
let handSeenMs = -Infinity;
let handCheckedMs = -Infinity;

export function resetTracking() {
  handSeenMs = handCheckedMs = -Infinity;
  lastFaces = [];
  resetRequired = true;
  previousMs = undefined;
  scene.reset();
}

async function configure(mode: Mode, single: boolean) {
  if (!active) active = await createBundle(mode, single);
  else if (resetRequired || single !== singleProfile) {
    // Rebuilding each graph clears its previous ROIs and smoothing history.
    await active.face.setOptions({ numFaces: single ? 1 : 4 });
    await active.pose.setOptions({ numPoses: single ? 1 : 4 });
    await active.hand.setOptions({ numHands: single ? 2 : 6 });
  }
  singleProfile = single;
  resetRequired = false;
  return active;
}

async function recoverFaces(source: Source, result: RawMediaPipeFrameDetection) {
  if (!recovering || result.faces.length >= 4) return;
  const noses = result.poses.map((p) => p.landmarks[0]).filter((p) => p && (p.visibility ?? 0) > 0.4);
  // A previous box only proposes a search area for a missed person. It cannot
  // supply evidence, identity or coordinates in the new frame.
  for (const box of lastFaces) {
    if (noses.length >= 4 || noses.some((nose) => nearFace(box, nose))) continue;
    noses.push({ x: box.x + box.w / 2, y: box.y + box.h / 2, visibility: 1 });
  }
  for (const nose of noses) {
    const region = faceWindow([nose], source.width, source.height);
    if (!region || result.faces.length >= 4 || result.faces.some((f) => nearFace(f.box, nose))) continue;
    const { size, left, top } = region;
    if (patch?.width !== size) patch = new OffscreenCanvas(size, size);
    const canvas = patch;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Crop canvas unavailable.');
    ctx.drawImage(source, left, top, size, size, 0, 0, size, size);
    // Independent crops may come from different people, even at the same PTS.
    const model = (recovery ??= await createBundle('IMAGE', true, true));
    const raw = model.detect(canvas);
    const faces = convertFaces(raw, region);
    for (const face of faces) {
      if (
        acceptFace(
          face.box,
          nose,
          noses,
          result.faces.map((f) => f.box),
        )
      )
        result.faces.push(face);
    }
  }
}

function convertFaces(
  faceRes: ReturnType<FaceLandmarker['detect']>,
  region?: NonNullable<ReturnType<typeof faceWindow>>,
) {
  return (faceRes.faceLandmarks ?? []).map((points, idx) => {
    const lms = region ? points.map((p) => placeFace(p, region)) : points;
    const compact: NormalizedPoint[] = COMPACT_FACE_INDICES.filter((i) => i < lms.length).map((i) => ({
      x: Math.round(lms[i].x * 10000) / 10000,
      y: Math.round(lms[i].y * 10000) / 10000,
      z: Math.round((lms[i].z ?? 0) * 10000) / 10000,
    }));
    const box = computeLandmarkBox(compact) ?? { x: 0, y: 0, w: 0.1, h: 0.1 };
    const matrix = faceRes.facialTransformationMatrixes?.[idx]?.data;
    // The crop's camera principal point differs. Its rotation must not create a head turn.
    const head_pose_deg = region ? null : extractHeadPoseFromMatrix(matrix);

    let mediapipe_blendshapes: Record<string, number> | null = null;
    const bsCats = faceRes.faceBlendshapes?.[idx]?.categories;
    if (bsCats && bsCats.length > 0) {
      mediapipe_blendshapes = {};
      for (const cat of bsCats) {
        mediapipe_blendshapes[cat.categoryName] = Math.round(cat.score * 1000) / 1000;
      }
    }

    return {
      box,
      landmarks: compact,
      mesh: packMesh(lms),
      recovered: !!region,
      head_pose_deg,
      mediapipe_blendshapes,
    };
  });
}

function detect(bundle: LandmarkerBundle, source: Source, mode: Mode, ms: number): RawMediaPipeFrameDetection {
  const faceRes = mode === 'VIDEO' ? bundle.face.detectForVideo(source, ms) : bundle.face.detect(source);
  const poseRes = mode === 'VIDEO' ? bundle.pose.detectForVideo(source, ms) : bundle.pose.detect(source);
  const look = mode !== 'VIDEO' || ms - handSeenMs <= HAND_KEEP_MS || ms - handCheckedMs >= HAND_CHECK_MS;
  const handRes = !look ? { landmarks: [] } : mode === 'VIDEO' ? bundle.hand.detectForVideo(source, ms) : bundle.hand.detect(source);
  if (look) {
    handCheckedMs = ms;
    if (handRes.landmarks?.length) handSeenMs = ms;
  }
  const faces = convertFaces(faceRes);
  const poses = (poseRes.landmarks ?? []).map((lms) => {
    const pts: NormalizedPoint[] = lms.map((p) => ({
      x: Math.round(p.x * 10000) / 10000,
      y: Math.round(p.y * 10000) / 10000,
      z: Math.round((p.z ?? 0) * 10000) / 10000,
      visibility: p.visibility !== undefined ? Math.round(p.visibility * 1000) / 1000 : undefined,
    }));
    const box = computeLandmarkBox(pts) ?? { x: 0, y: 0, w: 0.2, h: 0.4 };
    return { box, landmarks: pts };
  });

  const hands = (handRes.landmarks ?? []).map((lms) => {
    const pts: NormalizedPoint[] = lms.map((p) => ({
      x: Math.round(p.x * 10000) / 10000,
      y: Math.round(p.y * 10000) / 10000,
      z: Math.round((p.z ?? 0) * 10000) / 10000,
    }));
    const box = computeLandmarkBox(pts) ?? { x: 0, y: 0, w: 0.1, h: 0.1 };
    return { box, landmarks: pts };
  });

  return {
    faces,
    poses,
    hands,
    delegate_used: bundle.delegate,
    latency_ms: 0,
  };
}

// Single-person graphs smooth across frames. Periodically ask the wide graph about
// new entrants, and immediately recheck a loss instead of filling an invisible gap.
export async function runMediaPipeInference(source: Source, mode: Mode, ms = Math.round(performance.now())) {
  const live = mode === 'VIDEO' && source instanceof ImageBitmap;
  if (previousMs !== undefined && (ms <= previousMs || (live && cadence.interrupted(ms - previousMs)))) {
    resetTracking();
  }
  previousMs = ms;
  const start = performance.now();
  const single = mode === 'VIDEO' && !(live && cadence.keepGroup) && !scene.scan(ms);
  const switching = !!active && single !== singleProfile;
  let result = detect(await configure(mode, single), source, mode, ms);
  if (single && associateAnatomyToPersons(result).length !== 1) {
    scene.reset();
    result = detect(await configure(mode, false), source, mode, ms);
  }

  result.profile = singleProfile ? 'single' : 'group';
  try {
    await recoverFaces(source, result);
  } catch (error) {
    recovering = false;
    result.recovery_unavailable = true;
    console.warn('Secondary face search unavailable for this run.', error);
  }
  if (mode === 'VIDEO') {
    lastFaces = result.faces.map((f) => f.box);
    const people = associateAnatomyToPersons(result).length;
    if (!singleProfile) scene.observe(ms, people);
    else if (people !== 1) scene.reset();
  }
  result.latency_ms = Math.round((performance.now() - start) * 10) / 10;
  if (live) cadence.completed(result.latency_ms, switching);
  return result;
}
