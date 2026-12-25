-- When each person on the Waitlist was told that they can create an account,
-- so that nobody is told twice, and the action the staff log keeps of it.
ALTER TABLE "waitlist" ADD COLUMN "toldOpenAt" TIMESTAMP(3);

ALTER TYPE "AdminAction" ADD VALUE 'WAITLIST_TOLD_OPEN';
