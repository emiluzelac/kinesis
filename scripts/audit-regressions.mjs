// Run with node --import=tsx after vite build. FFmpeg generates a disposable pair.
// AUDIT_INTERVIEW_CLIP optionally supplies a short visible, speaking face with decodable audio.
// AUDIT_DROPOUT_CLIP optionally supplies the controlled B1 fixture documented in the audit.
import { expect, webkit } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preview } from 'vite';
import { launchBrowser } from './launch-browser.mjs';
import { evaluationWorkspace, observationFixture, trackFixture, SECOND } from '../src/domain/evaluationFixtures.ts';
import { buildAssetReportRevision } from '../src/domain/evidenceRules.ts';
import { validateAndMigrateWorkspace } from '../src/domain/workspaceValidation.ts';

const dir = await mkdtemp(join(tmpdir(), 'kinesis-regression-'));
const pair = join(dir, 'pair.webm');
execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','testsrc2=size=480x270:rate=30','-t','2.066','-c:v','libvpx','-b:v','1M',pair]);
const sample = Buffer.from(await readFile('tests/fixtures/vfr-test-pattern.webm.base64','utf8'),'base64');
const server = await preview({ preview: {host:'127.0.0.1', port:0}, logLevel:'error' });
const base = 'http://127.0.0.1:' + server.httpServer.address().port;
const browser = await launchBrowser({args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
const errors = [];
const btn = (p, name) => ['Workspace', 'Session review', 'Settings', 'Comparison', 'Live camera', 'Validation'].includes(name)
  ? p.getByRole('navigation', {name:'Main navigation'}).getByRole('link', {name, exact:true})
  : p.getByRole('button',{name, exact:typeof name === 'string'});
const load = async (ctx, width=1440) => {
  const p = await (ctx ?? await browser.newContext()).newPage();
  p.setDefaultTimeout(8000);
  p.on('pageerror', e => errors.push(String(e)));
  await p.setViewportSize({ width, height: width===390 ? 844 : 1000 });
  await p.goto(base + '/workspace/',{waitUntil:'networkidle'});
  await p.getByTestId('empty-workspace-state').waitFor();
  // Keep separate manual-import and explicit analysis coverage.
  if (await p.getByRole('switch', { name: 'Automatic read' }).isChecked()) await p.getByRole('switch', { name: 'Automatic read' }).click();
  await expect(p.getByRole('switch', { name: 'Automatic read' })).toHaveAttribute('aria-checked', 'false');
  return p;
};
const status = p => p.getByRole('status').first();
const upload = (p,file) => p.locator('input[accept="video/*"]').first().setInputFiles(file);
const restore = async (p, ws) => {
  await p.locator('input[accept="application/json,.json"]').last().setInputFiles({
    name:'restore.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(ws))});
  await btn(p,'Replace workspace').waitFor();
};
const raw = (p, store='workspace', key='primary') => p.evaluate(({store,key})=>new Promise((resolve,reject)=>{
  const open = indexedDB.open('observable_evidence_workspace_v1');
  open.onsuccess = () => {
    const db=open.result, tx=db.transaction(store), os=tx.objectStore(store);
    const req=key===null ? os.getAllKeys() : os.get(key);
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
    tx.oncomplete=()=>db.close();
  };
}),{store,key});
const current = async p => {
  const result = validateAndMigrateWorkspace(await raw(p),{source:'storage'});
  if (!result.ok) throw new Error(result.error);
  return result.workspace;
};
const run = async p => {
  await btn(p,'Analyze video').click();
  await expect(status(p)).toContainText('Tracking complete',{timeout:60000});
};
const pass = text => console.log('PASS',text);
try {
  {
    const dense=await load();
    const ws=evaluationWorkspace();
    ws.assets[0].filename='Long interview recording with a full name and several parts '.repeat(3)+'01.mp4';
    ws.assets[1].filename='A-second-recording-with-a-very-long-name-that-also-contains-an-excerpt.webm';
    ws.observations=Array.from({length:207},(_,i)=>observationFixture('dense-'+i,'a','track-a','automated_measurement',i*250000,i*250000+100000));
    await restore(dense,ws);
    await btn(dense,'Replace workspace').click();
    await expect(status(dense)).toContainText('Restored 2');
    const picker=btn(dense,/^Current recording/);
    await picker.click();
    await expect(dense.getByRole('option')).toHaveCount(2);
    await dense.keyboard.press('End');
    await dense.keyboard.press('Enter');
    await expect(picker).toContainText(ws.assets[1].filename);
    await picker.click();
    await dense.keyboard.press('Home');
    await dense.keyboard.press('Enter');
    await btn(dense,'Review details').click();
    const timeline=dense.locator('.evidence-browser');
    await expect(timeline.locator('.interval-list button')).toHaveCount(6);
    await expect(timeline.locator('.evidence-strip').first().locator('i')).toHaveCount(207);
    for(const width of [1440,820,390,320]){
      await dense.setViewportSize({width,height:844});
      await expect.poll(()=>timeline.evaluate(el=>el.scrollWidth<=el.clientWidth && el.clientHeight<1100)).toBe(true);
    }
    await timeline.getByRole('button',{name:'Next',exact:true}).click();
    await expect(timeline).toContainText('2 / 35');
    await timeline.locator('.interval-list button').first().click();
    await expect(timeline.locator('.interval-list button').first()).toHaveAttribute('aria-pressed','true');
    await expect(timeline.getByRole('slider')).toHaveValue('1500000');
    await dense.context().close();
    pass('207 events fit one timeline and six rows, with keyboard recording selection and exact replay timing');
  }
  {
    const file = join(dir,'unsupported.mov');
    execFileSync('ffmpeg',['-v','error','-i',pair,'-c:v','prores_ks','-an',file]);
    const page = await load();
    await upload(page,file);
    await expect(status(page)).toContainText('could not play');
    expect((await raw(page))?.assets??[]).toHaveLength(0);
    expect(await raw(page,'media_blobs',null)).toHaveLength(0);
    await page.context().close();
    pass('A MOV with an unsupported video codec never enters the workspace');
  }
  for (const ms of [7,24]) {
    const file = join(dir,'shift-'+ms+'.webm');
    execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=240x160:rate=10:duration=1',
      '-f','lavfi','-i','sine=d=1','-af','aresample=48000','-c:v','libvpx','-c:a','libopus',
      '-output_ts_offset',String(ms/1000),file]);
    const page=await load();
    await upload(page,file);
    await expect(status(page)).toContainText('SHA-256 verified');
    await run(page);
    const asset=(await current(page)).assets[0];
    expect(asset.media_properties.presentation_origin_us).toBe(ms*1000);
    expect(asset.media_properties.duration_us).toBe(1000000);
    const geometry=await raw(page,'geometry_tracks',[asset.asset_id,asset.current_analysis_run_id]);
    expect(geometry.frame_timestamps_us).toEqual(Array.from({length:10},(_,i)=>i*100000));
    expect(geometry.soundtrack.bins[0].start_us).toBe(0);
    await page.reload({waitUntil:'networkidle'});
    await btn(page,'Next decoded frame').click();
    await expect.poll(()=>page.locator('video').first().evaluate(v=>Math.round(v.currentTime*1000))).toBe(ms+100);
    await expect(page.getByTestId('viewer-timecode')).toContainText('00:00:00.100');
    await page.context().close();
    pass('WebM '+ms+' ms lead-in aligns audio, frame stepping and saved video after reload');
  }
  if (process.env.AUDIT_INTERVIEW_CLIP) {
    const recording=await load();
    await recording.getByRole('switch',{name:'Automatic read'}).click();
    await upload(recording,process.env.AUDIT_INTERVIEW_CLIP);
    await expect(status(recording)).toContainText('Tracking complete',{timeout:120000});
    const active=(await current(recording)).analysis_runs.at(-1);
    expect(active.voice.status).toBe('measured');
    expect(active.voice.speech_us).toBeGreaterThan(0);
    expect(active.coverage.processed_frames).toBeGreaterThan(1);
    const canvas=recording.getByTestId('geometry-overlay-canvas');
    const ink=()=>canvas.evaluate(el=>el.getContext('2d').getImageData(0,0,el.width,el.height).data.some(v=>v!==0));
    await expect.poll(ink).toBe(true);
    for (const layer of ['Body','Hands','Face','Frame']) await btn(recording,layer).click();
    await expect.poll(ink).toBe(false);
    await btn(recording,'Face').click();
    await expect.poll(ink).toBe(true);
    await btn(recording,'Voice').click();
    await expect(recording.getByTestId('voice-widget')).toHaveCount(0);
    await expect(recording.locator('video')).toHaveJSProperty('muted',false);
    await btn(recording,'Voice').click();
    await btn(recording,'Mute').click();
    await expect(recording.locator('video')).toHaveJSProperty('muted',true);
    await btn(recording,'Unmute').click();
    await btn(recording,'Hide readings').click();
    await btn(recording,'Show readings').click();
    await btn(recording,'Collapse navigation').click();
    await btn(recording,'Expand navigation').click();
    await btn(recording,'Focus').click();
    await expect(recording.getByTestId('voice-widget')).not.toBeVisible();
    await recording.keyboard.press('Escape');
    await expect(recording.getByTestId('voice-widget')).toBeVisible();
    await btn(recording,'Layers').click();
    const overlays=recording.getByRole('switch',{name:'Tracking overlay'});
    await overlays.click();
    await expect.poll(ink).toBe(false);
    await overlays.click();
    await recording.keyboard.press('Escape');
    // A paused browser may keep a media range request open. Wait for the
    // restored track to paint instead of waiting for the network to go idle.
    await recording.reload({waitUntil:'domcontentloaded',timeout:30000});
    await expect.poll(ink,{timeout:30000}).toBe(true);
    await btn(recording,'View report').click();
    const download=recording.waitForEvent('download');
    await btn(recording,'Download PDF').click();
    const pdf=await readFile(await (await download).path());
    expect(pdf.subarray(0,5).toString()).toBe('%PDF-');
    const htmlDownload=recording.waitForEvent('download');
    await recording.getByText('Advanced tools and backups', {exact:true}).click();
    await btn(recording,'HTML').click();
    await recording.getByText('All measurements and movement', {exact:true}).click();
    const html=await readFile(await (await htmlDownload).path(),'utf8');
    expect(html).toContain('doi.org/10.1177/1529100619832930');
    const example=recording.locator('article').filter({hasText:'Head position'}).first();
    await expect(example).toContainText('What Kinesis measured');
    await expect(recording.locator('.track-coverage').first()).toContainText('Shoulders');
    expect(html).toContain('Time visible enough to measure');
    expect(html).toContain('The head pointed');
    expect(html).toContain('Track T1');
    const time=(await example.innerText()).match(/At (\d+):(\d+\.\d+)/);
    const t=(Number(time[1])*60+Number(time[2]))*1e6;
    await example.getByRole('button',{name:'View moment'}).click();
    const cursor=recording.getByRole('slider',{name:'Seek recording'});
    await expect.poll(async()=>Math.abs(Number(await cursor.inputValue())-t)).toBeLessThan(100001);
    await expect.poll(ink).toBe(true);
    await recording.context().close();
    pass('Automatic tracking, speech, overlay controls, reload, contextual replay, HTML and PDF');
  }
  if (process.env.AUDIT_WEBKIT) {
    const wk = await webkit.launchPersistentContext(join(dir, 'webkit'), {headless:true});
    try {
      const page = await load(wk);
      await upload(page, {name:'webkit.webm', mimeType:'video/webm', buffer:sample});
      await run(page);
      await page.reload({waitUntil:'networkidle'});
      await btn(page, 'Run again').waitFor();
      const [key] = await raw(page, 'media_blobs', null);
      const original = await page.evaluate(async id => {
        const request = req => new Promise((resolve,reject)=>{
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const db = await request(indexedDB.open('observable_evidence_workspace_v1'));
        const file = await request(db.transaction('media_blobs').objectStore('media_blobs').get(id));
        db.close();
        return Array.from(new Uint8Array(await file.arrayBuffer()));
      }, key);
      expect(Buffer.from(original)).toEqual(sample);
      pass('M16 persistent WebKit stores the original bytes, analyzes and reloads');
    } finally {
      await wk.close();
    }
  }
  if (process.env.AUDIT_DROPOUT_CLIP) {
    const p=await load();
    await upload(p, process.env.AUDIT_DROPOUT_CLIP);
    await run(p);
    await p.reload({waitUntil:'networkidle'});
    const ws=await current(p);
    expect(ws.analysis_runs.at(-1).completion_state).toBe('completed');
    expect(ws.analysis_runs.at(-1).coverage.processed_frames).toBe(6);
    expect(ws.tracks.some(t=>t.analysis_run_id===ws.analysis_runs.at(-1).analysis_run_id)).toBe(true);
    expect(await raw(p,'analysis_checkpoints',null)).toEqual([]);
    pass('B1 dropout clip completed and survived reload');
    await p.context().close();
  }
  const stopped = await load();
  await upload(stopped,{name:'cancel.webm',mimeType:'video/webm',buffer:sample});
  await btn(stopped,'Review details').click();
  await btn(stopped,'Show player').click();
  await stopped.locator('video').evaluate(el => {el.currentTime = .2;});
  await expect(stopped.getByTestId('viewer-timecode')).toContainText('00:00:00.200');
  await btn(stopped,'Mark cut').click();
  await expect(status(stopped)).toContainText('Cut saved');
  expect((await current(stopped)).assets[0].manual_cut_timestamps_us).toEqual([200000]);
  expect((await current(stopped)).analysis_runs.map(r=>r.completion_state)).toEqual(['manual_coding']);
  await expect(stopped.getByTestId('analysis-progress-bar')).toHaveCount(0);
  await btn(stopped,'Workspace').click();
  pass('Marking a cut only records the time for the next requested analysis');
  await btn(stopped,'Analyze video').click();
  await stopped.getByTestId('analysis-progress-bar').waitFor();
  await btn(stopped,'Stop analysis').click();
  await expect(btn(stopped,'Restart analysis')).toBeEnabled({timeout:30000});
  expect((await current(stopped)).analysis_runs.at(-1).completion_state).toBe('incomplete');
  await btn(stopped,'Restart analysis').click();
  await btn(stopped,'View report').click();
  await stopped.locator('.review-running').waitFor();
  await expect(stopped.locator('.review-summary')).toHaveCount(0);
  await stopped.getByText('All measurements and movement', {exact:true}).click({timeout:45000});
  await stopped.locator('.review-summary').waitFor({timeout:45000});
  await expect(stopped.locator('.review-running')).toHaveCount(0);
  expect((await current(stopped)).analysis_runs.at(-1).completion_state).toBe('completed');
  expect(await raw(stopped,'analysis_checkpoints',null)).toEqual([]);
  pass('Stopping, restarting and viewing a running session preserves the last saved result until completion');
  await stopped.context().close();

  const beyond = await load(undefined, 390);
  const extended = join(dir, 'over-thirty-minutes.webm');
  execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','color=size=64x64:rate=1:duration=1802',
    '-f','lavfi','-i','sine=frequency=400:duration=4','-c:v','libvpx','-deadline','realtime','-c:a','libopus',extended]);
  await upload(beyond, extended);
  await expect(status(beyond)).toContainText('30-minute limit', {timeout:20000});
  await expect(btn(beyond, 'Analyze video')).toHaveCount(0);
  await expect(btn(beyond, 'Track from here')).toBeEnabled();
  await btn(beyond, 'Create audio report').click();
  await expect(status(beyond)).toContainText('Audio analysis complete', {timeout:60000});
  const measured = (await current(beyond)).analysis_runs.at(-1).voice.measured_us;
  expect(measured).toBeGreaterThan(3_700_000);
  expect(measured).toBeLessThanOrEqual(4_100_000);
  await expect(btn(beyond, 'Voice')).toBeVisible();
  await expect(btn(beyond, 'Face')).toHaveCount(0);
  await expect(beyond.getByTestId('movement-widget')).toHaveCount(0);
  await expect(beyond.getByTestId('voice-widget')).toBeVisible();
  await btn(beyond, 'Layers').click();
  await expect(beyond.getByRole('switch', {name:'Tracking overlay'})).toHaveCount(0);
  expect(await beyond.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await beyond.context().close();
  pass('Recordings above the duration limit keep audio and excerpt controls on mobile');

  const long = await load();
  const overBudget = join(dir, 'over-budget.webm');
  execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','color=size=64x64:rate=30','-frames:v','9001','-c:v','libvpx','-deadline','realtime',overBudget]);
  await upload(long, overBudget);
  await expect(status(long)).toContainText('SHA-256 verified', {timeout:20000});
  await btn(long,'Review details').click();
  // Deliver the initial presented-frame callback late, after the user has scrubbed to the tail.
  await long.evaluate(() => {
    const proto = HTMLVideoElement.prototype;
    const native = proto.requestVideoFrameCallback;
    proto.requestVideoFrameCallback = function(callback) {
      proto.requestVideoFrameCallback = native;
      return native.call(this, (now, meta) => {
        window.deliverFirstFrame = () => callback(now, meta);
      });
    };
  });
  await btn(long,'Show player').click();
  await long.waitForFunction(() => typeof window.deliverFirstFrame === 'function');
  await expect(btn(long,'Track from here')).toBeEnabled();
  await expect(status(long)).toContainText('full recording');
  await expect(btn(long,'Track one person')).toBeEnabled();
  await expect(btn(long,'Analyze video')).toBeEnabled();
  await expect(btn(long,'Add note')).toBeEnabled();
  expect(await raw(long, 'analysis_checkpoints', null)).toEqual([]);
  pass('M8 manual mode offers full tracking and a short excerpt beyond 9,000 frames');
  // Exercise actual production conversion on a short tail of the synthetic source.
  await long.getByRole('slider',{name:'Seek recording'}).evaluate(slider=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(slider,Number(slider.max)-800000);
    slider.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await expect(long.getByRole('slider',{name:'Seek recording'})).toHaveAttribute('aria-valuetext',/^04:59/);
  await long.waitForFunction(() => {
    const video = document.querySelector('video');
    return !video.seeking && video.currentTime > 299;
  });
  await long.evaluate(() => window.deliverFirstFrame());
  await long.evaluate(() => new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await expect(long.getByRole('slider',{name:'Seek recording'})).toHaveAttribute('aria-valuetext',/^04:59/);
  await btn(long,'Track from here').click();
  await expect(status(long)).toContainText('Tracking complete',{timeout:60000});
  const excerpts=await current(long);
  expect(excerpts.assets).toHaveLength(2);
  const parent=excerpts.assets.find(a=>a.filename==='over-budget.webm');
  const excerpt=excerpts.assets.find(a=>a.asset_id!==parent.asset_id);
  expect(excerpts.relationships.some(r=>r.relation_type==='excerpt' &&
    r.source_asset_id===parent.asset_id && r.target_asset_id===excerpt.asset_id)).toBe(true);
  expect(parent.content_hash).not.toBe(excerpt.content_hash);
  expect(excerpt.filename).toContain('excerpt from 299.');
  expect(excerpt.media_properties.duration_us).toBeLessThan(1_000_000);
  expect(excerpts.analysis_runs.find(r=>r.asset_id===excerpt.asset_id && r.completion_state==='completed').voice.status).toBe('missing');
  await long.context().close();
  pass('Playback cursor produces a linked local excerpt with independent tracking and no inferred speech');

  const box = await load();
  await upload(box, pair);
  await expect(status(box)).toContainText('SHA-256 verified');
  const ws = await current(box);
  const {assets:[item], shots:[shot], tracks:[track], analysis_runs:[analysis]} = ws;
  const obs = observationFixture('box', item.asset_id, track.track_id, 'human_annotation', 500000, 750000);
  obs.shot_id = shot.shot_id;
  obs.analysis_run_id = analysis.analysis_run_id;
  Object.assign(obs.evidence_refs[0], {source_hash:item.content_hash, analysis_run_id:analysis.analysis_run_id,
    crop_box:{x:.1,y:.1,w:.4,h:.4}});
  ws.observations = [obs];
  ws.tracks.push({...track, track_id:'second', local_label:'Second person'});
  await restore(box, ws);
  await btn(box,'Replace workspace').click();
  await expect(status(box)).toContainText('Restored 1');
  await btn(box,'Review details').click();
  await btn(box,/^Inspect Head turn direction at/i).click();
  await btn(box,'Show player').click();
  await box.locator('video').evaluate(el=>{el.currentTime=1;});
  await box.waitForFunction(()=>document.querySelector('video')?.currentTime >= 1 && !document.querySelector('video')?.seeking);
  await expect.poll(()=>box.getByTestId('geometry-overlay-canvas').evaluate(el=>
    el.getContext('2d').getImageData(0,0,el.width,el.height).data.some(v=>v!==0))).toBe(false);
  await box.getByRole('tab',{name:'Source',exact:true}).click();
  await btn(box,'Remove stored video').click();
  await box.getByRole('alertdialog').getByRole('button',{name:'Cancel'}).click();
  expect(await raw(box,'media_blobs',null)).toHaveLength(1);
  // Give the two visible tracks distinct coefficients in the same synthetic frame.
  const geometry = {
    asset_id:item.asset_id, source_hash:item.content_hash, analysis_run_id:analysis.analysis_run_id,
    provider_version:'fixture', frame_timestamps_us:[0], samples:[{
      timestamp_us:0, frame_duration_us:33333, timestamp_provenance:'decoded_pts', sample_status:'processed',
      shot_id:shot.shot_id, persons:ws.tracks.map(({track_id,color_hex},i)=>({
        track_id, color_hex, person_box:{x:.1+.4*i,y:.1,w:.2,h:.6},
        mediapipe_blendshapes: i===0 ? {scoreFirst:.21} : {scoreSecond:.89}
      }))
    }]
  };
  await box.evaluate(g=>new Promise((resolve,reject)=>{
    const open = indexedDB.open('observable_evidence_workspace_v1');
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('geometry_tracks','readwrite');
      tx.objectStore('geometry_tracks').put(g,[g.asset_id,g.analysis_run_id]);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
  }),geometry);
  await box.reload({waitUntil:'networkidle'});
  await expect(box).toHaveURL(/\/session-review\/details\/$/);
  await btn(box,'Show player').click();
  // A refresh now retains the selected observation. The synthetic sample is at zero.
  await expect(box.getByRole('button',{name:/^Inspect Head turn direction at/i})).toHaveAttribute('aria-pressed','true');
  await box.getByRole('slider',{name:'Timeline scrubber'}).press('Home');
  await expect(box.getByTestId('viewer-timecode')).toContainText('00:00:00.000');
  await box.getByText('Frame and tracking data').click();
  await btn(box,/Inspect Raw Blendshapes/).click();
  await expect(box.getByText('scoreFirst')).toBeVisible();
  await box.getByRole('checkbox',{name:'Show '+track.local_label,exact:true}).click();
  await expect(box.getByText('scoreFirst')).toHaveCount(0);
  await expect(box.getByText('scoreSecond')).toBeVisible();
  await box.getByRole('checkbox',{name:'Show Second person'}).click();
  await expect(box.getByText('scoreSecond')).toHaveCount(0);
  await box.context().close();
  pass('M13 two distinct face coefficient sets follow the person filter');
  pass('H8/M11 no stale evidence crop outside the interval and deletion cancellation preserves the original');

  const ctx=await browser.newContext();
  const a=await load(ctx), stale=await load(ctx);
  await upload(a,pair);
  await expect(status(a)).toContainText('SHA-256 verified');
  await expect(btn(stale,'Reload workspace')).toBeVisible();
  await upload(stale, {name:'stale.webm',mimeType:'video/webm',buffer:sample});
  await expect(btn(stale,'Download unsaved metadata')).toBeVisible();
  expect((await current(a)).assets.map(x=>x.filename)).toEqual(['pair.webm']);
  expect(await raw(a,'media_blobs',null)).toHaveLength(1);
  await stale.close();
  pass('B2 conflicting tab cannot overwrite the source');
  await btn(a,'Play playback').click();
  await a.waitForTimeout(200);
  await btn(a,'Add note').click();
  const start = a.locator('#obs-start-sec');
  const t0 = await start.inputValue();
  await a.waitForTimeout(350);
  expect(await start.inputValue()).toBe(t0);
  await start.fill('0.033333');
  expect(await start.evaluate(el=>el.checkValidity())).toBe(true);
  await a.locator('#obs-desc').fill('Discard this draft');
  await btn(a,'Cancel').click();
  await upload(a,pair);
  await expect(status(a)).toContainText('bytes match');
  await btn(a,'Add note').click();
  await expect(a.locator('#obs-desc')).toHaveValue('');
  await btn(a,'Cancel').click();
  pass('H9/H10 stable time, precise input and isolated annotation drafts');
  await btn(a,'Comparison').click();
  const dual = a.locator('video');
  await expect(dual).toHaveCount(2);
  for (let i=0;i<2;i++) {
    await btn(a,'Play together').click();
    await a.waitForTimeout(620);
    const clocks = await dual.evaluateAll(els=>els.map(el=>({t:el.currentTime,paused:el.paused})));
    console.log('Paired clocks',clocks);
    expect(clocks.every(c=>!c.paused && c.t>0.45)).toBe(true);
    expect(Math.abs(clocks[0].t-clocks[1].t)).toBeLessThan(.15);
    await dual.nth(i).evaluate(el=>el.pause());
    await expect(btn(a,'Play together')).toBeVisible();
    expect(await dual.evaluateAll(els=>els.every(el=>el.paused))).toBe(true);
  }
  pass('H3 synchronized clocks advance and native pause stops both');
  await restore(a,evaluationWorkspace());
  await btn(a,'Cancel').click();
  expect(await raw(a,'media_blobs',null)).toHaveLength(2);
  await restore(a,evaluationWorkspace());
  await btn(a,'Replace workspace').click();
  await expect(status(a)).toContainText('Restored 2');
  expect(await raw(a,'media_blobs',null)).toEqual([]);
  expect((await current(a)).observations[0].evidence_refs[0].replay_available).toBe(false);
  await btn(a,'Workspace').click();
  await expect(a.getByText('Original upload missing')).toBeVisible();
  await btn(a,'Review details').click();
  await btn(a,/^Inspect Head turn direction at/i).click();
  await a.locator('#reviewer-input').fill('tester');
  await expect(btn(a,'Confirm')).toBeDisabled();
  pass('H1/H2/M1 canceled replacement, confirmed cleanup and missing media');
  await a.evaluate(() => {
    window.filesWritten = {};
    window.showDirectoryPicker = async () => ({
      name:'ephemeral test', getFileHandle: async name => ({
        createWritable:async () => ({write:async text=>{window.filesWritten[name]=text;}, close:async()=>{}})
      })
    });
  });
  await btn(a,'Session review').click();
  const other = JSON.parse(JSON.stringify(evaluationWorkspace()).replaceAll('subject-A','new-subject').replaceAll('event-a','new-event'));
  const guest = trackFixture('guest','a',SECOND,16*SECOND);
  guest.local_label='Guest track';
  guest.usable_intervals=guest.usable_intervals.filter(iv=>iv.region!=='hands');
  guest.head_sample={at_us:3*SECOND,yaw_deg:22,speech:null};
  guest.head_direction_us={left:0,forward:0,right:15*SECOND};
  other.tracks.push(guest);
  other.observations.push({...observationFixture('guest-nods','a',guest.track_id),event_definition_id:'head_nod:v1',units:'cycles',value:2});
  other.assets[0].replayable = false;
  const oldReport = buildAssetReportRevision(other, 'a', 'Saved with missing media');
  oldReport.invalidated_by_change = 'Evidence or source metadata changed';
  other.report_revisions = [oldReport];
  await restore(a,other);
  await btn(a,'Replace workspace').click();
  await expect(a.locator('#gen-subj-rep')).toHaveValue('new-subject');
  const story = a.locator('.review-notices');
  await expect(story).toBeVisible();
  await expect(story.getByText('Earlier version', { exact: true })).toHaveCount(1);
  await expect(story.getByText('Playback limited', { exact: true })).toHaveCount(1);
  await expect(story).not.toContainText(oldReport.invalidated_by_change);
  const notices = story.locator('.review-notice');
  await expect(notices).toHaveCount(2);
  const spacing = await notices.evaluateAll(([version, playback]) =>
    playback.getBoundingClientRect().top - version.getBoundingClientRect().bottom);
  expect(spacing).toBeGreaterThanOrEqual(12);
  await btn(a,'Update review').click();
  await expect(story.getByText('Earlier version', {exact:true})).toHaveCount(0);
  await expect(story.getByText('Playback limited', {exact:true})).toHaveCount(1);
  pass('Changed review and missing original have separate notices and can be updated independently');
  await a.getByText('Advanced tools and backups',{exact:true}).click();
  await btn(a,'Review person').click();
  await expect(a.locator('.review-story')).toContainText('Subject A');
  await expect(a.locator('.review-story')).not.toContainText('Guest track');
  await expect(a.locator('.review-story')).not.toContainText('2 times');
  await expect(a.locator('.review-story .track-coverage')).toHaveCount(2);
  await expect.poll(async()=> (await current(a)).report_revisions.at(-1)?.scope_id).toBe('new-subject');
  await btn(a,'Review event').click();
  await expect(a.locator('.review-story .track-coverage')).toHaveCount(2);
  await expect(a.locator('.review-story')).toContainText('Guest track');
  await expect(a.locator('.review-story')).toContainText('right side of the image throughout the 15.0 s');
  await expect(a.locator('.review-story')).toContainText('2 times');
  await expect(a.locator('.review-story .track-coverage').last()).toContainText('No data');
  await expect.poll(async()=> (await current(a)).report_revisions.at(-1)?.scope_id).toBe('new-event');
  pass('M2 restored report selectors use only replacement IDs');
  for (let count=1;count<=2;count++) {
    await btn(a,'Save selected report to folder').click();
    await expect.poll(()=>a.evaluate(()=>Object.keys(window.filesWritten).length)).toBe(3*count);
  }
  expect(await a.evaluate(()=>Object.values(window.filesWritten).some(t=>t.includes('observable_evidence_workspace')))).toBe(false);
  await a.evaluate(()=>{
    let count = 0;
    window.showDirectoryPicker = async () => ({
      name:'ephemeral test', getFileHandle: async name => ({
        createWritable:async () => ({
          write:async () => {if (++count > 1) throw new Error('Device unavailable');},
          close:async () => {window.firstSaved = name;}
        })
      })
    });
  });
  await btn(a,'Save selected report to folder').click();
  await expect(a.getByText(/Device unavailable.*Completed files/)).toContainText(await a.evaluate(()=>window.firstSaved));
  pass('M15 scoped files have unique names and partial failures list completed files');
  await btn(a,'Settings').click();
  await a.getByText(/Optional facial analysis service/).click();
  await a.getByRole('switch', {name: 'Enable facial analysis service'}).click();
  await a.locator('#au-endpoint').fill('https://first.invalid/au');
  const consent = a.getByRole('checkbox',{name:/Allow this exact remote/});
  await consent.click();
  await a.locator('#au-endpoint').fill('https://second.invalid/au');
  await expect(consent).not.toBeChecked();
  await a.locator('#au-provider-name').fill('Simulated');
  await a.locator('#au-provider-ver').fill('1');
  await a.locator('#au-license').fill('Simulated license fixture');
  await consent.click();
  await btn(a,'Save service settings').click();
  await expect(a.getByText(/Saved and authorized this session/)).toBeVisible();
  await a.reload({waitUntil:'networkidle'});
  await btn(a,'Settings').click();
  await a.getByText(/Optional facial analysis service/).click();
  await expect(consent).not.toBeChecked();
  pass('M6 consent reset on destination change and page reload');
  await ctx.close();

  const m=await load(undefined,390);
  await upload(m,{name:'pattern.webm',mimeType:'video/webm',buffer:sample});
  await run(m);
  await m.setViewportSize({width:320,height:740});
  for (const label of ['Face','Layers','Focus','Review details','View report']) {
    const box=await btn(m,label).boundingBox();
    expect(box && box.x>=0 && box.x+box.width<=320).toBe(true);
  }
  await m.setViewportSize({width:390,height:844});
  await btn(m,'Review details').click();
  const ruler = m.getByRole('slider',{name:'Timeline scrubber'});
  const bounds = await ruler.evaluate(el => {
    const lane=el.closest('.evidence-scale').querySelector('.evidence-strip');
    return [el,lane].map(x=>{
      const r=x.getBoundingClientRect();return [r.left,r.right];
    });
  });
  expect(bounds[0]).toEqual(bounds[1]);
  expect(Math.max(...bounds.flat())).toBeLessThanOrEqual(390);
  await btn(m,'Add note').click();
  await expect(m.locator('#obs-track-select')).toHaveValue('');
  await m.locator('#obs-value-input').fill('2');
  await m.locator('#obs-desc').fill('Two observed cycles');
  await btn(m,'Save note').click();
  await expect(m.getByRole('dialog')).toHaveCount(0);
  await expect(m.getByRole('checkbox',{name:/Show Manual track/})).toBeChecked();
  await m.getByRole('checkbox',{name:/Show Manual track/}).click();
  await expect(m.getByRole('checkbox',{name:/Show Manual track/})).not.toBeChecked();
  await btn(m,'Show all').click();
  await btn(m,/^Inspect Head nod sequence at/i).click();
  await m.locator('#reviewer-input').fill('tester');
  await expect(btn(m,'Confirm')).toBeDisabled();
  await m.getByRole('checkbox',{name:/I inspected/}).click();
  await m.locator('#review-note-input').fill('Verified the selected interval');
  await m.evaluate(()=>{
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(...args){
      if(this.name==='workspace'){
        IDBObjectStore.prototype.put=put;
        throw new DOMException('Controlled storage failure','QuotaExceededError');
      }
      return put.apply(this,args);
    };
  });
  await btn(m,'Confirm').click();
  await expect(m.getByText(/Review not saved/)).toBeVisible();
  await expect(m.locator('#review-note-input')).toHaveValue('Verified the selected interval');
  expect((await current(m)).reviews).toHaveLength(0);
  await btn(m,'Confirm').click();
  await expect.poll(async()=> (await current(m)).reviews.length).toBe(1);
  await m.reload({waitUntil:'networkidle'});
  expect((await current(m)).observations[0].review_status).toBe('confirmed');
  pass('M3/M4/M9/M10/M13/H2 narrow layout, manual track, filters and attested review');
  await btn(m,'Session review').click();
  await m.getByText('All measurements and movement', {exact:true}).click();
  await btn(m,'Go to interval').first().click();
  await expect(m.locator('#reviewer-input')).toBeVisible();
  await expect(m.locator('video')).toHaveCount(0);
  await btn(m,'Show player').click();
  await expect(m.locator('video')).toBeVisible();
  const time = await m.getByTestId('viewer-timecode').boundingBox();
  expect(time.x + time.width).toBeLessThanOrEqual(390);
  pass('H10/M12 review draft survives quota error and report navigation selects the interval');
  await m.context().close();

  const live=await load();
  await btn(live,'Start camera').click();
  for (const sw of await live.getByRole('switch').all()) await expect(sw).not.toBeChecked();
  await btn(live,'Start recording').click();
  await btn(live,'Mark moment').waitFor();
  await live.goBack();
  const leave = live.getByRole('alertdialog');
  await leave.getByRole('button',{name:'Keep session'}).click();
  await expect(live).toHaveURL(/\/live-camera\/$/);
  await expect(btn(live,'Mark moment')).toBeVisible();
  await live.waitForTimeout(1100);
  await btn(live,'Mark moment').click();
  await btn(live,'Stop and save').click();
  await expect(btn(live,'Analyze video').or(btn(live,'Download original'))).toBeVisible();
  if (await btn(live,'Analyze video').isVisible()) await btn(live,'Review details').click();
  expect((await current(live)).analysis_runs.every(run=>run.provider_id==='live-capture-provisional')).toBe(true);
  await expect(btn(live,'Download original')).toBeVisible();
  const download = live.waitForEvent('download');
  await btn(live,'Download original').click();
  const bytes=await readFile(await (await download).path());
  expect(bytes.length).toBeGreaterThan(1000);
  expect(await raw(live,'media_blobs',null)).toHaveLength(1);
  await expect(live.getByRole('region',{name:'Provisional live point notes'})).toContainText(/head nod/i);
  pass('B3/M5 recorded camera original downloaded with its live note retained');
  const liveNotes = live.getByRole('region', { name: 'Provisional live point notes' });
  await liveNotes.getByRole('button', { name: 'Delete note' }).click();
  await live.getByRole('alertdialog').getByRole('button', { name: 'Delete note' }).click();
  await expect(liveNotes).toHaveCount(0);
  expect((await current(live)).assets[0].live_markers).toHaveLength(0);
  expect(await raw(live,'media_blobs',null)).toHaveLength(1);
  pass('Deleting the manual camera note preserves the recording');
  const unsaved = await load();
  await btn(unsaved,'Start camera').click();
  for (const sw of await unsaved.getByRole('switch').all()) if (await sw.getAttribute('aria-checked')==='true') await sw.click();
  await btn(unsaved,'Start recording').click();
  await btn(unsaved,'Mark moment').waitFor();
  await btn(unsaved,'Close camera').click();
  await unsaved.keyboard.press('Escape');
  await expect(btn(unsaved,'Mark moment')).toBeVisible();
  await unsaved.goBack();
  await unsaved.getByRole('alertdialog').getByRole('button',{name:'Discard session'}).click();
  await expect(unsaved).toHaveURL(/\/workspace\/$/);
  await expect(unsaved.getByTestId('empty-workspace-state')).toBeVisible();
  expect(await raw(unsaved,'media_blobs',null)).toHaveLength(0);
  await unsaved.context().close();
  pass('Camera Back and Cancel prompt in app, Keep preserves capture and Discard saves no file');
  // Deterministically substitute finalized bytes with a positive origin.
  // All subsequent probing, persistence, reload and download are production paths.
  const offset = await load();
  const origin = await readFile('src/services/fixtures/offset-origin.webm.base64','utf8');
  const useCameraBytes = (page, bytes) => page.evaluate(base64=>{
    const data = Uint8Array.from(atob(base64), c=>c.charCodeAt(0));
    window.MediaRecorder = class extends EventTarget {
      static isTypeSupported(){return true;}
      state='inactive';
      mimeType='video/webm';
      start(){this.state='recording';}
      stop(){
        this.state='inactive';
        this.ondataavailable({data:new Blob([data],{type:this.mimeType})});
        this.dispatchEvent(new Event('stop'));
      }
    };
  },bytes);
  const optedIn = await load();
  await useCameraBytes(optedIn,sample.toString('base64'));
  await btn(optedIn,'Start camera').click();
  await optedIn.getByRole('switch',{name:'Analyze after recording'}).click();
  await expect(optedIn.getByRole('switch',{name:'Track movement live'})).not.toBeChecked();
  await btn(optedIn,'Start recording').click();
  await btn(optedIn,'Stop and save').click();
  await expect(status(optedIn)).toContainText('Tracking complete',{timeout:60000});
  expect((await current(optedIn)).analysis_runs.at(-1).completion_state).toBe('completed');
  await btn(optedIn,'Layers').click();
  await expect(optedIn.getByRole('switch',{name:'Automatic read'})).not.toBeChecked();
  await optedIn.context().close();
  pass('Post-recording analysis is independent of upload and live tracking choices');
  await useCameraBytes(offset,origin);
  await offset.getByRole('switch',{name:'Automatic read'}).click();
  await btn(offset,'Start camera').click();
  await expect(offset.getByRole('switch',{name:'Analyze after recording'})).toBeChecked();
  await offset.getByRole('switch',{name:'Analyze after recording'}).click();
  for (const sw of await offset.getByRole('switch').all()) await expect(sw).not.toBeChecked();
  await btn(offset,'Start recording').click();
  await btn(offset,'Stop and save').click();
  await expect(status(offset)).toContainText('Recording preserved for download');
  await offset.reload({waitUntil:'networkidle'});
  await btn(offset,'Show player').click();
  await expect(btn(offset,'Analyze video')).toBeDisabled();
  const original=offset.waitForEvent('download');
  await btn(offset,'Download original').click();
  expect(await readFile(await (await original).path())).toEqual(Buffer.from(origin,'base64'));
  pass('B3 positive-origin recording survives reload byte-for-byte without enabling analysis');
  await btn(offset,'Create review copy').click();
  await expect(btn(offset,'Analyze video')).toBeEnabled({timeout:20000});
  const afterCopy=await current(offset);
  const copy=afterCopy.assets.find(a=>a.replayable);
  const originalAsset=afterCopy.assets.find(a=>a.download_only);
  expect(afterCopy.relationships.some(r=>r.source_asset_id===originalAsset.asset_id &&
    r.target_asset_id===copy.asset_id && r.relation_type==='excerpt' && r.sync_offset_us===null)).toBe(true);
  expect(afterCopy.analysis_runs.find(r=>r.asset_id===copy.asset_id).completion_state).toBe('manual_coding');
  expect(await raw(offset,'media_blobs',null)).toHaveLength(2);
  await offset.reload({waitUntil:'networkidle'});
  await run(offset);
  pass('Explicit camera conversion leaves the original untouched and produces a separately analyzable recording');
  expect(errors).toEqual([]);
} finally {
  await browser.close();
  await new Promise(resolve=>server.httpServer.close(resolve));
  await rm(dir,{recursive:true,force:true});
}
