import * as path from 'node:path';
import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import { hostOf, ownServerHosts } from '../../common/config/origin.config.js';
import { LOCAL_UPLOAD_URL } from '../../common/constants/local-upload.constants.js';
import { AppException } from '../../common/errors/app.exception.js';
import { withTimeout } from '../../common/media/ffmpeg-runner.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  STORAGE_PROVIDER,
  type StorageProvider,
} from '../interfaces/storage-provider.interface.js';
import { currentFileUser } from './file-use.context.js';
import {
  type IgnoredRows,
  MediaReferencesService,
} from './media-references.service.js';
import {
  isWebAddress,
  plainForms,
  uploadAddressHere,
} from './upload-address.js';

export const FILE_NOT_OWNED = ErrorCode.FILE_NOT_OWNED;

// A file inside a video's stream folder, and the extensions a video can have.
export const STREAM_FOLDER_FILE =
  /^\/uploads\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/[\w-]+(?:\.[\w-]+)*$/i;
export const VIDEO_EXTENSIONS = ['mp4', 'mov', 'webm', 'm4v'];

// How long the files of deleted content are kept, readable by their owner
// only, before the nightly erasure deletes them.
export const DELETED_CONTENT_KEPT_DAYS = 30;

// A deletion settles its files in its own transaction, which reads every
// table that may name them: it gets more time than Prisma's 5 seconds.
export const DELETION_TRANSACTION = { timeout: 30_000, maxWait: 5_000 };

// The database, or the transaction that deletes a piece of content.
type ReleaseClient = Prisma.TransactionClient;

// The class of the locks that order the publishing of a video and the making
// of its stream; the second key is the hash of the video's address.
const VIDEO_STREAM_LOCK = 7_340_012;

// How long a publishing waits for the storage to say whether the streams of
// its videos are made: well under the 5 seconds a transaction may last.
const STREAM_LOOKUP_TIME_LIMIT_MS = 1_500;

/** The extension of an address, in lower case and without its dot. */
function extensionOf(address: string): string {
  return path.extname(address).slice(1).toLowerCase();
}

/** The stream and cover made of a stored video, as the rows name them. */
export interface VideoStream {
  standardUrl: string;
  thumbnailUrl: string;
}

/** Who a stored file is recorded for. */
export interface StoredFileOwner {
  // The Profile the file belongs to; null when it is not known.
  profileId: string | null;
  // The person who uploaded it, or whose upload the server made it from: a
  // team member uploads for a Business Profile that is not theirs, and has
  // only their own until something shows them.
  uploadedById?: string | null;
}

/** The record of a file taken for erasure, kept whole to be put back. */
export interface ClaimedFile {
  profileId: string;
  uploadedById: string | null;
  createdAt: Date;
  detachedAt: Date;
}

// The record of who owns each file this server stores. It is written only
// from what the storage answered (an upload, or a file the server made from
// another), never from an address a person sends.
@Injectable()
export class StoredFilesService {
  private readonly logger = new Logger(StoredFilesService.name);
  private readonly ownHosts: ReadonlySet<string>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly references: MediaReferencesService,
    @Optional()
    @Inject(STORAGE_PROVIDER)
    private readonly storage?: StorageProvider,
    @Optional()
    @Inject(ConfigService)
    config?: ConfigService,
  ) {
    this.ownHosts = ownServerHosts(config);
  }

  /**
   * Settles the files of a deleted piece of content, once its row is gone.
   * Every recorded file that no row uses any more is marked detached: from
   * then on only its owner may read it, until it is deleted. Answers the
   * ones that may be deleted with the content: recorded as the author's own.
   * A file of another Profile, or with no owner, is never deleted by a
   * person's action; it is left, detached, to the orphan sweep. Given the
   * transaction that deletes the row, the files are settled with it: both
   * happen, or neither. The days they are kept count from `since`: now,
   * unless an earlier moment is given.
   */
  async release(
    profileId: string,
    keys: Array<string | null | undefined>,
    client: ReleaseClient = this.prisma,
    since: Date = new Date(),
  ): Promise<string[]> {
    const wanted = [
      ...new Set(keys.filter((k): k is string => !!k && k.length > 0)),
    ];
    if (wanted.length === 0) return [];
    const recorded = await client.storedFile.findMany({
      where: { key: { in: wanted } },
      select: { key: true, profileId: true },
    });
    const used = await this.references.inUse(
      recorded.map((file) => file.key),
      client,
    );
    const unused = recorded.filter((file) => !used.has(file.key));
    if (unused.length > 0) {
      await client.storedFile.updateMany({
        where: {
          key: { in: unused.map((file) => file.key) },
          detachedAt: null,
        },
        data: { detachedAt: since },
      });
    }
    return unused
      .filter((file) => file.profileId === profileId)
      .map((file) => file.key);
  }

  /**
   * The files of content about to be erased that go with it: recorded as its
   * author's own, and named by no row but the ones being erased (`ignoring`).
   * Marks nothing: the caller deletes them before it erases the rows.
   */
  async erasableWith(
    profileId: string,
    keys: Array<string | null | undefined>,
    ignoring: IgnoredRows,
  ): Promise<string[]> {
    const wanted = [
      ...new Set(keys.filter((k): k is string => !!k && k.length > 0)),
    ];
    if (wanted.length === 0) return [];
    const owned = await this.prisma.storedFile.findMany({
      where: { key: { in: wanted }, profileId },
      select: { key: true },
    });
    const ownedKeys = owned.map((file) => file.key);
    const used = await this.references.inUse(ownedKeys, undefined, ignoring);
    return ownedKeys.filter((key) => !used.has(key));
  }

  /**
   * Whether a viewer may read stored files, by their exact keys: a detached
   * one is its owner's only, until a row uses it again. A row is the only
   * proof of a new attach: it exists once the content holding it is saved,
   * and never if that save failed. A key that is not recorded is not this
   * check's.
   */
  async areReadableBy(
    keys: string[],
    viewerProfileId: string | null,
  ): Promise<boolean> {
    if (keys.length === 0) return true;
    const detached = await this.prisma.storedFile.findMany({
      where: { key: { in: keys }, detachedAt: { not: null } },
      select: { key: true, profileId: true },
    });
    const closed = detached
      .filter((file) => !viewerProfileId || file.profileId !== viewerProfileId)
      .map((file) => file.key);
    if (closed.length === 0) return true;
    // A file of a video's stream folder is used by a row naming the folder.
    // A post or story in its author's Recently deleted is no such use.
    const used = await this.references.inUse(closed, undefined, {}, true);
    if (!closed.every((key) => used.has(key))) return false;
    await this.reattach(closed);
    return true;
  }

  /**
   * Whether an address names a file of this server's storage in a form other
   * than the storage's own, as a page of another host with the path of one
   * of its files: such an address escapes the ownership check, which looks
   * only at this storage's own addresses. An address that cannot be read is
   * taken as one.
   */
  namesStoredFileIndirectly(address: string): boolean {
    if (!this.storage?.ownsUrl || this.storage.ownsUrl(address)) return false;
    try {
      const { pathname } = new URL(address, 'http://address.invalid');
      return this.storage.ownsUrl(decodeURIComponent(pathname));
    } catch {
      return true;
    }
  }

  /**
   * Whether a full address is of a file kept somewhere else: not one the
   * storage calls its own, in whatever form it is written, nor one with a
   * host of this server.
   */
  private isOfAnotherHost(address: string): boolean {
    const { storage } = this;
    if (!storage?.ownsUrl || !isWebAddress(address)) return false;
    return (
      !this.ownHosts.has(hostOf(address) ?? '') &&
      ![address, ...plainForms(address)].some((form) => storage.ownsUrl?.(form))
    );
  }

  /**
   * An address of a file kept on this server's disk as the storage writes it:
   * without the host, when it is written with one of this server's own. Any
   * other address is answered as it is. For what is saved with a file whose
   * address was saved earlier with the host: everything that decides about a
   * file goes by the storage's own form.
   */
  asStored(address: string): string {
    const file = uploadAddressHere(address, this.ownHosts);
    return file !== null &&
      (LOCAL_UPLOAD_URL.test(file) || STREAM_FOLDER_FILE.test(file))
      ? file
      : address;
  }

  /**
   * Refuses a file of this server's storage that does not belong to one of
   * the given Profiles: a person may attach only their Profile's own files.
   * An address of another host is not this server's to check. Any other one
   * must be written as the storage writes it, or be a file of a video's
   * stream folder. A storage that cannot tell its own addresses has every
   * address checked.
   *
   * Whoever acts as the Profile without being its owner (a team member) may
   * attach only those they could open themselves: any other is refused as a
   * file that is not theirs.
   *
   * Asked before the transaction that attaches the file opens: what it reads
   * goes through connections of its own.
   */
  async assertOwnedBy(
    profileIds: string | string[],
    addresses: Array<string | null | undefined>,
  ): Promise<void> {
    const user = currentFileUser();
    if (user) {
      for (const address of new Set(addresses)) {
        if (address && !(await user.mayUse(address))) {
          throw AppException.BadRequest(
            ErrorCode.FILE_NOT_OWNED,
            'A stored file that this Profile did not upload cannot be attached',
          );
        }
      }
    }
    const owners = Array.isArray(profileIds) ? profileIds : [profileIds];
    const stored = [
      ...new Set(
        addresses.filter(
          (address): address is string =>
            typeof address === 'string' &&
            address.length > 0 &&
            !STREAM_FOLDER_FILE.test(address) &&
            !this.isOfAnotherHost(address),
        ),
      ),
    ];
    // A file of a video's stream folder (/uploads/<uuid>/...) is the
    // video's: it is attachable only if the video is the sender's own.
    const folders = [
      ...new Set(
        addresses.flatMap(
          (address) => STREAM_FOLDER_FILE.exec(address ?? '')?.[1] ?? [],
        ),
      ),
    ];
    for (const folder of folders) {
      const video = await this.prisma.storedFile.count({
        where: {
          key: {
            in: VIDEO_EXTENSIONS.map((ext) => `/uploads/${folder}.${ext}`),
          },
          profileId: { in: owners },
        },
      });
      if (video === 0) {
        throw AppException.BadRequest(
          ErrorCode.FILE_NOT_OWNED,
          'A stored file that this Profile did not upload cannot be attached',
        );
      }
    }
    if (stored.length === 0) return;
    const owned = await this.prisma.storedFile.count({
      where: { key: { in: stored }, profileId: { in: owners } },
    });
    if (owned < stored.length) {
      throw AppException.BadRequest(
        ErrorCode.FILE_NOT_OWNED,
        'A stored file that this Profile did not upload cannot be attached',
      );
    }
    // A detached file stays detached here: the content may still fail to
    // save. Once a row uses it, the media check opens it again.
  }

  /**
   * Files with an owner detached before the given time, a page at a time in
   * the order of their keys, from after the key given. A file with no owner
   * is the orphan sweep's, not the erasure's.
   */
  async detachedBefore(
    cutoff: Date,
    afterKey: string | null,
    take: number,
  ): Promise<string[]> {
    const rows = await this.prisma.storedFile.findMany({
      where: {
        detachedAt: { lt: cutoff },
        profileId: { not: null },
        ...(afterKey ? { key: { gt: afterKey } } : {}),
      },
      orderBy: { key: 'asc' },
      take,
      select: { key: true },
    });
    return rows.map((row) => row.key);
  }

  /**
   * Takes the record of a file whose 30 days are over, so that it can be
   * deleted: answers it only if the file is still detached since before the
   * cutoff and has an owner. Once taken, the file can no longer be attached
   * again (FILE_NOT_OWNED), so a deletion cannot race a new attach.
   */
  async claimExpired(key: string, cutoff: Date): Promise<ClaimedFile | null> {
    const row = await this.prisma.storedFile.findUnique({
      where: { key },
      select: {
        profileId: true,
        uploadedById: true,
        createdAt: true,
        detachedAt: true,
      },
    });
    if (!row?.profileId || !row.detachedAt || row.detachedAt >= cutoff) {
      return null;
    }
    const taken = await this.prisma.storedFile.deleteMany({
      where: { key, detachedAt: { lt: cutoff }, profileId: row.profileId },
    });
    return taken.count > 0
      ? {
          profileId: row.profileId,
          uploadedById: row.uploadedById,
          createdAt: row.createdAt,
          detachedAt: row.detachedAt,
        }
      : null;
  }

  /** Puts back the record of a file that could not be deleted after all. */
  async restoreClaimed(key: string, claimed: ClaimedFile): Promise<void> {
    await this.prisma.storedFile.createMany({
      data: [{ key, ...claimed }],
      skipDuplicates: true,
    });
  }

  /** Files detached at or after the given time: still within their days. */
  async detachedSince(cutoff: Date): Promise<Set<string>> {
    const rows = await this.prisma.storedFile.findMany({
      where: { detachedAt: { gte: cutoff } },
      select: { key: true },
    });
    return new Set(rows.map((row) => row.key));
  }

  /**
   * Marks detached the owner's files of a post or story its author has just
   * deleted into Recently deleted, in the transaction that deletes it: from
   * then on only the owner may read them. Its row still names them, so
   * `release` would find them in use. A file another shown row still uses is
   * left as it is, and so is a file of another Profile: the content's gate
   * keeps those from everyone but the author.
   */
  async detachDeleted(
    profileId: string,
    keys: Array<string | null | undefined>,
    client: ReleaseClient = this.prisma,
  ): Promise<void> {
    const wanted = [
      ...new Set(keys.filter((k): k is string => !!k && k.length > 0)),
    ];
    if (wanted.length === 0) return;
    const owned = await client.storedFile.findMany({
      where: { key: { in: wanted }, profileId, detachedAt: null },
      select: { key: true },
    });
    const ownedKeys = owned.map((file) => file.key);
    if (ownedKeys.length === 0) return;
    const used = await this.references.inUse(ownedKeys, client, {}, true);
    const unused = ownedKeys.filter((key) => !used.has(key));
    if (unused.length === 0) return;
    await client.storedFile.updateMany({
      where: { key: { in: unused }, detachedAt: null },
      data: { detachedAt: new Date() },
    });
  }

  /** Files a row uses again: no longer detached. */
  async reattach(
    keys: Array<string | null | undefined>,
    client: Pick<Prisma.TransactionClient, 'storedFile'> = this.prisma,
  ): Promise<void> {
    const wanted = [
      ...new Set(keys.filter((k): k is string => !!k && k.length > 0)),
    ];
    if (wanted.length === 0) return;
    await client.storedFile.updateMany({
      where: { key: { in: wanted }, detachedAt: { not: null } },
      data: { detachedAt: null },
    });
  }

  /**
   * The stream and cover the server has already made of the videos among
   * these files, by the video's address, for the rows about to name them.
   * To be asked in the transaction that writes those rows. The stream of a
   * video may be ready before the video is published or after: a video whose
   * stream is not ready yet is held until the transaction ends, and what
   * makes the stream waits for it (`waitForPublishers`) before it looks for
   * rows, so the rows get the stream either here or there.
   */
  async streamsOf(
    tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
    addresses: Array<string | null | undefined>,
  ): Promise<Map<string, VideoStream>> {
    const streams = new Map<string, VideoStream>();
    // In one order for everyone, so that two transactions naming the same
    // videos never wait for each other.
    const videos = [
      ...new Set(
        addresses.filter(
          (address): address is string =>
            !!address &&
            VIDEO_EXTENSIONS.includes(extensionOf(address)) &&
            (this.storage?.ownsUrl?.(address) ?? false),
        ),
      ),
    ].sort();
    for (const video of videos) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(${VIDEO_STREAM_LOCK}::int4, hashtext(${video}::text))`;
    }
    // All at once and with one time for all: the transaction waits meanwhile.
    const made = await Promise.all(
      videos.map((video) => this.madeStreamOf(video)),
    );
    for (const [index, stream] of made.entries()) {
      if (stream) streams.set(videos[index], stream);
    }
    return streams;
  }

  // A storage that does not answer, or not in time, does not stop the
  // publishing: the video plays from its own file, as while its stream is
  // being made.
  private async madeStreamOf(video: string): Promise<VideoStream | null> {
    const { storage } = this;
    if (!storage?.findHlsArtifacts) return null;
    try {
      const made = await withTimeout(
        STREAM_LOOKUP_TIME_LIMIT_MS,
        'the storage did not answer in time',
        async (signal) =>
          storage.findHlsArtifacts?.(
            path.basename(video, path.extname(video)),
            signal,
          ),
      );
      return made
        ? {
            standardUrl: made.masterPlaylistUrl,
            thumbnailUrl: made.thumbnailUrl,
          }
        : null;
    } catch (error) {
      this.logger.warn(
        `Could not tell whether the stream of ${video} is made: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  /**
   * Waits for the transactions that are writing rows with this video and did
   * not find its stream (`streamsOf`): once it answers, those rows can be
   * read. To be called when the stream is stored, before looking for the
   * rows to give it to; whoever publishes the video later finds it stored.
   */
  async waitForPublishers(video: string): Promise<void> {
    await this.prisma
      .$executeRaw`SELECT pg_advisory_xact_lock(${VIDEO_STREAM_LOCK}::int4, hashtext(${video}::text))`;
  }

  /** The recorded owner of each of the files that has one. */
  async ownersOf(keys: string[]): Promise<Map<string, string>> {
    if (keys.length === 0) return new Map();
    const rows = await this.prisma.storedFile.findMany({
      where: { key: { in: keys }, profileId: { not: null } },
      select: { key: true, profileId: true },
    });
    return new Map(
      rows.flatMap((row) => (row.profileId ? [[row.key, row.profileId]] : [])),
    );
  }

  /** The person whose Profile a file belongs to; null when it is not known. */
  async personOwning(key: string): Promise<string | null> {
    const file = await this.prisma.storedFile.findUnique({
      where: { key },
      select: { profile: { select: { userId: true } } },
    });
    return file?.profile?.userId ?? null;
  }

  /**
   * The person who uploaded a file, for one the server makes from it; null
   * when it is not known.
   */
  async uploaderOf(key: string): Promise<string | null> {
    const file = await this.prisma.storedFile.findUnique({
      where: { key },
      select: { uploadedById: true },
    });
    return file?.uploadedById ?? null;
  }

  /** Forgets the files the storage has just deleted. */
  async forget(keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    await this.prisma.storedFile.deleteMany({ where: { key: { in: keys } } });
  }

  /**
   * Records files the storage just stored. A file already recorded keeps its
   * first owner.
   */
  async record(
    keys: string[],
    owner: StoredFileOwner,
    client: Pick<Prisma.TransactionClient, 'storedFile'> = this.prisma,
  ): Promise<void> {
    const data = [...new Set(keys.filter((key) => key.length > 0))].map(
      (key) => ({
        key,
        profileId: owner.profileId,
        uploadedById: owner.uploadedById ?? null,
      }),
    );
    if (data.length === 0) return;
    await client.storedFile.createMany({ data, skipDuplicates: true });
  }
}
