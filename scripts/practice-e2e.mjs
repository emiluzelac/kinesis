// Disposable source and browser profiles. No real conversations or user workspace data.
import { expect, firefox, webkit } from '@playwright/test';
import { preview } from 'vite';
import { launchBrowser } from './launch-browser.mjs';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const temp = await mkdtemp(join(tmpdir(), 'kinesis-practice-'));
const clip = join(temp, 'practice.webm');
const privateText = 'PRIVATE-FLOOR-7352';
const action = 'Confirm the launch date';
let server;
function speech(name, words) {
  const file = join(temp, name + (process.platform === 'darwin' ? '.aiff' : '.wav'));
  if (process.platform === 'darwin') execFileSync('say', ['-r', '165', '-o', file, words]);
  else execFileSync('espeak-ng', ['-s', '165', '-w', file, words]);
  return file;
}
async function checkInterruptedTranscript(browser, base) {
  // Use fresh browser storage and pause the actual model request, without
  // interrupting the recording analysis or supplying a mock transcript.
  const page = await browser.newPage();
  const model = '**/language/**';
  try {
    await page.route(model, () => {});
    await page.goto(base + '/new-session/');
    const loading = page.waitForRequest(model, { timeout: 90000 });
    await page.locator('input[accept="video/*"]').first().setInputFiles(clip);
    await loading;
    await page.getByRole('button', { name: 'Skip transcript' }).click();
    await expect(page.getByRole('status').first()).toContainText('Transcription skipped.');
    await page.getByRole('button', { name: 'View report' }).click();
    const report = page.locator('.coaching-report');
    await expect(report).toContainText('Measurements only');
    await expect(report).toContainText('A gap in detected speech');
    await page.unroute(model);
    await report.getByRole('button', { name: 'Transcribe recording' }).click();
    await expect(report).toContainText('Automatic English transcript', { timeout: 90000 });
    await page.reload();
    await expect(report).toContainText('Automatic English transcript');
    console.log('PASS Skip transcription preserves measurements and retry saves words without an editor step');
  } finally {
    await page.close();
  }
}

async function exercise(browser, name, width, base) {
  const p =
    name === 'webkit' ? await browser.newPage() : await browser.newPage({ viewport: { width, height: 850 } });
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.setDefaultTimeout(8000);
  const btn = (text) => p.getByRole('button', { name: text, exact: true });
  const panel = p.locator('.coach-panel');
  const shot = async (label) => {
    if (process.env.PRACTICE_SHOTS)
      await p.screenshot({ path: join(process.env.PRACTICE_SHOTS, name + '-' + label + '.png') });
    await expect.poll(() => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  };
  try {
    if (name === 'chromium') {
      const external = [];
      p.on('request', (r) => {
        if (/^https?:/.test(r.url()) && new URL(r.url()).origin !== base) external.push(r.url());
      });
      await p.goto(base + '/new-session/');
      await expect(p.getByRole('switch', { name: 'Automatic read' })).toBeChecked();
      const transcripts = p.getByRole('switch', { name: 'Automatic transcripts' });
      await expect(transcripts).toBeChecked();
      await transcripts.click();
      await p.locator('input[accept="video/*"]').first().setInputFiles(clip);
      await btn('View report').click({ timeout: 20000 });
      const brief = p.locator('.coaching-report');
      await expect(brief).toContainText('A gap in detected speech', { timeout: 90000 });
      await expect(brief).not.toContainText('Try this');
      await expect(brief).toContainText('This version has no transcript');
      await expect(brief).toContainText('Measurements only');
      await expect(p.getByLabel('Include video stills in PDF')).toBeChecked();
      await expect(brief.locator('figure img').first()).toBeVisible();
      await expect(panel).toHaveCount(0);
      await brief.getByRole('button',{name:/^Replay /}).first().click();
      await expect(p.getByRole('dialog').locator('video')).toHaveJSProperty('paused', false);
      await btn('Close').click();
      await p.reload();
      await expect(brief).toContainText('A gap in detected speech');
      await shot('auto-report');
      const download = p.waitForEvent('download');
      if (!(await btn('HTML').isVisible())) await p.getByText('Advanced tools and backups', { exact: true }).click();
      await btn('HTML').click();
      const html = await readFile(await (await download).path(), 'utf8');
      expect(html).toContain('A gap in detected speech');
      expect(html).toContain('All findings');
      const savedVersion = await p.locator('#review-selection').inputValue();
      const reopen = async () => {
        await p.getByRole('link', { name: 'Back to recording' }).click();
        await btn('View report').click();
        await brief.waitFor();
      };
      // Hold the local speech runtime to exercise cancellation.
      const runtime = '**/ort-wasm-*.wasm*';
      const hold = () => {};
      await p.route(runtime, hold);
      const cancelRequest = async () => {
        const loading = p.waitForRequest(runtime);
        await btn('Transcribe recording').click();
        await loading;
        await brief.getByRole('button', { name: 'Cancel' }).click();
        await expect(btn('Transcribe recording')).toBeVisible();
      };
      await cancelRequest();
      await reopen();
      await expect(btn('Transcribe recording')).toBeVisible();
      await cancelRequest();
      await p.unroute(runtime, hold);
      await brief.getByLabel('Recording captions').setInputFiles({
        name:'lines.vtt',mimeType:'text/vtt',
        buffer:Buffer.from('WEBVTT\n\n00:00.000 --> 00:02.100\nReview this draft\n\n00:04.500 --> 00:05.500\nSecond phrase.')
      });
      await p.getByLabel('Transcript line 1').fill('Corrected first phrase.');
      await expect(btn('Download PDF')).toBeDisabled();
      await btn('Only one person talks').click();
      await btn('Show my coaching').click();
      await expect(brief.getByText('Timed transcript',{exact:true})).toBeVisible();
      await expect(brief).toContainText('One speaker selected by reviewer');
      await p.reload();
      await brief.getByText('Timed transcript',{exact:true}).click();
      await expect(brief).toContainText('Corrected first phrase.');
      const withText=p.waitForEvent('download');
      if (!(await btn('HTML').isVisible())) await p.getByText('Advanced tools and backups', { exact: true }).click();
      await btn('HTML').click();
      const updated=await readFile(await (await withText).path(),'utf8');
      expect(updated).toContain('Corrected first phrase.');
      expect(updated).not.toContain('Review this draft');
      // Marking both voices puts the conversation ahead of the measurements.
      await btn('Edit transcript').click();
      await btn('They speak first').click();
      await btn('Show my coaching').click();
      await expect(brief.getByRole('alert')).toContainText('where the other person starts talking');
      await brief.getByRole('button', { name: /^Line 2 is theirs/ }).click();
      await reopen();
      await brief.getByText('Timed transcript', { exact: true }).click();
      await expect(brief.locator('.voice-mark')).toHaveText(['Them', 'You']);
      await btn('Split line 1').click();
      await btn('Start with first').click();
      const time = brief.getByLabel('Start time in seconds');
      await expect(time).toHaveValue('');
      await time.fill('2.5');
      await expect(btn('Apply split')).toBeDisabled();
      await time.fill('1.25');
      await btn('Apply split').click();
      await expect(brief.getByLabel('Transcript line 2')).toHaveValue('first phrase.');
      await expect(brief.locator('.voice-mark')).toHaveText(['Them', 'Them', 'You']);
      await expect(brief.getByLabel('Change one line at a time')).toBeChecked();
      await brief.getByRole('button', { name: /^Line 1 is theirs/ }).click();
      await expect(brief.locator('.voice-mark')).toHaveText(['You', 'Them', 'You']);
      await brief.getByRole('button', { name: /^Line 1 is yours/ }).click();
      await brief.getByRole('button', { name: /^Line 2 is theirs/ }).click();
      await btn('Show my coaching').click();
      await expect(brief).toContainText('Your habits');
      await p.reload();
      await expect(brief).toContainText('Your habits');
      await brief.getByText('Timed transcript', { exact: true }).click();
      await expect(brief).toContainText('You: first phrase.');
      await expect(brief).toContainText('00:01.25');
      console.log('PASS cancel, retry, return to a draft, split a line and save both speakers');
      await expect(p.getByText('All measurements and movement', { exact: true })).toBeVisible();
      await shot('conversation');
      await p.locator('#review-selection').selectOption(savedVersion);
      await expect(brief).not.toContainText('Corrected first phrase.');
      expect(external).toEqual([]);
      console.log(
        'PASS automatic local coaching, replay, reload and HTML without setup or external requests',
      );
    }
    await p.goto(base + '/new-session/');
    await expect(p.getByRole('switch', { name: 'Automatic read' })).toBeChecked();
    await p.getByRole('switch', { name: 'Automatic read' }).click();
    await btn('Add a private goal (optional)').click();
    await p.getByText('Outcomes and boundaries', { exact: true }).click();
    await p.getByLabel('Walk-away limit').fill(privateText);
    await p.getByLabel('Questions to ask').fill('Which terms matter?');
    await p.getByLabel('Pin a prompt').selectOption('Which terms matter?');
    await btn('Save plan').click();
    await btn('Edit plan').waitFor();
    await p.reload();
    await btn('Edit plan').waitFor();
    await p.locator('input[accept="video/*"]').first().setInputFiles(clip);
    await expect(btn('Analyze audio')).toBeVisible();
    await expect(p.getByTestId('analysis-progress-bar')).toHaveCount(0);
    if (name === 'chromium') {
      await btn('Analyze audio').click();
      await expect(btn('Reanalyze audio')).toBeVisible({ timeout: 20000 });
      await expect(p.getByTestId('pause-mark').first()).toBeAttached();
      await p.getByText('Check the two audio inputs').click();
      await p.getByLabel('My verified input').selectOption('0');
      await p.getByText('Check the two audio inputs').click();
      await p.locator('summary').filter({ hasText: 'Review a pause' }).click();
      await btn('Review turn').first().click();
    } else await btn('Mark turn').click();
    await p.getByLabel('Who spoke?', { exact: true }).selectOption('self');
    await p.getByLabel('Words spoken').fill('Which part of the timeline needs more work?');
    await p.getByText('I checked this speaker', { exact: false }).click();
    await p.getByText('Follow-up and ownership').click();
    await p.getByLabel('Next step', { exact: true }).fill(action);
    await p.getByLabel('Owner', { exact: true }).fill('Project lead');
    await btn('Save turn').click();
    await btn('Review my notes').click();
    await expect(p).toHaveURL(/session-review/);
    await btn('They replied').click();
    await expect(panel).toContainText('What did you learn');
    if (name === 'chromium') {
      await expect(panel.locator('.coach-gap')).toBeVisible();
      await expect(panel).toContainText('words per minute');
      await btn('Replay with context').click();
      await expect(p.locator('video')).toHaveJSProperty('paused', false);
      await btn('Close').click();
    }
    await btn('Save practice version').click();
    await expect(p.getByLabel('Practice version')).toHaveValue('1');
    await btn('Edit working review').click();
    await btn('I spoke').click();
    await expect(btn('I spoke')).toHaveAttribute('aria-pressed', 'true');
    await p.reload();
    await expect(btn('I spoke')).toHaveAttribute('aria-pressed', 'true');
    await p.getByLabel('Practice version').selectOption('1');
    await expect(panel).toContainText('They replied');
    await expect(panel).not.toContainText(privateText);
    await expect(p.getByLabel('Practice version').locator('option')).toHaveCount(3);
    await panel.locator('h3').scrollIntoViewIfNeeded();
    await shot('review');
    await btn('Share follow-ups').click();
    await p.getByRole('checkbox', { name: action }).check();
    await expect(p.getByRole('dialog')).not.toContainText(privateText);
    await p.getByText('Include timing and movement').click();
    await p.getByRole('checkbox', { name: /Question/ }).check();
    await expect(p.getByRole('dialog')).toContainText('Next voice marked by reviewer');
    if (name === 'chromium') {
      for (const format of ['HTML', 'PDF']) {
        const file = p.waitForEvent('download');
        await btn('Save ' + format).click();
        const body = await readFile(await (await file).path());
        expect(body.includes(privateText)).toBe(false);
        if (format === 'HTML') expect(body.toString()).toContain(action);
        else expect(body.toString('ascii', 0, 4)).toBe('%PDF');
      }
    }
    await btn('Close').click();
    await p.getByLabel('Practice version').selectOption('0');
    await btn('Dismiss').click();
    await btn('Dismissed').click();
    await btn('Restore turn').click();
    await expect(btn('Edit turn')).toBeVisible();
    await btn('Practice again').click();
    await expect(btn('Edit plan')).toBeVisible();
    await btn('Back to recording').click();
    await p.locator('summary').filter({ hasText: 'Transcript' }).first().click();
    const captions = p.locator('input[accept*=".vtt"]');
    const upload = (text) =>
      captions.setInputFiles({ name: 'notes.vtt', mimeType: 'text/vtt', buffer: Buffer.from(text) });
    await upload('WEBVTT\n\n00:00.000 --> 00:59.000\nOut of bounds');
    await expect(panel.getByRole('alert')).toBeVisible();
    await upload('WEBVTT\n\n00:00.000 --> 00:02.600\nI did not say yes.');
    await btn('Use transcript').click();
    await expect(panel).toContainText('I did not say yes.');

    if (name === 'chromium') {
      await btn('Transcribe from here').click();
      await p.getByLabel('Audio to transcribe').selectOption('1');
      await btn('Cancel').click();
      await expect(panel).not.toContainText('Loading English model');
      if (process.env.PRACTICE_MODEL === '1') {
        await btn('Transcribe from here').click();
        await expect(p.getByLabel('Audio to transcribe')).toHaveValue('primary');
        await btn('Load and transcribe').click();
        await expect(panel.locator('.coach-scroll').first()).toContainText(/time|work|testing/i, {
          timeout: 120000,
        });
        await btn('Use transcript').click();
        console.log('PASS optional local English model with generated speech');
      }
    }
    await btn('Delete practice').click();
    await p.getByRole('alertdialog').getByRole('button', { name: 'Delete practice' }).click();
    await expect(btn('Show tools')).toBeVisible();
    await p.reload();
    await expect(btn('Show tools')).toBeVisible();
    console.log(
      'PASS',
      name,
      width,
      'preparation, private versions, correction, share, reload, captions, deletion',
    );
    if (name === 'chromium') {
      await p.goto(base + '/live-camera/');
      await expect(p.getByRole('switch', { name: 'Pause coach' })).toBeChecked();
      await btn('Start recording').click();
      await btn('Start pause').click();
      await expect(btn('Stop pause')).toBeVisible();
      await shot('live');
      await expect(p.getByText('Practice time reached.')).toBeVisible();
      await p.keyboard.press('p');
      await expect(btn('Stop pause')).toBeVisible();
      await p.keyboard.press('p');
      await expect(p.getByText('Timer stopped.')).toBeVisible();
      await btn('Stop and save').click();
      await expect(p).not.toHaveURL(/live-camera/);
      console.log('PASS solo pause timer and simulated capture');
      await p.route('**/synthetic.wav', (route) => route.fulfill({ path: join(temp, 'speech.wav') }));
      await p.addInitScript(() => {
        const acquire = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async (req) => {
          const camera = await acquire({ video: req.video });
          const ctx = new AudioContext();
          await ctx.resume();
          const buffer = await ctx.decodeAudioData(await (await fetch('/synthetic.wav')).arrayBuffer());
          const merger = ctx.createChannelMerger(2),
            dest = ctx.createMediaStreamDestination();
          merger.connect(dest);
          const audio = dest.stream.getAudioTracks()[0];
          camera.addTrack(audio);
          window.speak = (channel, length) => {
            const source = ctx.createBufferSource();
            source.buffer = buffer;
            source.connect(merger, 0, channel);
            source.start(ctx.currentTime, 0, length);
          };
          return camera;
        };
      });
      await p.goto(base + '/live-camera/');
      await p.getByRole('switch', { name: 'Pause coach' }).click();
      await p.getByRole('checkbox', { name: /isolated inputs/ }).check();
      await btn('Start recording').click();
      await btn('Start pause').waitFor();
      await p.getByText('Two-person timing').click();
      await p.evaluate(() => window.speak(0, 1.3));
      await p.waitForTimeout(1950);
      await p.evaluate(() => window.speak(1, 1.3));
      await p.waitForTimeout(2000);
      const select = p.getByLabel('Verified input assignment');

      await select.selectOption('1');
      await btn('Start pause').click();
      await p.waitForTimeout(500);
      await p.evaluate(() => window.speak(1, 1));
      await expect(p.getByText('The other input became active. Listen for their answer.')).toBeVisible();
      await p.waitForTimeout(1500);
      await btn('Start pause').click();
      await p.waitForTimeout(500);
      await p.evaluate(() => window.speak(0, 1));
      await expect(p.getByText('Your input became active. Review the timing later.')).toBeVisible();
      console.log('PASS independent simulated voices stop timer');
      await btn('Stop and save').click();
      await expect(p).not.toHaveURL(/live-camera/);
    }
    expect(errors).toEqual([]);
  } catch (e) {
    console.log(name, errors, (await p.locator('body').innerText()).slice(-840));
    await shot('error');
    throw e;
  }
}
try {
  const a = speech('question', 'Which part of the timeline needs more work?'),
    b = speech('reply', 'We will need a little more time for testing.');
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=navy:s=400x270:r=5:d=9',
    '-i',
    a,
    '-i',
    b,
    '-filter_complex',
    '[1:a]aresample=48000,apad=whole_dur=9[a];[2:a]aresample=48000,adelay=4300,apad=whole_dur=9[b];[a][b]join=inputs=2:channel_layout=stereo[out]',
    '-map',
    '0:v',
    '-map',
    '[out]',
    '-c:v',
    'libvpx',
    '-deadline',
    'realtime',
    '-c:a',
    'libopus',
    '-t',
    '9',
    clip,
  ]);
  execFileSync('ffmpeg', ['-v', 'error', '-i', a, join(temp, 'speech.wav')]);
  server = await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
  const base = 'http://127.0.0.1:' + server.httpServer.address().port;
  for (const [name, width] of [
    ['chromium', 1366],
    ['webkit', 390],
    ['firefox', 820],
  ]) {
    const browser =
      name === 'chromium'
        ? await launchBrowser({
            args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
          })
        : name === 'webkit'
          ? await webkit.launchPersistentContext('', { viewport: { width, height: 850 } })
          : await firefox.launch();
    try {
      if (name === 'chromium') await checkInterruptedTranscript(browser, base);
      await exercise(browser, name, width, base);
    } finally {
      await browser.close();
    }
  }
} finally {
  await server?.close();
  await rm(temp, { recursive: true, force: true });
}
