# ADR-0037: Each renewal of a session has an id, and the same one is never taken as a stolen token

- **Status:** Accepted
- **Date:** 2026-12-24
- **Deciders:** CircleSfera engineering (taken by the agent, ED-015; the owner can reverse it)
- **Scope:** backend | frontend | trust & safety
- **Amends:** [ADR-0036](./0036-refresh-retried-more-than-once.md)

## Context

A renewal whose answer is lost leaves the person with the refresh token it replaced. The server tells
that from a stolen token only by time: sent again within 30 seconds it is a retry, later it is theft
and the session ends (ADR-0032, ADR-0036). So:

- **An answer lost for longer signs the person out**: a phone asleep, a tunnel, a hidden tab.
- **The app cannot put a time limit on a renewal.** One given up on may reach the server minutes
  later, with a token replaced long before. Without a limit, a connection that hangs leaves the app
  waiting: up to a minute on the web, ten on iOS, and with no end on Android.
- Asking a second time beside the first, after 10 seconds, was built and discarded in review: over
  a stalled connection both arrive late, and the second ends a session that the first alone kept.

## Decision

**The app gives each renewal of a participant's session a random id** (UUID, header `x-renewal-id`)
and keeps it, for every tab, until the renewal has an answer. A renewal with no answer is repeated
with the same id.

**The server keeps a hash of it with the token the renewal replaced** (`RefreshToken.renewalId`). A
replaced token that comes with the id of the renewal that replaced it is that same renewal,
however late:

- if nothing happened in the session since (the conditions of ADR-0036 but the 30 seconds), it is
  renewed again, with one more token beside those issued before;
- if the session went on, it is refused with a 409 and nothing else changes: it may be a try the
  app gave up on, that nobody waits for. The app does not take a 409 as a session that is over, but
  forgets the id, so its next renewal has another: if its token is still the replaced one, someone
  else went on with the session, and it ends.

A replaced token with another id or with none keeps the rules of before: 30 seconds, then theft.

**The app waits 30 seconds for a renewal**, with its own timer. In the native apps the device ends the
request too (`CapacitorHttp` with its own limits, set to end no later than the app's timer): an
ordinary one goes on after it is told to end, and a late answer would put back the cookies of
before. A change of Profile with a renewal unanswered repeats that renewal first.

Staff renewals do not change: their token is deleted when it is used, so there is nothing to
repeat. They are waited for a minute, as long as the proxy waits for the server.

## Consequences

- A lost answer no longer ends a session, whenever the app comes back, while the refresh token
  itself has not expired.
- Theft is still found, one renewal later when the person's own answer was lost as well: whoever
  copies the refresh token does not have the id, which never leaves the app but in the renewal
  itself. Whoever reads a whole renewal on its way, or both on the device, can repeat it until the
  session goes on, and not only for 30 seconds; whoever can do that already holds the session.
- The id is readable by a script of the page and useless without the cookie, which is not.
- It is not written to the logs, and only its hash is stored. It goes when the token's row does.
- An app before this one works as before: it sends no id. This app with a server before it (tabs
  left open when a deploy is taken back) is worse than before: the id is ignored and the app gives
  up at 30 seconds, so an answer slower than that ends the session.
- Left as it was: a browser that keeps nothing between visits forgets the id when it is closed, and
  then only the 30 seconds count. With the storage full, only the tab that made the renewal knows
  its id.

## Alternatives considered

- **A longer window.** Every minute added is a minute more in which a stolen token is not noticed.
- **A second request beside the first.** See Context.
- **A field in the body.** The server refuses fields it does not know, so the app could not be
  released before or beside the server.
