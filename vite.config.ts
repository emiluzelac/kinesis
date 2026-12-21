import { prepareAssets } from './config/prepare-assets.mjs';
import { matchPage, pages, routes } from './src/routes.ts';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { LandingPage } from './src/landing';
import { docsPages } from './config/docsPage';
import fs from 'fs';
import deployment from './vercel.json' with { type: 'json' };
import path from 'path';
import { defineConfig, type PreviewServer, type ViteDevServer } from 'vite';
import { INFERENCE_WORKER_CSP, needsInferenceWorkerPolicy } from './config/inference-network-policy.mjs';

// The same entry document serves every app page, including direct visits and refreshes.
function serveWorkspace(server: ViteDevServer | PreviewServer, preview = false) {
  server.middlewares.use((request, _response, next) => {
    const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
    if (pathname === '/docs' || pathname.startsWith('/docs/')) {
      const guidePath = pathname.replace(/\/index\.html$/, '/').replace(/\/?$/, '/');
      const html = docsPages.get(guidePath);
      if (html && preview) {
        request.url = guidePath + 'index.html';
        return next();
      }
      _response.writeHead(html ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' });
      _response.end(html ?? fs.readFileSync(path.resolve(import.meta.dirname, 'public/404.html')));
      return;
    }
    const page = matchPage(pathname);
    if (page) request.url = '/workspace/index.html';
    else if (!['/', '/index.html'].includes(pathname) && request.headers.accept?.includes('text/html') &&
      !/\.[^/]*$/.test(pathname.replace(/\.html$/, ''))) {
      _response.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      _response.end(fs.readFileSync(path.resolve(import.meta.dirname, 'public/404.html')));
      return;
    }
    next();
  });
}

export default defineConfig(async ({ isPreview }): Promise<import('vite').UserConfig> => {
  if (!isPreview) await prepareAssets();
  return {
    appType: 'mpa',
    // Discover the worker-only dependencies at startup. Finding them on the
    // first import causes a development server reload during the user's upload.
    optimizeDeps: { include: ['mediabunny', '@mediapipe/tasks-vision', '@huggingface/transformers'] },
    build: {
      license: { fileName: 'licenses/bundled-dependencies.txt' },
      rolldownOptions: {
        input: ['index.html', 'workspace/index.html'],
        output: { codeSplitting: { groups: [
          { name: 'ui-runtime', test: /node_modules\/(@headlessui|@floating-ui|@emiluzelac\/icona)\// },
          { name: 'react-runtime', test: /node_modules\/(react|react-dom|scheduler)\// },
        ] } },
      },
    },
    plugins: [
      react(),
      {
        name: 'distribution-notices',
        apply: 'build',
        generateBundle() {
          this.emitFile({
            type: 'asset',
            fileName: 'licenses/mpl-2.0.txt',
            source: fs.readFileSync(path.resolve(import.meta.dirname, 'LICENSE')),
          });
          for (const name of ['LICENSE', 'NOTICE']) {
            const fileName = 'licenses/mediapipe-' + name.toLowerCase() + '.txt';
            const source = fs.readFileSync(path.resolve(import.meta.dirname, 'node_modules/@mediapipe/tasks-vision', name));
            this.emitFile({ type: 'asset', fileName, source });
          }
        },
      },
      tailwindcss(),
      {
        name: 'kinesis-pages',
        configureServer: server => serveWorkspace(server),

        generateBundle() {
          for (const [path, source] of docsPages) {
            this.emitFile({ type: 'asset', fileName: path.slice(1) + 'index.html', source });
          }
        },

        // The workspace reads local data in the browser.
        transformIndexHtml(html, { path, bundle }) {
          if (path !== '/index.html' || !bundle) return html;
          const markup = renderToString(createElement(LandingPage));
          return html.replace('<div id="root"></div>', () => `<div id="root">${markup}</div>`);
        },

        // Materialize the same routes on static hosts without a catch-all rewrite.
        writeBundle({ dir }) {
          if (!dir) return;
          const entry = fs.readFileSync(path.join(dir, 'workspace/index.html'), 'utf8');
          for (const page of pages) {
            if (page === 'workspace') continue;
            const target = path.join(dir, routes[page].path);
            fs.mkdirSync(target, { recursive: true });
            fs.writeFileSync(path.join(target, 'index.html'), entry.replace('Workspace | Kinesis', routes[page].title + ' | Kinesis'));
          }
        },
      },
      {
        name: 'inference-worker-network-policy',
        configureServer(server) {
          server.middlewares.use((request, response, next) => {
            if (needsInferenceWorkerPolicy(new URL(request.url ?? '/', 'http://localhost').pathname)) response.setHeader('Content-Security-Policy', INFERENCE_WORKER_CSP);
            next();
          });
        },
        configurePreviewServer(server) {
          server.middlewares.use((request, response, next) => {
            for (const { key, value } of deployment.headers[0].headers) response.setHeader(key, value);
            if (needsInferenceWorkerPolicy(new URL(request.url ?? '/', 'http://localhost').pathname)) response.setHeader('Content-Security-Policy', INFERENCE_WORKER_CSP);
            next();
          });
          serveWorkspace(server, true);
        },
      },
    ],
    server: {
      // Keep inference workers from opening a development console transport.
      forwardConsole: false,
    },
  };
});
