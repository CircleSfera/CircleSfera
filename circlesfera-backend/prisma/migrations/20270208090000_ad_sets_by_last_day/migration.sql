-- The ad sets that run now are found by their last day, among all that are over.
CREATE INDEX "ad_sets_endsOn_idx" ON "ad_sets"("endsOn");
