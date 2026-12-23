# ADR-0036: A renewal may be retried more than once, and the first token used withdraws the rest

- **Status:** Accepted
- **Date:** 2026-12-23
- **Deciders:** CircleSfera engineering (taken by the agent, ED-015; the owner can reverse it)
- **Scope:** backend | trust & safety
- **Amends:** [ADR-0032](./0032-refresh-retry-grace-window.md)

## Context

ADR-0032 accepts a just-replaced refresh token once more within 30 seconds, as the retry of a
renewal whose answer was lost. The retry withdraws the token the lost answer carried and issues
another. Two cases were left, both on a poor connection, and both end the session of a person who
did nothing wrong:

- **The answer to the retry is lost too.** Withdrawing the first token counts as a later renewal,
  so the next retry is taken as theft.
- **A renewal arrives after its own retry.** The app gives up on a request and sends it again; the
  second reaches the server first and its answer is stored. The first, late, is then taken as a
  retry and withdraws the token the app holds. Its next renewal, minutes later, is taken as theft.

Because of the second case the app puts no time limit on a renewal: with a connection that dies it
waits until the browser gives up. Neither case has been seen in production; both were read in the
code.

## Decision

Each refresh token keeps the token it was issued in place of (`RefreshToken.replacesId`; none for
the first of a session or for a change of Profile).

- **A retry withdraws nothing.** It issues one more token beside those issued before in place of
  the same one, as any of the answers may be the one that arrives, in whatever order.
- **The first of them to be used withdraws the others**, in the transaction that renews it.
- **A replaced token is accepted again**, as often as it is sent, while all of these hold: it was
  stored with its own family, it was replaced at most 30 seconds ago, no token of its family was
  revoked after it, and every live token of the family was issued in its place. Otherwise the
  family is deleted and the renewal refused, as before.
- A token withdrawn this way is not accepted again, not even within the 30 seconds: what is live
  then was issued in place of another.
- One live token alone with no `replacesId` counts as issued by that renewal: it was issued by the
  version before this one, during the deploy.

The lock on the session, the 30 seconds and every other check of ADR-0032 stay as they are.

## Consequences

- A person is not signed out for answers lost in a row, nor for a renewal that arrives late. The
  app can put a time limit on a renewal and send it again (a later change).
- **What it gives up:** a replay within the 30 seconds no longer ends the session by itself when a
  retry came before it. Someone who stole the replaced token and sends it in that time gets a
  session, as ADR-0032 already allowed for the first replay.
- **What it gains:** that session is found out sooner. Whoever is second to renew, the person or
  the thief, holds a withdrawn token, and the family ends at once; before, within 30 seconds, it
  was taken as one more retry.
- Until one of them is used, several tokens of a session are live. Sessions are listed and counted
  by family, the count of open sessions in the staff panel included, which counted tokens. The
  limit on renewals per minute bounds how many there can be.
- After a change of Profile a retry still ends the session: it must not bring the Profile before
  back.

## Alternatives considered

- **Delete the withdrawn token instead of revoking it.** Solves the first case with no column, but
  not the second: the token the app holds would be the one deleted.
- **Count the retries and accept up to a number.** Does not solve the second case either, and the
  number would be arbitrary.
- **Withdraw every live token of the session when one is used.** No column, but a change of
  Profile leaves two live tokens on purpose, and a renewal sent just before the change would
  withdraw the one the app holds.
