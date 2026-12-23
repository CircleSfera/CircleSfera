-- What staff decide about each ad, and new kinds of appeal and of staff
-- action. New columns with a default or empty, and new values only: additive,
-- the image before this one never names them.

-- CreateEnum
CREATE TYPE "AdReviewStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "AdRejectionRule" AS ENUM ('ILLEGAL', 'WEAPONS', 'DRUGS', 'TOBACCO', 'ALCOHOL', 'GAMBLING', 'SEXUAL', 'POLITICAL', 'MISLEADING', 'MALWARE', 'IMPERSONATION', 'MINORS', 'RISKY_FINANCE', 'CRYPTO', 'PERSONAL_ATTRIBUTES', 'DESTINATION', 'PAYER', 'COMMUNITY_GUIDELINES');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AdminAction" ADD VALUE 'AD_APPROVED';
ALTER TYPE "AdminAction" ADD VALUE 'AD_REJECTED';

-- AlterEnum
ALTER TYPE "AppealStatus" ADD VALUE 'WITHDRAWN';

-- AlterEnum
ALTER TYPE "AppealTargetType" ADD VALUE 'AD_REJECTION';

-- AlterTable
ALTER TABLE "ads" ADD COLUMN     "decidedVersion" TIMESTAMP(3),
ADD COLUMN     "overturnedReviewerId" TEXT,
ADD COLUMN     "rejectionReason" TEXT,
ADD COLUMN     "rejectionRule" "AdRejectionRule",
ADD COLUMN     "reviewStatus" "AdReviewStatus" NOT NULL DEFAULT 'PENDING',
ADD COLUMN     "reviewedAt" TIMESTAMP(3),
ADD COLUMN     "reviewedById" TEXT,
ADD COLUMN     "submittedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "ads_reviewStatus_submittedAt_idx" ON "ads"("reviewStatus", "submittedAt");

-- AddForeignKey
ALTER TABLE "ads" ADD CONSTRAINT "ads_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "admin_identities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ads" ADD CONSTRAINT "ads_overturnedReviewerId_fkey" FOREIGN KEY ("overturnedReviewerId") REFERENCES "admin_identities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

