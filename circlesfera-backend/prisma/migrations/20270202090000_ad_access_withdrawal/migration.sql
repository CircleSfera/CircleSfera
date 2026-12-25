-- Staff may take the access to advertising from a person. A new table and new
-- values only: additive, and the image before this one works with them. Once a
-- row with a new value is written, that image cannot list the appeals or the
-- audit log it is in.

-- AlterEnum
ALTER TYPE "AdminAction" ADD VALUE 'AD_ACCESS_WITHDRAWN';
ALTER TYPE "AdminAction" ADD VALUE 'AD_ACCESS_RESTORED';

-- AlterEnum
ALTER TYPE "AppealTargetType" ADD VALUE 'AD_ACCESS';

-- CreateEnum
CREATE TYPE "AdAccessWithdrawalReason" AS ENUM ('TERMS_BROKEN', 'FRAUD', 'PAYMENT_TAKEN_BACK', 'AUTHORITY');

-- CreateTable
CREATE TABLE "ad_access_withdrawals" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "profileId" TEXT,
    "reason" "AdAccessWithdrawalReason" NOT NULL,
    "explanation" TEXT NOT NULL,
    "withdrawnById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "restoredAt" TIMESTAMP(3),
    "restoredById" TEXT,

    CONSTRAINT "ad_access_withdrawals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ad_access_withdrawals_userId_idx" ON "ad_access_withdrawals"("userId");

-- CreateIndex
CREATE INDEX "ad_access_withdrawals_profileId_idx" ON "ad_access_withdrawals"("profileId");

-- One in force at most for each person.
CREATE UNIQUE INDEX "ad_access_withdrawals_in_force_key" ON "ad_access_withdrawals"("userId") WHERE "restoredAt" IS NULL;

-- AddForeignKey
ALTER TABLE "ad_access_withdrawals" ADD CONSTRAINT "ad_access_withdrawals_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ad_access_withdrawals" ADD CONSTRAINT "ad_access_withdrawals_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ad_access_withdrawals" ADD CONSTRAINT "ad_access_withdrawals_withdrawnById_fkey" FOREIGN KEY ("withdrawnById") REFERENCES "admin_identities"("id") ON DELETE SET NULL ON UPDATE CASCADE;
