-- Company verification in every country where the Business plan can be paid
-- (owner decision, 5 December 2026): where the company is registered, its
-- tax or registration number outside the EU, and the day its registry
-- document was issued. Additive: new nullable columns, and the tax ID may be
-- empty (outside the EU, or a sole trader outside Spain who gives none).

-- AlterTable
ALTER TABLE "company_verifications" ADD COLUMN     "country" TEXT,
ADD COLUMN     "registrationNumber" TEXT,
ADD COLUMN     "registryDocumentIssuedOn" DATE,
ALTER COLUMN "taxId" DROP NOT NULL;

-- Every application made before this was Spanish: the server accepted only
-- a Spanish NIF, NIE or CIF and asked VIES about ES only.
UPDATE "company_verifications" SET "country" = 'ES' WHERE "country" IS NULL;
