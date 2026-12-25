-- What the bank took back of each payment in disputes it was given. A new
-- column with a default: additive, the image before this one never names it.
-- An hourly job fills it for the disputes lost before.

-- AlterTable
ALTER TABLE "transactions" ADD COLUMN     "takenBackCents" INTEGER NOT NULL DEFAULT 0;
