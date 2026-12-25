# ADR-0024: VPS resource budgets and scaling triggers

- **Status:** Accepted
- **Date:** 2026-09-26
- **Deciders:** CircleSfera engineering

## Context

CircleSfera runs as a single-VPS deployment (OVH, `docker-compose.prod.yml`: postgres, redis,
backend, frontend, nginx-proxy co-located). Two of seven resource dimensions — BullMQ queue depth and
media (video transcoding) backlog — already have measurable WARN/ALERT thresholds that are evaluated
proactively and escalate automatically (`OperationalMetricsService`, OBS-003). The other five (CPU,
RAM, disk, database, Redis) either have a threshold that is only checked on request, or no threshold
at all. This ADR states each resource's current signal, threshold, and escalation path explicitly, so
"the VPS is under pressure" stops being a judgment call made after the fact.

The exact OVH VPS tier (vCPU count, RAM size, disk size) is an infrastructure-account fact, not
something derivable from the repository, and is intentionally left unspecified here — thresholds
below are expressed relative to capacity (percentages) or as absolute Node-process limits, not as
host-specific absolute numbers. Recording the current tier is ops bookkeeping outside this ADR's
scope, not a blocker to defining the policy.

## Decision

### Per-resource budget and escalation path

| Resource | Signal source | WARN | ALERT | Escalation path today | Scaling action when sustained |
| --- | --- | --- | --- | --- | --- |
| **Queue backlog** (per BullMQ queue) | `OperationalMetricsService` (`observability/operational-metrics.service.ts`) | 100 waiting / 10 failed / 60s oldest-job-age | 500 waiting / 50 failed / 300s oldest-job-age | **Automatic when a Slack webhook is configured** — cron every minute (`@Cron(EVERY_MINUTE)`), emits `system.incident`, which `SlackService` sends to Slack on any ALERT (it no-ops if `SLACK_WEBHOOK_ALERTS`/`SLACK_WEBHOOK_URL` are unset) | Increase worker `concurrency` for the affected queue (`queue-policy.constants.ts`), or add a second backend replica if concurrency is already maxed |
| **Media transcoding backlog** | `OperationalMetricsService` (reads `video-transcoding` queue) | 20 waiting jobs | 100 waiting jobs | **Automatic when a Slack webhook is configured** — same cron/escalation as above | Same as queue backlog; video transcoding is CPU-bound, so also consider vertical VPS scaling before adding concurrency (ffmpeg workers contend for the same CPU) |
| **Disk** | `DiskHealthIndicator.checkStorage('storage', { path: '/', thresholdPercent: 0.9 })` (`health/health.controller.ts`) | — (binary up/down only) | 90% of `/` | **Recurring detection, no alerting** — part of `/api/v1/health`, which the backend Docker healthcheck calls every 15s (`docker-compose.prod.yml`); a failing check marks the container unhealthy and the deploy pipeline's health probe consumes that state, but nothing sends an alert on it between deploys | Prune old pre-deploy Postgres backups / rotate logs; if media-driven, this is the trigger to execute the S3/Cloudinary migration documented in ADR-0008 rather than growing local disk indefinitely |
| **RAM (Node process)** | `MemoryHealthIndicator.checkHeap` / `checkRSS`, 1GB each (`health/health.controller.ts`) | — (binary up/down only) | 1GB heap or 1GB RSS | **Recurring detection, no alerting** — same 15s Docker healthcheck path as disk | Restart the backend container (transient leak) or increase the container memory limit / VPS RAM if sustained across restarts |
| **Database (Postgres)** | `PrismaHealthIndicator.pingCheck` (connectivity only) | — | connection failure | **Recurring detection, no alerting** — same 15s Docker healthcheck path as disk | Investigate connection pool saturation (`pg_stat_activity`) or vertical scale; no query-latency or pool-saturation threshold exists yet (see Known gaps) |
| **Redis** | `RedisHealthIndicator.pingCheck` (`health/redis-health.indicator.ts`, ARCH-002) | — | connection/ping failure | **Recurring detection, no alerting** — same 15s Docker healthcheck path as disk | Investigate `INFO memory` / eviction rate manually; no memory-usage-percentage threshold exists yet (see Known gaps) |
| **CPU** | None | — | — | **Not implemented** | N/A until a signal exists (see Known gaps) |

### Escalation tiers, stated explicitly

1. **Automatic (push), when a Slack webhook is configured:** queue backlog and media backlog only.
   Evaluated every minute, escalates to the Slack incident channel via the `system.incident` event
   (`EVENT_OWNERS['system.incident'] = 'SlackService'`, per ADR-0019) the moment any ALERT threshold
   is crossed — `SlackService` itself no-ops if `SLACK_WEBHOOK_ALERTS`/`SLACK_WEBHOOK_URL` aren't set,
   so this tier's guarantee is conditional on that configuration being present in production.
2. **Recurring detection without escalation:** disk, RAM, database, Redis. All four are evaluated
   every 15 seconds by the backend Docker healthcheck (`docker-compose.prod.yml`, which calls
   `/api/v1/health`) — this is scheduled, automatic detection, not a human polling. A failing check
   marks the container unhealthy, and the deploy pipeline's health probe and rollback
   (`07-production-change-control.md` section 4) consume that state at deploy time. What's missing is
   escalation: no repository path pages anyone when the state changes between deploys. An operator (or
   the next deploy) is still how these get noticed today.
3. **Absent:** CPU has no signal of any kind, automatic or manual.

## Consequences

- Queue and media pressure are caught within a minute, any time, independent of deploys, **provided a
  Slack webhook is actually configured in production** — this tier's guarantee is conditional, not
  unconditional, and should be verified rather than assumed.
- Disk/RAM/DB/Redis pressure is evaluated every 15 seconds by the backend Docker healthcheck, and a
  failing check can make the deploy pipeline refuse or roll back a deploy into an already-degraded
  host — but the pressure can still persist unnoticed *between* deploys, because no repository path
  turns that recurring unhealthy state into an alert. A slow disk leak discovered only because the
  next deploy's health probe fails is a real, accepted risk under this ADR, not something this
  documentation change resolves.
- CPU has no budget at all: a sustained CPU-bound backlog (e.g. concurrent video transcodes) is only
  visible indirectly, through its effect on the media/queue thresholds above, never directly.

### Known gaps (documented, not fixed by this ADR)

Closing these is future work, not silently rolled into this documentation-gate ticket:

- Wire the existing 15s Docker healthcheck state (or a parallel check in `OperationalMetricsService`'s
  cron) for disk/RAM/DB/Redis to the same `system.incident` escalation path used by queue/media,
  instead of leaving detection un-escalated between deploys.
- Verify `SLACK_WEBHOOK_ALERTS`/`SLACK_WEBHOOK_URL` are actually set in production `.env.production`;
  the queue/media escalation tier above silently does nothing without them.
- Add a CPU signal (host load average via a lightweight exec, or `docker stats` scraped periodically)
  with a WARN/ALERT pair expressed relative to vCPU count once the VPS tier is on record.
- Add a Postgres connection-pool-saturation or query-latency threshold beyond bare connectivity.
- Add a Redis memory-usage-percentage or eviction-rate threshold beyond bare ping.
- Record the actual current VPS tier (vCPU/RAM/disk) somewhere in `circlesfera-documentation/` as an
  operational fact, so future percentage-based thresholds have an absolute baseline to reason about.

## Update (2026-11-25, ED-016)

**Correction to the queue and media rows above.** Until this update the automatic tier did not
work: `ObservabilityModule` registered none of the queues `OperationalMetricsService` injects
(`@Optional() @InjectQueue`), so the service watched no queue and the queue and media thresholds
never fired. The module now registers them (`OBSERVED_QUEUES`, with a test that resolves them),
so that tier works from this update on, still only when a Slack webhook is configured. It still
evaluates every minute, but each queue, metric and threshold tier is sent to Slack at most once per
UTC day (`DailyAlertGate`, `observability/daily-alert-gate.ts`). An alert counts as sent only when
`SlackService` reports that it reached Slack (`onDelivered` on the `system.incident` payload); one
that did not (Slack down, no webhook) is tried again on a later check the same day. The day's mark
is kept in this instance's memory, read first, and in Redis for restarts and other instances; a
claim is recorded in memory before anything is awaited, so overlapping checks never both send. A
lasting backlog is told once a day; a higher tier, or another metric, crossed later the same day is
told once too. The page and
the snapshot still show every threshold crossed on every evaluation.

The first known gap is closed for disk, RAM, database and Redis: `ResourceAlertsService`
(`operations/resource-alerts.service.ts`) reads them every 10 minutes and sends `system.incident`
to Slack when an ALERT threshold of the table above is crossed (disk 90% of `/`, heap or RSS 1 GB,
database or Redis not answering or not answering within 5 seconds), at most once per threshold per
UTC day, through the same `DailyAlertGate`. The thresholds are the health check's own (`health/resource-budgets.ts`). It is also
conditional on the Slack webhook being set. The database size and Redis memory have no threshold
in this ADR, so they are shown, not alerted; their thresholds remain a known gap. The values are
shown to staff on the Backoffice's Operations page, together with what the backend container cannot
see (each container's usage, Docker's disk use).

## Update (2026-11-25, PD-092): lives and recordings

> Superseded by the update of 2026-12-24 below: the two limits were removed.

Lives and their recordings run on CircleSfera's own LiveKit server and recorder (egress), on the
same VPS, so they get a budget of their own: a count of what runs at once, not a percentage.

| Resource | Limit (setting) | Start value | At the limit |
| --- | --- | --- | --- |
| Lives on air | `max_concurrent_lives` (1 to 500) | 10 | A new live is refused with `LIVES_FULL` (409); the host is told lives are full and to try again in a few minutes |
| Lives being recorded | `max_concurrent_recordings` (1 to 50) | 2 | The live goes on unrecorded (`SKIPPED_LIMIT`); the host is told before going live, and again on air if the recorder filled in between |

- **Where they are set:** Backoffice → global settings (`system_settings`), by staff with the
  `system` permission, without a deploy. A value outside the range is refused when saved. The
  defaults are written by `SystemSettingsService.ensureDefaults` and never overwrite a value staff
  set. `LIVE_RECORDINGS_AT_ONCE` (environment) is no longer read.
- **What counts:** a live marked on air whose room is open at the live service, or started within
  the host's join token lifetime plus a minute (6 minutes: the host may still join with it). A live
  whose room is gone (its host's app was closed without ending it) holds no place. When the live
  service cannot be asked within 3 seconds, the lives marked on air in the last 6 hours count
  (longer than the 4-hour longest recording, so long lives are counted; short enough that lives
  never ended cannot pile up and keep everyone off the air), and it is logged. A recording counts
  while its live is on air and its recording runs; the recorder's minute check settles recordings
  whose host left.
- **Reading the rooms:** a start reads them fresh. The go-live screen (`GET /live/capacity`,
  verified email, 20 a minute) and the Operations page share one reading for 5 seconds, so a slow
  live service is asked once, not once per caller. The screen does not count the host's own live
  on air, which the start ends.
- **Race safety:** each count and the write that takes a place happen under a Postgres advisory
  lock held to the end of the transaction (lives 7340002, recordings 7340001), so two starts at
  the same moment on any server never both take the last place.
- **Why these values:** each recording transcodes up to four people's camera and microphone to
  H.264 (720 x 1280, 30 fps) on the VPS CPU, which the video transcoding queue shares; a live
  without a recording only forwards media. The values are a start, not a measurement: they are
  moved from the CPU load and the recorder's behaviour seen under real lives.
- **Signal:** the Operations page shows lives on air and recordings running against their
  limits, and the lives marked on air without a room. There is no alert on these: reaching the
  limit is the designed behaviour, not an incident.

## Update (2026-12-24, PD-131): no limit on lives

The owner removed every limit on lives: how many are on air and recorded at once, how long a
recording is, how many a host schedules and how far ahead. `max_concurrent_lives` and
`max_concurrent_recordings` no longer exist, nor `GET /live/capacity`.

- **What keeps the rest of the app running:** the live service and the recorder run in containers
  with their own ceiling (`docker-compose.prod.yml`: 2 CPUs and 1 GB, 4 CPUs and 4 GB). Under more
  load than they take, lives and recordings get worse, and a recording may fail; the containers
  do not take more of the server.
- **How many are recorded:** as many as the recorder's processors take. It admits another while
  what the running ones use leaves one processor under 80% of its 4
  (`participant_cpu_cost: 1`; its own default sets 2 aside for each, one or two recordings in
  all). Lower would let in one too many: overloaded, it ends its heaviest recording. One it refuses goes on unrecorded, and its host is told on air.
- **Replays:** they have a queue of their own (`live-replays`, one at a time), so a long one does
  not keep the uploaded videos waiting. One the disk has no room for waits.
  Its memory (0.7 GB measured with 20 guest parts) is added to the backend's ceiling: 3840 MB.
- **What still stops a recording:** the disk. With under 8% free nothing more is recorded and the
  recordings running are stopped, their lives going on, because a full disk stops the database.
  The host is told the live is not being recorded.
- **What is not known:** how many lives and recordings those ceilings take. It was never measured.
  Recording what each person sends without encoding it again would take far less, and is not built. The network of
  the server is shared and has no ceiling of its own.
- **Signal:** the Operations page counts lives on air and recordings running. The disk alert
  (90% used) reaches staff before recordings stop (92%). A replay may use the disk up to 97%:
  making it is what lets the recorder's files go. A replay larger than that 5% of the disk (about
  8 hours of live for each 5 GB) waits until something else is deleted.

## Update (2026-12-25): what a live and a recording take, measured

`.github/workflows/ops-live-load-test.yml` starts the live service and the recorder of production
(same images, same ceilings) on a machine of GitHub (4 processors, AMD EPYC 9V74) and raises lives,
people watching and recordings until something is lost or refused. Two runs of the same model of
machine, whose speed is told apart by a fixed piece of work each run does first:

| Of one processor | Run 1 (7.44 s) | Run 2 (9.52 s) | Run 2 at the speed of run 1 |
| --- | --- | --- | --- |
| A person on screen | 0.011 | 0.012 | 0.010 |
| The picture and sound of one person, sent to one watching (about 2.1 Mbps) | 0.0043 | 0.0056 | 0.0044 |
| A person recorded | 0.66, and 300 MB | 0.84, and 300 MB | 0.66 |

- **People watching:** about 400 in all, over every live, with one person on screen in each: what
  90% of the live service's 2 processors gives. A live of four counts four times. In the test 200
  watching one live lost nothing, and 300 lost 17% with the machine itself at 85%, so the last step
  says as much of the machine as of the live service.
- **People recorded at once:** 3 or 4. The recorder took 4 in the first run and refused the fourth
  in the second. A host with three guests is four. One refused goes on unrecorded, and the host is
  told.
- **Recording is the first thing to run out**, by far, because the recorder encodes again what each
  person already sends encoded. PD-018 asks for no second encoding during the broadcast: that is
  the next change.
- **Memory of the live service:** between 145 and 925 MB of its 1 GB, going up and down with no
  relation to the load. It never went over in the test. It is what to watch next.
- **What is not known:** the speed of the server's own processors, which it shares with other
  projects, and of its network. These are figures of the test's machine.

## Update (2026-12-25): each camera and microphone is recorded as it is sent

The recorder no longer encodes anything while a live goes on, as PD-018 asks. It writes each camera
and each microphone to a file of its own, just as it is sent (`PASSTHROUGH`), and the replay puts
them together afterwards, encoding once.

Measured on the same kind of machine as above, with what the two ways take of the recorder:

| Of the recorder's container, for each person recorded | Encoded again (before) | As it is sent (now) |
| --- | --- | --- |
| Processor | 0.66 | 0.06 |
| Memory | 300 MB | about 73 MB |
| 24 people at once | not possible: 3 or 4 were its most | 1.38 processors and 1765 MB |

- **Memory is what runs out first now.** The recorder stops taking more while it still has a
  gigabyte to spare (`max_memory: 4` in production, `2` in the other environments;
  `memory_cost: 0.04` for each file): out of memory, everything it is recording would be lost at
  once. Worked out from the figures above, about 40 people at once in production.
- **A recorder that is full** is asked again each minute. A live of whose host nothing was kept in
  three tries counts as not recorded, and its host is told on air.
- **Voice and picture match.** `enable_sync_engine` has each file say when it began, by the clock. In
  a live of 90 seconds with a guest, cameras and microphones turned off and connections lost, every
  flash and every beep came out where it belonged within a tenth of a second, once the first five
  seconds passed; in those, both came up to two tenths late together. This is with VP8, which is what
  the app sends (`LIVE_ROOM`); an H.264 file does not keep when its first picture came, and was up to
  eight tenths off.
- **A replay takes more to be made** than when the host's file was used nearly as it was, but it is
  made afterwards, one at a time. 93 seconds of live with a guest took 23 seconds on the machine of
  the test.
- **What a replay takes of the backend's memory:** 0.9 GB with 20 guests, the most it has; the files
  of any other are left out of it. A microphone turned off for an hour takes 70 MB, given to the
  converter as a sound; left for it to fill, it took 3.2 GB and put what came next out of place.
- **Signal:** the resource alerts tell the team, once a day, when the lives reach 70% of the 400 people
  sent above, or their recordings 70% of the 80 cameras and microphones of those 40 people
  (`circlesfera-backend/src/health/resource-budgets.ts`). Nothing is refused by it.
- **What is not known** stays as above: the speed of the server's own processors and network.

## Update (2026-12-25): what ads take of the database, measured

`.github/workflows/ops-ad-queries.yml` fills an empty Postgres on a machine of GitHub with 200,000
people, 2,000 campaigns on the air with 3 ads each, 40,000 over and 1.8 million rows of who saw what,
and times the app's own services. It fails when one goes over its budget
(`circlesfera-backend/test/load/ad-queries.load-spec.ts`).

| What | Half of the runs under | Budget |
| --- | --- | --- |
| Choosing the ads of a page: feed, Frames, someone who objects, someone who hid 200 advertisers | 29, 26, 21 and 25 ms | 60 ms |
| Charging a view | 14 ms | 60 ms |
| Counting the people there are to reach, by country and language (every ten minutes at most) | 76 ms | 3 s |
| Looking for views that were not real, each hour: with none | 1 ms | 3 s |
| The same, with 30 accounts labelled as automated (50 campaigns, one run) | 347 ms | none |
| Erasing who saw what, each night, with nothing to erase | under 1 ms | 60 s |

- **Choosing the ads of a page took 146 ms before**, with 4,000 campaigns over: it read every ad on
  the air with its post and its advertiser. Now the ad sets are drawn first, by the budget they have
  left, and only the ads of the first 60 are read; more when too few of those can be shown.
- **What grows:** the first read brings every ad set on the air that reaches the person, so it grows
  with the campaigns running at once, not with those over. Past some 5,000 at once, measure again.
- **What is not known:** the speed of the server's own processors, what many pages asked for at the
  same time take, and an erasure with rows to erase.
