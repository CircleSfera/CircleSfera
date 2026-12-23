-- The campaigns of the Ads Manager: each with its ad sets, and the ads of
-- each set. New tables and types only: additive, the image before this one
-- never names them. Erased with the Profile. An ad stays when its post, or
-- the person who said whether it is political, is erased: only the reference
-- to them is emptied.

-- CreateEnum
CREATE TYPE "AdObjective" AS ENUM ('REACH', 'PROFILE_VISITS', 'LINK_CLICKS', 'MESSAGES');

-- CreateEnum
CREATE TYPE "AdCampaignStatus" AS ENUM ('DRAFT', 'IN_REVIEW', 'ACTIVE', 'PAUSED', 'COMPLETED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AdBudgetType" AS ENUM ('DAILY', 'TOTAL');

-- CreateEnum
CREATE TYPE "AdPlacement" AS ENUM ('FEED', 'FRAMES', 'STORIES');

-- CreateTable
CREATE TABLE "ad_campaigns" (
    "id" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "objective" "AdObjective" NOT NULL,
    "status" "AdCampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ad_campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ad_sets" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "budgetType" "AdBudgetType" NOT NULL,
    "budgetCents" INTEGER NOT NULL,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "countries" TEXT[],
    "topics" TEXT[],
    "placements" "AdPlacement"[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ad_sets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ads" (
    "id" TEXT NOT NULL,
    "adSetId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "postId" TEXT,
    "destinationUrl" TEXT,
    "payerName" TEXT,
    "political" BOOLEAN NOT NULL,
    "politicalDeclaredAt" TIMESTAMP(3) NOT NULL,
    "politicalDeclaredById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ads_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ad_campaigns_profileId_createdAt_id_idx" ON "ad_campaigns"("profileId", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "ad_sets_campaignId_idx" ON "ad_sets"("campaignId");

-- CreateIndex
CREATE INDEX "ads_adSetId_idx" ON "ads"("adSetId");

-- CreateIndex
CREATE INDEX "ads_postId_idx" ON "ads"("postId");

-- CreateIndex
CREATE INDEX "ads_politicalDeclaredById_idx" ON "ads"("politicalDeclaredById");

-- AddForeignKey
ALTER TABLE "ad_campaigns" ADD CONSTRAINT "ad_campaigns_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ad_sets" ADD CONSTRAINT "ad_sets_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "ad_campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ads" ADD CONSTRAINT "ads_adSetId_fkey" FOREIGN KEY ("adSetId") REFERENCES "ad_sets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ads" ADD CONSTRAINT "ads_postId_fkey" FOREIGN KEY ("postId") REFERENCES "posts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ads" ADD CONSTRAINT "ads_politicalDeclaredById_fkey" FOREIGN KEY ("politicalDeclaredById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

