-- When a withdrawal last started settling at the provider (so an add-on is
-- refunded by its withdrawal or by its end in a plan, never both at once),
-- and the failed tries to end an add-on ended in a plan at the provider,
-- counted apart from the tries to refund it. Additive and nullable: no
-- existing row changes.
ALTER TABLE "platform_subscriptions"
  ADD COLUMN "withdrawalClaimedAt" TIMESTAMP(3),
  ADD COLUMN "endedInPlanEndAttempts" INTEGER;
