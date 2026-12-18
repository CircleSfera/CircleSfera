# circlesfera-helpdesk

The Help Desk as a product of its own, with CircleSfera as its first customer
([ADR-0034](../docs/adr/0034-help-desk-own-package.md), owner decision BD-036).
It never imports from `circlesfera-backend/` or `circlesfera-frontend/`: the
`no-circlesfera-app-import` rule in `.dependency-cruiser.cjs` fails
`npm run check:deps` when it does.

## Where the move stands: step 3 of 5

ADR-0034 moves the Help Desk out of the CircleSfera monolith by expand, copy,
switch and contract, one change per step:

1. **The package and its database.** A NestJS server with one
   endpoint, `GET /api/v1/health` (the server and its database answer), and
   its own Prisma schema and migrations. The schema holds the Help Desk models
   of `circlesfera-backend`, with the same tables and columns, every record
   with its organization; only the relations to CircleSfera's `User` and
   `Report` are gone, their columns kept as opaque references. The host
   contracts are copied to `src/host/helpdesk-host.contracts.ts`. Nothing is
   deployed, nothing is removed from `circlesfera-backend`, no ticket is moved,
   and the backend keeps serving support as it does today.
2. **Its own sign-in.** Agents of every organization sign in to
   the Help Desk with their own accounts and a mandatory second factor. API
   only: the agent web app comes later. See "Agents' sign-in" below.
3. **The host contracts over HTTP (this step).** Each contract becomes a call
   to an endpoint the organization configures, signed with a secret of that
   organization, with a timeout and a plain fallback. CircleSfera implements
   them in one integration module of `circlesfera-backend`. Built so far: the
   contracts that ask the host something, the handover, and the notices to
   requesters, the team and the staff log (through an outbox), in
   `src/host/host.module.ts`, for the ticket services of step 4 to use;
   CircleSfera's side comes next. See "Calling the host" below.
4. **The tickets copied and the app switched.** CircleSfera's tickets are
   copied row for row (the `reference` sequence moved past the highest one),
   checked, and the app uses the Help Desk's public API with CircleSfera's
   organization key. The Help Desk gets its own container, host name and
   deploy workflow.
5. **Contract.** The Help Desk tables and code are removed from
   `circlesfera-backend`, once the copy is checked. Removing those tables
   waits for the owner (ED-015).

## Running it

```bash
npm ci                     # also generates the Prisma client
npm run build && npm run typecheck && npm run lint && npm run check:deps
npm run test:cov           # coverage floors in vitest.config.ts
npm run test:db            # needs HELPDESK_DATABASE_URL to a migrated test database
```

`test:cov` needs no database (an in-memory stand-in). `test:db` runs the
tests that need a real PostgreSQL, such as the lockout under requests sent
side by side and the notice outbox taken by instances side by side; CI runs it after the drift check, on the `helpdesk` schema of
its Postgres. It writes rows: point it at a database for tests only.

The server reads (names only; the values are set where it runs):

| Variable | Required | What it is |
| --- | --- | --- |
| `HELPDESK_DATABASE_URL` | always | The Help Desk database, never CircleSfera's `DATABASE_URL` |
| `HELPDESK_AUTH_KEY` | always | Secret. 32 random bytes in base64 (`openssl rand -base64 32`). Two keys are derived from it with HKDF-SHA256: the AES-256-GCM key of the agents' TOTP secrets and the HMAC-SHA256 key of their recovery codes. Changing it makes every enrolled second factor and every recovery code unusable |
| `HELPDESK_HOST_SECRETS_KEY` | always | Secret, apart from `HELPDESK_AUTH_KEY`. 32 random bytes in base64 (`openssl rand -base64 32`). The AES-256-GCM key of each organization's host signing secret is derived from it with HKDF-SHA256. Changing it makes every kept signing secret unusable: each host is then set again with `organization:host`. `organization:host` reads it too |
| `HELPDESK_WEB_ORIGIN` | outside development and test | The agent web app's origin, such as `https://helpdesk.example.com`; a state-changing request from any other origin is refused |
| `HELPDESK_TRUST_PROXY` | no | Not a secret. How many proxies in front of the server to trust, a whole number, default 0. With 0 the address of a request is the socket's and `X-Forwarded-For` is ignored; behind proxies, set it to their number so the per-address throttle sees each client, not the proxy |
| `HELPDESK_PORT` | no | Default 3010 |
| `NODE_ENV` | no | `development` or `test` allow plain-HTTP cookies and no web origin; anything else, unset included, is production |

The server does not start when a required variable is missing or malformed.
Migrations: `npm run prisma:migrate`
against a local database. The drift check, as CI runs it, needs an empty
Postgres:

```bash
HELPDESK_DATABASE_URL=postgresql://user:pass@localhost:5432/empty \
  ../scripts/check-prisma-schema-migrations.sh circlesfera-helpdesk HELPDESK_DATABASE_URL
```

The server uses the schema the address names with `?schema=` (else
`public`), as the Prisma CLI and the migrations do.

## Agents' sign-in

An agent belongs to one organization (`HelpdeskAgent`, unique by organization
and email, the email kept lower-case). The same person in two organizations is
two agents. CircleSfera staff identities are not reused; an agent's link to
CircleSfera staff is the optional `hostRef`, a reference the CircleSfera
organization keeps.

- **Password**: argon2id, 12 to 128 characters.
- **Second factor, mandatory**: TOTP. The secret is encrypted at rest
  (AES-256-GCM, a key derived from `HELPDESK_AUTH_KEY`); a code is taken once
  (its time step is kept). Ten single-use recovery codes, shown once at
  enrolment and kept as their HMAC-SHA256 under another derived key.
- **Sessions**: opaque. A random 32-byte token in the `helpdesk_session`
  cookie (httpOnly, SameSite=Strict, Secure outside development and test);
  only its SHA-256 is stored. A session ends after 12 hours without use, 7
  days after it began, at sign-out, or when its agent is disabled.
- **Refusals**: an unknown organization, an unknown email, a wrong password and
  a disabled or locked agent get the same answer (a dummy hash is compared
  when there is no agent to compare against), and every refused sign-in,
  enrolment, second factor or invitation answers after the same floor of
  500 ms from the start of its handler.
- **Lockout**: five wrong passwords or codes in a row lock the agent for 15
  minutes. Each password or code is counted before it is checked, by one
  guarded `UPDATE ... RETURNING` that refuses a locked or disabled agent, so
  requests sent side by side check five at most between them; a right
  password gives its count back, and a whole sign-in starts it again. The
  routes before a session are also throttled per address (20 a minute, in
  memory: one instance; see `HELPDESK_TRUST_PROXY`).
- **Forged requests**: every POST carries `X-Helpdesk-Request: 1`, and an
  `Origin`, when sent, must be `HELPDESK_WEB_ORIGIN`. Every route needs a
  session except health and the routes before one.
- **Record**: `HelpdeskAgentAuthEvent`, append-only: what happened, to which
  agent, when. No address, user agent, password, token or code.

Routes, under `/api/v1/auth`:

| Route | Session | What it does |
| --- | --- | --- |
| `POST /accept-invitation` `{token, password}` | no | Sets the first password; answers the enrol step |
| `POST /sign-in` `{organization, email, password}` | no | `{step: 'second_factor', challenge}` or `{step: 'enroll', challenge, otpauthUri}` |
| `POST /enroll` `{challenge, code}` | no | Turns the second factor on; `{recoveryCodes}` once, and the session cookie |
| `POST /second-factor` `{challenge, code}` or `{challenge, recoveryCode}` | no | The session cookie (204) |
| `GET /me` | yes | The agent and the organization |
| `POST /sign-out` | yes | Ends this session |
| `POST /sign-out-everywhere` | yes | Ends every session of the agent |

A challenge lasts 5 minutes and takes 5 codes at most; an invitation lasts 24
hours. Both are used once.

### Creating organizations and agents

The owner runs these on the server, against the Help Desk database (after
`npm run build`, with `HELPDESK_DATABASE_URL` set). No email is sent: the
invitation token is printed once, to the terminal, and only its hash is kept.
The owner hands it to the agent in person or over a channel meant for
secrets; it is never pasted into a chat, a ticket, an email thread or a log.
The agent accepts it with `POST /api/v1/auth/accept-invitation` within 24
hours; until then whoever holds it can set the agent's password.

```bash
npm run organization:create -- --slug circlesfera --name CircleSfera
npm run agent:invite -- --organization circlesfera --email ada@example.com --name "Ada" --role ADMIN
```

Roles are `ADMIN` and `AGENT`; what an admin may do beyond an agent comes with
the steps that use it.

## Calling the host

Each organization's own product (its host) answers the host contracts of
`src/host/helpdesk-host.contracts.ts` at an endpoint the organization
configures. The operator sets it, with `HELPDESK_HOST_SECRETS_KEY` set too:

```bash
npm run organization:host -- --organization circlesfera --url https://api.example.com/helpdesk-host
npm run organization:host -- --organization circlesfera --clear
```

The URL is HTTPS, an origin and an optional path, with no query, fragment or
credentials. A host that points inward is refused: `localhost` and names
under it, and IP literals that are loopback, private (10/8, 172.16/12,
192.168/16), shared (100.64/10), link-local (169.254/16, fe80::/10),
unique-local (fc00::/7), site-local (fec0::/10), unspecified, multicast,
reserved (240/4 and broadcast), 192.0.0.0/24, benchmarking (198.18/15) or
documentation ranges, the IPv6 forms that carry an IPv4 address (NAT64
64:ff9b::/96 and 64:ff9b:1::/48, all of 6to4 2002::/16, IPv4-translated
::ffff:0:0:0/96), and IPv4-mapped forms of the IPv4 ranges. Only in development and test,
this machine (`localhost`, `127.0.0.1`, `[::1]`) is taken, over HTTP too. The
rule is checked when the URL is set and again on every call. Names are not
resolved: before anyone but the operator can set a host's URL, the
destination must also be checked when the connection is made.

The command makes a new 32-byte signing secret, keeps it encrypted and prints
it once, for the operator to set at the host as they hand over an invitation
token. Running it again for the same origin (another path included) makes a
new secret and keeps the one it replaces for 24 hours: until then every call
is signed with both, so the host can take the new one without a cut-off.
After that the old one is ignored. Running it again while those 24 hours run
keeps every secret printed since they started, because any of them may be the
one the host has: each still signs, newest first, and the 24 hours do not
move. A call carries 4 signatures at most, so a run that would pass that is
refused, changing nothing: wait until the 24 hours end, or use `--clear`.
Moving to another origin keeps no previous secret:
the old host is no longer called, and the new host never receives a
signature made with the old secret. `--clear` removes the URL and every
secret.

Each contract is `POST {url}/{contract}` with a JSON body:

| Contract | Body | Answer |
| --- | --- | --- |
| `requester-directory/describe` | `{requesterRefs}` | `{requesters: {[ref]: {id, email, profile: {username, avatar, fullName?} \| null}}}` |
| `agent-directory/describe` | `{agentRefs}` | `{agents: {[ref]: name}}` |
| `agent-directory/assignable` | `{}` | `{agents: [{ref, name}]}` |
| `service-level/level-of` | `{requesterRef}` | `{level: 'STANDARD' \| 'PRIORITY'}` |
| `account-card` | `{requesterRef}` | `{card: object \| null}` |
| `handover/open` | `{ticket: {id, requesterRef, subject, message}}` | `{caseRef: string \| null}` |
| `handover/withdraw` | `{caseRef}` | any JSON object |
| `handover/cases` | `{caseRefs}` | `{cases: {[ref]: {id, status, pending}}}` |

`handover/open` keeps one open case per ticket: asked again for a ticket
whose case is still open (a call that timed out and was sent again, two
agents at once), the host answers with that case instead of opening
another. So the Help Desk never withdraws a case its ticket points at: of two
agents handing one ticket over, the one that could not link the case leaves
it to the one that did.

A reference the host does not know is left out of a map. Every call carries
`X-Helpdesk-Organization: <slug>` and
`X-Helpdesk-Signature: t=<unix seconds>,n=<nonce>,v1=<hex HMAC-SHA256(secret, "<t>.<nonce>.<slug>.<contract>.<body>")>`,
where the nonce is 16 random bytes written as 32 lower-case hex characters,
new for every call and every attempt of a notice, the contract is its path
(such as `service-level/level-of`) and the body is the exact JSON string
sent, so a call cannot be replayed to another contract or for another
organization. While a previous secret is still valid the header carries one
`v1` per secret, the new one first, all over the same nonce
(`t=..,n=..,v1=<new>,v1=<old>`, 4 at most). The host checks the slug and the
contract it expects, accepts the call when any `v1` matches its secret, and
refuses a timestamp more than 5 minutes from its clock and a header whose
nonce is not exactly 32 lower-case hex characters
(`src/host/host-signature.ts`). The host also refuses a nonce it has already
accepted, whichever secret signed it: it keeps each accepted nonce for longer
than the 10 minutes a timestamp can be taken in (CircleSfera keeps it 15
minutes). Two calls alike made in the same second differ by their nonce, so
both are taken.

A call has 3 seconds, follows no redirect and reads 1 MiB at most. A timeout,
a non-2xx answer, a network error, invalid JSON or an answer of the wrong
shape is a failure, logged with the contract, the organization and the
reason only. A failure, or an organization without a host, gets the plain
answer: no requesters or agents, the standard service level, no account card,
no case. Opening or withdrawing a handover is never answered as if it had
worked: it fails with `HostUnavailableError`, whose message an agent can see.

### Notices

The notices tell the host something and ask nothing back: answer a
requester, remind them, tell the team, write the staff log. They are signed
and sent as the calls above, `POST {url}/{contract}`, and every body carries
`noticeId`, a UUID the Help Desk gives each notice. A notice can arrive more
than once (a retry after a host that took it but answered too late, or an
instance that stopped mid-send): the host does what a notice says once per
`noticeId` and answers 2xx to the repeats.

| Contract | Body |
| --- | --- |
| `requester-notifier/answer` | `{noticeId, ticket, body}`: the team answered; tell the requester by email, and in the product when `ticket.requesterRef` still exists there |
| `requester-notifier/remind` | `{noticeId, ticket, solvedInDays}`: the team waits for the requester; the ticket is solved in that many days without an answer |
| `requester-notifier/unmatched-sender` | `{noticeId, address}`: an email to the reply address matched no request; tell the sender it only receives answers to requests, and where a request is opened |
| `team-channel/ticket-opened` | `{noticeId, ticket: {id, reference}}`: a ticket was opened; either may be null |
| `team-channel/requester-replied` | `{noticeId, ticket}`: the requester answered in a ticket |
| `team-channel/email-in-trouble` | `{noticeId, trouble: {noTicket, senderMismatch, stuck}}`: counts only (last hour: sent to no ticket, sent by someone who is not the requester; kept unread for over 15 minutes) |
| `staff-action-log/record` | `{noticeId, agentRef, targetId, details, target: 'ticket' \| 'article'}`: what an agent did, for the host's staff audit log |

where `ticket` is
`{id, reference, subject, email, requesterRef: string | null, locale: string | null, replyTo}`,
`reference` the number shown to requester and agent, `email` the requester's
address, `locale` the language a request sent without an account gave, as a
language tag such as `en` or `es-419` (`null` when it gave none; the host
writes to that requester in the nearest language it has, and a host that
does not know the field may leave it), and `replyTo` the address their mail
app answers to, `''` while email in is off (the email then cannot be
answered). Any 2xx status in time
takes a notice; its body is not read but dropped at once, so a large or slow
body does not make a delivered notice a failure. For a notice, the 3 seconds
are for the answer's status.

A notice is written to the outbox (`HelpdeskHostNotice`) and returns at once:
the caller never waits for the host. Every notice method of the requester
notifier, the team channel and the staff action log takes, last, the
transaction to write the notice with: a service passes the transaction that
saves the change the notice is about, so a change that rolls back sends no
notice (an answer that was never saved emails no one). Without one, the
notice is written on its own. Without a transaction, the team channel's
`ticketOpened` never rejects (a notice it cannot write is logged) and the
caller need not wait for it. A caller that passes its transaction waits for
it before the transaction ends, and a failed write then rejects: it has
aborted the transaction, and PostgreSQL would turn the commit into a silent
rollback.

A worker in the Help Desk process looks at the outbox every 5 seconds. It
first gives up, in the database, every due notice that is 24 hours old or
has had 24 attempts already (left pending when the outcome of its last
attempt could not be written): it becomes `FAILED`, unsent. A notice with 24
attempts keeps the kind of the last failure it kept (`out-of-attempts` when
it kept none), whatever its age; any other gets the failure kind `expired`.
One line per contract, organization and failure kind is logged with their
count. The claim then takes up to 20 due notices made less than 24 hours ago
with fewer than 24 attempts, earliest due first, with `FOR UPDATE SKIP
LOCKED` (several instances never take the same one; none takes a notice 24
hours old by its own clock, or one with 24 attempts), and holds each for 5
minutes while it is sent, so one whose instance stopped is taken again after
that. The claim's statement returns everything the attempt sends, the
payload included: nothing is read after it, so an instance that stalls never
sends what a newer attempt left. A notice an attempt holds is left to it, and
given up once its lease ends if it is that old, or has had that many
attempts, by then. After a host outage of more than a day, the notices older
than a day are therefore given up, not sent. Then:

- **2xx**: delivered.
- **Anything else** (timeout, network error, non-2xx, an endpoint or secret
  that cannot be used): sent again after a wait that doubles from 30 seconds,
  of which half is kept and a random part of the other half added, capped
  at 1 hour (the first wait is 15 to 30 seconds; 24 attempts span 16 to 17
  hours).
  After 24 attempts, or when an attempt fails once the notice is 24 hours
  old, it is no longer sent: it stays as `FAILED` with the kind of the last
  failure, and one line is logged with the contract, the organization and
  that kind.
- **No host** (the organization has no endpoint when the notice is due):
  `SKIPPED` at once, never sent, nothing logged. A notice is not kept waiting
  for a host that may never be set.

Each attempt's outcome is written only if that attempt is still the latest
of a pending notice. An instance that stalls past its 5-minute lease while
another takes the notice again changes nothing with a late failure, and logs
one line with the contract and the organization. Its late 2xx still marks
the notice delivered: the host has that `noticeId` and does what it says
once, so the newer attempt, whatever its outcome, then changes nothing.

Nothing a notice says is ever logged, and only the kind of a failure is kept,
never what the host answered. A notice that becomes `FAILED` or `SKIPPED`
keeps no payload: what it said (answer bodies, addresses) is cleared at that
moment, and only its contract, organization, status, attempts, failure kind
and times stay, for counting. Delivered notices are deleted 7 days after
they were made; failed and skipped ones after 30. Pending ones are never
deleted.
