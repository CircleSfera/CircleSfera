-- What the bank took back of each payment in disputes it was given. A new
-- column with a default: additive, the image before this one never names it.

-- AlterTable
ALTER TABLE "transactions" ADD COLUMN     "takenBackCents" INTEGER NOT NULL DEFAULT 0;

-- Filled for the disputes lost before: never more than what was left of the
-- payment, and all of that when the bank tells it in another currency.
UPDATE "transactions" AS t
SET "takenBackCents" = CASE
      WHEN d."otherCurrency" THEN t."amount" - t."refundedCents"
      ELSE LEAST(d."taken", t."amount" - t."refundedCents")
    END,
    "updatedAt" = CURRENT_TIMESTAMP
FROM (
  SELECT p."id",
         SUM(l."amountCents")::INTEGER AS "taken",
         BOOL_OR(l."currency" <> p."currency") AS "otherCurrency"
  FROM "transactions" p
  JOIN "payment_disputes" l
    ON l."stripePaymentIntentId" = p."stripePaymentIntentId"
  WHERE l."status" = 'lost'
  GROUP BY p."id"
) AS d
WHERE d."id" = t."id"
  AND t."status" <> 'FAILED'
  AND t."amount" > t."refundedCents";
