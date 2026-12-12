-- The agents' own sign-in, step 2 of ADR-0034: agents of an organization,
-- their sessions, sign-in challenges, recovery codes, invitations and an
-- append-only record of what happened. New tables only; nothing existing is
-- changed.

-- CreateEnum
CREATE TYPE "HelpdeskAgentRole" AS ENUM ('ADMIN', 'AGENT');

-- CreateEnum
CREATE TYPE "HelpdeskChallengeKind" AS ENUM ('SECOND_FACTOR', 'ENROLL');

-- CreateEnum
CREATE TYPE "HelpdeskAgentAuthEventKind" AS ENUM ('AGENT_INVITED', 'INVITATION_ACCEPTED', 'SIGN_IN_FAILED', 'SECOND_FACTOR_FAILED', 'LOCKED', 'ENROLLED', 'SIGNED_IN', 'RECOVERY_CODE_USED', 'SIGNED_OUT', 'SIGNED_OUT_EVERYWHERE');

-- CreateTable
CREATE TABLE "helpdesk_agents" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" "HelpdeskAgentRole" NOT NULL DEFAULT 'AGENT',
    "passwordHash" TEXT,
    "totpSecret" TEXT,
    "totpEnabledAt" TIMESTAMP(3),
    "totpLastTimeStep" INTEGER,
    "failedSignIns" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "disabledAt" TIMESTAMP(3),
    "hostRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "helpdesk_agents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "helpdesk_agent_sessions" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "helpdesk_agent_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "helpdesk_sign_in_challenges" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "kind" "HelpdeskChallengeKind" NOT NULL,
    "totpSecret" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "helpdesk_sign_in_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "helpdesk_recovery_codes" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "helpdesk_recovery_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "helpdesk_agent_invitations" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "helpdesk_agent_invitations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "helpdesk_agent_auth_events" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "agentId" TEXT,
    "kind" "HelpdeskAgentAuthEventKind" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "helpdesk_agent_auth_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "helpdesk_agents_organizationId_email_key" ON "helpdesk_agents"("organizationId", "email");

-- CreateIndex
CREATE UNIQUE INDEX "helpdesk_agent_sessions_tokenHash_key" ON "helpdesk_agent_sessions"("tokenHash");

-- CreateIndex
CREATE INDEX "helpdesk_agent_sessions_agentId_idx" ON "helpdesk_agent_sessions"("agentId");

-- CreateIndex
CREATE UNIQUE INDEX "helpdesk_sign_in_challenges_tokenHash_key" ON "helpdesk_sign_in_challenges"("tokenHash");

-- CreateIndex
CREATE INDEX "helpdesk_sign_in_challenges_agentId_idx" ON "helpdesk_sign_in_challenges"("agentId");

-- CreateIndex
CREATE UNIQUE INDEX "helpdesk_recovery_codes_agentId_codeHash_key" ON "helpdesk_recovery_codes"("agentId", "codeHash");

-- CreateIndex
CREATE UNIQUE INDEX "helpdesk_agent_invitations_tokenHash_key" ON "helpdesk_agent_invitations"("tokenHash");

-- CreateIndex
CREATE INDEX "helpdesk_agent_invitations_agentId_idx" ON "helpdesk_agent_invitations"("agentId");

-- CreateIndex
CREATE INDEX "helpdesk_agent_auth_events_organizationId_createdAt_idx" ON "helpdesk_agent_auth_events"("organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "helpdesk_agent_auth_events_agentId_createdAt_idx" ON "helpdesk_agent_auth_events"("agentId", "createdAt");

-- AddForeignKey
ALTER TABLE "helpdesk_agents" ADD CONSTRAINT "helpdesk_agents_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "helpdesk_organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "helpdesk_agent_sessions" ADD CONSTRAINT "helpdesk_agent_sessions_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "helpdesk_agents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "helpdesk_sign_in_challenges" ADD CONSTRAINT "helpdesk_sign_in_challenges_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "helpdesk_agents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "helpdesk_recovery_codes" ADD CONSTRAINT "helpdesk_recovery_codes_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "helpdesk_agents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "helpdesk_agent_invitations" ADD CONSTRAINT "helpdesk_agent_invitations_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "helpdesk_agents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "helpdesk_agent_auth_events" ADD CONSTRAINT "helpdesk_agent_auth_events_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "helpdesk_organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "helpdesk_agent_auth_events" ADD CONSTRAINT "helpdesk_agent_auth_events_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "helpdesk_agents"("id") ON DELETE SET NULL ON UPDATE CASCADE;
