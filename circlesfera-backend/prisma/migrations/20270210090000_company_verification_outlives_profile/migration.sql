-- An approved company verification outlives its Profile and account, with its
-- documents, and is deleted 12 months after it ends: when it ended is written
-- down, and its Profile may be gone. The image before this one always writes
-- the Profile. Going back to it once an account with an approved verification
-- was erased leaves that row where only this version deletes it.

-- DropForeignKey
ALTER TABLE "company_verifications" DROP CONSTRAINT "company_verifications_profileId_fkey";

-- AlterTable
ALTER TABLE "company_verifications" ADD COLUMN     "endedAt" TIMESTAMP(3),
ALTER COLUMN "profileId" DROP NOT NULL;

-- AddForeignKey
ALTER TABLE "company_verifications" ADD CONSTRAINT "company_verifications_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- An approval replaced before this was last changed when it was replaced, or
-- later: never before it, so it is never deleted early.
UPDATE "company_verifications"
SET "endedAt" = "updatedAt"
WHERE "status" = 'REPLACED' AND "endedAt" IS NULL;
