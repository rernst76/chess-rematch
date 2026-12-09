import { defineProject } from 'vitest/config';

export default defineProject({
  define: { __APP_VERSION__: JSON.stringify('test'), __ENGINE_DIR__: JSON.stringify('/engine/test/'), __ENGINE_SCRIPT__: JSON.stringify('/engine/test/stockfish.js') },
  test: { name: 'pwa', environment: 'node', include: ['test/**/*.test.ts'] },
});
