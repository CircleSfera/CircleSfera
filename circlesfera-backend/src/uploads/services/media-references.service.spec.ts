import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../prisma/prisma.service.js';
import {
  EDIT_CLIP_ADDRESSES,
  EDIT_CLIP_PATH,
  MEDIA_COLUMNS,
  MediaReferencesService,
} from './media-references.service.js';

const models = Prisma.dmmf.datamodel.models;
const delegateOf = (modelName: string) =>
  modelName.charAt(0).toLowerCase() + modelName.slice(1);

// String columns whose name says they hold an address, and that are not files
// of this server's storage, or that repeat another listed column.
const NOT_STORED_FILES = new Set([
  // Repeats the address of the post, message or comment, and is kept after it.
  'Media.url',
  'Media.standardUrl',
  'Media.thumbnailUrl',
  // The address of the reported page, given by the person who reports it.
  'IllegalContentNotice.contentUrl',
  // The advertiser's web page an ad leads to.
  'Ad.destinationUrl',
  // The page the button of a newsletter leads to.
  'Newsletter.buttonUrl',
]);
const ADDRESS_NAME = /(url|Url|avatar|cover)$/;

// One fake delegate per model, answering the rows given for it.
function prismaWith(rows: Partial<Record<string, object[]>> = {}) {
  const prisma: Record<string, { findMany: ReturnType<typeof vi.fn> }> = {};
  for (const model of Object.keys(MEDIA_COLUMNS)) {
    prisma[model] = { findMany: vi.fn().mockResolvedValue(rows[model] ?? []) };
  }
  // The clips of edit projects, read with SQL from their JSON state.
  (prisma as Record<string, unknown>).$queryRaw = vi
    .fn()
    .mockResolvedValue(rows.editClips ?? []);
  return prisma;
}

describe('MEDIA_COLUMNS', () => {
  it('names only models and columns that the schema has', () => {
    for (const [delegate, columns] of Object.entries(MEDIA_COLUMNS)) {
      const model = models.find((m) => delegateOf(m.name) === delegate);
      expect(model, delegate).toBeDefined();
      const fields = new Set(model?.fields.map((f) => f.name));
      for (const column of columns) {
        expect(fields.has(column), `${delegate}.${column}`).toBe(true);
      }
    }
  });

  it('lists every column of the schema that holds the address of a file', () => {
    const listed = new Set(
      Object.entries(MEDIA_COLUMNS).flatMap(([delegate, columns]) =>
        columns.map((c) => `${delegate}.${c}`),
      ),
    );
    const missing = models.flatMap((model) =>
      model.fields
        .filter(
          (f) =>
            f.kind === 'scalar' &&
            f.type === 'String' &&
            ADDRESS_NAME.test(f.name) &&
            !NOT_STORED_FILES.has(`${model.name}.${f.name}`) &&
            !listed.has(`${delegateOf(model.name)}.${f.name}`),
        )
        .map((f) => `${model.name}.${f.name}`),
    );
    expect(missing).toEqual([]);
  });
});

describe('MediaReferencesService', () => {
  it('collects the addresses and file names of every listed column for the sweep', async () => {
    const prisma = prismaWith({
      comment: [{ voiceUrl: '/uploads/c.webm', url: null }],
      collection: [{ coverUrl: '/uploads/cover.jpg' }],
      liveStream: [{ replayUrl: '/uploads/live/master.m3u8' }],
      editClips: [{ key: '/uploads/clip.mp4' }],
    });
    const service = new MediaReferencesService(
      prisma as unknown as PrismaService,
    );

    const keys = await service.referencedKeys();

    expect(keys).toEqual(
      new Set([
        '/uploads/c.webm',
        'c.webm',
        '/uploads/cover.jpg',
        'cover.jpg',
        // A stream, and the one video kept beside its folder.
        '/uploads/live/master.m3u8',
        'master.m3u8',
        '/uploads/live.mp4',
        // A draft's clip is in use too.
        '/uploads/clip.mp4',
        'clip.mp4',
      ]),
    );
  });
});

describe('MediaReferencesService.inUse, with rows about to be erased', () => {
  it('does not count the rows it is told to leave out, and still counts the others', async () => {
    const prisma = prismaWith();
    const service = new MediaReferencesService(
      prisma as unknown as PrismaService,
    );

    await service.inUse(['/uploads/a.jpg'], undefined, {
      postMedia: ['m-1'],
      comment: ['c-1', 'c-2'],
      story: [],
    });

    const whereOf = (model: string) =>
      prisma[model].findMany.mock.calls[0][0].where;
    expect(whereOf('postMedia').id).toEqual({ notIn: ['m-1'] });
    expect(whereOf('comment').id).toEqual({ notIn: ['c-1', 'c-2'] });
    expect(whereOf('story').id).toBeUndefined();
    expect(whereOf('message').id).toBeUndefined();
  });
});

describe('MediaReferencesService.inUse, for who may still see a file', () => {
  it("leaves out the rows of posts and stories in their author's Recently deleted only when asked", async () => {
    const prisma = prismaWith();
    const service = new MediaReferencesService(
      prisma as unknown as PrismaService,
    );

    await service.inUse(['/uploads/a.jpg'], undefined, {}, true);
    const whereOf = (model: string, call = 0) =>
      prisma[model].findMany.mock.calls[call][0].where;
    expect(whereOf('postMedia').post).toEqual({ deletedAt: null });
    expect(whereOf('story').deletedAt).toBeNull();
    expect(whereOf('message')).not.toHaveProperty('deletedAt');
    expect(whereOf('comment')).not.toHaveProperty('post');

    // By default every row counts: the sweeps keep what waits there.
    await service.inUse(['/uploads/a.jpg']);
    expect(whereOf('postMedia', 1)).not.toHaveProperty('post');
    expect(whereOf('story', 1)).not.toHaveProperty('deletedAt');
  });
});

describe('MediaReferencesService.inUse', () => {
  it('finds the stored files some row names by their exact key, in every listed column', async () => {
    const prisma = prismaWith({
      comment: [{ voiceUrl: '/uploads/a.m4a', url: '/uploads/not-asked.jpg' }],
      profile: [{ avatar: '/uploads/b.jpg' }],
      editClips: [{ key: '/uploads/c.mp4' }],
    });
    const service = new MediaReferencesService(
      prisma as unknown as PrismaService,
    );

    const used = await service.inUse([
      '/uploads/a.m4a',
      '/uploads/b.jpg',
      '/uploads/c.mp4',
      '/uploads/free.jpg',
    ]);

    // A clip of an edit project counts as a use.
    expect([...used].sort()).toEqual([
      '/uploads/a.m4a',
      '/uploads/b.jpg',
      '/uploads/c.mp4',
    ]);
    for (const [model, columns] of Object.entries(MEDIA_COLUMNS)) {
      const { where } = prisma[model].findMany.mock.calls.at(-1)?.[0] ?? {};
      for (const column of columns) {
        expect(where.OR).toContainEqual({
          [column]: {
            in: [
              '/uploads/a.m4a',
              '/uploads/b.jpg',
              '/uploads/c.mp4',
              '/uploads/free.jpg',
            ],
          },
        });
      }
    }
  });

  it('reads through the transaction it is given, which no longer sees a row it deleted', async () => {
    const prisma = prismaWith({ comment: [{ voiceUrl: '/uploads/a.m4a' }] });
    const tx = prismaWith();
    const service = new MediaReferencesService(
      prisma as unknown as PrismaService,
    );

    const used = await service.inUse(['/uploads/a.m4a'], tx as never);

    expect(used).toEqual(new Set());
    expect(tx.comment.findMany).toHaveBeenCalled();
    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(prisma.comment.findMany).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('asks nothing for no file', async () => {
    const prisma = prismaWith();
    const service = new MediaReferencesService(
      prisma as unknown as PrismaService,
    );
    await expect(service.inUse([])).resolves.toEqual(new Set());
    expect(prisma.message.findMany).not.toHaveBeenCalled();
  });
});

describe('MediaReferencesService.inUse, for a video', () => {
  it('counts a row that names a file of its stream folder as a use of the video', async () => {
    const prisma = prismaWith({
      collection: [{ coverUrl: '/uploads/v1/thumb.jpg' }],
    });
    const service = new MediaReferencesService(
      prisma as unknown as PrismaService,
    );

    const used = await service.inUse(['/uploads/v1.mp4', '/uploads/v2.mp4']);

    expect([...used]).toEqual(['/uploads/v1.mp4']);
    const { where } = prisma.collection.findMany.mock.calls[0][0];
    expect(where.OR).toContainEqual({
      coverUrl: { startsWith: '/uploads/v1/' },
    });
  });
});

describe('EDIT_CLIP_PATH', () => {
  // A query uses the index of clip addresses only with the very expression
  // the index was built on.
  it('is the path the index of clip addresses was built on', () => {
    const migration = readFileSync(
      join(
        import.meta.dirname,
        '../../../prisma/migrations/20261211090000_edit_project_clip_addresses_index/migration.sql',
      ),
      'utf8',
    );
    expect(migration).toContain(
      `jsonb_path_query_array("state", '${EDIT_CLIP_PATH}'::jsonpath)`,
    );
    expect(EDIT_CLIP_ADDRESSES.sql).toBe(
      `jsonb_path_query_array(e."state", '${EDIT_CLIP_PATH}'::jsonpath)`,
    );
  });

  it('never unwraps a nested array and holds no quote that would end its literal', () => {
    expect(EDIT_CLIP_PATH.startsWith('strict ')).toBe(true);
    expect(EDIT_CLIP_PATH).not.toContain("'");
  });
});
