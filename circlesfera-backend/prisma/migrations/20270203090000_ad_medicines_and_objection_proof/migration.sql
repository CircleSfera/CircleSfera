-- Medicines and medical devices are one of the things that are not advertised:
-- staff name it when they reject an ad.
ALTER TYPE "AdRejectionRule" ADD VALUE 'MEDICINES' AFTER 'TOBACCO';

-- The proof kept of a deleted account also holds the objection to ads chosen
-- by context, which has neither an option nor a text: both are empty, never
-- one alone.
ALTER TABLE "ad_consent_proofs" ALTER COLUMN "choice" DROP NOT NULL,
ALTER COLUMN "textVersion" DROP NOT NULL;
ALTER TABLE "ad_consent_proofs" ADD CONSTRAINT "ad_consent_proofs_answer_or_objection"
CHECK (("choice" IS NULL) = ("textVersion" IS NULL));
