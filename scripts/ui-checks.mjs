// Walk through every screen of the production build in both themes, on desktop and phone.
// Run after `vite build`. Needs FFmpeg, plus the macOS system voice or espeak-ng.
// The clip is made from the app's own illustration and synthesized speech, then deleted.
// Set UI_SHOTS=/some/folder to keep a screenshot of each screen.
import { expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preview } from 'vite';
import { launchBrowser } from './launch-browser.mjs';
import { checkGuideViewer, checkPublicSite } from './public-site.mjs';

const dir = await mkdtemp(join(tmpdir(), 'kinesis-ui-'));
const shots = process.env.UI_SHOTS;
if (shots) await mkdir(shots, { recursive: true });
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-v', 'error', ...args]);
const clip = join(dir, 'clip.webm');
const errors = [], failures = [];
let server, browser;

function makeClip() {
  const mac = process.platform === 'darwin';
  const phrase = join(dir, mac ? 'a.aiff' : 'a.wav'), track = join(dir, 'track.wav');
  const sentence = 'The afternoon train arrives at five.';
  if (mac) execFileSync('say', ['-r', '165', '-o', phrase, sentence]);
  else execFileSync('espeak-ng', ['-s', '165', '-w', phrase, sentence]);
  ffmpeg('-i', phrase, '-af', 'atrim=duration=2.2,apad=whole_dur=4,aloop=loop=1:size=999999,apad=whole_dur=8',
    '-ac', '1', '-ar', '48000', '-t', '8', track);
  // Few frames, because CI renders without a GPU and needs about two seconds for each.
  // The frame is still for four seconds, then slides. That gives one quiet and one moving half.
  ffmpeg('-loop', '1', '-i', 'public/assets/interview-illustration.webp', '-i', track,
    '-vf', "scale=1400:-2,crop=1280:720:'60+if(gt(t,4),55*sin(4*(t-4)),0)':30,fps=6",
    '-t', '8', '-c:v', 'libvpx', '-b:v', '2M', '-deadline', 'realtime', '-c:a', 'libopus', clip);
}
const check = async (name, fn) => {
  try { await fn(); console.log('PASS', name); }
  catch (e) { if (shots && globalThis.page) await page.screenshot({ path: join(shots, 'FAIL-' + name.replace(/\W+/g, '-') + '.png') }); failures.push(name); console.log('FAIL', name, '\n    ', e.message.split('\n').slice(0, 12).join('\n     ')); }
};
const btn = (p, name) => ['Workspace', 'Session review', 'Settings', 'Comparison', 'Live camera', 'Validation'].includes(name)
  ? p.getByRole('navigation', {name:'Main navigation'}).getByRole('link', {name, exact:true})
  : p.getByRole('button', { name, exact: typeof name === 'string' }).first();
const trackingIcons = async (scope) => {
  for (const [label, name] of [['Face', 'FaceScanSquareLinear'], ['Body', 'BodyLinear'], ['Hands', 'HandShakeLinear']]) {
    const icon = btn(scope, label).locator('svg');
    await expect(icon).toHaveAttribute('data-icona', name);
    await expect(icon).toBeVisible();
  }
};
const open = async (options = {}, path = '/workspace/') => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
  const p = await context.newPage();
  p.setDefaultTimeout(10000);
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto('http://127.0.0.1:' + server.httpServer.address().port + path, { waitUntil: 'networkidle' });
  return p;
};
const upload = (p) => p.locator('input[accept="video/*"]').first().setInputFiles(clip);
// Files cannot be dragged from the desktop in a headless browser, so dispatch the same DOM events.
const drop = (p, selector) => p.locator(selector).first().evaluate((target) => {
  const dataTransfer = new DataTransfer();
  dataTransfer.items.add(new File(['not a video'], 'dropped.mp4', { type: 'video/mp4' }));
  return ['dragover', 'drop'].map((type) => {
    const event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  });
});

async function sound(p, label) {
  const problems = await p.evaluate(() => {
    const seen = (el) => el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true }) && el.getClientRects().length > 0;
    const out = [];
    if (document.documentElement.scrollWidth > innerWidth + 1)
      out.push(`page scrolls sideways (${document.documentElement.scrollWidth} > ${innerWidth})`);
    for (const el of document.querySelectorAll('button, a[href], input, select, textarea, [role=switch], [role=checkbox]')) {
      if (!seen(el) || el.closest('[aria-hidden=true]')) continue;
      const name = el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.labels?.[0]?.innerText ||
        el.closest('label')?.innerText || el.innerText || el.title || el.placeholder;
      if (!name?.trim()) out.push('control without a name: ' + el.outerHTML.slice(0, 120));
      const box = el.getBoundingClientRect();
      if (box.width && (box.right <= 0 || box.left >= innerWidth)) out.push('control off screen: ' + name);
    }
    for (const img of document.images) if (seen(img) && img.complete && !img.naturalWidth) out.push('broken image: ' + img.src);
    return out;
  });
  if (shots) await p.screenshot({ path: join(shots, label.replace(/\W+/g, '-') + '.png'), fullPage: true });
  expect(problems.join('\n'), label).toBe('');
}

try {
  makeClip();
  server = await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
  browser = await launchBrowser({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });

  await check('Public HTML, social previews, guides and indexing rules work without JavaScript', () =>
    checkPublicSite(browser, 'http://127.0.0.1:' + server.httpServer.address().port));
  await check('Guide images open, zoom, pan and close in place with keyboard, mouse and touch', () =>
    checkGuideViewer(browser, 'http://127.0.0.1:' + server.httpServer.address().port));
  for (const [width, height] of [[1440, 900], [820, 1180], [651, 960], [390, 844], [320, 568], [932, 430]]) {
    await check(`Landing image and workspace entry at ${width}px`, async () => {
      const landing = globalThis.page = await open({ viewport: { width, height }, reducedMotion: 'reduce' }, '/');
      const still = landing.locator('.cover-photo img');
      await still.evaluate((image) => image.decode());
      const photo = await still.boundingBox();
      expect(photo.x).toBe(0);
      expect(photo.y).toBe(0);
      expect(photo.width).toBe(width);
      expect(photo.height).toBeGreaterThan(height / 2);
      const canvas = landing.locator('.cover-photo canvas');
      expect(await canvas.boundingBox()).toEqual(photo);
      await sound(landing, 'Landing ' + width);
      const credit = landing.locator('footer .site-credit');
      await expect(credit).toBeVisible();
      expect(await credit.evaluate(el => el.offsetHeight <= Math.ceil(parseFloat(getComputedStyle(el).lineHeight)))).toBe(true);
      await expect(landing).toHaveTitle('Kinesis | Video Analysis for Conversation Coaching');
      await expect(landing.getByRole('link', { name: 'Icons by Icona' })).toHaveAttribute(
        'href', 'https://github.com/emiluzelac/icona',
      );
      const wordmark = landing.locator('.cover-header').getByRole('img', {name:'Kinesis'});
      await expect(wordmark).toBeVisible();
      const wordmarkBounds = await wordmark.boundingBox();
      const openBounds = await landing.locator('.workspace-link').boundingBox();
      expect(wordmarkBounds.x + wordmarkBounds.width).toBeLessThan(openBounds.x);
      const analyze = landing.getByRole('link', { name: 'Analyze a video' });
      await expect(analyze).toBeInViewport({ ratio: 1 });
      const drawing = () => canvas.evaluate((el) => {
        const {data} = el.getContext('2d').getImageData(0, 0, el.width, el.height);
        let pixels = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i]) pixels++;
        return pixels;
      });
      expect(await drawing()).toBeGreaterThan(0);
      const sample = landing.getByRole('complementary', { name: 'Sample read' });
      if (width > height) {
        await expect(sample).toBeInViewport({ ratio: 1 });
        await expect(sample).toContainText('Lifted, most likely deliberate emphasis');
      } else if (width < 760) await expect(sample).toBeHidden();
      expect(landing.workers()).toHaveLength(0);
      expect(await landing.evaluate(() => indexedDB.databases())).toEqual([]);
      expect(await landing.evaluate(() => performance.getEntriesByType('resource')
        .filter(({name}) => name.includes('/mediapipe/') || new URL(name).origin !== location.origin)
        .map(({name}) => name))).toEqual([]);
      await expect(landing.locator('.steps li')).toHaveCount(3);
      const read = landing.locator('.sample-read');
      await expect(read.getByRole('heading', { name: 'Lifted' })).toBeVisible();
      await expect(read).toContainText('If we had asked');
      expect(await landing.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect(landing.getByRole('heading', { name: 'What a read can and can’t tell you' })).toBeVisible();
      await landing.locator('summary').first().click();
      await expect(landing.locator('details').first()).toHaveAttribute('open', '');
      await analyze.click();
      await expect(landing.getByTestId('empty-workspace-state')).toBeVisible();
      await expect(btn(landing, 'Face')).toHaveAttribute('aria-pressed', 'true');
      const branding = landing.getByRole('link', { name: 'Kinesis, new session' });
      await expect(branding.locator('.brand-logo')).toBeVisible();
      if (width > 900) {
        await btn(landing, 'Collapse navigation').click();
        await expect(branding.locator('.brand-logo')).toBeHidden();
        await expect(branding.locator('.brand-icon')).toBeVisible();
      }
      await landing.goBack();
      await expect(landing.getByRole('heading', {level: 1})).toContainText('every frame.');
      await landing.context().close();
    });
  }

  const p = globalThis.page = await open();
  await check('Automatic local reports default on and opt-out survives a reload', async () => {
    const toggle = p.getByRole('switch', { name: 'Automatic read' });
    await expect(toggle).toBeChecked();
    await toggle.click();
    await p.reload({ waitUntil: 'networkidle' });
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true', { timeout: 2000 });
  });
  await p.reload({ waitUntil: 'networkidle' });

  await check('Preview layers are independent of tracking preferences', async () => {
    const toggle = p.getByRole('switch', { name: 'Automatic read' });
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await trackingIcons(p);
    await btn(p, 'Face').click();
    await btn(p, 'Expand preview').click();
    const dialog = p.getByRole('dialog');
    await trackingIcons(dialog);
    await expect(btn(dialog, 'Face')).toHaveAttribute('aria-pressed', 'false');
    await btn(dialog, 'Hands').click();
    await p.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(btn(p, 'Hands')).toHaveAttribute('aria-pressed', 'false');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
  });
  await check('System appearance follows the OS and persists across reload', async () => {
    await btn(p, 'Settings').click();
    await p.getByRole('radio', { name: 'System' }).click();
    await p.emulateMedia({colorScheme: 'dark'});
    await expect(p.locator('html')).toHaveClass(/dark/);
    await p.reload({waitUntil: 'networkidle'});
    await p.emulateMedia({colorScheme: 'light'});
    await expect(p.locator('html')).not.toHaveClass(/dark/);
    await btn(p, 'Settings').click();
    await expect(p.getByRole('radio', {name: 'System'})).toBeChecked();
    await btn(p, 'Workspace').click();
  });
  // Hold the first acknowledgment to exercise slow inference even when the
  // worker can finish the entire test clip faster than real-time playback.
  await p.evaluate(() => {
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (data, ...rest) {
      if (data.kind !== 'next') return send.call(this, data, ...rest);
      Worker.prototype.postMessage = send;
      window.resumeTracking = () => send.call(this, data, ...rest);
    };
  });
  await upload(p);
  // Playing during tracking must never run past the last tracked frame and lose the overlay.
  await check('An opening close-up selects one person and playback waits for the mesh', async () => {
    const progress = p.getByTestId('analysis-progress-bar');
    await expect(progress).toContainText('Tracking one person', { timeout: 120000 });
    await btn(p, 'Play playback').click();
    await expect(progress).toContainText('Video paused while tracking catches up', { timeout: 60000 });
    expect(await p.locator('video').evaluate((v) => v.paused)).toBe(true);
    await expect.poll(() => p.getByTestId('geometry-overlay-canvas').evaluate((c) =>
      c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some(Boolean)), { timeout: 60000 }).toBe(true);
    await btn(p, 'Play without tracking').click();
    await expect.poll(() => p.locator('video').evaluate((v) => v.paused)).toBe(false);
    await btn(p, 'Pause playback').click();
  });
  await p.evaluate(() => window.resumeTracking?.());
  await expect(p.getByRole('status').first()).toContainText('Tracking complete', { timeout: 300000 });
  await check('New recordings save the complete face mesh', async () => {
    const length = await p.evaluate(() => new Promise((resolve, reject) => {
      const open = indexedDB.open('observable_evidence_workspace_v1');
      open.onblocked = () => reject(new Error('Tracking database was blocked'));
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains('geometry_tracks')) return reject(new Error('Missing tracking store'));
        const request = db.transaction('geometry_tracks').objectStore('geometry_tracks').getAll();
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result.flatMap(t => t.samples ?? [])
          .flatMap(row => row.persons).find(person => person.face_mesh)?.face_mesh.length);
        db.close();
      };
    }));
    expect(length).toBe(478 * 3);
  });

  await check('The player and readings show the Icona tracking glyphs', async () => {
    await trackingIcons(p.getByRole('group', { name: 'Overlay controls' }));
    for (const name of ['FaceScanSquareLinear', 'BodyLinear', 'HandShakeLinear']) {
      await expect(p.locator(`.read-title svg[data-icona="${name}"]`)).toBeVisible();
    }
  });
  const lane = p.getByTestId('movement-lane');
  await check('Movement shares the timeline: quiet first half, active second half', async () => {
    await expect(lane).toBeVisible({ timeout: 2000 });
    const halves = await lane.evaluate((el) => {
      const bars = [...el.querySelectorAll('[data-level]')].map((b) => [Number(b.dataset.at), Number(b.dataset.level)]);
      const mean = (from, to) => { const v = bars.filter(([t]) => t >= from && t < to).map(([, l]) => l); return v.reduce((a, b) => a + b, 0) / v.length; };
      return [mean(0.05, 0.45), mean(0.55, 0.95)];
    });
    expect(halves[0]).toBeLessThan(0.1);
    expect(halves[1]).toBeGreaterThan(0.2);
    await expect(p.locator('.wave-label')).toContainText('Movement');
  });
  await check('The pause is marked where the speech stops', async () => {
    const pause = p.getByTestId('pause-mark');
    await expect(pause).toHaveCount(1, { timeout: 2000 });
    const [bar, rail] = [await pause.boundingBox(), await p.locator('.sound-rail').boundingBox()];
    const start = (bar.x - rail.x) / rail.width, end = start + bar.width / rail.width;
    expect(start).toBeGreaterThan(0.2); expect(start).toBeLessThan(0.35);
    expect(end).toBeGreaterThan(0.45); expect(end).toBeLessThan(0.56);
    await btn(p, 'Voice').click();
    await expect(pause).toHaveCount(0);
    await expect(lane).toBeVisible();
    await btn(p, 'Voice').click();
  });
  await check('Timeline parts do not overlap and seeking still works', async () => {
    const box = async (s) => p.locator(s).first().boundingBox();
    const [wave, move, line, ticks] = [await box('.sound-rail > svg'), await lane.boundingBox(), await box('.rail-progress'), await box('.sound-ticks')];
    expect(move.y).toBeGreaterThanOrEqual(wave.y + wave.height - 0.5);
    expect(line.y).toBeGreaterThanOrEqual(move.y + move.height - 0.5);
    expect(ticks.y).toBeGreaterThanOrEqual(line.y);
    const rail = await box('.sound-rail'), dock = await box('.transport');
    expect(ticks.y + ticks.height).toBeLessThanOrEqual(dock.y + dock.height);
    await p.mouse.click(rail.x + rail.width * 0.75, move.y + move.height / 2);
    await expect.poll(() => p.locator('video').evaluate((v) => v.currentTime)).toBeGreaterThan(5.8);
  });

  await check('A new session leaves the current recording available', async () => {
    await p.getByRole('link',{name:'New session',exact:true}).click();
    await expect(p).toHaveURL(/\/new-session\/$/);
    await expect(p.getByTestId('empty-workspace-state')).toBeVisible();
    await btn(p, 'Back to recording').click();
    await expect(p.locator('video')).toBeVisible();
    await expect(p.getByTestId('movement-lane')).toBeVisible();
  });
  await btn(p, 'Review details').click();
  await expect(p).toHaveURL(/\/session-review\/details\/$/);
  await expect(p.locator('video')).toHaveCount(0);
  await btn(p, 'Show player').click();
  await expect(lane).toBeVisible();
  const box = p.getByRole('checkbox', { name: /^Show / }).first();
  for (const theme of ['dark', 'light'])
    await check(`Track checkbox looks different on and off, ${theme}`, async () => {
      if (!(await p.evaluate((t) => document.documentElement.classList.contains('dark') === (t === 'dark'), theme)))
        await btn(p, /^Switch to/).click();
      const fill = async (state) => {
        await expect(box).toHaveAttribute('aria-checked', state);
        await p.waitForTimeout(250);
        return box.evaluate((el) => getComputedStyle(el).backgroundColor);
      };
      const on = await fill('true');
      const mark = box.locator('svg[data-icona="UnreadLinear"]');
      await expect(mark).toBeVisible();
      const ink = await mark.locator('path').evaluate((el) => getComputedStyle(el).stroke);
      await box.click();
      const off = await fill('false');
      await expect(mark).toBeHidden();
      await expect(lane.locator('[data-level]')).toHaveCount(0);
      await box.click();
      expect(on).not.toBe(off);
      expect(on).not.toBe(ink);
    });
  await btn(p, /^Switch to dark/).click();
  await check('A finished run with no flagged movements does not ask to run tracking', async () => {
    const table = p.getByRole('region', { name: 'Observations table' });
    await expect(table).toBeVisible();
    if (await table.locator('h2 span').innerText() === '0') {
      await expect(table).toContainText('No movements met the detection rules', { timeout: 2000 });
      await expect(table).not.toContainText('Analyze video');
    } else await expect(table).not.toContainText('Analyze video');
  });
  await check('A video dropped on an open recording is imported', async () => {
    expect(await drop(p, '[data-testid=video-stage]')).toEqual([true, true]);
    await expect(p.getByRole('status').first()).toContainText('Import error', { timeout: 8000 });
    await btn(p, 'Dismiss').click();
  });
  await check('A video dropped on another screen never replaces the app', async () => {
    await btn(p, 'Settings').click();
    expect(await drop(p, 'main')).toEqual([true, true]);
    await expect(p.getByRole('status').first()).toContainText('Import error', { timeout: 8000 });
    await btn(p, 'Dismiss').click();
  });

  const screens = ['Workspace', 'Session review', 'Comparison', 'Validation', 'Settings'];
  for (const [device, size] of [['desktop', { width: 1440, height: 900 }], ['tablet', { width: 820, height: 1180 }], ['phone', { width: 390, height: 844 }]]) {
    await p.setViewportSize(size);
    for (const theme of ['dark', 'light']) {
      if (await btn(p, `Switch to ${theme} theme`).count()) await btn(p, `Switch to ${theme} theme`).click();
      for (const screen of screens)
        await check(`${screen}, ${device}, ${theme}`, async () => {
          await btn(p, screen).click();
          await expect(btn(p, screen)).toHaveAttribute('aria-current', 'page');
          await p.waitForTimeout(350);
          if (screen === 'Workspace') {
            const stage = await p.getByTestId('video-stage').boundingBox();
            for (const selector of ['.readings', '.studio-rail', '.transport', '.layer-strip']) {
              const panel = await p.locator(selector).boundingBox();
              const dx = Math.min(stage.x + stage.width, panel.x + panel.width) - Math.max(stage.x, panel.x);
              const dy = Math.min(stage.y + stage.height, panel.y + panel.height) - Math.max(stage.y, panel.y);
              expect(Math.min(dx, dy), selector + ' overlaps footage').toBeLessThanOrEqual(0.5);
            }
          }
          await sound(p, `${device} ${theme} ${screen}`);
        });
      await check(`Live camera, ${device}, ${theme}`, async () => {
        await btn(p, 'Live camera').click();
        await expect(btn(p, 'Close camera')).toBeVisible();
        const pauseToggle = p.getByRole('switch',{name:'Pause coach'});
        await expect(pauseToggle).toHaveCSS('width','36px');
        await expect(pauseToggle).toHaveCSS('height','20px');
        await p.waitForTimeout(350);
        try { await sound(p, `${device} ${theme} Live camera`); }
        finally { await btn(p, 'Close camera').click(); }
        await expect(p.getByRole('dialog')).toHaveCount(0);
      });
    }
  }
  for (const width of [390, 360])
    await check(`Player controls do not cover the timecode at ${width}px`, async () => {
      await p.setViewportSize({ width, height: 844 });
      await btn(p, 'Workspace').click();
      await btn(p, 'Review details').click();
      await btn(p, 'Show player').click();
      await expect(btn(p, 'Mark cut')).toBeVisible();
      const covered = await p.evaluate(() => {
        const range = document.createRange();
        range.selectNodeContents(document.querySelector('[data-testid=viewer-timecode]'));
        const a = range.getBoundingClientRect();
        return [...document.querySelectorAll('.transport button')].filter((b) => {
          const c = b.getBoundingClientRect();
          return Math.min(a.right, c.right) - Math.max(a.left, c.left) > 0.5 && Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top) > 0.5;
        }).map((b) => b.getAttribute('aria-label')).join(', ');
      });
      expect(covered).toBe('');
    });
  for (const [device, size] of [['desktop', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    const home = await open({ viewport: size });
    for (const theme of ['dark', 'light'])
      await check(`Home, ${device}, ${theme}`, async () => {
        if (await btn(home, `Switch to ${theme} theme`).count()) await btn(home, `Switch to ${theme} theme`).click();
        await home.waitForTimeout(350);
        await sound(home, `${device} ${theme} Home`);
      });
    await home.context().close();
  }
  await check('Choose a person on an existing recording and reopen the focused review', async () => {
    await p.setViewportSize({ width: 390, height: 844 });
    await btn(p, 'Workspace').click();
    await btn(p, 'Change person').click();
    await expect(btn(p, 'Analyze selection')).toBeDisabled();
    await btn(p, 'Select face 1').click({ timeout: 30000 });
    await sound(p, 'Selected face on phone');
    await btn(p, 'Analyze selection').click();
    await expect(btn(p, 'Change person')).toBeEnabled({ timeout: 180000 });
    await p.reload({ waitUntil: 'networkidle' });
    await btn(p, 'Change person').click();
    await expect(btn(p, 'Track everyone')).toBeVisible();
    await btn(p, 'Cancel').click();
    await btn(p, 'View report').click();
    await expect(p.getByText('Selected person only', { exact: true })).toBeVisible();
  });
  await check('A video can be removed from the top bar', async () => {
    await p.setViewportSize({ width: 1440, height: 900 });
    await btn(p, 'Workspace').click();
    const dialog = p.getByRole('alertdialog', {name:'Remove this video?'});
    const remove = btn(p, 'Remove video');
    await remove.click();
    await expect(dialog).toContainText('clip.webm');
    await expect(dialog.getByRole('button', {name:'Cancel'})).toBeFocused();
    await p.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(remove).toBeFocused();
    await remove.click();
    await dialog.getByRole('button', {name:'Cancel'}).click();
    await expect(p.locator('video')).toHaveCount(1);
    await remove.click();
    await dialog.getByRole('button', {name:'Remove video'}).click();
    await expect(p.getByTestId('empty-workspace-state')).toBeVisible();
    await expect(p.getByRole('status').first()).toContainText('Removed clip.webm');
    await p.reload({ waitUntil: 'networkidle' });
    await expect(p.getByTestId('empty-workspace-state')).toBeVisible();
  });
  await check('No page errors', async () => expect(errors).toEqual([]));
} finally {
  await browser?.close();
  await server?.close();
  await rm(dir, { recursive: true, force: true });
}
if (failures.length) { console.error(`${failures.length} UI check(s) failed`); process.exitCode = 1; }
