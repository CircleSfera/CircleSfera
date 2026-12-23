-- The approval of a promotion has an action of its own in the staff audit
-- log. A new value only: additive.

-- AlterEnum
ALTER TYPE "AdminAction" ADD VALUE 'PROMOTION_APPROVED';
