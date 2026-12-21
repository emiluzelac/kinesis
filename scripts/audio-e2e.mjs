// Production browser test. All speech, recordings and browser storage are disposable.
// macOS uses the system voice. Other hosts need espeak-ng. Both require FFmpeg.
import { expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { preview } from 'vite';
import { launchBrowser } from './launch-browser.mjs';

const directory = await mkdtemp(join(tmpdir(), 'kinesis-audio-'));
let server, browser;
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-v', 'error', ...args]);
const track = join(directory, 'sample.wav');
const clip = join(directory, 'sample.webm');
const angle = join(directory, 'alternate.webm');
const errors = [];
try {
  const mac = process.platform === 'darwin';
  const phrase = join(directory, mac ? 'speech.aiff' : 'speech.wav');
  const sentence = 'The afternoon train arrives at five.';
  if (mac) execFileSync('say', ['-r', '165', '-o', phrase, sentence]);
  else execFileSync('espeak-ng', ['-s', '165', '-w', phrase, sentence]);
  ffmpeg(
    '-i',
    phrase,
    '-af',
    'atrim=duration=2.2,apad=whole_dur=4,aloop=loop=1:size=999999,apad=whole_dur=8',
    '-ac',
    '1',
    '-ar',
    '48000',
    '-t',
    '8',
    track,
  );
  for (const [out, color] of [
    [clip, 'navy'],
    [angle, 'teal'],
  ]) {
    ffmpeg(
      '-f',
      'lavfi',
      '-i',
      'color=c=' + color + ':s=480x270:r=5:d=8',
      '-i',
      track,
      '-c:v',
      'libvpx',
      '-deadline',
      'realtime',
      '-c:a',
      'libopus',
      '-t',
      '8',
      out,
    );
  }
  server = await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
  const base = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await launchBrowser({
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--use-file-for-fake-audio-capture=' + track,
    ],
  });
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  p.setDefaultTimeout(10000);
  p.on('pageerror', (e) => errors.push(e.message));
  const btn = (name, page = p) => ['Workspace', 'Session review', 'Settings', 'Comparison', 'Live camera', 'Validation'].includes(name)
  ? page.getByRole('navigation', {name:'Main navigation'}).getByRole('link', {name, exact:true})
  : page.getByRole('button', { name, exact: typeof name === 'string' });
  const upload = async (file) => p.locator('input[accept="video/*"]').first().setInputFiles(file);
  await p.goto(base + '/workspace/', { waitUntil: 'networkidle' });
  await expect(p.getByRole('switch',{name:'Automatic read'})).toBeChecked();
  await p.getByRole('switch',{name:'Automatic read'}).click();
  await upload(clip);
  await btn('Analyze video').click();
  await expect(p.getByRole('status').first()).toContainText('Tracking complete', { timeout: 90000 });
  await expect(p.getByRole('button', { name: /^Pause ·/ })).toBeVisible();
  const player = p.locator('video');
  // Sample the browser's decoded playback path. CSS status text and a nonzero
  // volume property on their own would not establish that sound reached the output.
  await player.evaluate(async (video) => {
    const audio = new AudioContext();
    await audio.resume();
    const source = audio.createMediaElementSource(video);
    const meter = audio.createAnalyser();
    source.connect(meter);
    meter.connect(audio.destination);
    const frame = new Float32Array(meter.fftSize);
    window.levels = [];
    window.levelTimer = setInterval(() => {
      if (video.paused || video.seeking) return;
      meter.getFloatTimeDomainData(frame);
      window.levels.push({
        time: video.currentTime,
        rms: Math.sqrt(frame.reduce((s, x) => s + x * x, 0) / frame.length),
        voice: document.querySelector('[data-testid="voice-widget"] strong')?.textContent,
      });
    }, 35);
  });
  await btn('Play playback').click();
  await expect(player).toHaveJSProperty('ended', true, { timeout: 17000 });
  const samples = await p.evaluate(() => window.levels);
  for (const start of [0, 4]) {
    const voiced = samples.filter((x) => x.time > start + 0.15 && x.time < start + 1.85);
    expect(voiced.some((x) => x.rms > 0.006 && x.voice === 'Speech detected')).toBe(true);
    const quiet = samples.filter((x) => x.time > start + 2.85 && x.time < start + 3.65);
    expect(quiet.length).toBeGreaterThan(3);
    expect(quiet.every((x) => x.rms < 0.001 && x.voice === 'No speech detected')).toBe(true);
  }
  console.log('PASS Both spoken phrases and both quiet intervals matched the browser audio signal');
  await btn('Mute').click();
  await p.evaluate(() => {
    window.levels = [];
  });
  await btn('Play playback').click();
  await expect.poll(() => player.evaluate((v) => v.currentTime)).toBeLessThan(1.6);
  await expect.poll(() => p.evaluate(() => window.levels.length)).toBeGreaterThan(8);
  expect(await p.evaluate(() => window.levels.every((x) => x.rms < 0.001))).toBe(true);
  await btn('Unmute').click();
  await expect.poll(() => p.evaluate(() => window.levels.some((x) => x.rms > 0.006))).toBe(true);
  await btn('Pause playback').click();
  const volume = p.getByRole('slider', { name: 'Volume' });
  await volume.press('Home');
  await expect(player).toHaveJSProperty('volume', 0);
  await volume.press('End');
  await expect(player).toHaveJSProperty('volume', 1);
  await btn('Voice').click();
  await expect(p.getByTestId('voice-widget')).toHaveCount(0);
  await expect(player).toHaveJSProperty('muted', false);
  await btn('Voice').click();
  await btn(/^Pause ·/).click();
  await expect.poll(() => player.evaluate((v) => v.currentTime)).toBeGreaterThan(0.9);
  expect(await player.evaluate((v) => v.currentTime)).toBeLessThan(2.6);
  await p.evaluate(() => clearInterval(window.levelTimer));
  console.log('PASS End, replay, mute, unmute, volume, voice visibility and pause jump');
  await p.reload({ waitUntil: 'domcontentloaded' });
  await expect(btn(/^Pause ·/)).toBeVisible({ timeout: 20000 });
  await btn('View report').click();
  const brief = p.locator('.coaching-report');
  await expect(brief).toContainText('Automatic English transcript');
  await expect(brief).not.toContainText('Language analysis was unavailable');
  await brief.getByText('Timed transcript', { exact: true }).click();
  await expect(brief).toContainText(/afternoon train/i);
  await expect(p.getByLabel('Include video stills in PDF')).toBeChecked();
  console.log('PASS Automatic English transcription and language analysis persisted with the first report');
  await p.getByText('All measurements and movement',{exact:true}).click();
  await expect(p.getByRole('region', { name: 'Audio overview' })).toContainText('Pauses 1');
  await btn('Workspace').click();
  await upload(angle);
  await expect(p.getByRole('status').first()).toContainText('SHA-256 verified', { timeout: 15000 });
  await btn('Comparison').click();
  const pair = p.locator('video');
  await expect(pair).toHaveCount(2);
  const muted = () => pair.evaluateAll((nodes) => nodes.map((v) => v.muted));
  await expect.poll(muted).toEqual([false, true]);
  await btn('Listen to recording B').click();
  await expect.poll(muted).toEqual([true, false]);
  await btn('Mute both').click();
  await expect.poll(muted).toEqual([true, true]);
  await pair.first().evaluate((v) => {
    v.muted = false;
  });
  await expect(btn('Listen to recording A')).toHaveAttribute('aria-pressed', 'true');
  console.log('PASS Reloaded speech measurements, session review, comparison audio and native unmute');
  const camera = await browser.newPage();
  camera.on('pageerror', (e) => errors.push(e.message));
  await camera.goto(base + '/workspace/', { waitUntil: 'networkidle' });
  await btn('Start camera', camera).click();
  await expect(camera.getByRole('switch',{name:'Analyze after recording'})).toBeChecked();
  await camera.getByRole('switch',{name:'Analyze after recording'}).click();
  for (const sw of await camera.getByRole('switch').all()) await expect(sw).not.toBeChecked();
  await btn('Start recording', camera).click();
  const meter = camera.locator('meter');
  await expect.poll(() => meter.evaluate((el) => el.value), { timeout: 12000 }).toBeGreaterThan(0);
  await camera.waitForTimeout(1750);
  await btn('Stop and save', camera).click();
  await expect(btn('Analyze video', camera).or(btn('Download original', camera))).toBeVisible();
  await expect(camera.getByTestId('analysis-progress-bar')).toHaveCount(0);
  if (await btn('Analyze video', camera).isVisible()) await btn('Review details', camera).click();
  const download = camera.waitForEvent('download');
  await btn('Download original', camera).click();
  const pcm = ffmpeg(
    '-i',
    await (await download).path(),
    '-map',
    '0:a:0',
    '-ar',
    '16000',
    '-ac',
    '1',
    '-f',
    's16le',
    '-',
  );
  expect(pcm.length).toBeGreaterThan(16000);
  expect(new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 2).some((x) => Math.abs(x) > 120)).toBe(
    true,
  );
  if (await btn('Create review copy', camera).isVisible()) {
    await btn('Create review copy', camera).click();
    await expect(btn('Analyze video', camera)).toBeEnabled({ timeout: 20000 });
    await expect(camera.locator('video')).toHaveJSProperty('paused', true);
    await btn('Analyze video', camera).click();
    await expect(camera.getByRole('status').first()).toContainText('Tracking complete', { timeout: 180000 });
    await btn('View report', camera).click();
    await camera.getByText('All measurements and movement',{exact:true}).click();
    await expect(camera.getByRole('region', {name: 'Audio overview'})).toContainText('Speech detected');
    console.log('PASS Camera review copy replay and explicit audio analysis');
  }
  console.log('PASS Simulated microphone level and non-silent audio in the downloaded camera recording');
  expect(errors).toEqual([]);
} finally {
  await browser?.close();
  await server?.close();
  await rm(directory, { recursive: true, force: true });
}
