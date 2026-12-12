-- When a company verification application was withdrawn: a withdrawn
-- application is deleted 12 months after it (owner decision, 8 December
-- 2026). Additive and nullable.

-- AlterTable
ALTER TABLE "company_verifications" ADD COLUMN     "withdrawnAt" TIMESTAMP(3);

-- An application withdrawn before this was last changed by its withdrawal,
-- or later (a script that rewrote its numbers): never before it, so it is
-- never deleted early.
UPDATE "company_verifications"
SET "withdrawnAt" = "updatedAt"
WHERE "status" = 'WITHDRAWN' AND "withdrawnAt" IS NULL;
