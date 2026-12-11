import type { HelpdeskAgentAuthEventKind, Prisma } from '@prisma/client';

/**
 * Writes what happened to a sign-in: what, to whom, when. Never an address,
 * a user agent, a password, a token or a code. The record is append-only:
 * nothing updates or deletes it.
 */
export async function recordAuthEvent(
  db: Prisma.TransactionClient,
  organizationId: string,
  agentId: string | null,
  kind: HelpdeskAgentAuthEventKind,
): Promise<void> {
  await db.helpdeskAgentAuthEvent.create({
    data: { organizationId, agentId, kind },
  });
}
