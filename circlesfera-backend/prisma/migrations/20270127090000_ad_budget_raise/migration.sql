-- The budget of a paid campaign can be made larger with another payment. New
-- columns only: additive, the image before this one never names them.

-- AlterTable
ALTER TABLE "ad_campaign_payments" ADD COLUMN     "budgetRaises" JSONB;

-- AlterTable
ALTER TABLE "ad_sets" ADD COLUMN     "notChargedCents" INTEGER NOT NULL DEFAULT 0;
