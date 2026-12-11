-- An add-on ended because a plan that includes it was paid: when it ended,
-- the failed tries to settle it, and how it was settled. Additive and
-- nullable: no existing row changes.
ALTER TABLE "platform_subscriptions"
  ADD COLUMN "endedInPlanAt" TIMESTAMP(3),
  ADD COLUMN "endedInPlanAttempts" INTEGER,
  ADD COLUMN "endedInPlanSettledAt" TIMESTAMP(3),
  ADD COLUMN "endedInPlanRefundCents" INTEGER,
  ADD COLUMN "endedInPlanRefundId" TEXT,
  ADD COLUMN "endedInPlanStaffOwesCents" INTEGER;
