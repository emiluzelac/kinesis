export { VERIFIED_MODULE_RUNTIME } from '../../config/vision-assets';

export async function verifyAssetBytes(bytes: ArrayBuffer, expectedSha256: string): Promise<Uint8Array<ArrayBuffer>> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const actual = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (actual !== expectedSha256) throw new Error('Model/runtime integrity check failed. Reload trusted application assets before analysis.');
  return new Uint8Array(bytes);
}

export async function fetchVerifiedAsset(asset: { path: string; sha256: string }): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(new URL(asset.path, globalThis.location.origin), {
    credentials: 'same-origin', redirect: 'error', cache: 'no-cache',
  });
  if (!response.ok) throw new Error(`Could not load local model/runtime asset: ${asset.path} (${response.status}).`);
  return verifyAssetBytes(await response.arrayBuffer(), asset.sha256);
}
