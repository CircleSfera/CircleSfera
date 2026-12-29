-- The lower-priced plan a subscription moves to at its next renewal, and what
-- it costs each period. Both are empty on every existing row.
ALTER TABLE "platform_subscriptions" ADD COLUMN "nextPlanId" TEXT;
ALTER TABLE "platform_subscriptions" ADD COLUMN "nextPriceCents" INTEGER;
