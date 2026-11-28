# circlesfera-helpdesk

The Help Desk as a product of its own, with CircleSfera as its first customer
([ADR-0034](../docs/adr/0034-help-desk-own-package.md), owner decision BD-036).
It never imports from `circlesfera-backend/` or `circlesfera-frontend/`: the
`no-circlesfera-app-import` rule in `.dependency-cruiser.cjs` fails
`npm run check:deps` when it does.

## Where the move stands: step 2 of 5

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
2. **Its own sign-in (this step).** Agents of every organization sign in to
   the Help Desk with their own accounts and a mandatory second factor. API
   only: the agent web app comes later. See "Agents' sign-in" below.
3. **The host contracts over HTTP.** Each contract becomes a call to an
   endpoint the organization configures, signed with a secret of that
   organization, with a timeout and a plain fallback. CircleSfera implements
   them in one integration module of `circlesfera-backend`.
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
side by side; CI runs it after the drift check, on the `helpdesk` schema of
its Postgres. It writes rows: point it at a database for tests only.

The server reads (names only; the values are set where it runs):

| Variable | Required | What it is |
| --- | --- | --- |
| `HELPDESK_DATABASE_URL` | always | The Help Desk database, never CircleSfera's `DATABASE_URL` |
| `HELPDESK_AUTH_KEY` | always | Secret. 32 random bytes in base64 (`openssl rand -base64 32`). Two keys are derived from it with HKDF-SHA256: the AES-256-GCM key of the agents' TOTP secrets and the HMAC-SHA256 key of their recovery codes. Changing it makes every enrolled second factor and every recovery code unusable |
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
