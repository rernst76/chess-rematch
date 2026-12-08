import { defineProject } from 'vitest/config';
import { cloudflareTest } from '@cloudflare/vitest-plugin';

// The sync core is runtime-neutral, so it's tested in workerd against the real Worker.
export default defineProject({
  plugins: [cloudflareTest({ wrangler: { configPath: '../wrangler.jsonc' } })],
  test: { name: 'extension', include: ['test/**/*.test.ts'] },
});
