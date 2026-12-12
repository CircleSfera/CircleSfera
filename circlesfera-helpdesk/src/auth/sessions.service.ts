import { Inject, Injectable } from '@nestjs/common';
import type { HelpdeskAgentRole, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { newToken, tokenHash } from './tokens.js';

const HOUR_MS = 60 * 60 * 1000;
/** A session not used for this long ends. */
export const SESSION_IDLE_MS = 12 * HOUR_MS;
/** A session ends this long after it began, used or not. */
export const SESSION_ABSOLUTE_MS = 7 * 24 * HOUR_MS;
/** How often a session's last use is written: not on every request. */
export const SESSION_TOUCH_MS = 60 * 1000;

/** Who a live session belongs to, as a request carries it. */
export interface SignedIn {
  sessionId: string;
  agent: {
    id: string;
    organizationId: string;
    email: string;
    name: string;
    role: HelpdeskAgentRole;
  };
  organization: { id: string; slug: string; name: string };
}

/**
 * Opaque server-side sessions: the cookie holds a random token and the
 * database only its SHA-256, so a copy of the table opens no session.
 */
@Injectable()
export class SessionsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** Opens a session, inside the caller's transaction; returns its token. */
  async open(db: Prisma.TransactionClient, agentId: string): Promise<string> {
    const token = newToken();
    const now = new Date();
    await db.helpdeskAgentSession.create({
      data: {
        agentId,
        tokenHash: tokenHash(token),
        createdAt: now,
        lastSeenAt: now,
        expiresAt: new Date(now.getTime() + SESSION_ABSOLUTE_MS),
      },
    });
    return token;
  }

  /**
   * The agent a token signs in, or null: unknown, revoked, idle too long,
   * past its absolute end, or its agent disabled.
   */
  async resolve(token: string): Promise<SignedIn | null> {
    const session = await this.prisma.helpdeskAgentSession.findUnique({
      where: { tokenHash: tokenHash(token) },
      include: { agent: { include: { organization: true } } },
    });
    const now = Date.now();
    if (
      session === null ||
      session.revokedAt !== null ||
      session.expiresAt.getTime() <= now ||
      session.lastSeenAt.getTime() + SESSION_IDLE_MS <= now ||
      session.agent.disabledAt !== null
    ) {
      return null;
    }
    if (now - session.lastSeenAt.getTime() >= SESSION_TOUCH_MS) {
      await this.prisma.helpdeskAgentSession.update({
        where: { id: session.id },
        data: { lastSeenAt: new Date(now) },
      });
    }
    const { agent } = session;
    return {
      sessionId: session.id,
      agent: {
        id: agent.id,
        organizationId: agent.organizationId,
        email: agent.email,
        name: agent.name,
        role: agent.role,
      },
      organization: {
        id: agent.organization.id,
        slug: agent.organization.slug,
        name: agent.organization.name,
      },
    };
  }

  /** Ends one session, inside the caller's transaction. */
  async revoke(db: Prisma.TransactionClient, sessionId: string) {
    await db.helpdeskAgentSession.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** Ends every session of an agent, on every device. */
  async revokeAll(db: Prisma.TransactionClient, agentId: string) {
    await db.helpdeskAgentSession.updateMany({
      where: { agentId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}
