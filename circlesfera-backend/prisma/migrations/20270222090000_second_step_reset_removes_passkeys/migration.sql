-- The reset of a second step may also remove the passkeys of its sign-in, for
-- a person who does not recognise them. New columns with a default only:
-- additive, and the image before this one works with them. That image would
-- take off the second step of a marked reset and leave the passkeys.
ALTER TABLE "second_step_resets" ADD COLUMN "removesPasskeys" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "second_step_resets" ADD COLUMN "afterObjection" BOOLEAN NOT NULL DEFAULT false;
