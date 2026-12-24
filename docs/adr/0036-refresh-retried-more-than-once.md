# ADR-0036: A renewal may be retried more than once, and the first token used withdraws every other of the session

- **Status:** Accepted (amended by [ADR-0037](./0037-renewal-known-by-its-id.md))
- **Date:** 2026-12-23
- **Deciders:** CircleSfera engineering (taken by the agent, ED-015; the owner can reverse it)
- **Scope:** backend | frontend | trust & safety
- **Amends:** [ADR-0032](./0032-refresh-retry-grace-window.md)

## Context

ADR-0032 accepts a just-replaced refresh token once more within 30 seconds, as the retry of a
renewal whose answer was lost. The retry withdraws the token the lost answer carried and issues
another. Three cases were left, all on a poor connection, and all end the session of a person who did
nothing wrong:

- **The answer to the retry is lost too.** Withdrawing the first token counts as a later renewal,
  so the next retry is taken as theft.
- **A renewal arrives after its own retry.** The app gives up on a request and sends it again; the
  second reaches the server first and its answer is stored. The first, late, is then taken as a
  retry and withdraws the token the app holds. Its next renewal, minutes later, is taken as theft.
- **The session changed Profile.** The change leaves the token before it live, so the session has
  two, and any retry in it is refused.

Because of the first two the app puts no time limit on a renewal: with a connection that dies it
waits until the browser gives up. None has been seen in production; they were read in the
code.

## Decision

**One token of a session at a time.** Several may be live, because an answer may have been lost,
but the first of them to be used withdraws all the others, in the transaction that renews it.

Each refresh token keeps the token a renewal took to issue it (`RefreshToken.replacesId`; none for
the first of a session or for a change of Profile).

- **A retry withdraws nothing.** It issues one more token beside those issued before in place of
  the same one, as any of the answers may be the one that arrives, in whatever order.
- **A replaced token is accepted again**, as often as it is sent, while all of these hold: it was
  stored with its own family, it was replaced at most 30 seconds ago (counted from the renewal
  that replaced it, not from the last retry), no token of its family was revoked after it, and
  every live token of the family was issued in its place. Otherwise the family is deleted and the
  renewal refused, as before.
- A withdrawn token is not accepted again, not even within the 30 seconds: what is live then was
  issued in place of another.
- One live token alone with no `replacesId` counts as issued by that renewal: it was issued by the
  version before this one, during the deploy.

**A change of Profile takes the refresh token the person holds** (`switchSessionProfile`), not only
their access token. It must be live, checked with it locked; if not, the change is refused with a
401, the app renews the session, and that renewal decides whether the token was a retry or stolen.
The token sent stays live beside the new one, as this answer may be lost too.

**The app makes the change in the turn of the renewals** (`changeSession`, the same Web Lock), so
that no tab renews the session while its Profile changes: the renewal would withdraw the token
just given.

**The app repeats a renewal it gets no answer to sooner**: 5 and 10 seconds after it fails, then a
minute later, and so on. It waited a minute each time, so a lost answer to a renewal the app made
by itself ended the session. This is in time only when the failure is noticed within the 30
seconds and the app is in view: a connection that hangs, a hidden tab or a phone asleep may still
send it too late.

The lock on the session's rows, the 30 seconds and every other check of ADR-0032 stay as they are.

## Consequences

- A person is not signed out for several answers lost within 30 seconds, nor for a renewal that
  arrives late within them. After them, a replaced token still ends the session. A time limit on
  the app's renewals (a later change) has to fit in that time.
- A session that changed Profile has the same protection as any other. Before, the token left
  behind by the change stayed live for up to 7 days, and any lost answer in that time ended the
  session.
- **What it gives up:** a replay within the 30 seconds no longer ends the session by itself when a
  retry came before it, and the person's next renewal no longer ends it either: it withdraws the
  thief's token instead. The thief keeps the access they had for up to 15 minutes, and the session
  ends when they try to renew it. If the thief renews first, the person's renewal ends the session.
- **What it gains:** a token got by changing Profile is no longer outside the count. Before,
  whoever had a valid access token could get from it a chain of tokens of its own, which renewed
  for ever, and open again a session already closed.
- Until one of them is used, several tokens of a session are live. Sessions are listed and counted
  by family, the count of open sessions in the staff panel included, which counted tokens. The
  limit on renewals per minute bounds how many there can be.
- After a change of Profile, a retry of a token replaced before it still ends the session: it must
  not bring the Profile before back.
- A renewal that crosses a change of Profile and reaches the server after it withdraws the token
  the person got, and they sign in again at the next one. The turn of the renewals prevents it,
  except when the renewal was given up on while still on its way (its tab was closed, its
  connection failed), in another tab of a browser without Web Locks, and with a version of the app
  before this one. A time limit on the renewals would make the first of these more likely: it has
  to be weighed then.
- With the answer to a renewal lost for more than 30 seconds, a change of Profile no longer gives
  the session a new token: it ends at that moment instead of at its next renewal.
- Going back to the version before this one, a retry with several tokens live ends the session.

## Alternatives considered

- **Delete the withdrawn token instead of revoking it.** Solves several lost answers with no
  column, but not the late renewal: the token the app holds would be the one deleted.
- **Count the retries and accept up to a number.** Does not solve the late renewal either, and the
  number would be arbitrary.
- **Withdraw only the tokens issued in place of the same one.** The first form of this decision:
  a thief who changed Profile with the token they got was left out of it.
- **Revoke the token sent when the Profile changes.** One live token always, but a lost answer
  would end the session unless the app came back within 30 seconds.
