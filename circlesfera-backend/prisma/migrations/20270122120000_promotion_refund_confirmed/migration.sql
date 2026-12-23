-- When the bank gave the refund of a promotion back. Empty for the refunds
-- recorded before: each is asked about once at the provider. A new column
-- only: additive, the image before this one never names it.

-- AlterTable
ALTER TABLE "promotions" ADD COLUMN     "refundConfirmedAt" TIMESTAMP(3);
