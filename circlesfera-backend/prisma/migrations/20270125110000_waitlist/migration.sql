-- The list of who asked to be told when they can create an account is the
-- waitlist, and everything that holds it is called that. Only names change:
-- every row stays. The version of the app before this one knew them by the
-- old names, only in the team's panel. If the app goes back to it, the list
-- and the audit log fail there, and sending a newsletter says it failed
-- after it was sent: none is to be sent until the app is brought forward.
ALTER TABLE "whitelist_entries" RENAME TO "waitlist";
ALTER TABLE "waitlist" RENAME CONSTRAINT "whitelist_entries_pkey" TO "waitlist_pkey";
ALTER INDEX "whitelist_entries_email_key" RENAME TO "waitlist_email_key";
ALTER TYPE "WhitelistStatus" RENAME TO "WaitlistStatus";
ALTER TYPE "AdminAction" RENAME VALUE 'UPDATE_WHITELIST' TO 'UPDATE_WAITLIST';
ALTER TYPE "AdminAction" RENAME VALUE 'DELETE_WHITELIST' TO 'DELETE_WAITLIST';

-- A newsletter was logged as a change of the list: it has its own action.
-- The next migration gives it to the ones already logged, since a new value
-- cannot be used where it is added.
ALTER TYPE "AdminAction" ADD VALUE 'NEWSLETTER_SENT';

-- The language a person joined in: the emails about it are written in it.
-- Empty for whoever was added before, or by the team.
ALTER TABLE "waitlist" ADD COLUMN "locale" "Locale";
