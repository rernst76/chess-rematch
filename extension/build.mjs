// Builds the unpacked extension into dist/ (load it from chrome://extensions → "Load unpacked").
import { build } from 'esbuild';
import { cp, rm } from 'node:fs/promises';

const dist = new URL('./dist/', import.meta.url).pathname;
await rm(dist, { recursive: true, force: true });
await build({
  entryPoints: ['src/background.ts', 'src/options.ts', 'src/popup.ts'],
  bundle: true,
  format: 'esm',
  target: 'chrome120',
  outdir: dist,
  logLevel: 'info',
});
await cp(new URL('./static/', import.meta.url).pathname, dist, { recursive: true });
