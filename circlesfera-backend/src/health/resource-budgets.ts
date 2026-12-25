/**
 * The ALERT thresholds of the resource budgets the health check
 * watches: the health check fails past them, and the Operations alert job
 * tells the team when one is crossed between deploys.
 */

/** The filesystem the disk budget is measured on. */
export const DISK_BUDGET_PATH = '/';

/** Share of the disk in use past which the disk is out of budget. */
export const DISK_ALERT_RATIO = 0.9;

/** The Node process heap in use past which it is out of budget (1 GB). */
export const HEAP_ALERT_BYTES = 1024 * 1024 * 1024;

/** The Node process resident memory past which it is out of budget (1 GB). */
export const RSS_ALERT_BYTES = 1024 * 1024 * 1024;

/**
 * Share of Redis's own maxmemory in use past which the Operations alert job
 * tells the team. Not a resource budget threshold and not in the health check:
 * with maxmemory and noeviction (docker-compose.prod.yml), a full Redis
 * refuses writes (queues, cache, LiveKit) while still answering PING, so
 * nothing else would show it. No alert when Redis has no maxmemory (0).
 */
export const REDIS_MEMORY_ALERT_RATIO = 0.8;

/**
 * What the live service takes under its ceiling in production: about this
 * many times a person on screen sent to a person watching, over every live.
 * Measured on another machine (ops-live-load-test.yml); ADR-0024 has the
 * figures. Past it, every live gets worse.
 */
export const LIVE_PEOPLE_SENT_MOST = 400;

/**
 * The cameras and microphones the recorder takes at once under its ceiling
 * in production, worked out from the same test: two for each person. Past it,
 * a live goes on unrecorded.
 */
export const LIVE_TRACKS_RECORDED_MOST = 80;

/**
 * Share of either past which the Operations alert job tells the team, in time
 * to add capacity. Nothing is refused by it.
 */
export const LIVE_ALERT_RATIO = 0.7;
