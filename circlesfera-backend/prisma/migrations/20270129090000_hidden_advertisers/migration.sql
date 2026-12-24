-- The advertisers a person asked not to see. A new table only: additive, the
-- image before this one never reads it.

-- CreateTable
CREATE TABLE "hidden_advertisers" (
    "userId" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hidden_advertisers_pkey" PRIMARY KEY ("userId","profileId")
);

-- CreateIndex
CREATE INDEX "hidden_advertisers_profileId_idx" ON "hidden_advertisers"("profileId");

-- AddForeignKey
ALTER TABLE "hidden_advertisers" ADD CONSTRAINT "hidden_advertisers_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hidden_advertisers" ADD CONSTRAINT "hidden_advertisers_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
