-- A paid promotion outlives the account of who paid for it, as the payments of
-- advertising campaigns do: what it did not spend is still given back. No row
-- is changed, and the image before this one always writes the column.

-- DropForeignKey
ALTER TABLE "promotions" DROP CONSTRAINT "promotions_userId_fkey";

-- AlterTable
ALTER TABLE "promotions" ALTER COLUMN "userId" DROP NOT NULL;

-- AddForeignKey
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
