import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import languageModels from './language-models.json' with { type: 'json' };
import { PINNED_MEDIAPIPE_ASSETS as vision, VERIFIED_MODULE_RUNTIME } from './vision-assets.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = join(root, 'public');

async function download(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(90000) });
      if (!response.ok) throw Error('Asset download failed with HTTP ' + response.status);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (attempt === 3) throw new Error('Could not download ' + url, { cause: error });
      await new Promise(resolve => setTimeout(resolve, attempt * 1000));
    }
  }
}

// Cache only the bytes pinned by the application. Browsers load them from the site.
async function install(target, digest, load) {
  const valid = bytes => createHash('sha256').update(bytes).digest('hex') === digest;
  const cached = await readFile(target).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (cached && valid(cached)) return;
  const bytes = await load();
  if (!valid(bytes)) throw new Error('Asset integrity check failed for ' + basename(target));
  await mkdir(dirname(target), { recursive: true });
  const temp = target + '.' + randomUUID();
  await writeFile(temp, bytes);
  await rename(temp, target);
}

export async function prepareAssets() {
  const sdk = join(root, 'node_modules/@mediapipe/tasks-vision');
  const { version } = JSON.parse(await readFile(join(sdk, 'package.json'), 'utf8'));
  if (version !== vision.packageVersion) throw new Error('MediaPipe package version does not match asset pins.');
  for (const { path, sha256 } of Object.values(VERIFIED_MODULE_RUNTIME)) {
    await install(join(out, path), sha256, () => readFile(join(sdk, 'wasm', basename(path))));
  }
  const host = 'https://storage.googleapis.com/mediapipe-models/';
  const models = [
    ['face_landmarker/face_landmarker', vision.faceLandmarker],
    ['pose_landmarker/pose_landmarker_lite', vision.poseLandmarker],
    ['hand_landmarker/hand_landmarker', vision.handLandmarker],
  ];
  await Promise.all(models.map(([source, { path, sha256 }]) =>
    install(join(out, path), sha256, () => download(host + source + '/float16/1/' + basename(path)))));
  for (const { repo, revision, files } of Object.values(languageModels)) {
    const url = 'https://huggingface.co/' + repo + '/resolve/' + revision + '/';
    await Promise.all(files.map(({ path, sha256 }) =>
      install(join(out, 'language', sha256, path), sha256, () => download(url + path))));
  }
}
