-- Staff write down a refund they made by hand, and what was agreed with
-- someone whose bank took an advertising payment back. New values and
-- nullable columns only: additive, the image before this one never writes them.

-- AlterEnum
ALTER TYPE "AdminAction" ADD VALUE 'REFUND_SETTLED';
ALTER TYPE "AdminAction" ADD VALUE 'DISPUTE_SETTLED';

-- AlterTable
ALTER TABLE "payment_disputes" ADD COLUMN     "settledAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "promotions" ADD COLUMN     "refundWaivedCents" INTEGER;

-- AlterTable
ALTER TABLE "ad_campaign_payments" ADD COLUMN     "refundWaivedCents" INTEGER;
