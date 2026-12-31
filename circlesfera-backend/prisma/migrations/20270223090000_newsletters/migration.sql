-- The newsletters the team writes, sent some each day in the background. A new
-- table and a new audited action: additive. The image before this one works
-- with the table, though what it sends meanwhile is not on the list. It cannot
-- read the new action: back on that image, the audit log and the overview of
-- the staff panel fail on the page where a stopped newsletter is.
CREATE TYPE "NewsletterStatus" AS ENUM ('SENDING', 'SENT', 'STOPPED');

ALTER TYPE "AdminAction" ADD VALUE IF NOT EXISTS 'NEWSLETTER_STOPPED';

CREATE TABLE "newsletters" (
    "id" TEXT NOT NULL,
    "sentById" TEXT,
    "subject" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "buttonText" TEXT,
    "buttonUrl" TEXT,
    "locale" "Locale",
    "withPlan" BOOLEAN,
    "status" "NewsletterStatus" NOT NULL DEFAULT 'SENDING',
    "recipients" INTEGER NOT NULL,
    "sent" INTEGER NOT NULL DEFAULT 0,
    "lastUserId" TEXT,
    "sentOn" DATE,
    "sentThatDay" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "newsletters_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "newsletters_status_createdAt_idx" ON "newsletters"("status", "createdAt");
CREATE INDEX "newsletters_sentById_idx" ON "newsletters"("sentById");
CREATE INDEX "newsletters_sentOn_idx" ON "newsletters"("sentOn");

ALTER TABLE "newsletters" ADD CONSTRAINT "newsletters_sentById_fkey"
    FOREIGN KEY ("sentById") REFERENCES "admin_identities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Those sent before were only written in the audit log, in a line. They keep
-- their place on the list; what they said was not kept anywhere.
INSERT INTO "newsletters" (
    "id", "sentById", "subject", "title", "content", "locale", "withPlan",
    "status", "recipients", "sent", "createdAt", "endedAt"
)
SELECT
    log."id", log."adminId", line[1], '', '',
    CASE
        WHEN line[4] ~ '\men\M' THEN 'en'::"Locale"
        WHEN line[4] ~ '\mes\M' THEN 'es'::"Locale"
    END,
    CASE
        WHEN line[4] ~ '\mpaying\M' THEN true
        WHEN line[4] ~ '\mfree\M' THEN false
    END,
    'SENT', line[2]::int + line[3]::int, line[2]::int,
    log."createdAt", log."createdAt"
FROM "admin_audit_logs" log
CROSS JOIN LATERAL regexp_match(
    log."details",
    '^Subject: (.*) \| Success: (\d{1,9}) \| Failed: (\d{1,9})(?: \| Audience: (.+))?$'
) AS line
WHERE log."targetType" = 'NEWSLETTER' AND line IS NOT NULL;
