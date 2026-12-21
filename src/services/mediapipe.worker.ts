import './workerNetworkBootstrap';
import { runMediaPipeInference } from './mediapipeRuntime';

interface InferenceRequest {
  id: number;
  bitmap: ImageBitmap;
  mode: 'IMAGE' | 'VIDEO';
  timestamp_ms?: number;
}
const workerScope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<InferenceRequest>) => void) | null;
  postMessage(message: unknown): void;
};
let busy = false;
workerScope.onmessage = async ({ data }) => {
  const { id, bitmap, mode, timestamp_ms } = data;
  if (busy) {
    bitmap.close();
    workerScope.postMessage({ id, error: 'Inference queue is full; this frame was not processed.' });
    return;
  }
  busy = true;
  try {
    const detection = await runMediaPipeInference(bitmap, mode, timestamp_ms);
    workerScope.postMessage({ id, detection });
  } catch (error) {
    workerScope.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  } finally { bitmap.close(); busy = false; }
};
