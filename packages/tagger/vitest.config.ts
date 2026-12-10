import { defineProject } from 'vitest/config';

export default defineProject({
  test: { name: 'tagger', environment: 'node', include: ['test/**/*.test.ts'] },
});
