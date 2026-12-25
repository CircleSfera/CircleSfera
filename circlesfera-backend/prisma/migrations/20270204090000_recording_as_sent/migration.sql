-- A recording keeps the picture and the sound of each person apart, as they
-- send them, and remembers which guests were told of it. New columns only:
-- additive, the image before this one never reads them.

-- AlterTable
ALTER TABLE "live_guests" ADD COLUMN     "toldRecorded" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "live_recording_parts" ADD COLUMN     "kind" "MediaKind",
ADD COLUMN     "trackId" TEXT;
