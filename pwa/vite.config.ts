import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import pkg from '../package.json' with { type: 'json' };

// Stockfish (plan 2.7, spec §6.3): the lite single-threaded build, which needs no
// cross-origin isolation. Shipped as-is under a versioned path; the .js finds its
// .wasm next to itself. The service worker caches /engine/* separately (sw.ts).
const require = createRequire(import.meta.url);
const stockfishDir = dirname(require.resolve('stockfish/package.json'));
const stockfishVersion = (JSON.parse(readFileSync(join(stockfishDir, 'package.json'), 'utf8')) as { version: string }).version;
const ENGINE_DIR = `/engine/${stockfishVersion}/`;
const ENGINE_FILES = ['stockfish-19-lite-single.js', 'stockfish-19-lite-single.wasm'];

function engine(): Plugin {
  return {
    name: 'rematch-engine',
    generateBundle() {
      for (const file of ENGINE_FILES) {
        this.emitFile({ type: 'asset', fileName: `${ENGINE_DIR.slice(1)}${file}`, source: readFileSync(join(stockfishDir, 'bin', file)) });
      }
    },
  };
}

// Served by the Worker as static assets (wrangler.jsonc `assets`); /api/* goes to the Worker.
export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __ENGINE_DIR__: JSON.stringify(ENGINE_DIR),
    __ENGINE_SCRIPT__: JSON.stringify(`${ENGINE_DIR}${ENGINE_FILES[0]}`),
  },
  plugins: [engine()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // Piece sets go into the stylesheet: the service worker only knows files index.html names (sw.ts).
    assetsInlineLimit: (file) => (file.includes('/src/pieces/') ? true : undefined),
    rollupOptions: {
      input: { main: 'index.html', sw: 'src/sw.ts' },
      // The service worker needs a fixed URL; everything else is content-hashed.
      output: { entryFileNames: (chunk) => (chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js') },
    },
  },
  server: { proxy: { '/api': 'http://localhost:8787' } },
});
