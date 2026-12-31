import type { Prisma } from '@prisma/client';
import { restrictersOf } from '../common/policies/restrict.policy.js';
import { blockedWithViewer, maskParticipants } from './blocked-participants.js';

/**
 * What a conversation says of each member, in any answer or event. A column
 * added to the member's row is not told to the others unless it is added
 * here: until when they muted the chat, whether they pinned it, from where
 * they cleared it and whether their hidden words hold it back are only theirs.
 */
export const SHOWN_MEMBERS = {
  select: {
    id: true,
    conversationId: true,
    profileId: true,
    isAdmin: true,
    hasAccepted: true,
    lastReadAt: true,
    createdAt: true,
    deletedAt: true,
    profile: {
      select: {
        id: true,
        username: true,
        avatar: true,
        fullName: true,
      },
    },
  },
} satisfies Prisma.Conversation$participantsArgs;

type Member = {
  profileId: string;
  profile?: object | null;
  createdAt?: Date;
  lastReadAt?: Date | null;
  deletedAt?: Date | null;
  hasAccepted?: boolean;
};

type WithMembers = { isGroup?: boolean; participants?: Member[] };

/**
 * The conversations as the viewer gets them. A member in a block with them,
 * either way, stays but shows as unavailable; one who restricts them looks like
 * one who has read nothing since joining, so the viewer can tell neither that
 * they read anything nor that they are restricted; and in a chat of two,
 * neither that the other removed it from their inbox nor that they have yet to
 * accept it is told.
 */
export async function conversationsFor<T extends WithMembers>(
  db: Pick<Prisma.TransactionClient, 'block' | 'restriction'>,
  viewerId: string,
  conversations: T[],
): Promise<T[]> {
  const ids = conversations.flatMap((conv) =>
    (conv.participants ?? []).map((p) => p.profileId),
  );
  const [blocked, restricting] = await Promise.all([
    blockedWithViewer(db, viewerId, ids),
    restrictersOf(db, viewerId, ids),
  ]);
  const shown = (conv: T, member: Member): Member => {
    const hidden: Partial<Member> = {};
    if (restricting.has(member.profileId)) {
      hidden.lastReadAt = member.createdAt ?? null;
    }
    if (!conv.isGroup && member.profileId !== viewerId) {
      if (member.deletedAt) hidden.deletedAt = null;
      if (member.hasAccepted === false) hidden.hasAccepted = true;
    }
    return Object.keys(hidden).length > 0 ? { ...member, ...hidden } : member;
  };
  return conversations.map((conv) => {
    const masked = maskParticipants(conv, blocked);
    const before = masked.participants ?? [];
    const after = before.map((member) => shown(conv, member));
    return after.some((member, i) => member !== before[i])
      ? { ...masked, participants: after }
      : masked;
  });
}

/** One conversation, as the viewer gets it. */
export async function conversationFor<T extends WithMembers>(
  db: Pick<Prisma.TransactionClient, 'block' | 'restriction'>,
  viewerId: string,
  conversation: T,
): Promise<T> {
  const [shown] = await conversationsFor(db, viewerId, [conversation]);
  return shown;
}
