-- How each task of the server's cron ended: the nightly copies and the weekly
-- restore drill. Written by scripts/record-server-task.sh, read by the
-- Operations page and its alerts. The previous image ignores it.
CREATE TYPE "ServerTask" AS ENUM ('DATABASE_BACKUP', 'MEDIA_BACKUP', 'RESTORE_DRILL');

CREATE TYPE "ServerTaskOutcome" AS ENUM ('EXPECTED', 'WORKED', 'FAILED');

CREATE TABLE "server_task_runs" (
    "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
    "task" "ServerTask" NOT NULL,
    "outcome" "ServerTaskOutcome" NOT NULL,
    "sizeBytes" BIGINT,
    "finishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "server_task_runs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "server_task_runs_task_finishedAt_idx" ON "server_task_runs"("task", "finishedAt");
