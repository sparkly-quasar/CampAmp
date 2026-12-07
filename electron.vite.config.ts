import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';

// For local test pages only (see scripts/fixture-server.mjs): lets the UI show
// their artwork and audio. Normal builds only allow Bandcamp's CDN.
const fixtures = process.env.CAMPAMP_FIXTURES;

export default defineConfig({
  main: {
    build: { rollupOptions: { input: { index: resolve(__dirname, 'src/main/index.ts') } } }
  },
  preload: {
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
          bandcamp: resolve(__dirname, 'src/preload/bandcamp.ts')
        }
      }
    }
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    build: { rollupOptions: { input: { index: resolve(__dirname, 'src/renderer/index.html') } } },
    plugins: [
      react(),
      {
        name: 'campamp-csp',
        transformIndexHtml(html, ctx) {
          let out = fixtures ? html.replaceAll('https://*.bcbits.com', `https://*.bcbits.com ${fixtures}`) : html;
          // The dev server's hot reload needs an inline script; builds never get this.
          if (ctx.server) out = out.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'");
          return out;
        }
      }
    ]
  }
});
