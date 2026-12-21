import { findThemes } from '../domain/passageContext';
import { installInferenceNetworkBoundary } from './workerNetworkBoundary';
import { second, type Cue } from '../domain/practice';

const files = new Map<string, ArrayBuffer>();
installInferenceNetworkBoundary(
  globalThis as unknown as Parameters<typeof installInferenceNetworkBoundary>[0],
  files,
);
self.onmessage = async ({ data }) => {
  try {
    const { assets, wasm, pcm, start, end, words } = data;
    for (const [name, bytes] of assets) files.set(name, bytes);
    const { env, pipeline } = await import('@huggingface/transformers');
    env.allowLocalModels = true;
    env.localModelPath = '/models/';
    env.allowRemoteModels = false;
    env.useBrowserCache = false;
    Object.assign(env.backends.onnx.wasm!, {
      wasmPaths: undefined,
      wasmBinary: wasm,
      numThreads: 1,
      proxy: false,
    });
    if (data.model === 'minilm') {
      const encode = await pipeline('feature-extraction', 'minilm', {
        device: 'wasm',
        dtype: 'q8',
        local_files_only: true,
      });
      const themes = await findThemes(data.cues, data.cuts, async (texts) => {
        const vectors = await encode(texts, { pooling: 'mean', normalize: true });
        return vectors.tolist() as number[][];
      });
      self.postMessage(themes);
      return;
    }
    const recognize = await pipeline('automatic-speech-recognition', 'whisper', {
      device: 'wasm',
      dtype: 'q8',
      local_files_only: true,
    });
    const output = await recognize(
      pcm,
      words
        ? { return_timestamps: 'word', chunk_length_s: 25, stride_length_s: 4 }
        : { return_timestamps: true },
    );
    const transcript = Array.isArray(output) ? output[0] : output;
    const cues: Cue[] = [];
    for (const item of transcript.chunks ?? []) {
      const a = start + Math.round(item.timestamp[0] * second),
        b = Math.min(end, item.timestamp[1] == null ? end : start + Math.round(item.timestamp[1] * second));
      // Adjacent tokens can share a timestamp. Keep both words in the phrase.
      if (a >= start && a < end && item.text.trim() && (words || b > a))
        cues.push({
          start: a,
          end: words ? Math.max(a + 1, b) : b,
          text: item.text.trim(),
          source: 'Whisper',
        });
    }
    if (!words && !cues.length && transcript.text.trim())
      cues.push({ start, end, text: transcript.text.trim(), source: 'Whisper' });
    self.postMessage({ cues });
  } catch {
    self.postMessage({
      error: 'Local transcription failed. Try a shorter excerpt, import captions or mark the words yourself.',
    });
  }
};
