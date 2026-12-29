-- The lower-priced plan a subscription moves to at its next renewal, and what
-- it costs each period. Both are empty on every existing row.
ALTER TABLE "platform_subscriptions" ADD COLUMN "nextPlanId" TEXT;
ALTER TABLE "platform_subscriptions" ADD COLUMN "nextPriceCents" INTEGER;

-- How many times finishing a withdrawal that stopped half-way failed. Empty on
-- every existing row: none was tried.
ALTER TABLE "platform_subscriptions" ADD COLUMN "withdrawalTries" INTEGER;
