import type { AuEstimateProvenance, AuProviderConfig, NormalizedBox } from '../domain/schema';
import { isAuEndpointAuthorized, isLocalAuUrl, parseAuEndpoint } from './localAuthorization';

export const AU_CONTRACT_VERSION = 'observable-au/1' as const;
export const SUPPORTED_AU_NUMBERS = new Set([1, 2, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 20, 22, 23, 24, 25, 26, 27, 28, 41, 42, 43, 44, 45, 46]);

export interface AuWorkerHealthResult {
  ok: boolean;
  provider_name?: string;
  provider_version?: string;
  supported_aus?: string[];
  provenance?: AuEstimateProvenance;
  error?: string;
}

export interface AuWorkerFrameResponse {
  ok: boolean;
  au_estimates: Record<string, number> | null;
  provenance: AuEstimateProvenance | null;
  error?: string;
}

export interface AuRequestOptions {
  signal?: AbortSignal;
  deadlineMs?: number;
}

export function isLocalhostEndpoint(urlStr: string): boolean {
  try { return isLocalAuUrl(parseAuEndpoint(urlStr)); } catch { return false; }
}

/** Imported JSON and persisted configuration cannot themselves grant remote access. */
export function validateAuProviderAuthorization(config: AuProviderConfig): { authorized: boolean; reason: string | null } {
  if (!config.enabled) return { authorized: false, reason: 'Pluggable FACS AU provider is disabled in project settings.' };
  let endpoint: URL;
  try { endpoint = parseAuEndpoint(config.endpoint_url); }
  catch (error) { return { authorized: false, reason: error instanceof Error ? error.message : 'Invalid AU worker endpoint.' }; }
  if (!isLocalAuUrl(endpoint)) {
    if (!config.allow_non_localhost || !isAuEndpointAuthorized(endpoint.href)) {
      return { authorized: false, reason: 'Save an explicit remote authorization for this exact AU endpoint in this browser session before transmitting a face crop.' };
    }
  }
  if (config.license_attestation.trim().length < 12) {
    return { authorized: false, reason: 'Record code, model, checkpoint, and training-data license clearance before enabling the AU provider.' };
  }
  if (!config.provider_name.trim() || !config.provider_version.trim()) {
    return { authorized: false, reason: 'Record the cleared provider name and version; each response must match that identity.' };
  }
  return { authorized: true, reason: null };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function nonempty(value: unknown): value is string { return typeof value === 'string' && value.trim().length > 0; }
function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value); }
function isAuName(name: string): boolean {
  const match = /^AU([1-9]\d?)(?:L|R)?$/.exec(name);
  return Boolean(match && SUPPORTED_AU_NUMBERS.has(Number(match[1])));
}

function parseProvenance(payload: Record<string, unknown>, config: AuProviderConfig): AuEstimateProvenance {
  if (payload.contract_version !== AU_CONTRACT_VERSION) throw new Error(`AU response must declare contract_version ${AU_CONTRACT_VERSION}.`);
  if (payload.provider_name !== config.provider_name.trim() || payload.provider_version !== config.provider_version.trim()) {
    throw new Error('AU response provider identity/version does not match the explicitly configured provider.');
  }
  if (!nonempty(payload.model_id) || !nonempty(payload.model_version)) throw new Error('AU response must identify its model and model version.');
  const scales = {
    binary_presence: { max: 1, semantics: 'Binary model presence estimate (0 absent, 1 present)' },
    occurrence_probability: { max: 1, semantics: 'Model occurrence score on [0, 1]; not a probability that this observation is correct' },
    ordinal_intensity: { max: 5, semantics: 'Ordinal FACS intensity estimate (0 absent, 1–5 A–E)' },
    continuous_intensity: { max: 5, semantics: 'Continuous model intensity estimate on [0, 5]; not a confidence score' },
  } as const;
  if (typeof payload.score_type !== 'string' || !Object.hasOwn(scales, payload.score_type)) throw new Error('AU response has an unsupported score_type.');
  const scoreType = payload.score_type as keyof typeof scales;
  if (!record(payload.score_range) || payload.score_range.min !== 0 || payload.score_range.max !== scales[scoreType].max) throw new Error('AU score range does not match the declared score type.');
  const c = payload.calibration;
  if (!record(c) || !['uncalibrated', 'calibrated'].includes(c.status as string)) throw new Error('AU response must declare its calibration status.');
  if (c.status === 'uncalibrated' && (c.version !== null || c.reference !== null)) throw new Error('Uncalibrated output must not claim a calibration version or study.');
  if (c.status === 'calibrated' && (!nonempty(c.version) || !nonempty(c.reference))) throw new Error('Calibrated output requires a calibration version and validation reference.');
  return {
    contract_version: AU_CONTRACT_VERSION,
    provider_name: payload.provider_name as string,
    provider_version: payload.provider_version as string,
    model_id: payload.model_id,
    model_version: payload.model_version,
    score_type: scoreType,
    score_semantics: `${scales[scoreType].semantics}; worker-declared ${c.status} output.`,
    score_min: 0,
    score_max: scales[scoreType].max,
    validation_reference: c.reference as string | null,
    calibration: { status: c.status as 'uncalibrated' | 'calibrated', version: c.version as string | null, reference: c.reference as string | null },
  };
}

/** Reject malformed values as unavailable; never clamp, coerce, or relabel them. */
export function validateAuFramePayload(payload: unknown, config: AuProviderConfig): AuWorkerFrameResponse {
  try {
    if (!record(payload)) throw new Error('AU response must be an object.');
    if (payload.ok !== undefined && payload.ok !== true) throw new Error('AU worker did not declare success; its scores are unavailable.');
    const provenance = parseProvenance(payload, config);
    if (!record(payload.aus) || Object.keys(payload.aus).length === 0) throw new Error('AU response must contain a nonempty named AU score map.');
    const aus: Record<string, number> = {};
    for (const [name, value] of Object.entries(payload.aus)) {
      if (!isAuName(name)) throw new Error(`Unsupported AU name ${name}.`);
      if (!finite(value) || value < provenance.score_min || value > provenance.score_max) throw new Error(`AU score ${name} lies outside its declared finite scale.`);
      if (['binary_presence', 'ordinal_intensity'].includes(provenance.score_type!) && !Number.isInteger(value)) throw new Error(`AU score ${name} must be an integer for its declared scale.`);
      aus[name] = value;
    }
    return { ok: true, au_estimates: aus, provenance };
  } catch (error) {
    return { ok: false, au_estimates: null, provenance: null, error: error instanceof Error ? error.message : 'Invalid AU response.' };
  }
}

async function withDeadline<T>(options: AuRequestOptions, defaultMs: number, operation: (signal: AbortSignal, deadlineMs: number) => Promise<T>): Promise<T> {
  const deadlineMs = options.deadlineMs ?? defaultMs;
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) throw new Error('AU request deadline must be positive and finite.');
  const controller = new AbortController();
  const forwardAbort = () => controller.abort(options.signal?.reason);
  options.signal?.addEventListener('abort', forwardAbort, { once: true });
  if (options.signal?.aborted) forwardAbort();
  let rejectAbort!: (reason: Error) => void;
  const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
  const onAbort = () => rejectAbort(controller.signal.reason instanceof Error ? controller.signal.reason : new DOMException('AU request cancelled.', 'AbortError'));
  controller.signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new DOMException('AU request deadline exceeded while fetching or reading the response.', 'TimeoutError')), deadlineMs);
  try {
    if (controller.signal.aborted) throw controller.signal.reason ?? new DOMException('AU request cancelled.', 'AbortError');
    return await Promise.race([operation(controller.signal, deadlineMs), aborted]);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', forwardAbort);
    controller.signal.removeEventListener('abort', onAbort);
  }
}

export async function testAuWorkerConnection(config: AuProviderConfig, options: AuRequestOptions = {}): Promise<AuWorkerHealthResult> {
  const auth = validateAuProviderAuthorization({ ...config, enabled: true });
  if (!auth.authorized) return { ok: false, error: auth.reason ?? 'Unauthorized configuration.' };
  try {
    return await withDeadline(options, 3500, async (signal) => {
      const healthUrl = parseAuEndpoint(config.endpoint_url).href.replace(/\/v1\/au-analyze\/?$/, '/health');
      const response = await fetch(healthUrl, { method: 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal });
      if (!response.ok) throw new Error(`AU worker health HTTP ${response.status}.`);
      const payload: unknown = await response.json();
      if (!record(payload)) throw new Error('AU health response must be an object.');
      if (payload.ok !== undefined && payload.ok !== true) throw new Error('AU worker health did not declare success.');
      const provenance = parseProvenance(payload, config);
      if (!Array.isArray(payload.supported_aus) || payload.supported_aus.length === 0 || payload.supported_aus.some((v) => typeof v !== 'string' || !isAuName(v)) || new Set(payload.supported_aus).size !== payload.supported_aus.length) throw new Error('AU worker health must declare unique supported AU names.');
      return { ok: true, provider_name: provenance.provider_name, provider_version: provenance.provider_version, supported_aus: payload.supported_aus as string[], provenance };
    });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'AU worker connection failed.' };
  }
}

export function computeFaceCropPixels(width: number, height: number, faceBox: NormalizedBox): { x: number; y: number; width: number; height: number } {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) throw new Error('Face crop requires a decoded source image.');
  const { x, y, w, h } = faceBox;
  if (![x, y, w, h].every(finite) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1.000001 || y + h > 1.000001) throw new Error('Face crop must be a valid normalized image region.');
  const left = Math.floor(x * width);
  const top = Math.floor(y * height);
  const right = Math.min(width, Math.ceil((x + w) * width));
  const bottom = Math.min(height, Math.ceil((y + h) * height));
  if (right <= left || bottom <= top) throw new Error('Face crop contains no source pixels.');
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Sends only the selected face rectangle, with its score contract and provenance. */
export async function requestLicensedAuEstimates(config: AuProviderConfig, frameCanvas: HTMLCanvasElement, faceBox: NormalizedBox, options: AuRequestOptions = {}): Promise<AuWorkerFrameResponse> {
  const auth = validateAuProviderAuthorization(config);
  if (!auth.authorized) return { ok: false, au_estimates: null, provenance: null, error: auth.reason ?? 'Unauthorized AU provider.' };
  try {
    return await withDeadline(options, 2500, async (signal, deadlineMs) => {
      const crop = computeFaceCropPixels(frameCanvas.width, frameCanvas.height, faceBox);
      const canvas = frameCanvas.ownerDocument.createElement('canvas');
      canvas.width = crop.width;
      canvas.height = crop.height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Face crop canvas is unavailable.');
      context.drawImage(frameCanvas, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
      const image = canvas.toDataURL('image/jpeg', 0.8).split(',')[1];
      if (!image) throw new Error('Face crop could not be encoded.');
      const response = await fetch(parseAuEndpoint(config.endpoint_url).href, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contract_version: AU_CONTRACT_VERSION, image_scope: 'face_crop', image_jpeg_base64: image, source_face_box: faceBox, face_box: { x: 0, y: 0, w: 1, h: 1 }, provider_name: config.provider_name.trim(), provider_version: config.provider_version.trim(), max_duration_ms: deadlineMs }),
        redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal,
      });
      if (!response.ok) throw new Error(`AU worker HTTP ${response.status}.`);
      return validateAuFramePayload(await response.json(), config);
    });
  } catch (error) {
    return { ok: false, au_estimates: null, provenance: null, error: error instanceof Error ? error.message : 'AU worker request failed.' };
  }
}
