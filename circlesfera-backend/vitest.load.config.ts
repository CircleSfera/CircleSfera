import { defineConfig, mergeConfig } from 'vitest/config';
import e2e from './vitest.e2e.config.js';

// Measures against a real database filled with made-up data, of a job of its
// own (.github/workflows/ops-ad-queries.yml). Never one that anybody uses.
const config = mergeConfig(
  e2e,
  defineConfig({ test: { testTimeout: 300_000, hookTimeout: 900_000 } }),
);
if (config.test) config.test.include = ['test/load/**/*.load-spec.ts'];

export default config;
