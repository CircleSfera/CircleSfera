# Architecture Decision Records (ADRs)

ADRs live here and sit at priority tier 4 in `AGENTS.md` (after schema, code, and API contracts).

| ADR | Title | Status |
| --- | --- | --- |
| [0001](./0001-profile-embedding-retention.md) | ProfileEmbedding retention | Accepted |
| [0003](./0003-one-active-platform-plan.md) | One active platform subscription plan per user | Accepted |
| [0004](./0004-feed-preferences.md) | Feed preference domain tables (hide post/author, mute keywords) | Accepted |
| [0005](./0005-livekit-live-streaming.md) | LiveKit for live streaming | Accepted |
| [0006](./0006-redis-bullmq.md) | Redis + BullMQ for cache, pub/sub, and jobs | Accepted |
| [0007](./0007-auth-cookies-csrf.md) | HTTP-only auth cookies + CSRF double-submit | Accepted (amended by 0032) |
| [0008](./0008-storage-providers.md) | Pluggable storage providers (S3, Cloudinary, local) | Accepted |
| [0009](./0009-feed-fan-out.md) | Hybrid feed fan-out | Accepted |
| [0011](./0011-ai-engineering-framework.md) | In-repository AI engineering framework under `.ai/` | Superseded by 0033 |
| [0012](./0012-webrtc-signaling-architecture.md) | WebRTC Voice & Video Call Signaling Architecture and Socket Event Compatibility | Accepted |
| [0013](./0013-admin-panel-admin-identity.md) | Admin Panel — separate Admin Identity, RBAC, MFA, admin.circlesfera.com | Accepted (amended by 0031) |
| [0014](./0014-account-trust-signals.md) | Account trust signals (Turnstile, email gate, KYC vs plan, abuse hashes) | Accepted (amended: plaintext IP kept 90 days) |
| [0015](./0015-user-profile-identity-split.md) | User / Profile identity split — account vs social profile, JWT `profileId`, admin `user.profile` shim | Accepted |
| [0016](./0016-analytical-warehouse-clickhouse.md) | Analytical warehouse (ClickHouse) + nightly ETL from Postgres | Proposed |
| [0017](./0017-content-presentation-shells.md) | Content presentation shells (create / broadcast / playback / vertical / stream) | Accepted |
| [0018](./0018-content-composer-ia.md) | Content Composer IA (dual-path Create + Mobile First) | Superseded by 0030 |
| [0019](./0019-bounded-domain-event-bus.md) | Bounded in-process domain event bus (EventEmitter2) — closed list of 4 accepted use categories | Accepted |
| [0020](./0020-media-lifecycle-state-machine.md) | Media entity with an explicit lifecycle state machine — 3-phase Expand/Switch/Contract rollout | Accepted |
| [0021](./0021-global-prisma-access-transactional-discipline.md) | Global Prisma access without a repository layer — transactional and domain-access discipline | Accepted |
| [0022](./0022-pagination-and-high-volume-query-policy.md) | Pagination and high-volume query policy — cursor/keyset, frozen ranking snapshot, and bounded-not-paginated | Accepted |
| [0023](./0023-external-provider-failure-classification.md) | External-provider failure classification and retry/idempotency/escalation policy (Stripe, OpenAI, Brevo, Slack, Push, LiveKit) | Accepted |
| [0024](./0024-vps-resource-budgets-and-scaling-triggers.md) | VPS resource budgets and scaling triggers — per-resource WARN/ALERT thresholds and escalation path (queue/media automatic, disk/RAM/DB/Redis pull-only, CPU absent) | Accepted |
| [0025](./0025-sign-in-per-profile-one-identity.md) | Sign-in per Profile, one identity behind — `User` stays the identity, credentials move to a `SignIn` that serves one or more Profiles; order of the changes | Accepted |
| [0026](./0026-backoffice-second-staff-site.md) | Backoffice — a second staff site on the same app, chosen by host, with the staff identity and sessions per site | Accepted |
| [0027](./0027-help-desk-module-with-host-contracts.md) | Help Desk — a module of the monolith behind host contracts, no imports from the social modules, every record per organization | Accepted |
| [0030](./0030-one-create-screen-one-canvas.md) | One Create screen and one full-screen editor for Posts, Stories, Frames and Lives; shared modules, video made on the server | Accepted |
| [0031](./0031-staff-identity-own-credentials.md) | Staff sign in with credentials of their own (invitation link, own password, passkeys next), never with a CircleSfera account; amends 0013 | Accepted |
| [0032](./0032-refresh-retry-grace-window.md) | A renewal retried within 30 seconds, while the token it issued is unused, is not taken as a stolen refresh token; conditional revoke; amends 0007 | Accepted (amended by 0036) |
| [0033](./0033-agent-framework-claude-code.md) | Agents carry a backlog item to production through Claude Code commands, agents and a guard hook; supersedes 0011 | Accepted |
| [0034](./0034-help-desk-own-package.md) | Help Desk — a product of its own in the package `circlesfera-helpdesk/`, its own database, sign-in and deploy, CircleSfera its first customer over HTTP; amends 0027 | Accepted (amended by 0035) |
| [0035](./0035-help-desk-host-contracts-no-shared-package.md) | The Help Desk and its hosts share no package for the host contracts; each side keeps its own signature code and types, held together by a fixed test vector; amends 0034 | Accepted |
| [0036](./0036-refresh-retried-more-than-once.md) | A renewal may be retried more than once within the 30 seconds; the first token used withdraws every other of the session, and a change of Profile takes the token held; amends 0032 | Accepted (amended by 0037) |
| [0037](./0037-renewal-known-by-its-id.md) | Each renewal of a session has an id: the same one repeated, however late, is never taken as a stolen token; amends 0036 | Accepted |

When adding a durable architectural choice, create `NNNN-slug.md`, link it from this table and add it as a row of Notion → Governance → Decision Register (domain Architecture). A change that is structural and also chooses a tool is one ADR only; a change that only swaps a tool is a technology decision (TD) in Notion, not an ADR (AD-004).
