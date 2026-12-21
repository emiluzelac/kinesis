// Render the public hero with its real logo, typeface and sample tracking canvas.
// Run after the production build. Commit the JPEG so deployment needs no browser.
import { preview } from 'vite';
import { launchBrowser } from './launch-browser.mjs';

const server = await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
let browser;
try {
  browser = await launchBrowser();
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/');
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.cover-photo canvas');
    return canvas?.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some(Boolean);
  });
  await page.addStyleTag({ content: `
    .landing { --gutter: 72px; }
    .cover-header { top: 68px; height: auto; border: 0; }
    .cover-header .wordmark img { width: 248px; }
    .cover-header nav, .workspace-link, .cover-tools, .cover-action { display: none; }
    .cover { height: 630px; padding-block: 0; }
    .cover-copy { margin: 206px 0 0; padding: 0; }
    .cover h1 { font-size: 98px; line-height: 1; }
    .cover-copy p { font-size: 32px; letter-spacing: -.025em; margin: 42px 0 0; width: auto; }
    .cover-photo canvas { opacity: .9; }
  ` });
  await page.locator('.cover-copy p').evaluate(el => { el.textContent = 'Video analysis for conversations'; });
  await page.evaluate(async () => {
    await Promise.all([...document.querySelectorAll('.cover-header img, .cover-photo img')].map(im => im.decode()));
    await document.fonts.ready;
  });
  await page.screenshot({ path: 'public/kinesis-social.jpg', type: 'jpeg', quality: 94 });
} finally {
  await browser?.close();
  await server.close();
}
