# ADR-0003: One active platform subscription plan per user

- **Status:** Superseded in part by [ADR-0025](./0025-sign-in-per-profile-one-identity.md)
- **What no longer holds:** the rule is one active plan per **Profile**, not per `User`. A person may hold several plans, one per Profile, checked in `PaymentsService.createCheckout` and kept by a partial unique index on the subscriptions. The rest of this record (the checkout refusing a second plan, the healing of races when a plan is activated) describes the same mechanism, now scoped to the Profile.
- **Amended (add-on):** a Profile may also hold one add-on, Edits Studio Pro, beside its plan, as the owner decided. The partial unique index is on (`profileId`, `addOn`): at most one active plan and one active add-on per Profile. Checkout refuses the add-on beside a plan that includes the Studio's Pro features and refuses such a plan while the add-on still renews; resuming the add-on beside such a plan is refused; if two checkouts at once still leave both running, the add-on stops renewing and ends with the period paid. The healing of races cancels only an older subscription of the same kind. This is the deliberate relaxation the last consequence below asked for.
- **Amended (changing plan):** the plan held is changed for another one without cancelling it first; the Profile still holds one. It is the same subscription at the provider, with another price of the same interval, so there is never a second one beside it.
  - A plan that costs more than what is paid now starts at once: the unused part of the period is credited, the difference is charged, and a new contract (with its 14 days to withdraw) begins. It is given only once the charge is paid, and never for more than the amount the payer accepted.
  - One that costs the same or less starts at the next renewal. The provider holds its price from the request, invoicing nothing; the row keeps the plan and the price paid, and names the next one. No provider schedule is used: a scheduled subscription can no longer be cancelled directly.
  - What was asked for travels as marks on the provider's subscription (`plan-change.ts`). The row takes another plan only when a mark and the product of the price agree, whichever notice comes first.
  - While a change waits for the renewal no other change is made on top of it: the provider would credit a price that was never paid.
- **Date:** 2026-07-23
- **Deciders:** CircleSfera engineering (remediation pass)

## Context

`PlatformSubscription` is unique on (`userId`, `planId`), which alone would still allow a user to hold **multiple different** active platform plans simultaneously (e.g. both "Verified" and "Elite Creator" active at once). `PaymentsService.createCheckout` (`circlesfera-backend/src/payments/payments.service.ts`) additionally enforces business-level exclusivity before creating a Stripe Checkout session:

```typescript
const activeStatuses: SubscriptionStatus[] = [
  SubscriptionStatus.ACTIVE,
  SubscriptionStatus.TRIALING,
];
const activeSubs = user.platformSubscriptions.filter((s) =>
  activeStatuses.includes(s.status),
);

if (activeSubs.some((s) => s.planId === plan.id)) {
  throw new BadRequestException(
    'You already have an active subscription to this plan. Manage it in the billing portal.',
  );
}

if (activeSubs.length > 0) {
  throw new ConflictException(
    'You already have an active platform plan. Cancel or change it via the billing portal before starting another.',
  );
}
```

## Decision

A user may hold at most **one** `PlatformSubscription` in `ACTIVE` or `TRIALING` status at a time, across all `PlatformPlan`s. `createCheckout` rejects starting a new platform-plan checkout while any other plan is active/trialing (`409 Conflict`), and rejects re-subscribing to the exact same already-active plan (`400 Bad Request`). To change tiers, the user must cancel/downgrade the current plan via the billing portal before starting a new one.

This is enforced in application code (`PaymentsService`), not by a database constraint — the schema's uniqueness is only per (`userId`, `planId`), so this rule can be bypassed by any code path that creates `PlatformSubscription` rows directly without going through `PaymentsService.createCheckout` (e.g. manual admin fixes, future endpoints, seed/test scripts).

This is distinct from `CreatorSubscription` (creator-to-creator VIP subscriptions), which are not subject to this one-active-plan rule — a user can subscribe to multiple different creators concurrently.

## Consequences

- Simplifies billing UX and entitlement resolution (`UsersService` "highest active subscription tier" logic only ever has one active platform row to reason about in the common case).
- Any new code path that creates `PlatformSubscription` rows (admin tooling, scripts, future webhooks) must replicate or call into this same guard, or the invariant can silently be violated.
- If CircleSfera later wants stackable/composable platform add-ons instead of mutually exclusive tiers, this ADR should be revisited and the guard relaxed deliberately, not bypassed ad hoc.
