import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { AuProviderConfig } from '../domain/schema';
import { authorizeAuEndpointForSession, revokeAuEndpointAuthorization } from './localAuthorization';
import { computeFaceCropPixels, requestLicensedAuEstimates, testAuWorkerConnection, validateAuFramePayload, validateAuProviderAuthorization } from './auProvider';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; revokeAuEndpointAuthorization(); });
const config = (endpoint = 'http://127.0.0.1:8765/v1/au-analyze'): AuProviderConfig => ({ enabled: true, endpoint_url: endpoint, provider_name: 'Cleared test provider', provider_version: '2.0', license_attestation: 'Synthetic license clearance for a unit test only.', validation_reference: '', allow_non_localhost: false });
const payload = () => ({ contract_version: 'observable-au/1', provider_name: 'Cleared test provider', provider_version: '2.0', model_id: 'test-model', model_version: 'weights-sha256:test', score_type: 'occurrence_probability', score_range: { min: 0, max: 1 }, calibration: { status: 'uncalibrated', version: null, reference: null }, aus: { AU1: 0.25, AU12L: 0.75 } });

test('workspace flags cannot grant a remote destination and exact endpoint consent is revocable', () => {
  const remote = { ...config('https://au.example.invalid/v1/au-analyze'), allow_non_localhost: true };
  assert.equal(validateAuProviderAuthorization(remote).authorized, false);
  assert.deepEqual(authorizeAuEndpointForSession(remote.endpoint_url), { ok: true });
  assert.equal(validateAuProviderAuthorization(remote).authorized, true);
  assert.equal(validateAuProviderAuthorization({ ...remote, endpoint_url: 'https://au.example.invalid/other' }).authorized, false);
  revokeAuEndpointAuthorization();
  assert.equal(validateAuProviderAuthorization(remote).authorized, false);
  for (const endpoint of ['file://localhost/data', 'ftp://localhost/data', 'http://remote.invalid/v1/au-analyze', 'https://user:secret@remote.invalid/']) assert.equal(authorizeAuEndpointForSession(endpoint).ok, false);
});

test('typed AU values retain provider/model/scale/calibration provenance and reject malformed payloads', () => {
  const valid = validateAuFramePayload(payload(), config());
  assert.equal(valid.ok, true);
  assert.equal(valid.provenance?.model_id, 'test-model');
  assert.equal(valid.provenance?.score_type, 'occurrence_probability');
  assert.equal(valid.provenance?.calibration?.status, 'uncalibrated');
  const invalid: unknown[] = [null, [], { ...payload(), ok: false }, { ...payload(), ok: 'true' }, { aus: { AU1: 0.5 } }, { ...payload(), aus: null }, { ...payload(), aus: [] }, { ...payload(), aus: {} }, { ...payload(), aus: { AU1: NaN } }, { ...payload(), aus: { AU1: Infinity } }, { ...payload(), aus: { AU1: '0.5' } }, { ...payload(), aus: { AU1: -0.1 } }, { ...payload(), aus: { AU1: 1.1 } }, { ...payload(), aus: { AU99: 0.5 } }, { ...payload(), score_type: 'emotion' }, { ...payload(), provider_version: 'different' }, { ...payload(), model_version: '' }, { ...payload(), calibration: { status: 'calibrated', version: null, reference: null } }, { ...payload(), score_type: 'binary_presence', aus: { AU1: 0.5 } }];
  for (const bad of invalid) {
    const result = validateAuFramePayload(bad, config());
    assert.equal(result.ok, false, JSON.stringify(bad));
    assert.equal(result.au_estimates, null);
    assert.equal(result.provenance, null);
  }
});

test('face cropping rejects invalid geometry and the request serializes only the crop canvas', async () => {
  assert.deepEqual(computeFaceCropPixels(1000, 500, { x: 0.2, y: 0.1, w: 0.3, h: 0.4 }), { x: 200, y: 50, width: 300, height: 200 });
  assert.throws(() => computeFaceCropPixels(1000, 500, { x: -0.1, y: 0, w: 0.5, h: 0.5 }));
  let draw: unknown[] = [];
  const crop = { width: 0, height: 0, getContext: () => ({ drawImage: (...args: unknown[]) => { draw = args; } }), toDataURL: () => 'data:image/jpeg;base64,CROP_ONLY' };
  const frame = { width: 1000, height: 500, ownerDocument: { createElement: () => crop }, toDataURL: () => { throw new Error('Full frame must never be encoded'); } } as unknown as HTMLCanvasElement;
  let request: RequestInit | undefined;
  globalThis.fetch = (async (_url, init) => { request = init; return new Response(JSON.stringify(payload()), { headers: { 'Content-Type': 'application/json' } }); }) as typeof fetch;
  const result = await requestLicensedAuEstimates(config(), frame, { x: 0.2, y: 0.1, w: 0.3, h: 0.4 });
  assert.equal(result.ok, true);
  assert.equal(crop.width, 300); assert.equal(crop.height, 200);
  assert.deepEqual(draw.slice(1), [200, 50, 300, 200, 0, 0, 300, 200]);
  const body = JSON.parse(request!.body as string);
  assert.equal(body.image_jpeg_base64, 'CROP_ONLY');
  assert.equal(body.image_scope, 'face_crop');
  assert.deepEqual(body.face_box, { x: 0, y: 0, w: 1, h: 1 });
  assert.equal(request!.redirect, 'error');
  assert.equal(request!.credentials, 'omit');
});

test('a stalled response body reaches the deadline and upstream cancellation aborts the request', async () => {
  let signal: AbortSignal | undefined;
  globalThis.fetch = (async (_url, options) => { signal = options?.signal as AbortSignal; return { ok: true, json: () => new Promise(() => {}) } as Response; }) as typeof fetch;
  const timedOut = await testAuWorkerConnection(config(), { deadlineMs: 20 });
  assert.equal(timedOut.ok, false); assert.match(timedOut.error!, /deadline/); assert.equal(signal?.aborted, true);
  const controller = new AbortController();
  const pending = testAuWorkerConnection(config(), { signal: controller.signal, deadlineMs: 1000 });
  controller.abort();
  assert.equal((await pending).ok, false);
  assert.equal(signal?.aborted, true);
});

test('the real fetch implementation refuses a redirect before contacting its destination', async () => {
  let destinationRequests = 0;
  const server = createServer((request, response) => {
    if (request.url === '/destination') { destinationRequests++; response.end(JSON.stringify(payload())); }
    else { response.writeHead(307, { Location: '/destination' }); response.end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address() as AddressInfo;
    const result = await testAuWorkerConnection(config(`http://127.0.0.1:${address.port}/v1/au-analyze`));
    assert.equal(result.ok, false);
    assert.equal(destinationRequests, 0);
  } finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
});
test('a worker health failure cannot be overridden by otherwise valid metadata', async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ ...payload(), ok: false, supported_aus: ['AU1'] }))) as typeof fetch;
  const result = await testAuWorkerConnection(config());
  assert.equal(result.ok, false);
  assert.match(result.error!, /did not declare success/);
});
