-- The rule a rejected promotion breaks, chosen from the same list as for ads.
-- Empty for the ones rejected before. A new column only: additive, the image
-- before this one never names it.

-- AlterTable
ALTER TABLE "promotions" ADD COLUMN     "rejectionRule" "AdRejectionRule";
