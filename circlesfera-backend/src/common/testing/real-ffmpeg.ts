import { spawnSync } from 'node:child_process';

/**
 * Whether the video program is installed, for the tests that make real files
 * with it. On a computer without it they are skipped; where the checks that
 * let a change in are run, its absence is a failure, or they would go on
 * being skipped with no one knowing.
 */
export const hasFfmpeg =
  spawnSync('ffmpeg', ['-version']).status === 0 &&
  spawnSync('ffprobe', ['-version']).status === 0;

if (!hasFfmpeg && process.env.CI) {
  throw new Error('ffmpeg is not installed: the tests that need it would skip');
}

/** Time for a test that makes real videos: a busy machine takes many seconds. */
export const REAL_RUN_TIMEOUT_MS = 60_000;
