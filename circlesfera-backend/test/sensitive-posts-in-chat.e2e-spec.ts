import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ChatAuthorizationService } from '../src/chat/services/chat-authorization.service.js';
import { GetConversationsQuery } from '../src/chat/use-cases/queries/get-conversations.query.js';
import { GetMessagesQuery } from '../src/chat/use-cases/queries/get-messages.query.js';
import type { CryptoService } from '../src/common/services/crypto.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { ChatRealtimeService } from '../src/socket/services/chat-realtime.service.js';
import { createUserWithProfile } from './factories/index.js';

// A post rated mature, shared in a chat: each member sees it as they asked
// to see sensitive content, in the chat, in the list of chats and live.
describe('A post rated mature shared in a chat (e2e)', () => {
  const prisma = new PrismaService(process.env.DATABASE_URL ?? '');
  const plain = { decrypt: (text: string) => text } as CryptoService;
  const messages = new GetMessagesQuery(
    prisma,
    plain,
    new ChatAuthorizationService(prisma),
  );
  const conversations = new GetConversationsQuery(prisma, plain);
  const live = new ChatRealtimeService(prisma, {} as never);
  const people: Record<string, string> = {};
  let conversationId = '';

  const wanted = {
    author: ['GENERAL', true],
    general: ['GENERAL', false],
    blurs: ['MATURE', true],
    sees: ['MATURE', false],
  } as const;

  beforeAll(async () => {
    for (const [
      name,
      [contentPreference, blurSensitiveContent],
    ] of Object.entries(wanted)) {
      const { user, profile } = await createUserWithProfile(prisma);
      people[name] = profile.id;
      await prisma.userSettings.upsert({
        where: { userId: user.id },
        create: { userId: user.id, contentPreference, blurSensitiveContent },
        update: { contentPreference, blurSensitiveContent },
      });
    }
    const post = await prisma.post.create({
      data: {
        profileId: people.author,
        caption: `mature${randomBytes(4).toString('hex')}`,
        contentRating: 'MATURE',
      },
      select: { id: true },
    });
    const conversation = await prisma.conversation.create({
      data: {
        isGroup: true,
        participants: {
          create: Object.values(people).map((profileId) => ({ profileId })),
        },
        messages: {
          create: { senderId: people.sees, content: '', postId: post.id },
        },
      },
      select: { id: true },
    });
    conversationId = conversation.id;
  });

  afterAll(async () => {
    await prisma.conversation.deleteMany({ where: { id: conversationId } });
    await prisma.user.deleteMany({
      where: { profiles: { some: { id: { in: Object.values(people) } } } },
    });
    await prisma.$disconnect();
  });

  it.each([
    ['author', false],
    ['general', true],
    ['blurs', true],
    ['sees', false],
  ] as const)('%s sees it blurred: %s', async (who, blurred) => {
    const [message] = (await messages.execute(
      conversationId,
      50,
      people[who],
    )) as unknown as { post: { shouldBlurSensitive: boolean } }[];
    expect(message.post.shouldBlurSensitive).toBe(blurred);

    const [conversation] = await conversations.execute(people[who]);
    expect(conversation.messages[0].post).toMatchObject({
      shouldBlurSensitive: blurred,
    });
  });

  it('is told live as each member asked', async () => {
    const contentOf = await live.contentOf(Object.values(people));

    for (const [name, [preference, blurSensitiveContent]] of Object.entries(
      wanted,
    )) {
      expect(contentOf(people[name])).toEqual({
        allowMature: preference === 'MATURE',
        blurSensitiveContent,
      });
    }
  });
});
