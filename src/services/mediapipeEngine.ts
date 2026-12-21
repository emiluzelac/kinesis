import type { RawMediaPipeFrameDetection } from './mediapipeRuntime';
export type { RawMediaPipeFrameDetection } from './mediapipeRuntime';

interface PendingInference {
  id: number;
  resolve(value: RawMediaPipeFrameDetection): void;
  reject(error: Error): void;
  cleanup(): void;
}
interface WorkerClient { worker: Worker; pending: PendingInference | null; }
const clients = new Map<'IMAGE' | 'VIDEO', WorkerClient>();
let nextRequest = 1;

function stopClient(mode: 'IMAGE' | 'VIDEO', error: Error): void {
  const client = clients.get(mode);
  if (!client) return;
  clients.delete(mode);
  client.worker.terminate();
  const pending = client.pending;
  client.pending = null;
  pending?.cleanup();
  pending?.reject(error);
}
function getClient(mode: 'IMAGE' | 'VIDEO'): WorkerClient {
  const existing = clients.get(mode);
  if (existing) return existing;
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    throw new Error('This browser does not support worker-based video inference. Measurements are unavailable.');
  }
  const worker = new Worker(new URL('./mediapipe.worker.ts', import.meta.url), { type: 'module' });
  const client: WorkerClient = { worker, pending: null };
  worker.onmessage = ({ data }: MessageEvent<{ id: number; detection?: RawMediaPipeFrameDetection; error?: string }>) => {
    const pending = client.pending;
    if (!pending || data.id !== pending.id) return;
    client.pending = null;
    pending.cleanup();
    if (data.error || !data.detection) pending.reject(new Error(data.error ?? 'Inference worker returned no result.'));
    else pending.resolve(data.detection);
  };
  worker.onerror = (event) => stopClient(mode, new Error(event.message || 'Inference worker failed.'));
  worker.onmessageerror = () => stopClient(mode, new Error('Inference worker result could not be decoded.'));
  clients.set(mode, client);
  return client;
}

/** Explicitly releases cached models after a live session. */
export function disposeMediaPipeWorkers(): void {
  for (const mode of [...clients.keys()]) stopClient(mode, new DOMException('Inference session ended.', 'AbortError'));
}

/** At most one frame per mode is in flight; inference never falls back to the UI thread. */
export async function runMediaPipeOnSource(
  source: HTMLCanvasElement | HTMLVideoElement,
  runningMode: 'IMAGE' | 'VIDEO',
  monotonicTimestampMs?: number,
  options: { signal?: AbortSignal } = {},
): Promise<RawMediaPipeFrameDetection> {
  if (options.signal?.aborted) throw new DOMException('Inference cancelled.', 'AbortError');
  const client = getClient(runningMode);
  if (client.pending) throw new Error('Inference worker is busy; skip this frame instead of creating an unbounded queue.');
  const bitmap = await createImageBitmap(source);
  if (options.signal?.aborted || clients.get(runningMode) !== client) {
    bitmap.close(); throw new DOMException('Inference cancelled.', 'AbortError');
  }
  // Recheck after the asynchronous bitmap copy, which can overlap another caller.
  if (client.pending) { bitmap.close(); throw new Error('Inference worker is busy; frame skipped.'); }
  return new Promise((resolve, reject) => {
    const id = nextRequest++;
    const abort = () => stopClient(runningMode, new DOMException('Inference cancelled.', 'AbortError'));
    const timeout = setTimeout(() => stopClient(runningMode, new Error('Inference worker exceeded its 60-second deadline.')), 60_000);
    const cleanup = () => { clearTimeout(timeout); options.signal?.removeEventListener('abort', abort); };
    client.pending = { id, resolve, reject, cleanup };
    options.signal?.addEventListener('abort', abort, { once: true });
    try { client.worker.postMessage({ id, bitmap, mode: runningMode, timestamp_ms: monotonicTimestampMs }, [bitmap]); }
    catch (error) { bitmap.close(); stopClient(runningMode, error instanceof Error ? error : new Error(String(error))); }
  });
}
