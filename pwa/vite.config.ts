import { defineConfig } from 'vite';
import pkg from '../package.json' with { type: 'json' };

// Served by the Worker as static assets (wrangler.jsonc `assets`); /api/* goes to the Worker.
export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: { main: 'index.html', sw: 'src/sw.ts' },
      // The service worker needs a fixed URL; everything else is content-hashed.
      output: { entryFileNames: (chunk) => (chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js') },
    },
  },
  server: { proxy: { '/api': 'http://localhost:8787' } },
});
