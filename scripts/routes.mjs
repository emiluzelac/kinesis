// Run after vite build. Set ROUTE_BROWSERS=chromium,webkit,firefox for the full matrix.
import { expect, firefox, webkit } from '@playwright/test';
import { readFile, mkdir } from 'node:fs/promises';
import { preview } from 'vite';
import { launchBrowser } from './launch-browser.mjs';

const screens = [
  ['/workspace/', 'Workspace', 'New session'],
  ['/new-session/', 'New session', 'New session'],
  ['/live-camera/', 'Live camera', 'Live camera'],
  ['/session-review/', 'Session review', 'Session review'],
  ['/session-review/details/', 'Review details', 'Review details'],
  ['/comparison/', 'Comparison', 'Compare recordings'],
  ['/validation/', 'Validation', 'Check tracking accuracy'],
  ['/settings/', 'Settings', 'Settings'],
];
const sizes = [
  [320, 568],
  [390, 844],
  [430, 932],
  [844, 390],
  [768, 1024],
  [1024, 768],
  [1366, 768],
  [1920, 1080],
];
const shots = process.env.ROUTE_SHOTS;
if (shots) await mkdir(shots, { recursive: true });
for (const [slug, title] of screens) {
  const file = await readFile('dist' + slug + 'index.html', 'utf8');
  expect(file).toContain('<title>' + title + ' | Kinesis</title>');
}
const server = await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
const base = 'http://127.0.0.1:' + server.httpServer.address().port;

async function checkEngine(name) {
  // WebKit's ephemeral profiles cannot persist Blob values in IndexedDB.
  // An empty user data directory creates an isolated temporary profile.
  const options = { reducedMotion: 'reduce', hasTouch: true };
  const browser =
    name === 'webkit'
      ? await webkit.launchPersistentContext('', options)
      : name === 'chromium'
        ? await launchBrowser()
        : await firefox.launch();
  try {
    const p = name === 'webkit' ? await browser.newPage() : await browser.newPage(options);
    p.setDefaultTimeout(7000);
    const errors = [];
    p.on('pageerror', (error) => errors.push(error.message));
    p.on('dialog', (d) => {
      errors.push('Browser prompt: ' + d.type());
      void d.dismiss();
    });
    const missing = await p.goto(base + '/missing/page/');
    expect(missing.status()).toBe(404);
    await expect(p.getByRole('heading', {name:'Page not found'})).toBeVisible();
    await p.getByRole('link',{name:'Open workspace'}).click();
    await expect(p).toHaveURL(base+'/workspace/');
    console.log('PASS', name, 'missing page and return to workspace');
    for (const [slug, title, heading] of screens) {
      await p.goto(base + slug);
      const h1 = p.getByRole('heading', { level: 1, name: heading, exact: true });
      await expect(h1).toBeVisible();
      await expect(p).toHaveTitle(title + ' | Kinesis');
      await p.reload();
      await expect(h1).toBeVisible();
      await p.evaluate(async () => {
        await document.fonts.ready;
        for (const details of document.querySelectorAll('main details')) details.open = true;
      });
      for (const [width, height] of sizes) {
        await p.setViewportSize({ width, height });
        await p.evaluate(
          () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
        const offscreen = await p.evaluate(() => {
          const bad = [];
          if (document.documentElement.scrollWidth > innerWidth + 1) bad.push('horizontal overflow');
          for (const el of document.querySelectorAll(
            'main button, main input, select, textarea, summary, nav a',
          )) {
            const rect = el.getBoundingClientRect();
            if (!rect.width || el.closest('[aria-hidden=true]')) continue;
            if (rect.left >= -1 && rect.right <= innerWidth + 1) continue;
            let parent = el.parentElement;
            while (parent && !['auto', 'scroll'].includes(getComputedStyle(parent).overflowX))
              parent = parent.parentElement;
            if (!parent) bad.push(el.outerHTML.slice(0, 110));
          }
          return bad;
        });
        if (shots && (width === 1366 || width === 390 || offscreen.length))
          await p.screenshot({
            path: shots + '/' + name + '-' + width + slug.replaceAll('/', '-') + '.png',
            fullPage: true,
          });
        if (offscreen.length) errors.push(name + ' ' + slug + ' ' + width + ' ' + offscreen.join(', '));
      }
      console.log('PASS', name, slug, 'direct visit and reload');
    }
    await p.setViewportSize({ width: 390, height: 844 });
    const link = (label) => p.getByRole('link', { name: label, exact: true });
    for (const [slug, title] of screens.filter(([slug]) => slug !== '/new-session/')) {
      await expect(link(title)).toHaveAttribute('href', slug);
      await link(title).click();
      await expect(p).toHaveURL(base + slug);
      await expect(p.locator('main h1')).toBeVisible();
    }
    await p.goBack();
    await expect(p).toHaveURL(base + '/validation/');
    await p.goForward();
    await expect(p).toHaveURL(base + '/settings/');
    await p.getByText('How movements are counted', { exact: true }).tap();
    const definitions = p.getByRole('table', { name: 'Event definitions' });
    await expect(definitions).toBeVisible();
    await expect(definitions.locator('..')).toHaveCSS('border-top-width', '0px');
    await expect(definitions).toContainText('Audio transcript');
    await p.getByRole('button', { name: 'Quick guide' }).tap();
    await expect(p.getByRole('dialog')).not.toContainText(/icon credits|Solar/i);
    await expect(p.getByRole('dialog').getByRole('link', { name: /illustrated guides/ })).toHaveAttribute('href', '/docs/');
    await p.getByRole('button', { name: 'Close guide' }).tap();
    await p.getByRole('button', { name: 'Clear local data' }).click();
    const dialog = p.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await p.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await p.goto(base + '/session-review/details');
    await expect(p.locator('h1')).toHaveText('Review details');
    // Exercise the same file and touch controls without accessing the user's workspace.
    await p.setViewportSize({ width: 320, height: 568 });
    await link('Workspace').tap();
    await expect(p.getByRole('switch', { name: 'Automatic read' })).toBeChecked();
    await p.getByRole('switch', { name: 'Automatic read' }).click();
    await expect(p.getByRole('switch', { name: 'Automatic read' })).toHaveAttribute('aria-checked', 'false');
    const source = 'camera-' + 'research-'.repeat(10) + 'sample.webm';
    const sample = await readFile('tests/fixtures/vfr-test-pattern.webm.base64', 'utf8');
    await p
      .locator('input[accept="video/*"]')
      .first()
      .setInputFiles({
        name: source,
        mimeType: 'video/webm',
        buffer: Buffer.from(sample, 'base64'),
      });
    await expect(p.getByRole('status').first()).toContainText('SHA-256 verified', { timeout: 15000 });
    const action = (label) => p.getByRole('button', { name: label, exact: true });
    await action('Dismiss').tap();
    for (const [width,height] of sizes) {
      await p.setViewportSize({width,height});
      await expect(action('Analyze video')).toBeEnabled();
      await expect(action('Layers')).toBeVisible();
      await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const bar = await p.locator('.recording-bar').evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        const menu = rect('.manual-layers');
        const remove = rect('.remove-source');
        const review = rect('.recording-actions [aria-label="View report"]');
        return { fits: document.documentElement.scrollWidth <= innerWidth + 1,
          separate: remove.right <= menu.left && (review.right <= menu.left || review.top >= menu.bottom) };
      });
      expect(bar,name + ' manual player at ' + width).toEqual({fits:true,separate:true});
    }
    await p.setViewportSize({width:320,height:568});
    await action('Layers').tap();
    await expect(p.getByRole('switch',{name:'Automatic read'})).not.toBeChecked();
    await p.getByRole('switch',{name:'Mirror video'}).tap();
    await p.keyboard.press('Escape');
    await expect(p.getByRole('region',{name:'Video layers'})).toHaveCount(0);
    await action('View report').tap();
    await expect(p).toHaveURL(/\/session-review\/#session=[0-9a-f]{12}\.[0-9a-f]{12}$/);
    const savedLink = p.url();
    const selectedRevision = await p.locator('#review-selection').inputValue();
    await p.goto(base + '/session-review/#session=missing');
    await expect(p.getByText('This session is unavailable here')).toBeVisible();
    await p.goto(savedLink);
    await expect(p.locator('#review-selection')).toHaveValue(selectedRevision);
    await expect(p.locator('video')).toHaveCount(0);
    const menus = p.locator('.review-tools-menu > summary');
    await expect(menus).toHaveText(['Evidence and technical notes', 'Advanced tools and backups']);
    const [evidence, backups] = await menus.evaluateAll((nodes) => nodes.map((node) => {
      const style = getComputedStyle(node);
      return [style.fontSize, style.lineHeight, style.fontWeight, node.parentElement.offsetHeight];
    }));
    expect(evidence).toEqual(backups);
    await link('Review details').tap();
    await expect(p).toHaveURL(base + '/session-review/details/');
    await p.reload();
    await expect(p.locator('.source-tools select').first().locator('option:checked')).toHaveText(source);
    await action('Add note').tap();
    await action('Save note').tap();
    await expect(p.locator('.field-feedback').first()).toBeVisible();
    await p.locator('#obs-value-input').fill('2');
    await p.locator('#obs-desc').fill('The person nodded twice.');
    await action('Save note').tap();
    await action('Dismiss').tap();
    const editLink = p.getByRole('button', { name: /^Edit subject link/ });
    await editLink.tap();
    const linkForm = p.getByRole('dialog');
    await expect(linkForm.locator('[required]')).toHaveCount(4);
    await expect(linkForm.getByText('Required', { exact: true })).toHaveCount(4);
    const alias = linkForm.locator('#new-subject-alias');
    await alias.fill('   ');
    await action('Save link').tap();
    await expect(alias).toBeFocused();
    await expect(alias).toHaveCSS('outline-offset', '-2px');
    await expect(linkForm.locator('[aria-invalid="true"]')).toHaveCount(3);
    await alias.fill('Participant C');
    await linkForm.locator('#link-author').fill('EC');
    const note = linkForm.locator('#link-note');
    await action('Save link').tap();
    await expect(note).toBeFocused();
    await expect(note).toHaveAccessibleDescription(/visual detail/);
    await note.fill('Same blue shirt and seat after the cut.');
    await action('Save link').tap();
    await expect(linkForm).toHaveCount(0);
    await action('Dismiss').tap();
    await editLink.tap();
    await expect(alias).toHaveCount(0);
    await expect(linkForm.locator('[required]')).toHaveCount(3);
    await action('Cancel').tap();
    console.log('PASS', name, 'flat tables, review menus, required fields, inset focus and saved person link');
    // Check the populated layout separately. Mobile keeps the review draft mounted
    // while the player is shown. Larger screens give each its own column.
    for (const [width, height] of sizes) {
      await p.setViewportSize({ width, height });
      await expect(p.locator('#review-inspector')).toBeVisible();
      await action('Show player').tap();
      const panel = p.locator('#review-inspector');
      const player = p.locator('.review-player');
      await expect(player).toBeVisible();
      if (width <= 980) await expect(panel).toBeHidden();
      else await expect(panel).toBeVisible();
      // Sample a single rendered frame after the player opens and scrolls into view.
      // Separate Playwright round trips can read opposite ends of the layout change.
      const layout = await player.evaluate(async (el) => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const inspector = document.querySelector('#review-inspector').getBoundingClientRect();
        const stage = el.querySelector('[data-testid="video-stage"]').getBoundingClientRect();
        const controls = el.querySelector('.transport').getBoundingClientRect();
        return {
          columnGap: el.getBoundingClientRect().left - inspector.right,
          controlGap: controls.top - stage.bottom,
          width: document.documentElement.scrollWidth,
        };
      });
      if (width > 980) expect(layout.columnGap).toBeGreaterThanOrEqual(0);
      expect(layout.controlGap).toBeGreaterThanOrEqual(-1);
      expect(layout.width).toBeLessThanOrEqual(width + 1);
      await action('Return to details').tap();
    }
    await p.setViewportSize({ width: 320, height: 568 });
    await action('Show player').tap();
    await expect(p.locator('video')).toBeVisible();
    await action('Return to details').tap();
    await expect(p.locator('video')).toHaveCount(0);
    await action('Delete note').tap();
    await dialog.getByRole('button',{name:'Cancel'}).tap();
    await action('Delete note').tap();
    await dialog.getByRole('button',{name:'Delete note'}).tap();
    await expect(p.getByRole('status').first()).toContainText('Note deleted.');
    await expect(action('Delete note')).toHaveCount(0);
    await link('Back to recording').tap();
    await p.goBack();
    await expect(p).toHaveURL(base + '/session-review/details/');
    await expect(p.locator('.source-tools option:checked').first()).toHaveText(source);
    await p.goForward();
    await expect(p).toHaveURL(base + '/workspace/');
    await action('Switch to dark theme').tap();
    await action('Remove video').tap();
    await expect(dialog).toHaveAccessibleDescription(/stored video and tracking data/);
    await expect(dialog).toContainText(source);
    const panel = await p.locator('.confirm-dialog').boundingBox();
    expect(panel.x).toBeGreaterThanOrEqual(0);
    expect(panel.x + panel.width).toBeLessThanOrEqual(320);
    await dialog.getByRole('button', { name: 'Cancel' }).tap();
    await expect(p.locator('video')).toBeVisible();
    await action('Remove video').tap();
    await dialog.getByRole('button', { name: 'Remove video' }).tap();
    await expect(p.getByRole('status').first()).toContainText('Removed ' + source);
    await expect(p.getByTestId('empty-workspace-state')).toBeVisible();
    await p.locator('input[accept="video/*"]').first().setInputFiles({
      name:'duplicate.webm',mimeType:'video/webm',buffer:Buffer.from(sample,'base64'),
    });
    await expect(action('View report')).toBeVisible();
    await p.goto(base+'/comparison/');
    const unlink=p.getByRole('button',{name:/^Unlink /});
    await unlink.tap();
    await dialog.getByRole('button',{name:'Unlink recordings'}).tap();
    await expect(unlink).toHaveCount(0);
    await p.goto(base+'/new-session/');
    await action('Saved records for removed videos').tap();
    await expect(p.locator('.source-tools option:checked').first()).toContainText(source);
    await action('Delete saved records').tap();
    await dialog.getByRole('button',{name:'Delete records'}).tap();
    await expect(p.getByRole('status').first()).toContainText('Saved records deleted.');
    await p.reload();
    await expect(action('Saved records for removed videos')).toHaveCount(0);
    await p.goto(base+'/workspace/');
    await expect(p.locator('video')).toBeVisible();
    console.log('PASS',name,'delete note, unlink, find archived records alongside a video, erase and reload');
    console.log(
      'PASS',
      name,
      'touch import, review, inline validation, player, cancel, remove and notification',
    );
    expect(errors).toEqual([]);
    console.log('PASS', name, sizes.length + ' layouts per screen, navigation, Back, Forward and Escape');
  } finally {
    await browser.close();
  }
}
try {
  for (const name of (process.env.ROUTE_BROWSERS ?? 'chromium').split(',')) await checkEngine(name);
} finally {
  await server.close();
}
