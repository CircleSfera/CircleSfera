import { EventEmitter2 } from '@nestjs/event-emitter';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppException } from '../../../common/errors/app.exception.js';
import type { PrismaService } from '../../../prisma/prisma.service.js';
import { CreateGroupUseCase } from './create-group.use-case.js';

describe('CreateGroupUseCase', () => {
  let useCase: CreateGroupUseCase;
  let mockPrisma: {
    $transaction: ReturnType<typeof vi.fn>;
    block: { findMany: ReturnType<typeof vi.fn> };
    restriction: { findMany: ReturnType<typeof vi.fn> };
    conversation: {
      findFirst: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
    };
    follow: {
      findFirst: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
    };
    profile: { count: ReturnType<typeof vi.fn> };
  };
  let mockEventEmitter: { emit: ReturnType<typeof vi.fn> };
  let tx: {
    $queryRaw: ReturnType<typeof vi.fn>;
    participant: { update: ReturnType<typeof vi.fn> };
  };

  beforeEach(() => {
    tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'conv-1on1' }]),
      participant: { update: vi.fn().mockResolvedValue({}) },
    };
    mockPrisma = {
      $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
      block: { findMany: vi.fn().mockResolvedValue([]) },
      restriction: { findMany: vi.fn().mockResolvedValue([]) },
      conversation: {
        findFirst: vi.fn(),
        create: vi.fn(),
      },
      follow: {
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
      },
      // Everyone takes message requests unless a test says otherwise.
      profile: { count: vi.fn().mockResolvedValue(0) },
    };
    mockEventEmitter = { emit: vi.fn() };
    useCase = new CreateGroupUseCase(
      mockPrisma as unknown as PrismaService,
      mockEventEmitter as unknown as EventEmitter2,
      {
        consume: vi.fn().mockResolvedValue(undefined),
        trackWrite: vi.fn().mockResolvedValue(undefined),
        recordText: vi.fn().mockResolvedValue(undefined),
      } as never,
    );
  });

  it('throws BadRequest when attempting to create a conversation only with oneself', async () => {
    await expect(useCase.execute('prof-1', ['prof-1'])).rejects.toThrow(
      AppException,
    );
  });

  it('throws Forbidden when user or target participant is blocked', async () => {
    mockPrisma.block.findMany.mockResolvedValue([{ id: 'block-1' }]);

    await expect(useCase.execute('prof-1', ['prof-2'])).rejects.toThrow(
      AppException,
    );
  });

  it('returns existing 1-on-1 conversation when it already exists and name is not specified', async () => {
    const existing = {
      id: 'conv-1on1',
      isGroup: false,
      participants: [
        { id: 'part-1', profileId: 'prof-1', deletedAt: null },
        { id: 'part-2', profileId: 'prof-2', deletedAt: new Date() },
      ],
    };
    mockPrisma.conversation.findFirst.mockResolvedValue(existing);

    const result = await useCase.execute('prof-1', ['prof-2']);

    // That the other removed it from their inbox is theirs to know.
    expect(result).toEqual({
      ...existing,
      participants: [
        existing.participants[0],
        { ...existing.participants[1], deletedAt: null },
      ],
    });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.conversation.create).not.toHaveBeenCalled();
  });

  describe('a one-to-one chat the caller had removed', () => {
    const removedByCaller = () => ({
      id: 'conv-1on1',
      isGroup: false,
      participants: [
        { id: 'part-1', profileId: 'prof-1', deletedAt: new Date() },
        { id: 'part-2', profileId: 'prof-2', deletedAt: new Date() },
      ],
    });

    it('comes back for the caller only, once its row is held', async () => {
      const existing = removedByCaller();
      mockPrisma.conversation.findFirst.mockResolvedValue(existing);

      const result = await useCase.execute('prof-1', ['prof-2']);

      expect(tx.participant.update).toHaveBeenCalledWith({
        where: { id: 'part-1' },
        data: { deletedAt: null },
      });
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        tx.participant.update.mock.invocationCallOrder[0],
      );
      expect(result.participants[0].deletedAt).toBeNull();
      expect(tx.participant.update).toHaveBeenCalledTimes(1);
      expect(result.participants[1].deletedAt).toBeNull();
      expect(mockPrisma.conversation.create).not.toHaveBeenCalled();
    });

    it('is started anew when the night erasure took it in the meantime', async () => {
      mockPrisma.conversation.findFirst.mockResolvedValue(removedByCaller());
      tx.$queryRaw.mockResolvedValue([]);
      const created = { id: 'conv-new', isGroup: false };
      mockPrisma.conversation.create.mockResolvedValue(created);

      const result = await useCase.execute('prof-1', ['prof-2']);

      expect(tx.participant.update).not.toHaveBeenCalled();
      expect(result).toBe(created);
    });
  });

  it('creates new 1-on-1 request when recipient does not follow creator', async () => {
    mockPrisma.conversation.findFirst.mockResolvedValue(null);
    mockPrisma.follow.findFirst.mockResolvedValue(null);
    const created = { id: 'conv-new-1on1', isGroup: false };
    mockPrisma.conversation.create.mockResolvedValue(created);

    const result = await useCase.execute('prof-1', ['prof-2']);

    expect(result).toBe(created);
    expect(mockPrisma.conversation.create).toHaveBeenCalledWith({
      data: {
        isGroup: false,
        participants: {
          create: [
            { profileId: 'prof-1', hasAccepted: true },
            { profileId: 'prof-2', hasAccepted: false },
          ],
        },
      },
      include: expect.any(Object),
    });
  });

  it('refuses a chat or a group asking someone who takes no message requests, and counts nothing', async () => {
    mockPrisma.conversation.findFirst.mockResolvedValue(null);
    mockPrisma.profile.count.mockResolvedValue(1);

    await expect(useCase.execute('prof-1', ['prof-2'])).rejects.toMatchObject({
      response: { errorCode: 'MESSAGE_REQUESTS_OFF' },
    });
    expect(mockPrisma.profile.count).toHaveBeenCalledWith({
      where: { id: { in: ['prof-2'] }, messageRequests: false },
    });

    // In a group, only those who do not follow the creator are asked.
    mockPrisma.follow.findMany.mockResolvedValue([{ followerId: 'prof-2' }]);
    await expect(
      useCase.execute('prof-1', ['prof-2', 'prof-3'], 'Team'),
    ).rejects.toMatchObject({
      response: { errorCode: 'MESSAGE_REQUESTS_OFF' },
    });
    expect(mockPrisma.profile.count).toHaveBeenLastCalledWith({
      where: { id: { in: ['prof-3'] }, messageRequests: false },
    });
    expect(mockPrisma.conversation.create).not.toHaveBeenCalled();
  });

  it('asks nothing of someone who follows the creator', async () => {
    mockPrisma.conversation.findFirst.mockResolvedValue(null);
    mockPrisma.follow.findFirst.mockResolvedValue({ id: 'follow-1' });
    mockPrisma.conversation.create.mockResolvedValue({ id: 'c' });

    await useCase.execute('prof-1', ['prof-2']);

    expect(mockPrisma.profile.count).not.toHaveBeenCalled();
  });

  it('creates new 1-on-1 accepted conversation when recipient follows creator', async () => {
    mockPrisma.conversation.findFirst.mockResolvedValue(null);
    mockPrisma.follow.findFirst.mockResolvedValue({ id: 'follow-1' });
    const created = { id: 'conv-new-1on1', isGroup: false };
    mockPrisma.conversation.create.mockResolvedValue(created);

    const result = await useCase.execute('prof-1', ['prof-2']);

    expect(result).toBe(created);
    expect(mockPrisma.conversation.create).toHaveBeenCalledWith({
      data: {
        isGroup: false,
        participants: {
          create: [
            { profileId: 'prof-1', hasAccepted: true },
            { profileId: 'prof-2', hasAccepted: true },
          ],
        },
      },
      include: expect.any(Object),
    });
  });

  it('creates a group conversation with admin role for caller and emits event', async () => {
    mockPrisma.follow.findMany.mockResolvedValue([{ followerId: 'prof-2' }]);
    const createdGroup = {
      id: 'conv-group-1',
      isGroup: true,
      name: 'Engineering',
      participants: [
        { profileId: 'prof-1', isAdmin: true, hasAccepted: true },
        { profileId: 'prof-2', isAdmin: false, hasAccepted: true },
        { profileId: 'prof-3', isAdmin: false, hasAccepted: false },
      ],
    };
    mockPrisma.conversation.create.mockResolvedValue(createdGroup);

    const result = await useCase.execute(
      'prof-1',
      ['prof-2', 'prof-3'],
      'Engineering',
    );

    expect(result).toBe(createdGroup);
    expect(mockPrisma.conversation.create).toHaveBeenCalledWith({
      data: {
        isGroup: true,
        name: 'Engineering',
        participants: {
          create: [
            { profileId: 'prof-1', isAdmin: true, hasAccepted: true },
            { profileId: 'prof-2', isAdmin: false, hasAccepted: true },
            { profileId: 'prof-3', isAdmin: false, hasAccepted: false },
          ],
        },
      },
      include: expect.any(Object),
    });
    expect(mockEventEmitter.emit).toHaveBeenCalledWith(
      'chat.conversation.created',
      { conversation: createdGroup },
    );
  });
});
