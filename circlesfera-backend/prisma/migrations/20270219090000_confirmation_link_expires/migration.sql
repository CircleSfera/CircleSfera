-- The link that confirms an email address stops working after a time. A new
-- column that may be empty: additive, and the image before this one works
-- with it. A link with no end date does not work, so the ones already sent
-- are given one; one that the image before sends meanwhile has to be asked
-- for again.

-- AlterTable
ALTER TABLE "sign_ins" ADD COLUMN "verificationTokenExpires" TIMESTAMP(3);

UPDATE "sign_ins"
SET "verificationTokenExpires" = (now() AT TIME ZONE 'UTC') + INTERVAL '7 days'
WHERE "verificationToken" IS NOT NULL;
