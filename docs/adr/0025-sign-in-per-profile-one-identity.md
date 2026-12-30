# ADR-0025: Sign-in per Profile, one identity behind

- **Status:** Accepted
- **Date:** 2026-10-08
- **Deciders:** CircleSfera owner, CircleSfera engineering

## Context

A `User` row is three things at once: the person (identity verification, date of birth, Stripe
customer, data rights, account-wide ban), the sign-in (email, password,
two-factor secret, passkeys, refresh tokens, reset and verification tokens) and the owner of one or
more `Profile` rows. A person with several Profiles has one email and one password for all of them.

The owner decided that each Profile signs in with its own credentials and holds its own Platform
Plan, while the identity behind stays one per person. A Profile may share a sign-in with another
Profile of the same person, or have its own. This is the model of Instagram accounts linked in an
Accounts Center.

Two ways to get there were weighed.

1. **Keep `User` as the sign-in and add an identity above it.** Each sign-in is a `User`; a person
   with two sign-ins has two `User` rows linked to one identity. The credential code stays as it is,
   but everything keyed by `User.id` that belongs to the person (transactions,
   subscriptions, data exports, appeals, experiments: about thirty relations) would have to be
   re-read through the identity. A missed place is a purchase that goes missing for the
   person after they give a Profile its own sign-in.
2. **Keep `User` as the identity and move the sign-in out of it.** The money and the data rights do
   not move. What changes is the authentication code, which is concentrated: `auth.service.ts`,
   `passkey.service.ts`, `two-factor.service.ts`, the JWT strategy, the email-verified guard and the
   account screens of `users.service.ts`.

## Decision

Option 2. `User` stays the identity. A new `SignIn` holds the credentials.

### Data model

```
User (identity, unchanged key)        SignIn (credentials)             Profile
  id                              ┌──  id                          ┌──  id
  identityVerifiedAt, dateOfBirth │    userId  ───────────► User   │    userId   ───► User
  stripeCustomerId                │    email (unique)              │    signInId ───► SignIn
                                  │    password                    │    username (unique)
  isRootBanned, deletion fields   │    emailVerified               │    ...
  profiles, signIns ◄─────────────┘    verificationToken           │
                                       resetToken, resetTokenExpires
                                       passwordResetRequiredAt
                                       isTwoFactorEnabled, twoFactorSecret
                                       passkeys, refreshTokens
```

- A `SignIn` belongs to one `User` and serves one or more of that User's Profiles.
- `Profile.signInId` is required once the backfill has run. `Profile.userId` stays: it is the fast
  path to the identity and the guard that a Profile never points to a sign-in of another person.
  A database constraint keeps the two in agreement.
- `SignIn.email` is unique across the table, as `User.email` is today.
- `Passkey`, `PasskeyChallenge` and `RefreshToken` point to the `SignIn`. They keep `userId` too,
  for the queries that act on the whole person (revoke everything on an account-wide ban).
- A phone number, when it comes, is a field of `SignIn`.

### Behaviour

- **Signing in.** By email: the `SignIn` with that email. By username: the Profile, then its
  `SignIn`. The password and the two-factor check are those of that `SignIn`. With a passkey nobody
  is named: the passkey says which `SignIn` it belongs to, so asking for it tells neither who has an
  account nor which email goes with which username. The session opens on the Profile named, or on the
  last one used among those the `SignIn` serves.
- **Sessions.** The access token carries the identity (`userId`, as today), the `signInId` and the
  Profile in use. Person-level code keeps reading `userId` and does not change.
- **Switching Profile.** Allowed between the Profiles of one `User` without a password, as today,
  whichever `SignIn` each one uses. They are linked because they are the same person.
- **Giving a Profile its own sign-in.** Creates a `SignIn` (new email, verified by the usual email
  link, new password) and points the Profile to it. Going back to sharing points the Profile to
  another `SignIn` of the same `User` and removes the one left with no Profile.
- **Recovery and verification** work on the `SignIn`: resetting a password changes it for the
  Profiles that share that `SignIn` and for no other.
- **Email notices** go to the email of the `SignIn` of the Profile they are about.
- **The last sign-in cannot be removed.** A `User` always has at least one `SignIn`, and every
  Profile always has one.

### Order of the changes

Each step is one change, deployable and reversible on its own.

1. **Table and backfill.** `SignIn` created; one per existing `User` with its credentials copied;
   every Profile pointed to it. From this step on, the credential writes go to both places, so the
   two never differ while the readers are still being moved.
2. **Password sign-in, recovery and email verification** read the `SignIn`.
3. **Two-factor and passkeys** read the `SignIn`.
   - A passkey belongs to the sign-in of the session: it is registered, listed and removed there.
     The limit of five counts that sign-in, and the passkey is named after the Profile that
     enters with it.
   - Adding or removing a passkey needs a fresh confirmation: the password of that same sign-in or
     one of its passkeys.
   - A session that names no sign-in uses the account's first one.
   - **Owner decision.** Until then, every passkey was registered on the account's first sign-in,
     so a Profile with its own sign-in added its passkey to the shared one.
4. **Sessions** carry `signInId`; refresh tokens belong to the `SignIn`.
5. **App**: the screen where a Profile sets its own email and password or goes back to sharing, and
   the choice when creating a Profile.
6. **Platform Plan per Profile**: the plan guard, the billing status, the verified badge and the
   one-active-plan rule look the plan up by Profile.
7. **Phone number** on the `SignIn`, with an SMS provider. **Deferred by the owner:** signing in
   and verifying with a phone number is not offered for now. Nothing in the product or the schema
   refers to a phone number, so there is nothing to hide or remove. It is not started until the
   owner asks for it; it then needs its own confirmation (a new provider and a schema change).
8. **Removal** of the credential columns from `User`, in three changes. A deploy stops the old
   version before it migrates, but if the new version fails its health check, the deploy rolls
   back to the previous one. So each change must still work with the database the next one
   leaves.
   - **8a.** The app stops reading and writing them: sign-up, the staff scripts and the seed write
     the credentials on the `SignIn`; staff views, the data export and the Profile read whether an
     email is confirmed, and whether the second step is on, from the `SignIn`. `users.password`
     becomes optional, and the database still copies credentials written on an account, as an
     older app does, to its sign-in. The `currentChallenge` column stays: it is the account's
     passkey challenge, not a copy of a credential.
   - **8b.** The app stops naming the columns at all. 8a no longer used them, but the client
     still asked for them in every read of an account, and wrote the default of
     `isTwoFactorEnabled` on every new account. Now every read of an account leaves the eight
     columns out by default (`USER_SECRET_OMIT`), and `users.isTwoFactorEnabled` loses its
     default and becomes optional.
     - **Checked:** with these columns dropped from a local database, this version creates,
       reads, updates, upserts and deletes accounts, together with their sign-ins and Profiles.
   - **8c.** Once 8b is in production, the copy triggers and the columns are dropped. The migration
     first stops, changing nothing, if any account has no sign-in, or if an account that still
     holds a password differs from its first sign-in.
     - The copy from the sign-in back to the account also carried the email. No flow changes the
       email of a sign-in once it exists, so the account's email (the identity) is unaffected.
     - `User` keeps `email` and `currentChallenge`, the passkey challenge.

Steps 1 to 4 change nothing a person can see: every account keeps one sign-in that serves all of
its Profiles.

### Relation to ADR-0003 (one active Platform Plan)

ADR-0003 records that a `User` holds at most one active Platform Plan, checked in
`PaymentsService.createCheckout`. Step 6 changes whose rule that is: one active plan **per
Profile**. This record supersedes ADR-0003 in that one point, from the moment step 6 is on `main`.
Until then ADR-0003 describes what the code does, and steps 1 to 5 do not touch it.

Step 6 is a change of schema and of billing rules and is proposed and confirmed on its own before
it is built. What it has to settle is named here so that it is not left implicit:

- **Ownership.** `PlatformSubscription` gains the Profile it belongs to. The Stripe customer and
  the payer stay on the `User`: one person pays for the plans of their Profiles.
- **Uniqueness.** The uniqueness on (`userId`, `planId`) becomes one on the Profile and the plan,
  and the one-active-plan check looks at the subscriptions of that Profile.
- **Existing subscriptions.** Each is assigned to one Profile of its `User`. Which one, when the
  `User` has several, is part of the proposal of step 6.
- **Readers.** The plan guard, the billing status and the verified badge resolve the plan from the
  Profile in use.

When step 6 lands, ADR-0003 is marked as superseded in part by this record.

What step 6 settled:

- **Ownership.** A plan is bought for the Profile in use and recorded with it. A checkout that
  names no Profile of the person is refused.
- **Uniqueness.** One active or trialing subscription per Profile, kept by a partial unique index.
  The uniqueness on (`userId`, `planId`) named above did not exist in the schema.
- **Existing subscriptions.** The owner confirmed there were none. The migration still gives any
  subscription without a Profile the oldest Profile of its person and reports how many.
- **Readers.** The plan guard, the billing status and the verified badge look at the Profile.
- **Which plan for which Profile.** Premium for any Profile, Elite Creator for a Creator Profile,
  Business for a Business Profile; the checkout refuses the others.
- **What stays per person.** The payer, the Stripe customer and the billing portal.

## Consequences

- The guardrail "credentials attach to `User.id`" becomes "credentials attach to `SignIn.id`;
  identity, billing and data rights attach to `User.id`".
- Between steps 1 and 8 the credentials exist in two places. Step 1 writes both in one transaction;
  a check that compares them runs in the test suite and can be run against production.
- Code that reads `req.user.email` gets the email of the sign-in in use, which for an account with
  one sign-in is the same value as today.
- An account-wide ban, a deactivation and a deletion act on the `User` and therefore on all of its
  sign-ins and Profiles, as today.
- A person can end up with several emails. Uniqueness, verification and the abuse limits on sign-up
  apply to each `SignIn`.
- Staff identities (`AdminIdentity`) are not affected: they never used `User` credentials.

## Alternatives rejected

- **An identity above `User`** (option 1 above): the larger and riskier change, in the money code.
- **Credentials as nullable columns on `Profile`, falling back to the `User`**: two places to look
  for a password on every sign-in, and no row to hang passkeys, sessions and recovery on.
- **One `SignIn` per Profile, always**: every existing secondary Profile would need a new email
  before the migration could run, and the simple case (one person, one login) would get harder.
