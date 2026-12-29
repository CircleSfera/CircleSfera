# Operational and Support Scripts — CircleSfera

Collection of automation, database, diagnostic, deployment, verification, and documentation tools for CircleSfera.

---

## 1. Script Matrix

| Command / Script | Environment | Purpose | Risk Level |
| :--- | :--- | :--- | :--- |
| `npm run repo:verify-protection`<br>`node scripts/verify-branch-protection.mjs` | Local / CI | Audits GitHub branch protection rules on `main` (reviews, status checks, admin enforcement). | **Low** (Read-only) |
| `npm run repo:enforce-protection`<br>`node scripts/verify-branch-protection.mjs --enforce` | Local / CI | Synchronizes and enforces target branch protection rules on `main` via GitHub API. | **Medium** (Updates repo rules) |
| `npm run nginx:lint`<br>`node scripts/test-nginx-config.mjs` | Local / CI | Validates Nginx syntax, bounded defaults (60s), and scoped upload/streaming exceptions. | **Low** (Static analysis) |
| `npm run docker:verify-digests`<br>`node scripts/verify-container-digests.mjs` | Local / CI | Validates that all Dockerfiles, Compose manifests, and CI workflows specify immutable `@sha256:` digests. | **Low** (Static analysis) |
| `node scripts/scan-container-images.mjs [--own <image>]... [--summary <file>]` | CI (daily) / Local | Scans our own built images and every image pinned in the Dockerfiles and Compose files with Trivy (pinned by digest). Fails only on a fixable CRITICAL in an application dependency of our own image; everything else warns. Tests: `node --test scripts/scan-container-images.test.mjs`. | **Low** (Read-only) |
| `npm run audit:deps`<br>`node scripts/audit-dependencies.mjs` | Local / CI | Scans production dependencies across all workspaces, enforcing SLA thresholds and checking `.dependency-security-exceptions.json`. | **Low** (Static audit) |
| `npm run verify:lockfiles`<br>`node scripts/verify-lockfile-integrity.mjs` | Local / CI | Validates manifest-to-lockfile synchronization, SHA-512 hashes, and registry signatures across all workspaces. | **Low** (Static audit) |
| `npm run check:deps` (in a package)<br>`node ../scripts/check-module-boundaries.mjs` | Local / CI | Runs dependency-cruiser over the package's `src/` with its `.dependency-cruiser.cjs`; fails on a broken boundary rule, and when any source file was not read (no TypeScript parser: @swc/core missing). | **Low** (Static analysis) |
| `npm run check:queries` (in the backend or the Help Desk)<br>`node ../scripts/check-database-queries.mjs` | Local / CI | Compares the Prisma calls of `src/`, `test/`, `scripts/` and `prisma/` with the types of the generated client; fails on a field the schema does not have, which the compiler lets through when part of the query is built apart, on a part typed as `any` or `Record<string, …>`, and when it recognises no query (client not generated). Reads the types with `@circlesfera/typescript-classic` (TypeScript 6), since TypeScript 7 has no JavaScript API. | **Low** (Static analysis) |
| `npm run db:backup`<br>`./scripts/backup-postgres.sh` | VPS / Local | Logical PostgreSQL dump (`pg_dump -Fc`), TOC integrity validation, local retention, and optional S3 sync. | **Low** (Read-only) |
| `./scripts/backup-media.sh`<br>`./scripts/backup-media.sh check <folder>` | VPS (OVH) | Copies the media volume, read through the backend container (`MEDIA_REACH`), into a folder that shares with the copy before every file that did not change (hard links); kept 30 days, and only when whole. `check` restores the newest copy into a folder and compares it with the media. Run by the cron and the drill below. Tests: `node --test scripts/backup-media.test.mjs`. | **Low** (Read-only on the media) |
| `npm run db:restore`<br>`./scripts/restore-postgres.sh` | VPS / Local | Restores a custom-format dump produced by `backup-postgres.sh`. Requires explicit `CONFIRM=YES`. | **High** (Destructive on target DB) |
| `npm run db:verify-restore`<br>`./scripts/verify-backup-restore.sh` | CI / Local / Ops | Automated DR drill: creates/receives dump, asserts TOC, restores to ephemeral DB, and verifies tables/migrations. | **Low** (Isolated in temp DB) |
| `./scripts/install-backup-cron.sh` | VPS (OVH) | Installs the daily 02:00 UTC backup and the weekly restore drill (Sundays 04:00 UTC) in the production server's crontab. The production deploy runs it on every deploy (ED-016). | **Medium** (Updates `crontab`) |
| `./scripts/backup-restore-drill.sh` | VPS (OVH) | Restores the newest dump into a temporary database and the newest copy of the media into a temporary folder, compares counts, and some files byte by byte, with the live data, then removes both. Run weekly by the cron above; alerts on failure. | **Low** (Isolated in temp DB and folder) |
| `./scripts/record-server-task.sh <task> ok\|failed\|expected [bytes]` | VPS (OVH) | Notes in the database how a task of the cron above ended, so the Operations page of the Backoffice shows it and Slack is told when one has not worked for too long. Called by the cron itself. Tests: `node --test scripts/record-server-task.test.mjs`. | **Low** (Adds one row) |
| `bash scripts/ci-ffmpeg.sh <folder>` | CI | Leaves FFmpeg ready for the backend tests, from the copy kept between runs or, without one, from the system's packages. | **Low** (Runner only) |
| `npm run db:check-migrations`<br>`./scripts/check-prisma-schema-migrations.sh` | CI / Local | Detects drift between `schema.prisma` and physical Prisma migrations. | **Low** (Read-only against temp DB) |
| `npm run db:lint-migrations`<br>`node scripts/lint-migration-safety.mjs` | CI / Pre-commit | Audits destructive SQL statements (`DROP COLUMN`, `RENAME`, `SET NOT NULL`), enforcing Expand/Contract. | **Low** (Static analysis) |
| `npm run db:test-rollback`<br>`./scripts/test-migration-rollback.sh` | CI / Local / Ops | Simulates schema rollback in ephemeral DB by applying `down.sql` and verifying forward re-entrancy. | **Low** (Isolated in temp DB) |
| `circlesfera-backend/scripts/prisma-migrate-deploy.sh` | Prod Container | Executes `prisma migrate deploy` during startup, marking the migrations known to have failed on production as rolled back and applying them again (once). A migration that refuses before changing anything is never left recorded as failed, so the previous image can still start; a failed build of the username index (PD-110) has its invalid index dropped and is built again. Before the deploy it moves the recorded checksums of migrations whose comments were rewritten to their new files (`realign-migration-checksums.sql`, only where the old checksum is still recorded). The backend image runs it (`docker-compose.prod.yml`, `docker-compose.env.yml`); `test/migrate-deploy-recovery.e2e-spec.ts` runs it against a database of its own. | **Medium** (Applies migrations; drops only an invalid index) |
| `npm run env:upload`<br>`./scripts/upload-prod-env.sh` | Local Ops | Validates critical secrets in `.env.production` and updates `ENV_PRODUCTION_B64` secret via `gh`. | **Medium** (Updates secrets) |
| `./scripts/setup-github-e2e.sh` | Local Ops | Configures E2E testing credentials and feature flags in GitHub Secrets/Variables. | **Low** (Configuration) |
| `npm run ops:diagnose-crypto`<br>`node scripts/diagnose-message-crypto.mjs` | Ops Container | Diagnoses AES-256-GCM encryption status of messages (`Message.content`) against key candidates. | **Low** (Read-only) |
| `npm run smoke:profile-drift`<br>`node scripts/validate-profile-drift-smoke.mjs` | Local / Post-deploy | HTTP smoke test verifying User vs Profile identity segregation contracts. | **Low** (Controlled probes) |
| `npm run backend:cov`<br>`npm run test:cov --prefix circlesfera-backend` | CI / Local | Runs backend unit tests with V8 coverage and enforces critical-domain thresholds. | **Low** (Test runner) |

---

## 2. Usage Guide by Domain

### A. Repository & Change Control Governance

#### `verify-branch-protection.mjs`
Audits and enforces branch protection rules on the `main` branch to guarantee production change control:
- Mandates at least 1 approving review with automatic dismissal of stale approvals.
- Enforces conversation resolution on all pull request threads.
- Enforces CI Quality and Playwright Smoke required status checks.
- Enforces protections on repository administrators.
- Blocks branch deletion and force pushes.

```bash
# Verify branch protection rules (returns exit code 0 on pass, 1 on violation)
npm run repo:verify-protection

# Output machine-readable JSON metrics for CI audit
node scripts/verify-branch-protection.mjs --json

# Apply/synchronize required protection rules via GitHub API
npm run repo:enforce-protection
```

#### `test-nginx-config.mjs`
Statically audits and validates `nginx/master.conf.template` ensuring compliance with reliability and traffic management policies:
- Asserts block syntax and brace balancing.
- Ensures no unbounded 300s timeouts exist in global server blocks.
- Asserts `proxy_buffering on` on standard routes with bounded read timeout ($\le 60$s).
- Validates explicit 100MB body and unbuffered streaming exceptions for `/api/v1/uploads`.
- Validates 3600s keepalive and unbuffered duplex transmission for `/socket.io/`.
- Validates unbuffered chunked streaming for GDPR export downloads.
- Validates that the three nginx (`infra/host/nginx`, `nginx/`, `circlesfera-frontend/`) share one access log format, which writes no token or grant an address carries, and write nothing of a request to the error log, which would.

```bash
# Run static Nginx traffic policy linter
npm run nginx:lint
```

#### `verify-container-digests.mjs`
Statically audits all Dockerfiles, Compose manifests, and CI service containers to ensure complete cryptographic immutability:
- Asserts that all `FROM` statements in backend and frontend Dockerfiles specify an `@sha256:` digest.
- Asserts that all 3rd-party service container definitions in `docker-compose.prod.yml`, `docker-compose.yml` and `docker-compose.e2e.yml` specify an `@sha256:` digest.
- Asserts that CI workflow service containers in `ci-quality.yml`, `pr.yml`, and `playwright-nightly.yml` specify immutable digests.
- Prevents unpinned floating tags (e.g. `latest`, `alpine`, `pg16`) from introducing supply chain drift.

```bash
# Verify container image digests across the entire repository
npm run docker:verify-digests
```

#### `audit-dependencies.mjs`
Audits npm dependencies across root, backend, frontend, shared and helpdesk workspaces against severity policies:
- Enforces zero unexempt Critical (24h SLA) or High (7d SLA) vulnerabilities on production dependencies (`--omit=dev`).
- Validates exception rules in `.dependency-security-exceptions.json`, requiring package, advisory ID, reason, mitigation, and approving owner.
- Automatically fails CI if any approved exception has expired (`expiresAt` date in the past).
- Leaves out releases under `notAffected` in the same file: an advisory's range takes them in, but they never had the vulnerable code. Each entry holds for the exact versions read and one advisory; when that advisory changes, the code is read again.
- Fails when a workspace cannot be audited (the npm registry does not answer), after three tries.
- Supports `--all` for comprehensive scheduled security runs and `--json` for machine-readable output.

```bash
# Audit production dependencies (CI quality gate)
npm run audit:deps

# Audit all dependencies including devDependencies (weekly security schedule)
npm run audit:deps:all
```

#### `verify-lockfile-integrity.mjs`
Performs 7-point lockfile integrity and provenance verification across all 5 workspaces (root, backend, frontend, shared, helpdesk):
- **Check 1** — Enforces `lockfileVersion: 3` (npm 7+ / Node 18+) in every workspace.
- **Check 2** — Registry allowlist: all resolved URLs must point to `https://registry.npmjs.org/`. Non-allowlisted registries (mirrors, Verdaccio, private) fail the gate.
- **Check 3** — SHA-512 integrity presence: every non-bundled, non-local-symlink package must carry an `integrity` field.
- **Check 4** — No legacy override fields: packages with `_resolved` or `_integrity` shadow fields are rejected.
- **Check 5** — Well-formed sha512 SRI format (`sha512-<base64>`).
- **Check 6** — Declared-to-lockfile coverage: every `dependencies`/`devDependencies` entry in `package.json` must have a corresponding `node_modules/<pkg>` entry in the lockfile.
- **Check 7 (full mode)** — Registry spot-check: samples 5 packages per workspace and verifies lockfile `integrity` against the live npm registry `dist.integrity` to catch post-publication mutations.

```bash
# Structural checks only — used in CI (no outbound network required)
npm run verify:lockfiles:fast

# Full check including npm registry spot-checks — run locally before release
npm run verify:lockfiles
```

---

### B. Database Backups and Disaster Recovery

#### `backup-postgres.sh`
Generates a compressed custom-format logical dump, verifies Table of Contents (TOC) integrity, and rotates historical backups:
```bash
# Local backup with 30-day retention
DATABASE_URL="postgresql://user:pass@localhost:5432/CircleSfera" ./scripts/backup-postgres.sh

# Backup with automated off-host S3 upload
DATABASE_URL="..." S3_BACKUP_BUCKET="circlesfera-backups" ./scripts/backup-postgres.sh
```

#### `restore-postgres.sh`
Restores a verified dump. For operational safety, requires explicit confirmation:
```bash
CONFIRM=YES DATABASE_URL="postgresql://user:pass@localhost:5432/CircleSfera_restore" \
  ./scripts/restore-postgres.sh /path/to/pg_backup_YYYYMMDD_HHMMSS.dump
```

#### `verify-backup-restore.sh`
Automated Disaster Recovery (DR) restore drill. Performs an end-to-end backup and restore cycle in an isolated ephemeral database (`CircleSfera_restore_test`), validating TOC integrity, public table counts, Prisma migrations, and referential consistency without impacting production:
```bash
# Unattended drill (creates temp dump, restores, verifies, and tears down)
DATABASE_URL="postgresql://user:pass@localhost:5432/CircleSfera" npm run db:verify-restore

# Verify a specific existing dump file
DATABASE_URL="postgresql://user:pass@localhost:5432/CircleSfera" \
  ./scripts/verify-backup-restore.sh /path/to/pg_backup_20260917_020000.dump
```

#### `install-backup-cron.sh`
Configures daily 02:00 UTC logical backup execution on the production host:
```bash
cd /srv/circlesfera && ./scripts/install-backup-cron.sh
```

---

### C. Migrations and Schema Governance

#### `check-prisma-schema-migrations.sh`
Validates that changes in `schema.prisma` are strictly backed by physical SQL migrations in `prisma/migrations/`:
```bash
DATABASE_URL="postgresql://prisma:prisma@localhost:5432/schema_check" \
  ./scripts/check-prisma-schema-migrations.sh
```

#### `lint-migration-safety.mjs`
Static migration linter preventing destructive operations (`DROP COLUMN`, `RENAME`, `SET NOT NULL` without default) to maintain Expand/Contract backward compatibility ($N-1$):
```bash
# General scan of all migrations
npm run db:lint-migrations

# Scan only staged migrations in Git
npm run db:lint-migrations -- --staged
```

#### `test-migration-rollback.sh`
Simulates migration rollback in an isolated ephemeral database, executing `down.sql`, resolving Prisma state, and verifying forward re-entrancy:
```bash
DATABASE_URL="postgresql://user:pass@localhost:5432/CircleSfera" npm run db:test-rollback
```

---

### D. Secrets Management & Deployment

#### `upload-prod-env.sh`
Validates critical environment variables (`JWT_SECRET`, `ENCRYPTION_KEY`, `TURNSTILE_SECRET_KEY`, etc.) before encoding to base64 and uploading to GitHub Secrets (`ENV_PRODUCTION_B64`):
```bash
# Validate and upload secret
./scripts/upload-prod-env.sh

# Validate, upload secret, and trigger production deploy
./scripts/upload-prod-env.sh --deploy
```

---

### E. Diagnostics & Crypto

#### `diagnose-message-crypto.mjs`
Analyzes message encryption status during key rotation, classifying rows by plain text, active key encryption, or legacy keys:
```bash
DATABASE_URL="..." ENCRYPTION_KEY="..." node scripts/diagnose-message-crypto.mjs
```

---

### F. Smoke Checks

#### `validate-profile-drift-smoke.mjs`
Smoke test verifying User vs Profile identity segregation contracts:
```bash
npm run smoke:profile-drift
```

---

### G. Quality & Test Coverage Enforcement

#### `npm run backend:cov`
Executes backend unit tests with V8 coverage collection and enforces risk-based
coverage thresholds across critical domains (Security, Authorization, Payments,
Data Lifecycle, and Global baseline):
```bash
npm run backend:cov
```
