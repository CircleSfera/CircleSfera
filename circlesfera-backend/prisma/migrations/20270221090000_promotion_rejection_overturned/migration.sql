-- When the rejection of a promotion was overturned on appeal. Kept with the
-- promotion because a decided appeal is erased after its retention, and what
-- the rejection no longer means has to last as long as the rejection does.
ALTER TABLE "promotions" ADD COLUMN "rejectionOverturnedAt" TIMESTAMP(3);

-- The ones already won.
UPDATE "promotions" p
SET "rejectionOverturnedAt" = a."resolvedAt"
FROM "appeals" a
WHERE a."targetType" = 'PROMOTION_REJECTION'
  AND a."targetId" = p."id"
  AND a."status" = 'APPROVED'
  AND a."resolvedAt" IS NOT NULL;
