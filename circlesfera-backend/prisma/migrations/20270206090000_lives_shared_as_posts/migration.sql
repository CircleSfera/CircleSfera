-- The recording of a live is shared as a post of its host, and stops being
-- the live's: the live keeps which post it became. New columns only, which the
-- image before this one never reads.

-- AlterTable
ALTER TABLE "live_streams" ADD COLUMN     "postId" TEXT,
ADD COLUMN     "takenDownAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "live_guests" ADD COLUMN     "wasOnAir" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE UNIQUE INDEX "live_streams_postId_key" ON "live_streams"("postId");

-- AddForeignKey
ALTER TABLE "live_streams" ADD CONSTRAINT "live_streams_postId_fkey" FOREIGN KEY ("postId") REFERENCES "posts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A recording published before it could be a post goes back to its host's
-- archive, where they choose again. Its files stay as they are.
UPDATE "live_streams" SET "publishedAt" = NULL WHERE "replayUrl" IS NOT NULL AND "publishedAt" IS NOT NULL;

-- Who has been on air until now is known by when they joined.
UPDATE "live_guests" SET "wasOnAir" = true WHERE "joinedAt" IS NOT NULL;
