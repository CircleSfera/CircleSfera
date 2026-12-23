-- A promotion remembers that the bank disputes its payment, or took it back:
-- meanwhile it is not shown and nothing of it is refunded. Additive.

-- AlterTable
ALTER TABLE "promotions" ADD COLUMN "disputedAt" TIMESTAMP(3);

-- The disputes known already, tied to their payment or not: an inquiry of the
-- bank is not one, nor is one that ended without taking the money back.
UPDATE "promotions" AS p
SET "disputedAt" = d."openedAt"
FROM "transactions" AS t
JOIN "payment_disputes" AS d
  ON d."transactionId" = t."id"
  OR d."stripePaymentIntentId" = t."stripePaymentIntentId"
WHERE t."promotionId" = p."id"
  AND t."type" = 'PROMOTION_PAYMENT'
  AND d."status" NOT LIKE 'warning\_%'
  AND d."status" NOT IN ('won', 'prevented');

-- A refund that failed on a payment the bank disputed may have failed for that:
-- it is told apart from the others. One the bank refused for another reason is
-- found at the provider when it is asked for again, and left to staff again.
UPDATE "promotions" AS p
SET "refundSkippedReason" = 'refund_failed: charge_disputed'
FROM "transactions" AS t
JOIN "payment_disputes" AS d
  ON d."transactionId" = t."id"
  OR d."stripePaymentIntentId" = t."stripePaymentIntentId"
WHERE t."promotionId" = p."id"
  AND t."type" = 'PROMOTION_PAYMENT'
  AND p."refundSkippedReason" = 'refund_failed'
  AND d."status" NOT LIKE 'warning\_%';

-- A refund given up because the bank disputed the payment is due again where
-- the bank left the payment with us.
UPDATE "promotions"
SET "refundAttempts" = NULL,
    "refundSkippedAt" = NULL,
    "refundSkippedReason" = NULL
WHERE "refundSkippedReason" LIKE '%charge\_disputed'
  AND "refundedAt" IS NULL
  AND "disputedAt" IS NULL;
