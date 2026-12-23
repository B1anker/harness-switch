import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pluginReact } from '@rsbuild/plugin-react';
import { defineConfig } from '@rstest/core';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [pluginReact()],
  // Worker threads reused across files, a fresh VM context for each one: the same
  // isolation as the default forks pool without paying process startup per file.
  pool: { type: 'vmThreads' },
  testEnvironment: 'happy-dom',
  setupFiles: ['./rstest.setup.ts'],
  // Dialog-heavy component tests can outrun the 5s default on slower CI runners;
  // keep a budget that matches the server suite instead of failing on timing.
  testTimeout: 30_000,
  hookTimeout: 30_000,
  resolve: {
    alias: {
      '@': path.resolve(rootDir, 'src'),
      '@pierre/diffs/react': path.resolve(rootDir, 'tests/stubs/pierre-diffs-react.tsx'),
    },
  },
});
