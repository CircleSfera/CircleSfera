-- What is given back of each payment of a campaign once it is over, and what
-- the campaign has spent. New columns and an index only: additive, the image
-- before this one never names them.

-- AlterTable
ALTER TABLE "ad_campaigns" ADD COLUMN     "spentCents" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "ad_campaign_payments" ADD COLUMN     "closedAt" TIMESTAMP(3),
ADD COLUMN     "creditNoteId" TEXT,
ADD COLUMN     "refundAttempts" INTEGER,
ADD COLUMN     "refundBudgetCents" INTEGER,
ADD COLUMN     "refundClaimedAt" TIMESTAMP(3),
ADD COLUMN     "refundId" TEXT,
ADD COLUMN     "refundSkippedAt" TIMESTAMP(3),
ADD COLUMN     "refundSkippedReason" TEXT,
ADD COLUMN     "refundedCents" INTEGER;

-- CreateIndex
CREATE INDEX "ad_campaign_payments_closedAt_updatedAt_idx" ON "ad_campaign_payments"("closedAt", "updatedAt");
