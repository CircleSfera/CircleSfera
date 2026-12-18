-- The outbox of the notices to each organization's host: a notice is kept
-- here until the host takes it, sent again with growing waits while the host
-- fails, and deleted some days after. A new table and a new type only;
-- nothing existing is changed.

-- CreateEnum
CREATE TYPE "HelpdeskHostNoticeStatus" AS ENUM ('PENDING', 'DELIVERED', 'FAILED', 'SKIPPED');

-- CreateTable
CREATE TABLE "helpdesk_host_notices" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "contract" VARCHAR(64) NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "HelpdeskHostNoticeStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveredAt" TIMESTAMP(3),
    "lastFailure" VARCHAR(32),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "helpdesk_host_notices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "helpdesk_host_notices_status_nextAttemptAt_idx" ON "helpdesk_host_notices"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "helpdesk_host_notices_status_createdAt_idx" ON "helpdesk_host_notices"("status", "createdAt");

-- AddForeignKey
ALTER TABLE "helpdesk_host_notices" ADD CONSTRAINT "helpdesk_host_notices_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "helpdesk_organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
