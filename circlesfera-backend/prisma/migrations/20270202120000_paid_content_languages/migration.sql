-- The languages an ad set and a promotion are aimed at: those the people they
-- reach use the app in. What there is already is aimed at none, so it keeps
-- reaching everybody.
ALTER TABLE "ad_sets" ADD COLUMN     "languages" "Locale"[] DEFAULT ARRAY[]::"Locale"[];

ALTER TABLE "promotions" ADD COLUMN     "languages" "Locale"[] DEFAULT ARRAY[]::"Locale"[];
