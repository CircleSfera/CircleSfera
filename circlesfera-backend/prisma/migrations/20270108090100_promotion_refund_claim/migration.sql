-- A promotion's refund of what it did not spend: who claimed it (one at a
-- time), and the end-date job's failed tries and why it stopped trying.
-- Additive and nullable: no existing row changes.
ALTER TABLE "promotions"
  ADD COLUMN "refundClaimedAt" TIMESTAMP(3),
  ADD COLUMN "refundAttempts" INTEGER,
  ADD COLUMN "refundSkippedAt" TIMESTAMP(3),
  ADD COLUMN "refundSkippedReason" TEXT;
