-- The version of the Privacy Policy and the Terms each person was last told
-- about in the app (LEGAL_TEXTS_VERSION). A nullable column: additive only,
-- the image before this one never names it. Every existing account starts
-- with none, so each is told once of the texts in force.

ALTER TABLE "users" ADD COLUMN "legalNoticeSeenVersion" TEXT;
