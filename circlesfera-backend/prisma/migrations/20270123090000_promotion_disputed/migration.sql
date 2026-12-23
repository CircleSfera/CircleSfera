-- A promotion remembers that the bank disputes its payment, or took it back:
-- meanwhile it is not shown and nothing of it is refunded. Additive.

-- AlterTable
ALTER TABLE "promotions" ADD COLUMN "disputedAt" TIMESTAMP(3);

-- The disputes known already: an inquiry of the bank is not one, nor is one
-- that ended without taking the money back.
UPDATE "promotions" AS p
SET "disputedAt" = d."openedAt"
FROM "transactions" AS t
JOIN "payment_disputes" AS d ON d."transactionId" = t."id"
WHERE t."promotionId" = p."id"
  AND t."type" = 'PROMOTION_PAYMENT'
  AND d."status" NOT LIKE 'warning\_%'
  AND d."status" NOT IN ('won', 'prevented');

-- One whose payment the bank took back is over.
UPDATE "promotions" AS p
SET "status" = 'CANCELLED'
FROM "transactions" AS t
JOIN "payment_disputes" AS d ON d."transactionId" = t."id"
WHERE t."promotionId" = p."id"
  AND t."type" = 'PROMOTION_PAYMENT'
  AND d."status" = 'lost'
  AND p."status" IN ('ACTIVE', 'PAUSED');
