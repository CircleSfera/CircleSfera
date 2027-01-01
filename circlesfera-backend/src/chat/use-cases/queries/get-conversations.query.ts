import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  loadViewerContent,
  type ViewerContent,
} from '../../../common/content/viewer-content.js';
import { AppException } from '../../../common/errors/app.exception.js';
import {
  decodeKeysetCursor,
  encodeKeysetCursor,
} from '../../../common/pagination/keyset.util.js';
import { openPostIds } from '../../../common/policies/post-access.policy.js';
import { isUnlisted } from '../../../common/policies/removed-content.policy.js';
import { CryptoService } from '../../../common/services/crypto.service.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { conversationsFor, SHOWN_MEMBERS } from '../../conversation-members.js';
import { isMature, withPostBlur } from '../../shared-post.js';

// Hard cap on the conversation list — this endpoint returns a plain array
// (not createPaginatedResult) to keep the existing API contract, so bounding
// is a fixed take rather than page/limit params. Ordered by
// updatedAt desc, so the most recently active conversations are the ones
// that would ever fall outside this cap. The app reads the list a page at a
// time instead (executePage), so every conversation can be reached.
const MAX_CONVERSATIONS = 100;

// A page of the list: enough to fill a phone screen a few times over.
export const CONVERSATION_PAGE_DEFAULT = 30;
export const CONVERSATION_PAGE_MAX = 50;

// What a conversation of the list carries: who is in it and its latest
// message, with the post it shares. A notice from the app (someone became
// admin) is never the latest message: the list shows what members wrote,
// and the unread count, read from that same message, never counts a notice.
const CONVERSATION_INCLUDE = {
  participants: SHOWN_MEMBERS,
  messages: {
    where: { kind: 'USER' },
    orderBy: {
      createdAt: 'desc',
    },
    take: 1,
    include: {
      post: {
        include: {
          media: true,
          profile: {
            select: {
              id: true,
              username: true,
              avatar: true,
              thumbnailUrl: true,
              standardUrl: true,
            },
          },
        },
      },
    },
  },
} satisfies Prisma.ConversationInclude;

// The three lists of a Profile's conversations: the inbox, message requests,
// and the requests with one of its hidden words.
export type ChatFolder = 'inbox' | 'requests' | 'hidden_requests';
export const CHAT_FOLDERS: ChatFolder[] = [
  'inbox',
  'requests',
  'hidden_requests',
];

// A one-to-one chat with a Profile the viewer restricts: it is kept in the
// viewer's requests, whether or not the viewer had accepted it.
function withRestricted(profileId: string): Prisma.ConversationWhereInput {
  return {
    isGroup: false,
    participants: {
      some: {
        profileId: { not: profileId },
        profile: { restrictedBy: { some: { restricterId: profileId } } },
      },
    },
  };
}

// Which conversations of the Profile a folder lists.
function folderWhere(
  profileId: string,
  folder: ChatFolder,
): Prisma.ConversationWhereInput {
  const mine = (where: Prisma.ParticipantWhereInput) => ({
    participants: { some: { profileId, deletedAt: null, ...where } },
  });
  if (folder === 'inbox') {
    return { ...mine({ hasAccepted: true }), NOT: withRestricted(profileId) };
  }
  if (folder === 'hidden_requests') {
    return mine({ hasAccepted: false, requestHiddenByWords: true });
  }
  return {
    OR: [
      mine({ hasAccepted: false, requestHiddenByWords: false }),
      { AND: [mine({ hasAccepted: true }), withRestricted(profileId)] },
    ],
  };
}

// Pinned chats first, newest pin first; the rest keep their order.
export function pinnedFirst<T extends { pinnedAt: Date | null }>(
  conversations: T[],
): T[] {
  const pinned = conversations
    .filter((c) => c.pinnedAt)
    .sort(
      (a, b) => (b.pinnedAt as Date).getTime() - (a.pinnedAt as Date).getTime(),
    );
  return [...pinned, ...conversations.filter((c) => !c.pinnedAt)];
}

@Injectable()
export class GetConversationsQuery {
  constructor(
    @Inject(PrismaService) private prisma: PrismaService,
    @Inject(CryptoService) private cryptoService: CryptoService,
  ) {}

  async execute(profileId: string, folder: ChatFolder = 'inbox') {
    const conversations = await this.prisma.conversation.findMany({
      where: folderWhere(profileId, folder),
      take: MAX_CONVERSATIONS,
      include: CONVERSATION_INCLUDE,
      orderBy: {
        updatedAt: 'desc',
      },
    });

    const shown = await conversationsFor(this.prisma, profileId, conversations);
    const readable = await this.withReadablePreviews(profileId, shown);
    return pinnedFirst(await this.withOwnSettings(profileId, readable));
  }

  // One page of the list, most recently active first. The cursor names the
  // last conversation of the page before (its updatedAt and id), so the
  // next page starts strictly after it however long the list is; a
  // malformed cursor starts from the top. nextCursor is null on the last
  // page.
  async executePage(
    profileId: string,
    folder: ChatFolder,
    cursor?: string,
    limit: number = CONVERSATION_PAGE_DEFAULT,
  ) {
    const take = Math.min(Math.max(limit, 1), CONVERSATION_PAGE_MAX);
    const after = cursor ? decodeKeysetCursor(cursor) : null;
    // Pinned chats come on the first page, before the rest, newest pin
    // first; the pages that follow never repeat them.
    const pinned =
      folder === 'inbox' && !cursor
        ? await this.prisma.conversation.findMany({
            where: {
              AND: [
                folderWhere(profileId, 'inbox'),
                {
                  participants: {
                    some: {
                      profileId,
                      deletedAt: null,
                      pinnedAt: { not: null },
                    },
                  },
                },
              ],
            },
            include: CONVERSATION_INCLUDE,
          })
        : [];
    const rows = await this.prisma.conversation.findMany({
      where: {
        AND: [
          folderWhere(profileId, folder),
          ...(folder === 'inbox'
            ? [
                {
                  participants: {
                    some: { profileId, deletedAt: null, pinnedAt: null },
                  },
                },
              ]
            : []),
        ],
        ...(after && {
          OR: [
            { updatedAt: { lt: after.createdAt } },
            { updatedAt: after.createdAt, id: { lt: after.id } },
          ],
        }),
      },
      take: take + 1,
      include: CONVERSATION_INCLUDE,
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    });

    const items = rows.slice(0, take);
    const last = items.at(-1);
    const shown = await conversationsFor(this.prisma, profileId, [
      ...pinned,
      ...items,
    ]);
    const readable = await this.withReadablePreviews(profileId, shown);
    return {
      items: pinnedFirst(await this.withOwnSettings(profileId, readable)),
      nextCursor:
        rows.length > take && last
          ? encodeKeysetCursor({ createdAt: last.updatedAt, id: last.id })
          : null,
    };
  }

  async executeOne(conversationId: string, profileId: string) {
    const conv = await this.prisma.conversation.findFirst({
      where: {
        id: conversationId,
        participants: {
          some: {
            profileId,
            deletedAt: null,
          },
        },
      },
      include: CONVERSATION_INCLUDE,
    });

    if (!conv) {
      throw AppException.NotFound(
        ErrorCode.NOT_FOUND,
        'Conversation not found',
      );
    }

    const [shown] = await conversationsFor(this.prisma, profileId, [conv]);
    const [own] = await this.withOwnSettings(
      profileId,
      await this.withReadablePreviews(profileId, [shown]),
    );
    return own;
  }

  // What the viewer chose for each chat, read from their own row only: when
  // it is muted until, and when they pinned it. Nobody else's is shown.
  private async withOwnSettings<T extends { id: string }>(
    profileId: string,
    conversations: T[],
  ): Promise<Array<T & { mutedUntil: Date | null; pinnedAt: Date | null }>> {
    if (conversations.length === 0) return [];
    const rows = await this.prisma.participant.findMany({
      where: {
        profileId,
        conversationId: { in: conversations.map((c) => c.id) },
      },
      select: { conversationId: true, mutedUntil: true, pinnedAt: true },
    });
    const byConversation = new Map(rows.map((r) => [r.conversationId, r]));
    const now = new Date();
    return conversations.map((conv) => {
      const own = byConversation.get(conv.id);
      const mutedUntil =
        own?.mutedUntil && own.mutedUntil > now ? own.mutedUntil : null;
      return { ...conv, mutedUntil, pinnedAt: own?.pinnedAt ?? null };
    });
  }

  // The latest message is stored encrypted; the list shows it in clear. A
  // deleted one shows no file, whatever its row may still name. A post it
  // shares that moderation removed is kept for its appeal and shown to
  // nobody, and one its author deleted is in their Recently deleted: the
  // message stays, without the post. So does a deleted one, and one whose
  // post its reader may no longer open.
  private async withReadablePreviews<
    T extends {
      messages: {
        content: string | null;
        post?: {
          id: string;
          moderationStatus: string;
          deletedAt: Date | null;
        } | null;
      }[];
    },
  >(viewerProfileId: string, conversations: T[]): Promise<T[]> {
    const open = await openPostIds(
      this.prisma,
      viewerProfileId,
      conversations.flatMap((conv) => {
        const post = conv.messages?.[0]?.post;
        return post ? [post.id] : [];
      }),
    );
    const content = await loadViewerContent(
      this.prisma,
      conversations.some((conv) => isMature(conv.messages?.[0]))
        ? viewerProfileId
        : null,
    );
    return conversations.map((conv) =>
      this.withReadablePreview(conv, open, content, viewerProfileId),
    );
  }

  private withReadablePreview<
    T extends {
      messages: {
        content: string | null;
        post?: {
          id: string;
          moderationStatus: string;
          deletedAt: Date | null;
        } | null;
      }[];
    },
  >(
    conv: T,
    open: Set<string>,
    content: ViewerContent,
    viewerProfileId: string,
  ): T {
    const lastMsg = conv.messages?.[0] as
      | (T['messages'][number] & {
          isDeleted?: boolean;
          url?: string | null;
          standardUrl?: string | null;
          thumbnailUrl?: string | null;
          mediaType?: string | null;
          voiceUrl?: string | null;
        })
      | undefined;
    if (lastMsg?.content) {
      lastMsg.content = this.cryptoService.decrypt(lastMsg.content);
    }
    if (lastMsg?.isDeleted) {
      lastMsg.url = null;
      lastMsg.standardUrl = null;
      lastMsg.thumbnailUrl = null;
      lastMsg.mediaType = null;
      lastMsg.voiceUrl = null;
    }
    if (
      lastMsg?.post &&
      (lastMsg.isDeleted ||
        isUnlisted(lastMsg.post) ||
        !open.has(lastMsg.post.id))
    ) {
      (lastMsg as { post: unknown }).post = null;
    }
    if (lastMsg) {
      conv.messages[0] = withPostBlur(lastMsg, content, viewerProfileId);
    }
    return conv;
  }
}
