-- Staff may take off the second step of a sign-in whose person lost both the
-- app and the recovery codes, once the person confirms it and after a wait. A
-- new table, a new column that may be empty and new values only: additive, and
-- the image before this one works with them. Once a row with a new value is written, that image cannot list
-- the audit log it is in.

-- AlterEnum
ALTER TYPE "AdminAction" ADD VALUE 'SECOND_STEP_RESET_CHECK_FAILED';
ALTER TYPE "AdminAction" ADD VALUE 'SECOND_STEP_RESET_STARTED';
ALTER TYPE "AdminAction" ADD VALUE 'SECOND_STEP_RESET_STOPPED';
ALTER TYPE "AdminAction" ADD VALUE 'SECOND_STEP_RESET_DONE';

-- AlterTable
ALTER TABLE "sign_ins" ADD COLUMN "passwordResetByEmailAt" TIMESTAMP(3);

-- CreateEnum
CREATE TYPE "SecondStepResetCheck" AS ENUM ('DATE_OF_BIRTH', 'ACCOUNT_CREATED', 'RECENT_ACTIVITY', 'LAST_PAYMENT');

-- CreateEnum
CREATE TYPE "SecondStepResetState" AS ENUM ('UNCONFIRMED', 'WAITING', 'DONE', 'STOPPED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "SecondStepResetEnd" AS ENUM ('LINK', 'SETTINGS', 'STAFF', 'PASSWORD', 'SECOND_STEP', 'NOT_ALLOWED', 'NOT_TOLD');

-- CreateTable
CREATE TABLE "second_step_resets" (
    "id" TEXT NOT NULL,
    "signInId" TEXT NOT NULL,
    "state" "SecondStepResetState" NOT NULL DEFAULT 'UNCONFIRMED',
    "checks" "SecondStepResetCheck"[],
    "note" TEXT NOT NULL,
    "startedById" TEXT,
    "tokenHash" TEXT,
    "confirmBy" TIMESTAMP(3) NOT NULL,
    "confirmedAt" TIMESTAMP(3),
    "toldAt" TIMESTAMP(3),
    "emailLeftAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "endedBy" "SecondStepResetEnd",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "second_step_resets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "second_step_resets_tokenHash_key" ON "second_step_resets"("tokenHash");

-- CreateIndex
CREATE INDEX "second_step_resets_signInId_createdAt_idx" ON "second_step_resets"("signInId", "createdAt");

-- CreateIndex
CREATE INDEX "second_step_resets_state_endsAt_idx" ON "second_step_resets"("state", "endsAt");

-- One open at most for each sign-in.
CREATE UNIQUE INDEX "second_step_resets_one_open_key" ON "second_step_resets"("signInId") WHERE "state" IN ('UNCONFIRMED', 'WAITING');

-- AddForeignKey
ALTER TABLE "second_step_resets" ADD CONSTRAINT "second_step_resets_signInId_fkey" FOREIGN KEY ("signInId") REFERENCES "sign_ins"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "second_step_resets" ADD CONSTRAINT "second_step_resets_startedById_fkey" FOREIGN KEY ("startedById") REFERENCES "admin_identities"("id") ON DELETE SET NULL ON UPDATE CASCADE;
