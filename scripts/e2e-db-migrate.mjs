// Applies the migrations to the database of the root Playwright journeys
// (docker-compose.e2e.yml, port 5433), or to E2E_DATABASE_URL when it is set,
// on macOS, Linux and Windows alike. It replaces a script that set
// DATABASE_URL with `VAR=value command`, which needs a POSIX shell.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const backend = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'circlesfera-backend',
);
const require = createRequire(path.join(backend, 'package.json'));
const prisma = path.join(
  path.dirname(require.resolve('prisma/package.json')),
  'build',
  'index.js',
);

const options = {
  cwd: backend,
  stdio: 'inherit',
  env: {
    ...process.env,
    DATABASE_URL:
      process.env.E2E_DATABASE_URL ||
      'postgresql://prisma:prisma@localhost:5433/circlesfera_e2e?schema=public',
  },
};

// Migrations whose comments were rewritten after they were applied keep the
// checksum of their new file, as the production start does, so that
// `migrate dev` never offers to reset this database; a failure here leaves
// the old checksums, which `migrate deploy` does not need.
spawnSync(
  process.execPath,
  [
    prisma,
    'db',
    'execute',
    '--file',
    'scripts/realign-migration-checksums.sql',
  ],
  options,
);

const run = spawnSync(process.execPath, [prisma, 'migrate', 'deploy'], options);
if (run.error) {
  console.error(`Prisma could not start: ${run.error.message}`);
  process.exit(1);
}
process.exit(run.status ?? 1);
