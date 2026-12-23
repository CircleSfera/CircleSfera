-- Whether the person opened the promoted post that day: a click counts once.
ALTER TABLE "promotion_views" ADD COLUMN "clicked" BOOLEAN NOT NULL DEFAULT false;
