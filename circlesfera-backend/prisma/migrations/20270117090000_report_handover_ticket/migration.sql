-- AlterTable
ALTER TABLE "reports" ADD COLUMN     "handoverTicketId" TEXT;

-- CreateIndex
CREATE INDEX "reports_handoverTicketId_status_idx" ON "reports"("handoverTicketId", "status");
