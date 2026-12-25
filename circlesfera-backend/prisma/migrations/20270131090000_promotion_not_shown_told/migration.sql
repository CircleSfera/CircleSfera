-- Why a paid promotion is shown to nobody, since when, and the reason its
-- buyer was told last, so that they are told once each time. New columns only: additive, the
-- image before this one never names them.

-- AlterTable
ALTER TABLE "promotions" ADD COLUMN     "notShownReason" TEXT,
ADD COLUMN     "notShownSince" TIMESTAMP(3),
ADD COLUMN     "notShownTold" TEXT;
