import type { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { LocalStorageProvider } from '../providers/local.provider.js';
import { runAsFileUser } from './file-use.context.js';
import { FILE_NOT_OWNED, StoredFilesService } from './stored-files.service.js';

function service() {
  const prisma = { storedFile: { createMany: vi.fn().mockResolvedValue({}) } };
  return {
    prisma,
    files: new StoredFilesService(
      prisma as unknown as PrismaService,
      { inUse: async () => new Set<string>() } as never,
    ),
  };
}

describe('StoredFilesService', () => {
  it('records each file once, keeping the first owner of a file already recorded', async () => {
    const { prisma, files } = service();

    await files.record(
      ['/uploads/a.jpg', '/uploads/a.jpg', '/uploads/b.webp'],
      {
        profileId: 'p-1',
        uploadedById: 'u-1',
      },
    );

    expect(prisma.storedFile.createMany).toHaveBeenCalledWith({
      data: [
        { key: '/uploads/a.jpg', profileId: 'p-1', uploadedById: 'u-1' },
        { key: '/uploads/b.webp', profileId: 'p-1', uploadedById: 'u-1' },
      ],
      skipDuplicates: true,
    });
  });

  it('writes nothing when there is no file, and inside the transaction it is given', async () => {
    const { prisma, files } = service();
    await files.record([''], { profileId: 'p-1' });
    expect(prisma.storedFile.createMany).not.toHaveBeenCalled();

    const tx = { storedFile: { createMany: vi.fn().mockResolvedValue({}) } };
    await files.record(['/uploads/c.mp4'], { profileId: 'p-2' }, tx as never);
    expect(tx.storedFile.createMany).toHaveBeenCalledWith({
      data: [{ key: '/uploads/c.mp4', profileId: 'p-2', uploadedById: null }],
      skipDuplicates: true,
    });
    expect(prisma.storedFile.createMany).not.toHaveBeenCalled();
  });
});

describe('StoredFilesService.streamsOf', () => {
  const sqlOf = (call: unknown[]) => (call[0] as string[]).join('?');

  function streams(storage: object | undefined) {
    const prisma = { $executeRaw: vi.fn().mockResolvedValue(1) };
    const tx = { $executeRaw: vi.fn().mockResolvedValue(1) };
    return {
      prisma,
      tx,
      files: new StoredFilesService(
        prisma as unknown as PrismaService,
        { inUse: async () => new Set<string>() } as never,
        storage as never,
      ),
    };
  }
  const ownsUrl = (url: string) => url.startsWith('/uploads/');

  it('answers the stream and cover already made, holding each video before it looks', async () => {
    const order: string[] = [];
    const { tx, files } = streams({
      ownsUrl,
      findHlsArtifacts: vi.fn(async (name: string) => {
        order.push(`look ${name}`);
        return name === 'made'
          ? {
              masterPlaylistUrl: '/uploads/made/master.m3u8',
              thumbnailUrl: '/uploads/made/thumb.jpg',
            }
          : null;
      }),
    });
    tx.$executeRaw.mockImplementation(async (...call: unknown[]) => {
      expect(sqlOf(call)).toContain('pg_advisory_xact_lock_shared');
      order.push(`hold ${call[2]}`);
      return 1;
    });

    const found = await files.streamsOf(tx as never, [
      '/uploads/waiting.mp4',
      '/uploads/made.MP4',
      '/uploads/made.MP4',
      // Not videos of this storage: nothing to hold or look for.
      '/uploads/photo.jpg',
      'https://elsewhere.example/v.mp4',
      null,
      undefined,
    ]);

    expect([...found]).toEqual([
      [
        '/uploads/made.MP4',
        {
          standardUrl: '/uploads/made/master.m3u8',
          thumbnailUrl: '/uploads/made/thumb.jpg',
        },
      ],
    ]);
    // Always in the same order, whatever the order they are given in.
    expect(order).toEqual([
      'hold /uploads/made.MP4',
      'hold /uploads/waiting.mp4',
      'look made',
      'look waiting',
    ]);
  });

  it('waits for a storage that never answers once for all the videos, well under the time of a transaction', async () => {
    vi.useFakeTimers();
    try {
      const signals: AbortSignal[] = [];
      const { tx, files } = streams({
        ownsUrl,
        findHlsArtifacts: vi.fn(async (name: string, signal: AbortSignal) => {
          signals.push(signal);
          return name === 'made'
            ? {
                masterPlaylistUrl: '/uploads/made/master.m3u8',
                thumbnailUrl: '/uploads/made/thumb.jpg',
              }
            : new Promise(() => {});
        }),
      });
      let found: Map<string, unknown> | undefined;
      void files
        .streamsOf(
          tx as never,
          ['a', 'b', 'c', 'made'].map((name) => `/uploads/${name}.mp4`),
        )
        .then((streamsFound) => {
          found = streamsFound;
        });

      await vi.advanceTimersByTimeAsync(2_000);

      // Published without the streams it could not learn of, with the one it
      // could, and the storage is told that no one waits any more.
      expect([...(found?.keys() ?? [])]).toEqual(['/uploads/made.mp4']);
      expect(signals.map((signal) => signal.aborted)).toEqual([
        true,
        true,
        true,
        false,
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('answers the person whose Profile a file belongs to, if known', async () => {
    const findUnique = vi
      .fn()
      .mockResolvedValueOnce({ profile: { userId: 'u-1' } })
      .mockResolvedValueOnce({ profile: null })
      .mockResolvedValueOnce(null);
    const files = new StoredFilesService(
      { storedFile: { findUnique } } as unknown as PrismaService,
      {} as never,
    );
    expect(await files.personOwning('/uploads/v.mp4')).toBe('u-1');
    expect(await files.personOwning('/uploads/v.mp4')).toBeNull();
    expect(await files.personOwning('/uploads/v.mp4')).toBeNull();
  });

  it('lets the video be published without its stream when the storage does not answer', async () => {
    for (const failure of [new Error('down'), 'down']) {
      const { tx, files } = streams({
        ownsUrl,
        findHlsArtifacts: vi.fn().mockRejectedValue(failure),
      });
      expect(
        (await files.streamsOf(tx as never, ['/uploads/v.mp4'])).size,
      ).toBe(0);
    }
  });

  it('answers none for a storage that keeps no streams, or that cannot tell its files', async () => {
    for (const storage of [{ ownsUrl }, {}, undefined]) {
      const { tx, files } = streams(storage);
      expect(
        (await files.streamsOf(tx as never, ['/uploads/v.mp4'])).size,
      ).toBe(0);
    }
  });

  it('waits for those publishing a video with the same lock they hold, alone', async () => {
    const { prisma, tx, files } = streams({ ownsUrl });

    await files.streamsOf(tx as never, ['/uploads/v.mp4']);
    await files.waitForPublishers('/uploads/v.mp4');

    const [held] = tx.$executeRaw.mock.calls;
    const [waited] = prisma.$executeRaw.mock.calls;
    expect(sqlOf(waited)).toContain('pg_advisory_xact_lock(');
    expect(waited.slice(1)).toEqual(held.slice(1));
  });
});

describe('StoredFilesService.assertOwnedBy', () => {
  const ownStorage = {
    ownsUrl: (url: string) => url.startsWith('/uploads/'),
  };
  function checker(
    ownedCount: number,
    storage: object | undefined = ownStorage,
  ) {
    const prisma = {
      storedFile: {
        count: vi.fn().mockResolvedValue(ownedCount),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    };
    return {
      prisma,
      files: new StoredFilesService(
        prisma as unknown as PrismaService,
        { inUse: async () => new Set<string>() } as never,
        storage as never,
      ),
    };
  }

  it('lets a Profile attach the stored files that are its own', async () => {
    const { prisma, files } = checker(2);

    await expect(
      files.assertOwnedBy('p-1', ['/uploads/a.jpg', '/uploads/b.webp', null]),
    ).resolves.toBeUndefined();
    expect(prisma.storedFile.count).toHaveBeenCalledWith({
      where: {
        key: { in: ['/uploads/a.jpg', '/uploads/b.webp'] },
        profileId: { in: ['p-1'] },
      },
    });
    // The content may still fail to save: a detached file stays private
    // until a row uses it.
    expect(prisma.storedFile.updateMany).not.toHaveBeenCalled();
  });

  it('refuses a stored file of another Profile, or one with no owner', async () => {
    const { files } = checker(1);

    await expect(
      files.assertOwnedBy('p-1', ['/uploads/mine.jpg', '/uploads/theirs.jpg']),
    ).rejects.toMatchObject({ errorCode: FILE_NOT_OWNED, status: 400 });
  });

  it('leaves addresses of other storages alone, and asks nothing when none is its own', async () => {
    const { prisma, files } = checker(0);

    await files.assertOwnedBy('p-1', [
      'https://cdn.example/x.jpg',
      '',
      undefined,
    ]);

    expect(prisma.storedFile.count).not.toHaveBeenCalled();
  });

  it("takes a file of a video's stream folder only from the video's owner", async () => {
    const V = '3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d';
    const { prisma, files } = checker(0);

    await expect(
      files.assertOwnedBy('p-1', [`/uploads/${V}/master.m3u8`]),
    ).rejects.toMatchObject({ errorCode: FILE_NOT_OWNED, status: 400 });
    expect(prisma.storedFile.count).toHaveBeenCalledWith({
      where: {
        key: {
          in: ['mp4', 'mov', 'webm', 'm4v'].map((e) => `/uploads/${V}.${e}`),
        },
        profileId: { in: ['p-1'] },
      },
    });

    const owner = checker(1);
    await expect(
      owner.files.assertOwnedBy('p-1', [`/uploads/${V}/thumb.jpg`]),
    ).resolves.toBeUndefined();
  });

  it('refuses whoever acts for the Profile a file they may not use, though the Profile owns it', async () => {
    const { files } = checker(1);
    const mayUse = vi.fn(
      async (address: string) => !address.includes('closed'),
    );
    const attach = (...addresses: Array<string | null>) =>
      runAsFileUser({ mayUse }, () => files.assertOwnedBy('p-1', addresses));

    await expect(attach('/uploads/open.jpg', null)).resolves.toBeUndefined();
    for (const closed of [
      '/uploads/closed.jpg',
      'https://app.example/uploads/closed.jpg',
    ]) {
      await expect(attach(null, closed)).rejects.toMatchObject({
        errorCode: FILE_NOT_OWNED,
        status: 400,
      });
    }
    // The Profile's owner is asked nothing more.
    await expect(
      files.assertOwnedBy('p-1', ['/uploads/closed.jpg']),
    ).resolves.toBeUndefined();
    expect(mayUse).toHaveBeenCalledTimes(3);
  });

  it('checks every address when the storage cannot tell its own', async () => {
    const { prisma, files } = checker(0, {});

    await expect(
      files.assertOwnedBy(['p-1', 'p-2'], ['https://anything/x.jpg']),
    ).rejects.toMatchObject({ errorCode: FILE_NOT_OWNED, status: 400 });
    expect(prisma.storedFile.count).toHaveBeenCalledWith({
      where: {
        key: { in: ['https://anything/x.jpg'] },
        profileId: { in: ['p-1', 'p-2'] },
      },
    });
  });

  describe('an address that is not of another host', () => {
    const MINE = '3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d';
    const THEIRS = '0eff3516-d0bc-480f-8de9-33a24b7ded2a';
    const RECORDED = `/uploads/${MINE}.mp4`;
    const HOSTS: Record<string, string> = {
      CORS_ORIGIN: 'https://social.example,capacitor://localhost',
      FRONTEND_URL: 'https://www.social.example',
      BACKEND_URL: 'https://api.social.example',
    };

    /** The Profile has one recorded video, kept by the local storage. */
    const files = (storage: object = new LocalStorageProvider()) =>
      new StoredFilesService(
        {
          storedFile: {
            count: vi.fn(
              async ({ where }: { where: { key: { in: string[] } } }) =>
                where.key.in.filter((key) => key === RECORDED).length,
            ),
          },
        } as unknown as PrismaService,
        { inUse: async () => new Set<string>() } as never,
        storage as never,
        { get: (key: string) => HOSTS[key] } as unknown as ConfigService,
      );

    it('is taken as the storage writes it, or as a file of the stream of a video', async () => {
      await expect(
        files().assertOwnedBy('p-1', [
          RECORDED,
          `/uploads/${MINE}/master.m3u8`,
          `/uploads/${MINE}/thumb.jpg`,
        ]),
      ).resolves.toBeUndefined();
    });

    it('is taken when recorded, also with another storage in use now', async () => {
      const elsewhere = files({
        ownsUrl: (url: string) => url.startsWith('https://cdn.example/'),
      });
      await expect(
        elsewhere.assertOwnedBy('p-1', [RECORDED]),
      ).resolves.toBeUndefined();
      await expect(
        elsewhere.assertOwnedBy('p-1', [`/uploads/${THEIRS}.mp4`]),
      ).rejects.toMatchObject({ errorCode: FILE_NOT_OWNED });
    });

    it.each([
      `/uploads/${MINE}/../${THEIRS}.mp4`,
      `/uploads/${MINE}/..\\${THEIRS}.mp4`,
      `/uploads/${MINE}/..%2f${THEIRS}.mp4`,
      `/uploads/${MINE}/thumb.jpg?a`,
      `/uploads/x/../${THEIRS}.mp4`,
      `/uploads/%2e%2e/${THEIRS}.mp4`,
      `/uploads\\${THEIRS}.mp4`,
      `/uploads/${THEIRS}.mp4?a`,
      `/uploads/${THEIRS}.mp4#a`,
      `/uploads/${THEIRS}%2emp4`,
      `uploads/${THEIRS}.mp4`,
      `./uploads/${THEIRS}.mp4`,
      ` /uploads/${THEIRS}.mp4`,
      `//social.example/uploads/${THEIRS}.mp4`,
      `https:/uploads/${THEIRS}.mp4`,
      `https://social.example/uploads/${THEIRS}.mp4`,
      `http://social.example/uploads/${THEIRS}.mp4`,
      `HTTPS://SOCIAL.EXAMPLE/uploads/${THEIRS}.mp4`,
      `https://social.example./uploads/${THEIRS}.mp4`,
      `https://someone@social.example/uploads/${THEIRS}.mp4`,
      `https://www.social.example/uploads/${THEIRS}.mp4`,
      `https://api.social.example/uploads/${THEIRS}.mp4`,
      '/srv/a.mp4',
      'file:///srv/a.mp4',
      'a.mp4',
    ])('is refused written in any other way: %s', async (address) => {
      await expect(
        files().assertOwnedBy('p-1', [address]),
      ).rejects.toMatchObject({ errorCode: FILE_NOT_OWNED, status: 400 });
    });

    it.each([
      [`https://social.example${RECORDED}`, RECORDED],
      [`HTTPS://API.social.example.:443${RECORDED}?a#b`, RECORDED],
      [
        `https://www.social.example/uploads/${MINE}/thumb.jpg`,
        `/uploads/${MINE}/thumb.jpg`,
      ],
    ])('is read as the storage writes it: %s', (address, stored) => {
      expect(files().asStored(address)).toBe(stored);
    });

    it.each([
      RECORDED,
      `https://media.example${RECORDED}`,
      `https://social.example.org${RECORDED}`,
      `https://social.example/uploads/%2e${MINE}.mp4`,
      'https://social.example/uploads/a.mp4',
      'https://social.example/about',
      `//social.example${RECORDED}`,
      'https://',
      'a.mp4',
      '',
    ])('is left as it is when it is no such file: %s', (address) => {
      expect(files().asStored(address)).toBe(address);
    });

    it('is refused in any other way to whoever acts for the Profile too, whatever they may open', async () => {
      const mayUse = vi.fn(async () => true);
      const attach = (address: string) =>
        runAsFileUser({ mayUse }, () =>
          files().assertOwnedBy('p-1', [address]),
        );
      await expect(attach(RECORDED)).resolves.toBeUndefined();
      for (const address of [
        `https://social.example${RECORDED}`,
        `${RECORDED}?a`,
      ]) {
        await expect(attach(address)).rejects.toMatchObject({
          errorCode: FILE_NOT_OWNED,
        });
      }
    });

    it.each([
      'https://cdn.example/f/a.jpg',
      'https://cdn.example/f/a.jpg?a',
      'https://cdn.example/f/a.jpg#a',
      'https://cdn.example/f/%61.jpg',
      'https://cdn.example/x/../f/a.jpg',
      'https://someone@cdn.example/f/a.jpg',
      'https://cdn.example./f/a.jpg',
      'HTTP://CDN.example/f/a.jpg',
    ])(
      'is refused when it leads to a file of a storage elsewhere that is not theirs: %s',
      async (address) => {
        const elsewhere = files({
          ownsUrl: (url: string) =>
            /^https:\/\/cdn\.example\/f\/[a-z]+\.jpg$/.test(url),
        });
        await expect(
          elsewhere.assertOwnedBy('p-1', [address]),
        ).rejects.toMatchObject({ errorCode: FILE_NOT_OWNED, status: 400 });
        await expect(
          elsewhere.assertOwnedBy('p-1', ['https://media.example/f/a.jpg?a']),
        ).resolves.toBeUndefined();
      },
    );

    it('leaves one of another host as it is', async () => {
      await expect(
        files().assertOwnedBy('p-1', [
          'https://media.example/a.gif',
          `https://media.example/uploads/${THEIRS}.mp4`,
        ]),
      ).resolves.toBeUndefined();
    });
  });
});

describe('StoredFilesService.namesStoredFileIndirectly', () => {
  // As the local storage: only its own relative address of a file.
  const localStorage = {
    ownsUrl: (url: string) => /^\/uploads\/[0-9a-f-]{36}\.[a-z0-9]+$/.test(url),
  };
  const file = '3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d.jpg';
  const files = (storage: object | undefined = localStorage) =>
    new StoredFilesService(
      {} as unknown as PrismaService,
      { inUse: async () => new Set<string>() } as never,
      storage as never,
    );

  it("takes another host's address with the path of a stored file for one", () => {
    for (const address of [
      `https://x.test/uploads/${file}`,
      `https://circlesfera.com/uploads/${file}?v=1`,
      `https://x.test/uploads/${file.replace('.jpg', '%2Ejpg')}`,
      `//x.test/uploads/${file}`,
    ]) {
      expect(files().namesStoredFileIndirectly(address)).toBe(true);
    }
  });

  it("leaves alone the storage's own address and any other page", () => {
    for (const address of [
      `/uploads/${file}`,
      'https://x.test/photo.jpg',
      'https://x.test/wp-content/uploads/2026/photo.jpg',
    ]) {
      expect(files().namesStoredFileIndirectly(address)).toBe(false);
    }
  });

  it('takes an address it cannot read for one, and asks nothing of a storage that cannot tell its own', () => {
    expect(
      files().namesStoredFileIndirectly('https://x.test/uploads/%E0%A4%A'),
    ).toBe(true);
    expect(
      files({}).namesStoredFileIndirectly(`https://x.test/uploads/${file}`),
    ).toBe(false);
  });
});

describe('StoredFilesService.uploaderOf', () => {
  it('answers who uploaded a file, and nobody for one with no record or no name', async () => {
    const findUnique = vi
      .fn()
      .mockResolvedValueOnce({ uploadedById: 'u-1' })
      .mockResolvedValueOnce({ uploadedById: null })
      .mockResolvedValueOnce(null);
    const files = new StoredFilesService(
      { storedFile: { findUnique } } as unknown as PrismaService,
      {} as never,
    );

    expect(await files.uploaderOf('/uploads/a.mp4')).toBe('u-1');
    expect(findUnique).toHaveBeenCalledWith({
      where: { key: '/uploads/a.mp4' },
      select: { uploadedById: true },
    });
    expect(await files.uploaderOf('/uploads/b.mp4')).toBeNull();
    expect(await files.uploaderOf('/uploads/c.mp4')).toBeNull();
  });
});

describe('StoredFilesService.release, in a transaction', () => {
  it('reads and marks through the transaction that deletes the content', async () => {
    const prisma = { storedFile: { findMany: vi.fn(), updateMany: vi.fn() } };
    const tx = {
      storedFile: {
        findMany: vi
          .fn()
          .mockResolvedValue([{ key: '/uploads/a.jpg', profileId: 'p-1' }]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const references = { inUse: vi.fn().mockResolvedValue(new Set()) };
    const files = new StoredFilesService(
      prisma as unknown as PrismaService,
      references as never,
    );

    // The days the file is kept count from the moment given.
    const since = new Date('2026-01-01');
    await files.release('', ['/uploads/a.jpg'], tx as never, since);

    expect(references.inUse).toHaveBeenCalledWith(['/uploads/a.jpg'], tx);
    expect(tx.storedFile.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { detachedAt: since } }),
    );
    expect(prisma.storedFile.findMany).not.toHaveBeenCalled();
    expect(prisma.storedFile.updateMany).not.toHaveBeenCalled();
  });
});

describe('StoredFilesService.erasableWith', () => {
  it("answers the author's own files no other row names, the rows being erased left out, and marks nothing", async () => {
    const prisma = {
      storedFile: {
        findMany: vi
          .fn()
          .mockResolvedValue([
            { key: '/uploads/own.jpg' },
            { key: '/uploads/own-shared.jpg' },
          ]),
        updateMany: vi.fn(),
      },
    };
    const references = {
      inUse: vi.fn().mockResolvedValue(new Set(['/uploads/own-shared.jpg'])),
    };
    const files = new StoredFilesService(
      prisma as unknown as PrismaService,
      references as never,
    );
    const ignoring = { postMedia: ['m-1'] };

    await expect(
      files.erasableWith(
        'author',
        [
          '/uploads/own.jpg',
          '/uploads/own-shared.jpg',
          '/uploads/own.jpg',
          null,
        ],
        ignoring,
      ),
    ).resolves.toEqual(['/uploads/own.jpg']);
    expect(prisma.storedFile.findMany).toHaveBeenCalledWith({
      where: {
        key: { in: ['/uploads/own.jpg', '/uploads/own-shared.jpg'] },
        profileId: 'author',
      },
      select: { key: true },
    });
    expect(references.inUse).toHaveBeenCalledWith(
      ['/uploads/own.jpg', '/uploads/own-shared.jpg'],
      undefined,
      ignoring,
    );
    expect(prisma.storedFile.updateMany).not.toHaveBeenCalled();

    await expect(files.erasableWith('author', [null, ''], {})).resolves.toEqual(
      [],
    );
    expect(prisma.storedFile.findMany).toHaveBeenCalledTimes(1);
  });
});

describe('StoredFilesService.release', () => {
  it("marks every recorded file no row uses as detached, and answers only the author's own", async () => {
    const prisma = {
      storedFile: {
        findMany: vi.fn().mockResolvedValue([
          { key: '/uploads/own-free.jpg', profileId: 'author' },
          { key: '/uploads/own-still-used.jpg', profileId: 'author' },
          { key: '/uploads/theirs-free.jpg', profileId: 'other' },
          { key: '/uploads/ownerless-free.jpg', profileId: null },
        ]),
        updateMany: vi.fn().mockResolvedValue({ count: 3 }),
      },
    };
    const references = {
      inUse: vi
        .fn()
        .mockResolvedValue(new Set(['/uploads/own-still-used.jpg'])),
    };
    const files = new StoredFilesService(
      prisma as unknown as PrismaService,
      references as never,
    );

    const deletable = await files.release('author', [
      '/uploads/own-free.jpg',
      '/uploads/own-still-used.jpg',
      '/uploads/theirs-free.jpg',
      '/uploads/ownerless-free.jpg',
      null,
      '',
    ]);

    expect(deletable).toEqual(['/uploads/own-free.jpg']);
    // Unused files that stay are private from now on, until the sweep.
    expect(prisma.storedFile.updateMany).toHaveBeenCalledWith({
      where: {
        key: {
          in: [
            '/uploads/own-free.jpg',
            '/uploads/theirs-free.jpg',
            '/uploads/ownerless-free.jpg',
          ],
        },
        detachedAt: null,
      },
      data: { detachedAt: expect.any(Date) },
    });
  });

  it('asks nothing for content with no file, and marks nothing when every file is in use', async () => {
    const prisma = {
      storedFile: {
        findMany: vi
          .fn()
          .mockResolvedValue([{ key: '/uploads/a.jpg', profileId: 'x' }]),
        updateMany: vi.fn(),
      },
    };
    const files = new StoredFilesService(
      prisma as unknown as PrismaService,
      {
        inUse: vi.fn().mockResolvedValue(new Set(['/uploads/a.jpg'])),
      } as never,
    );
    await expect(files.release('author', [null, undefined])).resolves.toEqual(
      [],
    );
    expect(prisma.storedFile.findMany).not.toHaveBeenCalled();

    await expect(files.release('x', ['/uploads/a.jpg'])).resolves.toEqual([]);
    expect(prisma.storedFile.updateMany).not.toHaveBeenCalled();
  });
});

describe('StoredFilesService.areReadableBy', () => {
  function reader(
    detached: Array<{ profileId: string | null; key?: string }>,
    used: string[] = [],
  ) {
    const prisma = {
      storedFile: {
        findMany: vi
          .fn()
          .mockResolvedValue(
            detached.map((file) => ({ key: '/uploads/a.jpg', ...file })),
          ),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const references = { inUse: vi.fn().mockResolvedValue(new Set(used)) };
    return {
      prisma,
      references,
      files: new StoredFilesService(
        prisma as unknown as PrismaService,
        references as never,
      ),
    };
  }

  it('lets anyone read files that are not detached, or not recorded', async () => {
    const { prisma, files } = reader([]);
    await expect(files.areReadableBy(['/uploads/a.jpg'], null)).resolves.toBe(
      true,
    );
    expect(prisma.storedFile.findMany).toHaveBeenCalledWith({
      where: { key: { in: ['/uploads/a.jpg'] }, detachedAt: { not: null } },
      select: { key: true, profileId: true },
    });
    await expect(files.areReadableBy([], null)).resolves.toBe(true);
  });

  it('lets only its owner read a detached file, and no one one with no owner', async () => {
    await expect(
      reader([{ profileId: 'p-1' }]).files.areReadableBy(
        ['/uploads/a.jpg'],
        'p-1',
      ),
    ).resolves.toBe(true);
    await expect(
      reader([{ profileId: 'p-1' }]).files.areReadableBy(
        ['/uploads/a.jpg'],
        'p-2',
      ),
    ).resolves.toBe(false);
    await expect(
      reader([{ profileId: 'p-1' }]).files.areReadableBy(
        ['/uploads/a.jpg'],
        null,
      ),
    ).resolves.toBe(false);
    await expect(
      reader([{ profileId: null }]).files.areReadableBy(
        ['/uploads/a.jpg'],
        'p-1',
      ),
    ).resolves.toBe(false);
  });

  it('opens a detached file again to everyone once a saved row uses it', async () => {
    const { prisma, references, files } = reader(
      [{ profileId: 'p-1' }],
      ['/uploads/a.jpg'],
    );

    await expect(files.areReadableBy(['/uploads/a.jpg'], 'p-2')).resolves.toBe(
      true,
    );
    // Only a shown row counts: not one in its author's Recently deleted.
    expect(references.inUse).toHaveBeenCalledWith(
      ['/uploads/a.jpg'],
      undefined,
      {},
      true,
    );
    expect(prisma.storedFile.updateMany).toHaveBeenCalledWith({
      where: { key: { in: ['/uploads/a.jpg'] }, detachedAt: { not: null } },
      data: { detachedAt: null },
    });
  });

  it('opens a video again when a row names its stream folder, and keeps closed a file no row uses', async () => {
    const V = '/uploads/3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d.mp4';
    const video = reader([{ profileId: 'p-1', key: V }], [V]);
    await expect(video.files.areReadableBy([V], null)).resolves.toBe(true);

    const unused = reader([{ profileId: 'p-1' }], []);
    await expect(
      unused.files.areReadableBy(['/uploads/a.jpg'], 'p-2'),
    ).resolves.toBe(false);
    expect(unused.prisma.storedFile.updateMany).not.toHaveBeenCalled();
  });
});

describe('StoredFilesService.ownersOf', () => {
  it('answers the recorded owner of each file that has one', async () => {
    const prisma = {
      storedFile: {
        findMany: vi.fn().mockResolvedValue([
          { key: '/uploads/a.jpg', profileId: 'p-1' },
          { key: '/uploads/b.jpg', profileId: null },
        ]),
      },
    };
    const files = new StoredFilesService(
      prisma as unknown as PrismaService,
      { inUse: vi.fn() } as never,
    );

    const owners = await files.ownersOf(['/uploads/a.jpg', '/uploads/b.jpg']);

    expect([...owners]).toEqual([['/uploads/a.jpg', 'p-1']]);
    await expect(files.ownersOf([])).resolves.toEqual(new Map());
  });
});

describe('StoredFilesService, the files of deleted content', () => {
  function withPrisma(storedFile: Record<string, unknown>) {
    return new StoredFilesService(
      { storedFile } as unknown as PrismaService,
      { inUse: vi.fn() } as never,
    );
  }

  it('reads, a page at a time, the files with an owner detached before a time', async () => {
    const findMany = vi.fn().mockResolvedValue([{ key: '/uploads/b.jpg' }]);
    const cutoff = new Date('2026-10-31T03:00:00Z');

    await expect(
      withPrisma({ findMany }).detachedBefore(cutoff, '/uploads/a.jpg', 500),
    ).resolves.toEqual(['/uploads/b.jpg']);
    expect(findMany).toHaveBeenCalledWith({
      where: {
        detachedAt: { lt: cutoff },
        profileId: { not: null },
        key: { gt: '/uploads/a.jpg' },
      },
      orderBy: { key: 'asc' },
      take: 500,
      select: { key: true },
    });

    await withPrisma({ findMany }).detachedBefore(cutoff, null, 10);
    expect(findMany.mock.calls[1][0].where).toEqual({
      detachedAt: { lt: cutoff },
      profileId: { not: null },
    });
  });

  it('reads the files still within their days, and reattaches files a row uses again', async () => {
    const findMany = vi.fn().mockResolvedValue([{ key: '/uploads/k.jpg' }]);
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const files = withPrisma({ findMany, updateMany });
    const cutoff = new Date('2026-10-31T03:00:00Z');

    await expect(files.detachedSince(cutoff)).resolves.toEqual(
      new Set(['/uploads/k.jpg']),
    );
    expect(findMany).toHaveBeenCalledWith({
      where: { detachedAt: { gte: cutoff } },
      select: { key: true },
    });

    await files.reattach([]);
    expect(updateMany).not.toHaveBeenCalled();
    await files.reattach(['/uploads/b.jpg']);
    expect(updateMany).toHaveBeenCalledWith({
      where: { key: { in: ['/uploads/b.jpg'] }, detachedAt: { not: null } },
      data: { detachedAt: null },
    });
  });
});

describe('StoredFilesService, taking an expired record', () => {
  const cutoff = new Date('2026-10-31T03:00:00Z');
  function files(row: unknown, taken = 1) {
    const storedFile = {
      findUnique: vi.fn().mockResolvedValue(row),
      deleteMany: vi.fn().mockResolvedValue({ count: taken }),
      createMany: vi.fn().mockResolvedValue({ count: 1 }),
    };
    return {
      storedFile,
      service: new StoredFilesService(
        { storedFile } as unknown as PrismaService,
        { inUse: vi.fn() } as never,
      ),
    };
  }

  it('takes the record of a file with an owner detached before the cutoff', async () => {
    const detachedAt = new Date('2026-10-01T00:00:00Z');
    const record = {
      profileId: 'p-1',
      uploadedById: 'u-1',
      createdAt: new Date('2026-09-01T00:00:00Z'),
      detachedAt,
    };
    const { storedFile, service } = files(record);

    // Whole, so that putting it back loses neither who uploaded it nor when.
    await expect(
      service.claimExpired('/uploads/a.jpg', cutoff),
    ).resolves.toEqual(record);
    expect(storedFile.deleteMany).toHaveBeenCalledWith({
      where: {
        key: '/uploads/a.jpg',
        detachedAt: { lt: cutoff },
        profileId: 'p-1',
      },
    });
  });

  it('takes nothing for a file attached again, within its days, with no owner, or taken by another server', async () => {
    for (const row of [
      null,
      { profileId: 'p-1', detachedAt: null },
      { profileId: 'p-1', detachedAt: new Date('2026-11-15T00:00:00Z') },
      { profileId: null, detachedAt: new Date('2026-10-01T00:00:00Z') },
    ]) {
      const { storedFile, service } = files(row);
      await expect(
        service.claimExpired('/uploads/a.jpg', cutoff),
      ).resolves.toBeNull();
      expect(storedFile.deleteMany).not.toHaveBeenCalled();
    }
    const raced = files(
      { profileId: 'p-1', detachedAt: new Date('2026-10-01T00:00:00Z') },
      0,
    );
    await expect(
      raced.service.claimExpired('/uploads/a.jpg', cutoff),
    ).resolves.toBeNull();
  });

  it('puts a taken record back as it was', async () => {
    const detachedAt = new Date('2026-10-01T00:00:00Z');
    const { storedFile, service } = files(null);

    const createdAt = new Date('2026-09-01T00:00:00Z');
    await service.restoreClaimed('/uploads/a.jpg', {
      profileId: 'p-1',
      uploadedById: 'u-1',
      createdAt,
      detachedAt,
    });

    expect(storedFile.createMany).toHaveBeenCalledWith({
      data: [
        {
          key: '/uploads/a.jpg',
          profileId: 'p-1',
          uploadedById: 'u-1',
          createdAt,
          detachedAt,
        },
      ],
      skipDuplicates: true,
    });
  });
});

describe('StoredFilesService, content in Recently deleted', () => {
  function detacher(owned: string[], used: string[] = []) {
    const tx = {
      storedFile: {
        findMany: vi.fn().mockResolvedValue(owned.map((key) => ({ key }))),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const references = { inUse: vi.fn().mockResolvedValue(new Set(used)) };
    const files = new StoredFilesService(
      { storedFile: { updateMany: vi.fn() } } as unknown as PrismaService,
      references as never,
    );
    return { tx, references, files };
  }

  it("marks the owner's files of a deleted post detached, in its transaction, but one another shown row still uses", async () => {
    const { tx, references, files } = detacher(
      ['/uploads/a.jpg', '/uploads/b.jpg'],
      ['/uploads/b.jpg'],
    );

    await files.detachDeleted(
      'p-1',
      ['/uploads/a.jpg', '/uploads/b.jpg', '/uploads/a.jpg', null, ''],
      tx as never,
    );

    // Only the owner's own, still attached.
    expect(tx.storedFile.findMany).toHaveBeenCalledWith({
      where: {
        key: { in: ['/uploads/a.jpg', '/uploads/b.jpg'] },
        profileId: 'p-1',
        detachedAt: null,
      },
      select: { key: true },
    });
    // The deleted row itself is no use: only shown rows count.
    expect(references.inUse).toHaveBeenCalledWith(
      ['/uploads/a.jpg', '/uploads/b.jpg'],
      tx,
      {},
      true,
    );
    expect(tx.storedFile.updateMany).toHaveBeenCalledWith({
      where: { key: { in: ['/uploads/a.jpg'] }, detachedAt: null },
      data: { detachedAt: expect.any(Date) },
    });
  });

  it("marks nothing when there is no file, none is the owner's, or every one is still used", async () => {
    const none = detacher([]);
    await none.files.detachDeleted('p-1', [null], none.tx as never);
    expect(none.tx.storedFile.findMany).not.toHaveBeenCalled();

    await none.files.detachDeleted('p-1', ['/uploads/x.jpg'], none.tx as never);
    expect(none.references.inUse).not.toHaveBeenCalled();
    expect(none.tx.storedFile.updateMany).not.toHaveBeenCalled();

    const used = detacher(['/uploads/a.jpg'], ['/uploads/a.jpg']);
    await used.files.detachDeleted('p-1', ['/uploads/a.jpg'], used.tx as never);
    expect(used.tx.storedFile.updateMany).not.toHaveBeenCalled();
  });

  it("opens the files of a restored post again in the restore's transaction", async () => {
    const { files } = detacher([]);
    const tx = { storedFile: { updateMany: vi.fn() } };

    await files.reattach(
      ['/uploads/a.jpg', null, '/uploads/a.jpg'],
      tx as never,
    );
    expect(tx.storedFile.updateMany).toHaveBeenCalledWith({
      where: { key: { in: ['/uploads/a.jpg'] }, detachedAt: { not: null } },
      data: { detachedAt: null },
    });

    await files.reattach([undefined, ''], tx as never);
    expect(tx.storedFile.updateMany).toHaveBeenCalledTimes(1);
  });
});
