-- What the log calls the waitlist, and the newsletters it took for changes
-- of it. Who did it, when and the details stay as they were written.
UPDATE "admin_audit_logs" SET "targetType" = 'waitlist' WHERE "targetType" = 'whitelist';
UPDATE "admin_audit_logs" SET "action" = 'NEWSLETTER_SENT' WHERE "targetType" = 'NEWSLETTER' AND "action" = 'UPDATE_WAITLIST';
