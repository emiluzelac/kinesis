import { expect } from '@playwright/test';
import { routes } from '../src/routes.ts';

const home = 'https://kinesis-alpha.vercel.app/';

async function checkCredit(page) {
  await expect(page.locator('link[rel="license"]')).toHaveAttribute('href', '/licenses/source.txt');
  const footer = page.getByRole('contentinfo');
  await expect(footer.getByText('An Emil Uzelac kinetoscope', { exact: true })).toBeVisible();
  await expect(footer.getByRole('link', { name: 'Emil Uzelac', exact: true }))
    .toHaveAttribute('href', 'https://github.com/emiluzelac');
}

// Run against either the production preview or a deployed origin. Fetch public URLs only.
export async function checkPublicSite(browser, origin) {
  const context = await browser.newContext({ baseURL: origin, javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    const get = async (path) => {
      const response = await context.request.get(path);
      expect(response.status(), path).toBe(200);
      return response;
    };
    const response = await page.goto('/');
    expect(response.status()).toBe(200);
    expect(response.headers()['x-robots-tag'] ?? '').not.toMatch(/noindex/i);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', home);
    const meta = (key) => page.locator(`meta[name="${key}"], meta[property="${key}"]`).getAttribute('content');
    expect(await meta('robots')).not.toMatch(/noindex/i);
    expect(await meta('description')).toContain('coaching');
    await expect(page.locator('main h1')).toHaveCount(1);
    await expect(page.getByRole('link', { name: 'Analyze a video' })).toHaveAttribute('href', '/workspace/');
    await expect(page.locator('#sample-read')).toContainText('Lifted');
    await page.locator('#questions summary').first().click();
    await expect(page.locator('#questions details p').first()).toBeVisible();

    const app = JSON.parse(await page.locator('script[type="application/ld+json"]').textContent());
    expect(app).toMatchObject({ '@context': 'https://schema.org', '@type': 'SoftwareApplication', name: 'Kinesis', url: home });
    expect(await meta('og:url')).toBe(home);
    expect(await meta('twitter:card')).toBe('summary_large_image');
    for (const prefix of ['og', 'twitter']) {
      expect(await meta(prefix + ':title')).toBe('Kinesis | Conversation Coaching');
      expect(await meta(prefix + ':description')).toBeTruthy();
      expect(await meta(prefix + ':image')).toBe(app.image);
      expect(await meta(prefix + ':image:alt')).toBeTruthy();
    }
    expect(app.image).toBe(home + 'kinesis-social.jpg');
    // Load a real image document. Firefox can leave off-DOM decode() pending with JS disabled.
    const cover = await context.newPage();
    const image = await cover.goto(new URL(app.image).pathname);
    expect(image.status()).toBe(200);
    expect(image.headers()['content-type']).toContain('image/jpeg');
    expect(await meta('og:image:width')).toBe('1200');
    expect(await meta('og:image:height')).toBe('630');
    const dimensions = img => img.evaluate(el => [el.naturalWidth, el.naturalHeight]);
    expect(await dimensions(cover.locator('img'))).toEqual([1200, 630]);
    await cover.close();

    const robots = await (await get('/robots.txt')).text();
    expect(robots).toContain('Sitemap: ' + home + 'sitemap.xml');
    expect(robots).not.toMatch(/^Disallow:\s*\//im);
    const sitemap = await (await get('/sitemap.xml')).text();
    const entries = await page.evaluate(xml => {
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      const images = 'http://www.google.com/schemas/sitemap-image/1.1';
      return Array.from(doc.querySelectorAll('url'), entry => ({
        url: entry.querySelector('loc').textContent,
        images: Array.from(entry.getElementsByTagNameNS(images, 'loc'), node => node.textContent),
      }));
    }, sitemap);
    const paths = ['/docs/', '/docs/track-one-person/', '/docs/movement-and-voice/', '/docs/reports/',
      '/docs/practice/', '/docs/compare/', '/docs/privacy/'];
    expect(entries.map(e => e.url)).toEqual([home, ...paths.map(path => new URL(path, home).href)]);
    await expect(page.locator('header a[href="/docs/"]')).toBeVisible();
    await expect(page.locator('footer a[href="/docs/"]')).toBeVisible();
    await checkCredit(page);
    const repo = 'https://github.com/emiluzelac/kinesis';
    await expect(page.locator('footer').getByRole('link', { name: 'Source', exact: true })).toHaveAttribute('href', repo);
    expect(await (await get('/licenses/source.txt')).text()).toContain(repo);
    expect(await (await get('/licenses/mpl-2.0.txt')).text()).toContain('Mozilla Public License Version 2.0');
    const guide = await (await get('/llms.txt')).text();
    expect(guide).toContain(home + 'llms-full.txt');
    for (const [, id] of guide.matchAll(/\/#([\w-]+)\)/g)) await expect(page.locator('#' + id)).toHaveCount(1);
    const full = await (await get('/llms-full.txt')).text();
    expect(full).toContain('Track one person');
    for (const { url, images } of entries.slice(1)) {
      const path = new URL(url).pathname;
      const article = await page.goto(path);
      expect(article.status(), path).toBe(200);
      await checkCredit(page);
      expect(article.headers()['x-robots-tag'] ?? '').not.toMatch(/noindex/i);
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', url);
      expect(await meta('robots')).not.toMatch(/noindex/i);
      expect(await meta('og:url')).toBe(url);
      expect(await meta('og:title')).toBe(await page.title());
      expect(await meta('twitter:image')).toBe(app.image);
      expect(guide).toContain('(' + url + ')');
      expect(full).toContain('(' + url + ')');
      const schema = JSON.parse(await page.locator('script[type="application/ld+json"]').textContent());
      expect(schema).toMatchObject({ '@type': 'TechArticle', url, image: images,
        headline: await page.locator('main h1').innerText(), description: await meta('description') });
      await expect(page.locator('.side [aria-current="page"]')).toHaveAttribute('href', path);
      expect(await page.locator('.side a').evaluateAll(links => links.map(a => a.pathname))).toEqual(paths);
      for (const link of await page.locator('.contents a').all()) {
        await expect(page.locator(await link.getAttribute('href'))).toHaveCount(1);
      }
      expect(images.length).toBeGreaterThan(0);
      const figures = page.locator('a.screenshot');
      await expect(figures).toHaveCount(images.length);
      for (const [i, image] of images.entries()) {
        const figure = figures.nth(i);
        const src = new URL(image).pathname;
        const img = figure.locator('img');
        await expect(figure).toHaveAttribute('href', src);
        await expect(img).toHaveAttribute('src', src);
        await expect(img).toHaveAttribute('alt', /\S/);
        await img.scrollIntoViewIfNeeded();
        const size = [Number(await img.getAttribute('width')), Number(await img.getAttribute('height'))];
        await expect.poll(() => dimensions(img), { message: src }).toEqual(size);
        expect(full).toContain('(' + image + ')');
      }
    }
    await page.setViewportSize({ width: 360, height: 740 });
    await page.locator('.mobile summary').click();
    await page.locator('.mobile a[href="/docs/track-one-person/"]').click();
    await expect(page.locator('main h1')).toHaveText('Track one person');
    // The heading is in the static HTML and can arrive before the stylesheet.
    await page.waitForLoadState('load');
    await expect.poll(() => page.evaluate(() => document.fonts.status)).toBe('loaded');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    const [photo] = await Promise.all([page.waitForEvent('popup'), page.locator('figure img').click()]);
    await expect(photo).toHaveURL(new URL('/guide-images/speakers.jpg', origin).href);
    await photo.close();
    for (const path of ['/docs/internal.md', '/docs/exports/report.pdf', '/docs/unknown/']) {
      expect((await context.request.get(path)).status(), path).toBe(404);
    }
    for (const { path } of Object.values(routes)) {
      const html = await (await get(path)).text();
      expect(html, path).toContain('<meta name="robots" content="noindex"');
      expect(html, path).not.toContain('application/ld+json');
    }
  } finally {
    await context.close();
  }
}

// The no-script test above checks the direct image links. Also exercise the enhanced viewer.
export async function checkGuideViewer(browser, origin) {
  const context = await browser.newContext({ baseURL: origin, hasTouch: true });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    await page.goto('/docs/');
    const dialog = page.getByRole('dialog');
    const screenshot = page.getByRole('link', { name: 'Enlarge screenshot of Playback and readings' });
    await screenshot.focus();
    await screenshot.press('Enter');
    await expect(dialog).toHaveAccessibleName('Playback and readings');
    await expect(dialog.locator('img')).toHaveAttribute('src', '/guide-images/movement.jpg');
    await expect(dialog.getByRole('button', { name: 'Close image' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Zoom in' }).click();
    const frame = dialog.getByRole('region');
    await expect.poll(() => frame.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
    const left = await frame.evaluate(el => el.scrollLeft);
    const box = await frame.boundingBox();
    await page.mouse.move(box.x + 150, box.y + 120);
    await page.mouse.down();
    await page.mouse.move(box.x + 70, box.y + 120, { steps: 6 });
    await page.mouse.up();
    expect(await frame.evaluate(el => el.scrollLeft)).toBeGreaterThan(left);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(screenshot).toBeFocused();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/docs/track-one-person/');
    const image = page.locator('figure img');
    await image.evaluate(el => el.scrollIntoView({ block: 'center' }));
    const top = await page.evaluate(() => scrollY);
    await image.tap();
    await expect(dialog).toHaveAccessibleName('Speaker selection');
    await expect(dialog.locator('img')).toHaveAttribute('src', '/guide-images/speakers.jpg');
    await dialog.locator('img').tap();
    await dialog.getByRole('button', { name: 'Zoom out' }).tap();
    await dialog.getByRole('button', { name: 'Close image' }).tap();
    await expect(dialog).toBeHidden();
    await expect(page.locator('.screenshot')).toBeFocused();
    expect(await page.evaluate(() => scrollY)).toBeCloseTo(top, 0);
    await page.getByText('Enlarge', { exact: true }).tap();
    await expect(dialog).toBeVisible();
    await page.touchscreen.tap(32, 44);
    await expect(dialog).toBeHidden();
    expect(context.pages()).toHaveLength(1);
    await expect(page).toHaveURL(new URL('/docs/track-one-person/', origin).href);
  } finally {
    await context.close();
  }
}
