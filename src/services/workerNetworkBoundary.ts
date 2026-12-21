/**
 * The pinned SDK has a periodic usage logger and no supported opt-out. This
 * application permits inference workers to fetch only their local runtime/model
 * bytes. The worker response CSP independently enforces the origin boundary.
 * Neither layer changes the pinned vendor assets. Optional authorized AU calls
 * run outside these inference workers.
 */
export const INFERENCE_ASSET_PATHS = Object.freeze([
  '/mediapipe/wasm/vision_wasm_module_internal.js',
  '/mediapipe/wasm/vision_wasm_module_internal.wasm',
  '/mediapipe/models/face_landmarker.task',
  '/mediapipe/models/pose_landmarker_lite.task',
  '/mediapipe/models/hand_landmarker.task',
]);
export const NETWORK_STATUS_SYMBOL = Symbol.for('observable.worker.network-boundary.v1');
type NetworkScope = { fetch: typeof fetch; location: { href: string; origin: string } } & Record<PropertyKey, unknown>;
export interface WorkerNetworkStatus { policy_version: 1; blocked_fetch_calls: number; blocked_connection_calls: number; }

export function installInferenceNetworkBoundary(scope: NetworkScope, memory?: Map<string, ArrayBuffer>): void {
  if (scope[NETWORK_STATUS_SYMBOL]) return;
  const nativeFetch = scope.fetch.bind(scope);
  let blockedFetchCalls = 0;
  let blockedConnectionCalls = 0;
  const denied = () => new DOMException('Network access is disabled in the local inference worker.', 'SecurityError');
  Object.defineProperty(scope, 'fetch', { configurable: false, writable: false,
    value: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = new URL(input instanceof Request ? input.url : String(input), scope.location.href);
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
      // Optional transcript files have already been downloaded and verified outside this worker.
      const bytes = url.origin === scope.location.origin && method === 'GET' && memory?.get(url.pathname);
      if (bytes) return new Response(bytes, { headers: { 'Content-Length': String(bytes.byteLength) } });
      const ownBlob = url.protocol === 'blob:' && url.origin === scope.location.origin;
      const modelAsset = url.origin === scope.location.origin && ['http:', 'https:'].includes(url.protocol)
        && INFERENCE_ASSET_PATHS.includes(url.pathname) && !url.search && !url.hash && !url.username && !url.password;
      if (method !== 'GET' || (!ownBlob && !modelAsset)) { blockedFetchCalls++; throw denied(); }
      // A permitted same-origin URL must not redirect outside the boundary.
      return nativeFetch(input, { ...init, redirect: 'error', credentials: 'omit' });
    },
  });
  // These transports are not required by the verified local inference runtime.
  // Disabling them also prevents a new worker from escaping the fetch allowlist.
  for (const name of ['XMLHttpRequest', 'WebSocket', 'EventSource', 'WebTransport', 'Worker', 'SharedWorker']) {
    if (!(name in scope)) continue;
    Object.defineProperty(scope, name, { configurable: false, writable: false,
      value: function BlockedInferenceTransport() { blockedConnectionCalls++; throw denied(); },
    });
  }
  Object.defineProperty(scope, NETWORK_STATUS_SYMBOL, { configurable: false, writable: false,
    value: Object.freeze({ snapshot: (): WorkerNetworkStatus => ({ policy_version: 1,
      blocked_fetch_calls: blockedFetchCalls, blocked_connection_calls: blockedConnectionCalls }) }),
  });
}
