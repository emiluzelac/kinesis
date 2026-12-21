import wasmUrl from '../../node_modules/@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.wasm?url';
import models from '../../config/language-models.json';
import { verifyAssetBytes } from './verifiedModelAssets';
import { request } from './practiceAudio';
import type { Cue } from '../domain/practice';
import type { SpokenCue } from '../domain/reportTranscript';
import type { Theme } from '../domain/passageContext';

type Progress = (s: string) => void;

async function runModel<T>(
  model: keyof typeof models,
  input: object,
  signal: AbortSignal,
  progress: Progress,
  transfers: Transferable[] = [],
) {
  const assets = new Map<string, ArrayBuffer>();
  async function read(url: string, hash: string) {
    const res = await fetch(url, {
      mode: 'same-origin',
      credentials: 'omit',
      redirect: 'error',
      cache: 'force-cache',
      signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
    });
    if (!res.ok) throw Error('The language model could not be loaded. Check your connection and retry.');
    const bytes = await res.arrayBuffer();
    await verifyAssetBytes(bytes, hash);
    return bytes;
  }
  const speech = model === 'whisper';
  progress(speech ? 'Loading English transcription…' : 'Preparing language analysis…');
  const wasm = await read(wasmUrl, 'c46655e8a94afc45338d4cb2b840475f88e5012d524509916e505079c00bfa39');
  for (const { path, sha256 } of models[model].files) {
    assets.set('/models/' + model + '/' + path, await read('/language/' + sha256 + '/' + path, sha256));
  }
  signal.throwIfAborted();
  progress(speech ? 'Transcribing on this device…' : 'Connecting related passages…');
  const worker = new Worker(new URL('./transcribe.worker.ts', import.meta.url), { type: 'module' });
  return request<T>(worker, { ...input, assets, wasm, model }, signal, [
    ...transfers,
    ...assets.values(),
    wasm,
  ]);
}

export async function transcribe(
  pcm: Float32Array,
  start: number,
  end: number,
  signal: AbortSignal,
  progress: Progress,
  words = false,
) {
  const result = await runModel<{ cues: Cue[] }>('whisper', { pcm, start, end, words }, signal, progress, [
    pcm.buffer as ArrayBuffer,
  ]);
  return result.cues;
}
export function interpretPassages(
  cues: SpokenCue[],
  cuts: number[],
  signal: AbortSignal,
  progress: Progress,
) {
  return runModel<Theme[]>('minilm', { cues, cuts }, signal, progress);
}
