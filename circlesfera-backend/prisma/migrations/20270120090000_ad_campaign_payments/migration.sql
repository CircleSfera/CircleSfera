-- The payments of advertising campaigns: each with the terms accepted to make
-- it, kept without its campaign and its payer once they are erased. A new
-- table, a new kind of payment and empty columns only: additive, the image
-- before this one never names them.

-- CreateEnum
CREATE TYPE "AdPaymentStatus" AS ENUM ('PENDING', 'PAID', 'CANCELLED', 'NOT_APPLIED');

-- AlterEnum
ALTER TYPE "TransactionType" ADD VALUE 'AD_CAMPAIGN_PAYMENT';

-- AlterTable
ALTER TABLE "ad_campaigns" ADD COLUMN     "disputedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "transactions" ADD COLUMN     "adPaymentId" TEXT,
ADD COLUMN     "pendingAlert" TEXT;

-- CreateTable
CREATE TABLE "ad_campaign_payments" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT,
    "userId" TEXT,
    "status" "AdPaymentStatus" NOT NULL DEFAULT 'PENDING',
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "budgetCents" INTEGER NOT NULL,
    "vatCents" INTEGER,
    "totalCents" INTEGER,
    "termsVersion" TEXT NOT NULL,
    "termsAcceptedAt" TIMESTAMP(3) NOT NULL,
    "billingCountry" TEXT NOT NULL,
    "billingPostalCode" TEXT,
    "customerId" TEXT,
    "checkoutSessionId" TEXT,
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ad_campaign_payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ad_campaign_payments_checkoutSessionId_key" ON "ad_campaign_payments"("checkoutSessionId");

-- CreateIndex
CREATE INDEX "ad_campaign_payments_campaignId_idx" ON "ad_campaign_payments"("campaignId");

-- CreateIndex
CREATE INDEX "ad_campaign_payments_userId_idx" ON "ad_campaign_payments"("userId");

-- AddForeignKey
ALTER TABLE "ad_campaign_payments" ADD CONSTRAINT "ad_campaign_payments_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "ad_campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ad_campaign_payments" ADD CONSTRAINT "ad_campaign_payments_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- At most one payment of a campaign waits to be paid, whatever is asked at
-- the same moment. The schema cannot state a partial index.
CREATE UNIQUE INDEX "ad_campaign_payments_one_pending_key" ON "ad_campaign_payments"("campaignId") WHERE "status" = 'PENDING';
