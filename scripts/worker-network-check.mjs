import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer, preview } from 'vite';
import { launchBrowser } from './launch-browser.mjs';
import { expect } from '@playwright/test';
import { INFERENCE_WORKER_CSP } from '../config/inference-network-policy.mjs';

// Exercise the actual SDK logger beyond its 60-second flush window. The source
// is the existing synthetic pattern, not a person's recording or an accuracy set.
const production = process.argv.includes('--production');
const server = production ? await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' })
  : await createServer({ server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
    logLevel: 'error' });
if (!production) await server.listen();
const base = `http://127.0.0.1:${server.httpServer.address().port}`;
const canaryRequests = [];
const canary = createHttpServer((request, response) => {
  canaryRequests.push(request.url);
  response.writeHead(200, { 'Content-Type': 'text/javascript', 'Access-Control-Allow-Origin': '*' });
  response.end('export default "This other-origin response must never be fetched.";');
});
await new Promise((resolve) => canary.listen(0, '127.0.0.1', resolve));
const canaryOrigin = `http://127.0.0.1:${canary.address().port}`;
const sourceBase64 = (await readFile(new URL('../tests/fixtures/vfr-test-pattern.webm.base64', import.meta.url), 'utf8')).trim();
const assetFiles = production ? await readdir(new URL('../dist/assets/', import.meta.url)) : [];
const paths = ['mediapipe', 'videoAnalysis', 'practiceAudio', 'transcribe'].map((name) => {
  if (!production) return `/src/services/${name}.worker.ts?worker_file&type=module`;
  const file = assetFiles.find((item) => item.startsWith(`${name}.worker-`) && item.endsWith('.js'));
  assert.ok(file, `Missing production ${name} worker`);
  return `/assets/${file}`;
});
let browser;
try {
  for (const path of paths) {
    const response = await fetch(new URL(path, base));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Content-Security-Policy'), INFERENCE_WORKER_CSP, `Missing enforced policy on ${path}`);
    await response.body?.cancel();
  }
  browser = await launchBrowser();
  const context = await browser.newContext();
  const outsideRequests = [];
  const requestFailures = [];
  const pageErrors = [];
  let phase = 'sdk';
  context.on('request', (request) => {
    if (/^https?:/.test(request.url()) && new URL(request.url()).origin !== base) outsideRequests.push({ phase, url: request.url() });
  });
  context.on('requestfailed', (request) => requestFailures.push({ phase, url: request.url(), error: request.failure()?.errorText }));
  const page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(String(error)));
  await page.goto(base + '/workspace/', { waitUntil: 'networkidle' });
  await page.evaluate(async ({ paths, sourceBase64 }) => {
    window.__networkMessages = { mediapipe: [], video: [] };
    window.__networkWorkerErrors = [];
    const inference = new Worker(paths[0], { type: 'module' });
    const video = new Worker(paths[1], { type: 'module' });
    window.__networkWorkers = [inference, video, ...paths.slice(2).map(path => new Worker(path, {type:'module'}))];
    inference.onmessage = ({ data }) => window.__networkMessages.mediapipe.push({ id: data.id, detected: !!data.detection, error: data.error });
    // Leave one decoded frame awaiting acknowledgement so the upload worker stays
    // alive through its real logger timer without processing unnecessary footage.
    video.onmessage = ({ data }) => window.__networkMessages.video.push({ kind: data.kind, detected: !!data.detection, error: data.error ?? data.failure_reason });
    for (const worker of window.__networkWorkers) worker.onerror = (error) => window.__networkWorkerErrors.push(error.message);
    const canvas = new OffscreenCanvas(64, 64);
    const drawing = canvas.getContext('2d');
    drawing.fillStyle = '#fff'; drawing.fillRect(0, 0, 64, 64);
    const bitmap = await createImageBitmap(canvas);
    inference.postMessage({ id: 1, bitmap, mode: 'IMAGE' }, [bitmap]);
    const bytes = Uint8Array.from(atob(sourceBase64), (character) => character.charCodeAt(0));
    video.postMessage({ kind: 'start', mode: 'analyze', blob: new Blob([bytes], { type: 'video/webm' }) });
  }, { paths, sourceBase64 });
  await expect.poll(() => page.evaluate(() => ({
    image: window.__networkMessages.mediapipe.some((event) => event.detected),
    video: window.__networkMessages.video.some((event) => event.kind === 'frame' && event.detected),
    errors: window.__networkWorkerErrors,
    modelErrors: [...window.__networkMessages.mediapipe, ...window.__networkMessages.video].filter((event) => event.error).map((event) => event.error),
  })), { timeout: 90_000, intervals: [1000] }).toEqual({ image: true, video: true, errors: [], modelErrors: [] });
  const workers = page.workers();
  assert.equal(workers.length, 4);
  const status = () => Promise.all(workers.map(async (worker) => ({ url: worker.url(), ...await worker.evaluate(() => {
    const boundary = globalThis[Symbol.for('observable.worker.network-boundary.v1')];
    if (!boundary) throw new Error('Inference network boundary was not installed');
    return boundary.snapshot();
  }) })));
  await expect.poll(async () => (await Promise.all(workers.map(worker=>worker.evaluate(()=>!!globalThis[Symbol.for('observable.worker.network-boundary.v1')])))).every(Boolean), {timeout:20000}).toBe(true);
  const before = await status();
  console.log(`Initialized vision, recording, practice audio and transcription workers (${production ? 'production' : 'development'}). Observing the 60-second SDK logger window.`);
  // The elapsed window is intentional: the previous short smoke test could not
  // discover the logger. Do not accelerate or stub its timer in this regression.
  const started = performance.now();
  while (performance.now() - started < 65_000) await new Promise((resolve) => setTimeout(resolve, 1000));
  const after = await status();
  const withSdk = after.filter(w => paths.slice(0,2).some(path=>w.url.endsWith(path)));
  assert.equal(withSdk.length,2);
  for (const worker of withSdk) assert.ok(worker.blocked_fetch_calls >= 3, `Actual SDK logging was not observed behind the boundary: ${JSON.stringify(worker)}`);
  assert.deepEqual(outsideRequests, [], 'An external browser request escaped the SDK boundary');
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(await page.evaluate(() => window.__networkWorkerErrors), []);

  // Dynamic module import does not use the patched fetch API. It independently
  // verifies that each actual worker response's script-src policy is enforced.
  phase = 'csp-canary';
  for (const worker of workers) {
    const denied = await worker.evaluate(async (url) => { try { await import(url); return false; } catch { return true; } }, `${canaryOrigin}/forbidden-module.js`);
    assert.equal(denied, true, 'Worker CSP permitted a script from another origin');
  }
  assert.deepEqual(canaryRequests, [], 'The forbidden-origin server received a request');
  assert.deepEqual(outsideRequests.filter((request) => request.phase === 'sdk'), []);
  await page.evaluate(() => window.__networkWorkers.forEach((worker) => worker.terminate()));
  console.log(JSON.stringify({ mode: production ? 'production' : 'development', browser: browser.version(),
    observed_logger_window_ms: Math.round(performance.now() - started), before, after,
    sdk_external_browser_requests: outsideRequests.filter((request) => request.phase === 'sdk'),
    csp_canary_browser_attempts: outsideRequests.filter((request) => request.phase === 'csp-canary'),
    csp_canary_server_requests: canaryRequests, request_failures: requestFailures, page_errors: pageErrors }, null, 2));
} finally {
  await browser?.close();
  if (production) await new Promise((resolve, reject) => server.httpServer.close((error) => error ? reject(error) : resolve()));
  else await server.close();
  await new Promise((resolve) => canary.close(resolve));
}
