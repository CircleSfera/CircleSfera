-- The language a request sent without signing in was written in, so that
-- its emails are in that language. Empty for every ticket of an account.
ALTER TABLE "support_tickets" ADD COLUMN "locale" "Locale";
