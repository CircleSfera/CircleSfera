-- Since when a running promotion is shown to nobody, and when its buyer was
-- told, so that they are told once each time. New columns only: additive, the
-- image before this one never names them.

-- AlterTable
ALTER TABLE "promotions" ADD COLUMN     "notShownSince" TIMESTAMP(3),
ADD COLUMN     "notShownToldAt" TIMESTAMP(3);
