import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer, preview } from 'vite';
import { launchBrowser } from './launch-browser.mjs';
import { expect } from '@playwright/test';

// Real Chromium/WebCodecs/MediaPipe integration. The source contains a synthetic
// test pattern, no human subjects. See tests/fixtures/README.md for provenance.
const production = process.argv.includes('--production');
const server = production ? await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' }) : await createServer({
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  logLevel: 'error',
});
if (!production) await server.listen();
const port = server.httpServer.address().port;
const base = `http://127.0.0.1:${port}`;
const browser = await launchBrowser();
const source = Buffer.from((await readFile(new URL('../tests/fixtures/vfr-test-pattern.webm.base64', import.meta.url), 'utf8')).trim(), 'base64');
const errors = [];
const results = [];
const record = (name, details = {}) => { results.push({ name, passed: true, ...details }); console.log(`PASS ${name}`); };
const readWorkspace = async (page) => {
  const result = await readRawStore(page, 'workspace', 'primary');
  assert.ok(result && Array.isArray(result.assets), 'No persisted workspace was published');
  return result;
};
const readRawStore = (page, store, key) => page.evaluate(({ store, key }) => new Promise((resolve, reject) => {
  const request = indexedDB.open('observable_evidence_workspace_v1');
  request.onerror = () => reject(request.error);
  request.onsuccess = () => {
    const db = request.result; const tx = db.transaction(store, 'readonly');
    const get = key === undefined ? tx.objectStore(store).getAll() : tx.objectStore(store).get(key);
    get.onsuccess = () => resolve(get.result); get.onerror = () => reject(get.error);
    tx.oncomplete = () => db.close();
  };
}), { store, key });

try {
  const page = await browser.newPage();
  page.on('pageerror', (error) => errors.push(String(error)));
  const outsideRequests = [];
  page.on('request', (request) => { if (/^https?:/.test(request.url()) && !request.url().startsWith(base)) outsideRequests.push(request.url()); });
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.getByRole('banner').getByRole('link', { name: 'Open workspace' }).click();
  await page.getByTestId('empty-workspace-state').waitFor();
  assert.equal(new URL(page.url()).pathname, '/workspace/');
  record('landing page opens the workspace');
  // Keep separate manual-import and explicit analysis coverage.
  await expect(page.getByRole('switch', { name: 'Automatic read' })).toBeChecked();
  await page.getByRole('switch', { name: 'Automatic read' }).click();
  await expect(page.getByRole('switch', { name: 'Automatic read' })).toHaveAttribute('aria-checked', 'false');
  await page.locator('input[type=file][accept="video/*"]').first().setInputFiles({ name: 'vfr-pattern.webm', mimeType: 'video/webm', buffer: source });
  await expect(page.getByRole('status').first()).toContainText('SHA-256 verified', { timeout: 30_000 });
  let state = await readWorkspace(page);
  assert.equal(state.assets.length, 1);
  assert.equal(state.assets[0].media_properties.duration_us, 400_000);
  assert.equal(state.analysis_runs[0].coverage.usable_face_us, 0);
  assert.equal(state.analysis_runs.length, 1);
  assert.equal(state.analysis_runs[0].completion_state, 'manual_coding');
  await expect(page.getByRole('button',{name:'Analyze video', exact:true})).toBeEnabled();
  await expect(page.getByTestId('analysis-progress-bar')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Face', exact:true})).toHaveCount(0);
  // A long-running workspace must be able to open other screens even after its original
  // deployment (including any deferred JavaScript files) becomes unavailable.
  if (production) await page.context().setOffline(true);
  await page.getByRole('button',{name:'View report',exact:true}).click();
  await expect(page.locator('.review-story')).toContainText('no completed analysis');
  await expect(page.locator('.review-story')).not.toContainText('No intervals were flagged');
  if (production) {
    await page.getByRole('button',{name:'Download PDF'}).click();
    await expect(page.getByText(/Could not create the PDF/)).toBeVisible();
    const download = page.waitForEvent('download');
    await page.getByText('Advanced tools and backups', {exact:true}).click();
    await page.getByRole('button',{name:'HTML',exact:true}).click();
    assert.match(await readFile(await (await download).path(),'utf8'), /no completed analysis/);
    for (const [name,heading] of [['Comparison','Compare recordings'],['Validation','Check tracking accuracy'],['Settings','Settings'],['Session review','Session review']]) {
      await page.getByRole('navigation',{name:'Main navigation'}).getByRole('link',{name,exact:true}).click();
      await expect(page.locator('main h1')).toHaveText(heading);
    }
    await page.context().setOffline(false);
    record('an open workspace keeps navigation, session review and HTML export available offline');
  }
  await page.getByRole('button',{name:'Open recording',exact:true}).click();
  await page.reload({waitUntil:'networkidle'});
  assert.equal((await readWorkspace(page)).analysis_runs.length, 1);
  assert.deepEqual(await readRawStore(page, 'analysis_checkpoints'), []);
  assert.deepEqual(await readRawStore(page, 'geometry_tracks'), []);
  const assetId = state.assets[0].asset_id;
  record('short VFR source import commits valid metadata and media with zero assumed coverage');

  await page.evaluate(() => { window.__beats = 0; window.__beatTimer = setInterval(() => window.__beats++, 10); });
  await page.getByRole('button', { name: /^(Analyze video|Run again)$/ }).click();
  await expect(page.getByRole('status').first()).toContainText('Tracking complete', { timeout: 90_000 });
  const beats = await page.evaluate(() => { clearInterval(window.__beatTimer); return window.__beats; });
  state = await readWorkspace(page);
  const firstRun = state.assets[0].current_analysis_run_id;
  const run = state.analysis_runs.find((item) => item.analysis_run_id === firstRun);
  assert.equal(run.completion_state, 'completed');
  assert.equal(run.coverage.decoded_frames, 4); assert.equal(run.coverage.processed_frames, 4);
  assert.equal(run.coverage.model_failures, 0); assert.equal(run.coverage.usable_face_us, 0);
  assert.equal(state.observations.length, 0);
  assert.equal(state.tracks.filter((track) => track.analysis_run_id === firstRun).length, 0);
  const geometry = (await readRawStore(page, 'geometry_tracks')).find((track) => track.asset_id === assetId && track.analysis_run_id === firstRun);
  assert.deepEqual(geometry.frame_timestamps_us, [0, 50_000, 200_000, 350_000]);
  assert.ok(beats > 10, `UI heartbeat stalled: ${beats}`);
  record('native decoder and verified MediaPipe worker preserve PTS without fabricating people', { beats, pts_us: geometry.frame_timestamps_us });

  const video = page.locator('video').first();
  await page.getByRole('button', { name: 'Next decoded frame', exact: true }).click();
  await expect.poll(() => video.evaluate((element) => Math.round(element.currentTime * 1_000_000))).toBe(50_000);
  await expect(page.getByTestId('viewer-timecode')).not.toContainText('Seek target', { timeout: 5000 });
  await page.getByRole('button', { name: 'Next decoded frame', exact: true }).click();
  await expect.poll(() => video.evaluate((element) => Math.round(element.currentTime * 1_000_000))).toBe(200_000);
  await expect(page.getByTestId('viewer-timecode')).not.toContainText('Seek target', { timeout: 5000 });
  await page.getByRole('button', { name: 'Previous decoded frame', exact: true }).click();
  await expect.poll(() => video.evaluate((element) => Math.round(element.currentTime * 1_000_000))).toBe(50_000);
  record('first frame-step click moves the real video and follows variable source timing');

  await page.getByRole('button', { name: /^(Analyze video|Run again)$/ }).click();
  await expect.poll(async () => (await readWorkspace(page)).analysis_runs.length, { timeout: 90_000 }).toBe(3);
  state = await readWorkspace(page);
  assert.notEqual(state.assets[0].current_analysis_run_id, firstRun);
  const oldGeometry = (await readRawStore(page, 'geometry_tracks')).find((track) => track.asset_id === assetId && track.analysis_run_id === firstRun);
  assert.deepEqual(oldGeometry, geometry);
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.getByRole('button', { name: /^(Analyze video|Run again)$/ })).toBeVisible();
  assert.equal((await readWorkspace(page)).analysis_runs.length, 3);
  record('rerun preserves prior run geometry and survives strict reload validation');

  await page.getByRole('button',{name:'Review details'}).click();
  await page.getByRole('tab', { name: 'Source', exact: true }).click();
  await page.getByRole('button', { name: 'Remove stored video', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', {name:'Remove video'}).click();
  await expect(page.getByRole('button', { name: 'Attach matching original', exact: true })).toBeVisible();
  state = await readWorkspace(page);
  assert.equal(state.assets[0].replayable, false);
  assert.equal(await readRawStore(page, 'media_blobs', assetId), undefined);
  assert.deepEqual(await readRawStore(page, 'geometry_tracks'), []);
  await page.getByRole('button', { name: 'Attach matching original', exact: true }).click();
  await page.locator('input[aria-label="Attach matching original"]').setInputFiles({ name: 'renamed-original.webm', mimeType: 'video/webm', buffer: source });
  await expect(page.getByRole('status').first()).toContainText('Matching original attached', { timeout: 30_000 });
  state = await readWorkspace(page);
  assert.equal(state.assets.length, 1); assert.equal(state.assets[0].asset_id, assetId); assert.equal(state.assets[0].replayable, true);
  record('atomic deletion removes all run geometry; SHA-256 reattachment preserves source identity');

  // Imported JSON cannot become a local or remote network authorization.
  const backup = structuredClone(state);
  backup.settings.au_provider = { ...backup.settings.au_provider, enabled: true, allow_non_localhost: true,
    endpoint_url: 'https://unexpected.example/au', provider_name: 'Injected', provider_version: '1', license_attestation: 'An imported claim is not consent.' };
  await page.locator('input[type=file][accept="application/json,.json"]').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) });
  await page.getByRole('button', { name: 'Replace workspace', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Restored 1 source', { timeout: 30_000 });
  state = await readWorkspace(page);
  assert.equal(state.settings.au_provider.enabled, false); assert.equal(state.settings.au_provider.allow_non_localhost, false);
  assert.deepEqual(outsideRequests, []);
  record('imported endpoint flags are disabled and no external request is made');
  await page.getByRole('link', {name:'Workspace', exact:true}).click();

  await page.getByRole('button', { name: /^(Analyze video|Run again)$/ }).click();
  await page.getByRole('navigation', { name: 'Main navigation', exact: true }).getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Clear local data', exact: true }).click();
  await page.getByRole('button', { name: 'Delete everything', exact: true }).click();
  await page.getByTestId('empty-workspace-state').waitFor({ timeout: 30_000 });
  state = await readWorkspace(page);
  assert.equal(state.assets.length, 0);
  for (const store of ['media_blobs', 'geometry_tracks', 'analysis_checkpoints']) assert.deepEqual(await readRawStore(page, store), []);
  record('clear drains an active worker and atomically removes sources and recovery checkpoints');

  // Existing malformed records represent the same destructive edge as a read error:
  // the hydration path must expose recovery, never write an empty replacement.
  const invalid = { schema_version: '1.1', assets: null, sentinel: 'preserve-this-record' };
  await page.evaluate((invalid) => new Promise((resolve, reject) => {
    const request = indexedDB.open('observable_evidence_workspace_v1');
    request.onsuccess = () => { const db = request.result; const tx = db.transaction('workspace', 'readwrite'); tx.objectStore('workspace').put(invalid, 'primary'); tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = () => reject(tx.error); };
  }), invalid);
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.getByRole('alert')).toContainText('Existing records have not been replaced');
  assert.deepEqual(await readRawStore(page, 'workspace', 'primary'), invalid);
  await expect(page.getByRole('button', { name: 'Import Video', exact: true })).toHaveCount(0);
  await expect(page.locator('input[type=file][multiple][accept="video/*"]')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Retry loading' })).toBeEnabled();
  const recovery = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download existing data' }).click();
  assert.deepEqual(JSON.parse(await readFile(await (await recovery).path(), 'utf8')), invalid);
  record('failed hydration preserves existing records and exposes a retry instead of overwriting');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ mode: production ? 'production' : 'development', browser: browser.version(), checks: results, page_errors: errors }, null, 2));
} finally {
  await browser.close();
  if (production) await new Promise((resolve, reject) => server.httpServer.close((error) => error ? reject(error) : resolve()));
  else await server.close();
}
