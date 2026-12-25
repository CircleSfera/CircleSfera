import { describe, expect, it, vi } from 'vitest';
import { GetReportsQuery } from './get-reports.query.js';

describe('GetReportsQuery', () => {
  it('puts a report of self-harm first, then the newest', async () => {
    const prisma = {
      report: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
      },
    };
    const query = new GetReportsQuery(prisma as never);

    await query.execute(1, 10, undefined, 'PENDING');

    expect(prisma.report.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'PENDING' },
        orderBy: [{ urgent: 'desc' }, { createdAt: 'desc' }],
      }),
    );
  });

  it('finds the new reasons by name', async () => {
    const prisma = {
      report: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
      },
    };
    const query = new GetReportsQuery(prisma as never);

    await query.execute(1, 10, 'self_harm');

    expect(prisma.report.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([{ reason: 'SELF_HARM' }]),
        }),
      }),
    );
  });

  it('shows a reported live with its recording, unless its host keeps it to themselves', async () => {
    const report = (targetId: string) => ({ targetType: 'LIVE', targetId });
    const live = (over: object) => ({
      title: 'Sunday chat',
      thumbnailUrl: '/uploads/x/thumb.jpg',
      replayUrl: '/uploads/x/master.m3u8',
      endedByStaff: false,
      post: null,
      host: { username: 'ana' },
      ...over,
    });
    const lives: Record<string, unknown> = {
      // Its recording is a post now.
      shared: live({
        thumbnailUrl: null,
        replayUrl: null,
        post: {
          media: [
            {
              standardUrl: '/uploads/x/master.m3u8',
              thumbnailUrl: '/uploads/x/thumb.jpg',
            },
          ],
        },
      }),
      ended: live({ endedByStaff: true }),
      kept: live({}),
    };
    const prisma = {
      report: {
        findMany: vi
          .fn()
          .mockResolvedValue(['shared', 'ended', 'kept', 'gone'].map(report)),
        count: vi.fn().mockResolvedValue(4),
      },
      liveStream: {
        findUnique: vi.fn(
          async ({ where }: { where: { id: string } }) =>
            lives[where.id] ?? null,
        ),
      },
    };

    const { data } = await new GetReportsQuery(prisma as never).execute(1, 10);

    const shown = {
      thumbnail: '/uploads/x/thumb.jpg',
      videoUrl: '/uploads/x/master.m3u8',
      text: 'Sunday chat',
      type: 'LIVE',
      author: 'ana',
    };
    expect(data.map((row) => row.targetContent)).toEqual([
      shown,
      shown,
      { ...shown, thumbnail: null, videoUrl: null },
      null,
    ]);
  });
});
