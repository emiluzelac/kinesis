/**
 * Destination consent belongs to this browser session, never to workspace JSON.
 * Only the explicit settings-save action should call authorizeAuEndpointForSession.
 * Reloading, importing, or clearing a workspace requires renewed remote consent.
 */
const authorizedEndpoints = new Set<string>();

export function parseAuEndpoint(endpoint: string): URL {
  const url = new URL(endpoint);
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('AU endpoints must use HTTP or HTTPS.');
  }
  if (url.username || url.password || url.hash) {
    throw new Error('AU endpoint URLs cannot contain credentials or fragments.');
  }
  if (!isLocalAuUrl(url) && url.protocol !== 'https:') {
    throw new Error('Remote AU endpoints must use HTTPS.');
  }
  return url;
}

export function isLocalAuUrl(url: URL): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

export function authorizeAuEndpointForSession(
  endpoint: string,
): { ok: true } | { ok: false; error: string } {
  try {
    authorizedEndpoints.add(parseAuEndpoint(endpoint).href);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Invalid AU endpoint.' };
  }
}

export function isAuEndpointAuthorized(endpoint: string): boolean {
  try {
    return authorizedEndpoints.has(parseAuEndpoint(endpoint).href);
  } catch {
    return false;
  }
}

export function revokeAuEndpointAuthorization(endpoint?: string): void {
  if (endpoint === undefined) {
    authorizedEndpoints.clear();
    return;
  }
  try {
    authorizedEndpoints.delete(parseAuEndpoint(endpoint).href);
  } catch {
    // Invalid URLs cannot have a grant.
  }
}
