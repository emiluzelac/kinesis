// Workers do not inherit a normal document's CSP. Serve this on the worker
// response itself, in development, preview, and the production host.
export const INFERENCE_WORKER_CSP = "default-src 'none'; connect-src 'self' blob:; script-src 'self' blob: 'wasm-unsafe-eval'; worker-src 'none'; object-src 'none'; base-uri 'none'";

export function needsInferenceWorkerPolicy(pathname) {
  return pathname.startsWith('/assets/')
    || /^\/src\/services\/(?:mediapipe|videoAnalysis|practiceAudio|transcribe)\.worker\.ts$/.test(pathname);
}
