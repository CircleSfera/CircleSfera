-- How many hours a story is shown from the moment it is published. Every
-- existing story, and every one shared without choosing, has 24.
ALTER TABLE "stories" ADD COLUMN "lastsHours" INTEGER NOT NULL DEFAULT 24;
