import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// The tests that need a real, migrated PostgreSQL (HELPDESK_DATABASE_URL):
// `npm run test:db`. CI runs them after the drift check, on its Postgres.
// The unit tests (vitest.config.ts) need no database.
export default defineConfig({
  oxc: false,
  test: {
    globals: true,
    root: './',
    include: ['src/**/*.db-test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
  plugins: [
    swc.vite({
      module: { type: 'es6' },
    }),
  ],
});
