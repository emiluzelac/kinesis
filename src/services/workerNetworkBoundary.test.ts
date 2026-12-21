import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { INFERENCE_ASSET_PATHS, installInferenceNetworkBoundary, NETWORK_STATUS_SYMBOL, type WorkerNetworkStatus } from './workerNetworkBoundary';
import { PINNED_MEDIAPIPE_ASSETS } from '../domain/evidenceRules';
import { VERIFIED_MODULE_RUNTIME } from './verifiedModelAssets';
import { INFERENCE_WORKER_CSP, needsInferenceWorkerPolicy } from '../../config/inference-network-policy.mjs';

function fixture() {
  const passed: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
  const scope = {
    location: { href: 'https://kinesis.example/assets/mediapipe.worker.js', origin: 'https://kinesis.example' },
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => { passed.push({ input, init }); return new Response('local asset'); },
    XMLHttpRequest: class {}, WebSocket: class {}, EventSource: class {}, WebTransport: class {}, Worker: class {}, SharedWorker: class {},
  } as unknown as Parameters<typeof installInferenceNetworkBoundary>[0];
  installInferenceNetworkBoundary(scope);
  const status = () => (scope[NETWORK_STATUS_SYMBOL] as { snapshot(): WorkerNetworkStatus }).snapshot();
  return { scope, passed, status };
}

test('inference worker blocks SDK logging and other fetch destinations before the browser network layer', async () => {
  const { scope, passed, status } = fixture();
  for (const [url, init] of [
    ['https://odml.pa.googleapis.com/v1/log', { method: 'POST', body: new Uint8Array([1, 2, 3]) }],
    ['https://other.example/face.jpg', {}],
    ['https://kinesis.example/collect', { method: 'POST', body: 'private' }],
    ['https://kinesis.example/mediapipe/models/face_landmarker.task?data=private', {}],
    ['https://kinesis.example/mediapipe/models/face_landmarker.task', { method: 'POST' }],
    ['blob:https://other.example/private', {}],
  ] as const) await assert.rejects(scope.fetch(url, init), { name: 'SecurityError' });
  assert.equal(passed.length, 0);
  assert.equal(status().blocked_fetch_calls, 6);
  const snapshot = status(); snapshot.blocked_fetch_calls = 0;
  assert.equal(status().blocked_fetch_calls, 6, 'Diagnostic snapshots cannot alter the boundary');
});

test('verified local assets and own blob bytes remain available without credentials or redirect escape', async () => {
  const { scope, passed, status } = fixture();
  const paths = [VERIFIED_MODULE_RUNTIME.loader.path, VERIFIED_MODULE_RUNTIME.binary.path,
    PINNED_MEDIAPIPE_ASSETS.faceLandmarker.path, PINNED_MEDIAPIPE_ASSETS.poseLandmarker.path, PINNED_MEDIAPIPE_ASSETS.handLandmarker.path];
  assert.deepEqual([...INFERENCE_ASSET_PATHS].sort(), paths.sort());
  for (const path of paths) await scope.fetch(new Request(`https://kinesis.example${path}`, { credentials: 'include' }), { redirect: 'follow' });
  await scope.fetch('blob:https://kinesis.example/local-wasm');
  assert.equal(passed.length, 6);
  assert.equal(passed.every(({ init }) => init?.redirect === 'error' && init?.credentials === 'omit'), true);
  assert.equal(status().blocked_fetch_calls, 0);
  installInferenceNetworkBoundary(scope);
  assert.throws(() => { scope.fetch = fetch; }, TypeError);
  for (const name of ['XMLHttpRequest', 'WebSocket', 'EventSource', 'WebTransport', 'Worker', 'SharedWorker']) {
    assert.throws(() => Reflect.construct(scope[name] as new () => object, []), { name: 'SecurityError' });
  }
  assert.equal(status().blocked_connection_calls, 6);
});

test('Vercel and Vite apply the same enforced CSP to actual inference worker responses', async () => {
  const vercel = JSON.parse(await readFile(new URL('../../vercel.json', import.meta.url), 'utf8'));
  const rule = vercel.headers.find((item: { source: string }) => item.source === '/assets/(.*)');
  assert.equal(rule.headers.find((header: { key: string }) => header.key === 'Content-Security-Policy').value, INFERENCE_WORKER_CSP);
  for (const path of ['/assets/mediapipe.worker-hash.js', '/assets/videoAnalysis.worker-hash.js', '/src/services/mediapipe.worker.ts', '/src/services/videoAnalysis.worker.ts', '/src/services/practiceAudio.worker.ts', '/src/services/transcribe.worker.ts']) assert.equal(needsInferenceWorkerPolicy(path), true);
  assert.equal(needsInferenceWorkerPolicy('/'), false, 'Worker policy must not silently change the explicitly authorized main-context AU workflow');
  assert.match(INFERENCE_WORKER_CSP, /connect-src 'self' blob:/);
  assert.match(INFERENCE_WORKER_CSP, /worker-src 'none'/);
});

test('documents block framing and remote scripts without blocking local media or models', async () => {
  const {headers} = JSON.parse(await readFile(new URL('../../vercel.json', import.meta.url), 'utf8'));
  const rules = headers.find((h:{source:string})=>h.source==='/(.*)')?.headers ?? [];
  const policy = rules.find((h:{key:string})=>h.key==='Content-Security-Policy')?.value ?? '';
  assert.match(policy,/frame-ancestors 'none'/);
  assert.match(policy,/script-src 'self' 'wasm-unsafe-eval';/);
  assert.match(policy,/media-src 'self' blob:/);
  assert.ok(rules.some((h:{key:string})=>h.key==='X-Content-Type-Options'));
});
