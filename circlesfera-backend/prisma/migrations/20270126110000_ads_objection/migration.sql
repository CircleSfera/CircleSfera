-- Who objects to ads chosen by context, and the proof of what a deleted
-- account answered about its ads. New tables only: additive, the image
-- before this one never reads them.

-- CreateTable
CREATE TABLE "ad_context_objections" (
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ad_context_objections_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "ad_consent_proofs" (
    "id" TEXT NOT NULL,
    "personKey" TEXT NOT NULL,
    "choice" "AdChoice" NOT NULL,
    "textVersion" TEXT NOT NULL,
    "answeredAt" TIMESTAMP(3) NOT NULL,
    "eraseAfter" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ad_consent_proofs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ad_consent_proofs_personKey_idx" ON "ad_consent_proofs"("personKey");

-- CreateIndex
CREATE INDEX "ad_consent_proofs_eraseAfter_idx" ON "ad_consent_proofs"("eraseAfter");

-- AddForeignKey
ALTER TABLE "ad_context_objections" ADD CONSTRAINT "ad_context_objections_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
