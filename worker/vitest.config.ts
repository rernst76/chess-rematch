import { defineProject } from 'vitest/config';
import { cloudflareTest } from '@cloudflare/vitest-plugin';

export default defineProject({
  plugins: [cloudflareTest({ wrangler: { configPath: '../wrangler.jsonc' } })],
  test: { name: 'worker', include: ['test/**/*.test.ts'] },
});
