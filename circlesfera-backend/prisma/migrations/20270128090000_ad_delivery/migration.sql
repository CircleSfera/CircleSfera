-- Ads are shown: what each ad set has spent, who was shown an ad on which
-- day, and the totals of each day. New columns and tables only: additive, the
-- image before this one never names them.

-- AlterTable
ALTER TABLE "ad_campaigns" ADD COLUMN     "peopleReached" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "ad_sets" ADD COLUMN     "spendDay" DATE,
ADD COLUMN     "spentCents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "spentTodayCents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "viewCount" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "ads" ADD COLUMN     "peopleReached" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "ad_impressions" (
    "id" TEXT NOT NULL,
    "adId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "placement" "AdPlacement" NOT NULL,
    "views" INTEGER NOT NULL DEFAULT 0,
    "clicked" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "ad_impressions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ad_day_stats" (
    "id" TEXT NOT NULL,
    "adId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "placement" "AdPlacement" NOT NULL,
    "views" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "spentCents" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ad_day_stats_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ad_impressions_adId_userId_day_key" ON "ad_impressions"("adId", "userId", "day");

-- CreateIndex
CREATE INDEX "ad_impressions_userId_day_idx" ON "ad_impressions"("userId", "day");

-- CreateIndex
CREATE INDEX "ad_impressions_day_idx" ON "ad_impressions"("day");

-- CreateIndex
CREATE UNIQUE INDEX "ad_day_stats_adId_day_placement_key" ON "ad_day_stats"("adId", "day", "placement");

-- AddForeignKey
ALTER TABLE "ad_impressions" ADD CONSTRAINT "ad_impressions_adId_fkey" FOREIGN KEY ("adId") REFERENCES "ads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ad_impressions" ADD CONSTRAINT "ad_impressions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ad_day_stats" ADD CONSTRAINT "ad_day_stats_adId_fkey" FOREIGN KEY ("adId") REFERENCES "ads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
