-- An approved company verification outlives its Profile and account, with its
-- documents, and is deleted 12 months after it ends: when it ended is written
-- down, and its Profile may be gone. A document says whether who uploaded it
-- was told that it is kept if the application is approved: those from before
-- were not, and are deleted at the decision.
--
-- The image before this one always writes the Profile. While it runs again
-- after this, an account it erases leaves its applications, whatever their
-- state, without a Profile: the daily job of this version deletes those not
-- approved, and the rest when their time is over.

-- DropForeignKey
ALTER TABLE "company_verifications" DROP CONSTRAINT "company_verifications_profileId_fkey";

-- AlterTable
ALTER TABLE "company_verifications" ADD COLUMN     "endedAt" TIMESTAMP(3),
ALTER COLUMN "profileId" DROP NOT NULL;

-- AddForeignKey
ALTER TABLE "company_verifications" ADD CONSTRAINT "company_verifications_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "company_verification_documents" ADD COLUMN     "keptIfApproved" BOOLEAN NOT NULL DEFAULT false;

-- An approval replaced before this was last changed when it was replaced, or
-- later: never before it, so it is never deleted early.
UPDATE "company_verifications"
SET "endedAt" = "updatedAt"
WHERE "status" = 'REPLACED' AND "endedAt" IS NULL;
