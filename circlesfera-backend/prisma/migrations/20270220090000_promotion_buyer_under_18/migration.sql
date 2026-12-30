-- Staff may reject a promotion because whoever paid for it is under 18. A new
-- value only: additive. Once a promotion holds it, the image before this one
-- cannot read that promotion.
ALTER TYPE "AdRejectionRule" ADD VALUE 'BUYER_UNDER_18';
