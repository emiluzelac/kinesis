// Shared by the asset installer and the browser verification code.
export const PINNED_MEDIAPIPE_ASSETS = {
  packageVersion: '1.4.0',
  wasmBasePath: '/mediapipe/wasm',
  faceLandmarker: {
    name: 'face_landmarker.task (float16/v1)',
    path: '/mediapipe/models/face_landmarker.task',
    sha256: '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff',
  },
  poseLandmarker: {
    name: 'pose_landmarker_lite.task (float16/v1)',
    path: '/mediapipe/models/pose_landmarker_lite.task',
    sha256: '59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a',
  },
  handLandmarker: {
    name: 'hand_landmarker.task (float16/v1)',
    path: '/mediapipe/models/hand_landmarker.task',
    sha256: 'fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1',
  },
} as const;

/** Hashes of the runtime assets from the exact locked @mediapipe/tasks-vision 1.4.0 package. */
export const VERIFIED_MODULE_RUNTIME = {
  loader: { path: '/mediapipe/wasm/vision_wasm_module_internal.js', sha256: '046d9379701c7dfe637daa64abfa9a7202b5600ce1ea59a8fed86a57bb7a35e7' },
  binary: { path: '/mediapipe/wasm/vision_wasm_module_internal.wasm', sha256: '14066d89e6339d0a5957754adb33f95e2e8b68a1276183d77dc7125e360cf48f' },
} as const;
