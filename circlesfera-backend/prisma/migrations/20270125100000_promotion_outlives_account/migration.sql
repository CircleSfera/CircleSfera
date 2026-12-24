-- A paid promotion outlives the account of who paid for it, as the payments of
-- advertising campaigns do: what it did not spend is still given back. No row
-- is changed. The image before this one always writes the column, but cannot
-- read a promotion without its owner: going back to it once an account with a
-- paid promotion was erased needs those rows looked at first.

-- DropForeignKey
ALTER TABLE "promotions" DROP CONSTRAINT "promotions_userId_fkey";

-- AlterTable
ALTER TABLE "promotions" ALTER COLUMN "userId" DROP NOT NULL;

-- AddForeignKey
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
