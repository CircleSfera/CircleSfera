import * as fs from 'node:fs';
import * as path from 'node:path';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import type {
  LiveRecordingPartStatus,
  LiveRecordingRole,
} from '@prisma/client';
import {
  AudioCodec,
  EgressClient,
  type EgressInfo,
  EgressStatus,
  EncodedFileOutput,
  EncodedFileType,
  EncodingOptions,
  RoomServiceClient,
  ServerError,
  VideoCodec,
} from 'livekit-server-sdk';
import { PrismaService } from '../../prisma/prisma.service.js';
import { LiveReplaysService } from '../../uploads/services/live-replays.service.js';
import {
  canEnterStreamRoom,
  HOST_SHOWN_SELECT,
  hostShown,
} from '../live-audience.js';
import { liveKitApiUrl } from '../livekit-api-url.js';
import {
  COHOST_PARTS_MAX,
  guestFileName,
  hostFileName,
  RECORDER_FOLDER,
  RECORDING_ENCODING,
  RECORDING_FREE_DISK_SHARE,
  recordingsFolder,
} from './live-recording.constants.js';

// A part whose job the recorder never answered for after this long.
const START_LOST_MS = 2 * 60 * 1000;
// A part the recorder no longer knows, after the broadcast ended this long
// ago, is given up.
const UNKNOWN_GIVEN_UP_MS = 60 * 60 * 1000;
const POLL_PAGE = 50;
// How long the live service is given to list its rooms.
const ROOMS_ANSWER_MS = 3000;
// How long it is given to look for someone in a room. It asks their
// connection three times, a second each, before it says that nobody answers.
const PERSON_ANSWER_MS = 7000;
// What a broadcast that ends has to stop its recording and close its room
// itself, before the room counts as left open.
const ROOM_CLOSING_MS = 30_000;
// How long is waited before asking again, and once more, for someone the live
// service did not take out of a room.
export const REMOVAL_AGAIN_MS = [2_000, 10_000];
// How far back a block is looked at to find someone it did not take out of a
// room: long past the tries above, and as long as the tokens the live service
// hands to those connected.
export const RECENT_BLOCK_MS = 10 * 60 * 1000;
// A broadcast being recorded: on air, its recording running.
// One that ended is over for the recorder, even while the minute check has
// not settled its files yet.
const BEING_RECORDED = {
  recordingStatus: 'RECORDING',
  status: 'LIVE',
} as const;

/**
 * What became of a broadcast's recording when it went live: not recorded
 * where the environment has no recorder of its own (OFF), recorded, or not
 * recorded because it could not be (FAILED).
 */
export type RecordingStart = 'OFF' | 'RECORDING' | 'FAILED';

/** A recording opened, with its host's part to begin. */
export interface RecordingPlace {
  status: RecordingStart;
  partId?: string;
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

// The recorder refuses to stop a job that is already ending or over; for a
// stop, that is what was wanted.
const alreadyStopped = (error: unknown): boolean =>
  error instanceof ServerError &&
  (error.code === 'failed_precondition' ||
    error.code === 'not_found' ||
    /EGRESS_(ENDING|COMPLETE|FAILED|ABORTED|LIMIT_REACHED)/.test(
      error.message,
    ));

/** An answer of the live service, given up after a while. */
async function inTime<T>(answer: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      answer,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('no answer')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const nsToMs = (ns: bigint): number => Number(ns / 1_000_000n);

// The longest time the database keeps for a recording, over 24 days. A longer
// one is saved whole, as lasting this.
const DURATION_MAX_MS = 2 ** 31 - 1;

interface Part {
  id: string;
  role: LiveRecordingRole;
  egressId: string | null;
  file: string;
  status: LiveRecordingPartStatus;
  startedAt: Date;
}

interface RunningStream {
  id: string;
  status: string;
  endedAt: Date | null;
  recordingParts: Part[];
}

/**
 * Records broadcasts with the environment's own recorder (LiveKit egress),
 * keeping what each person already sends: the host's camera and microphone
 * in one MP4 file, and each guest's in files of their own, in the
 * recorder's folder. No browser films the screen; the replay composes the
 * parts afterwards. Switched on by LIVE_RECORDING_ENABLED, only where the
 * environment runs its own recorder. Nothing here stops a broadcast: a
 * recording that cannot be made leaves the broadcast as it is.
 */
@Injectable()
export class LiveRecordingService {
  private readonly logger = new Logger(LiveRecordingService.name);
  private egressClient?: EgressClient;
  private roomClient?: RoomServiceClient;
  // One check at a time on this server: a slow recorder must not make the
  // minute's checks overlap.
  private checking = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly replays: LiveReplaysService,
  ) {}

  /**
   * On only when switched on and the live service is not the hosted one:
   * recordings are made on CircleSfera's own server, never by a paid service.
   */
  isEnabled(): boolean {
    if (this.config.get<string>('LIVE_RECORDING_ENABLED') !== 'true') {
      return false;
    }
    const hosted = /\.livekit\.cloud(?::\d+)?(?:\/|$)/i;
    return ![this.apiUrl(), this.config.get<string>('LIVEKIT_URL') ?? ''].some(
      (url) => hosted.test(url),
    );
  }

  /**
   * Whether the disk the recordings are written to is nearly full. One that
   * cannot be read counts as having room: a reading that fails does not leave
   * broadcasts unrecorded.
   */
  async diskNearlyFull(): Promise<boolean> {
    try {
      const { bavail, blocks } = await fs.promises.statfs(recordingsFolder());
      return blocks > 0 && bavail / blocks < RECORDING_FREE_DISK_SHARE;
    } catch (error: unknown) {
      this.logger.warn(
        `The disk of the recordings could not be read: ${errorText(error)}`,
      );
      return false;
    }
  }

  /** The broadcasts being recorded now: on air, with a recording running. */
  recordingsRunning(): Promise<number> {
    return this.prisma.liveStream.count({ where: BEING_RECORDED });
  }

  /**
   * The names of the rooms open at the live service now (a broadcast's room
   * is named by its id), or null when the live service is not set up or did
   * not answer within ROOMS_ANSWER_MS. Never throws.
   */
  async openRooms(): Promise<Set<string> | null> {
    const [key, secret] = this.credentials();
    if (!key || !secret || !this.apiUrl()) return null;
    try {
      const rooms = await inTime(this.rooms().listRooms(), ROOMS_ANSWER_MS);
      return new Set(rooms.map((room) => room.name));
    } catch (error: unknown) {
      this.logger.warn(
        `The live service's rooms could not be read: ${errorText(error)}`,
      );
      return null;
    }
  }

  /**
   * Whether a Profile is connected to a broadcast's room now, or null when
   * the live service did not answer within PERSON_ANSWER_MS. Never throws.
   *
   * Asked with a change of nothing, which their own connection answers. The
   * list of those in the room is a copy the live service keeps: one it was
   * stopped without clearing still names whoever was there.
   */
  async isInRoom(streamId: string, identity: string): Promise<boolean | null> {
    try {
      await inTime(
        this.rooms().updateParticipant(streamId, identity, {}),
        PERSON_ANSWER_MS,
      );
      return true;
    } catch (error: unknown) {
      // Not in the room, or in the copy only, with no connection to answer.
      if (
        error instanceof ServerError &&
        (error.code === 'not_found' || error.code === 'unavailable')
      ) {
        return false;
      }
      this.logger.warn(
        `Who is in the room of stream ${streamId} could not be read: ${errorText(error)}`,
      );
      return null;
    }
  }

  private apiUrl(): string {
    return liveKitApiUrl(this.config);
  }

  private credentials(): [string, string] {
    return [
      this.config.get<string>('LIVEKIT_API_KEY') ?? '',
      this.config.get<string>('LIVEKIT_API_SECRET') ?? '',
    ];
  }

  private egress(): EgressClient {
    this.egressClient ??= new EgressClient(
      this.apiUrl(),
      ...this.credentials(),
    );
    return this.egressClient;
  }

  private rooms(): RoomServiceClient {
    this.roomClient ??= new RoomServiceClient(
      this.apiUrl(),
      ...this.credentials(),
    );
    return this.roomClient;
  }

  // Stops one job; one already ending or over counts as stopped.
  private async stopJob(egressId: string): Promise<void> {
    try {
      await this.egress().stopEgress(egressId);
    } catch (error: unknown) {
      if (!alreadyStopped(error)) throw error;
    }
  }

  private async removeFiles(files: string[]): Promise<void> {
    for (const file of files) {
      await fs.promises
        .rm(path.join(recordingsFolder(), file), { force: true })
        .catch(() => undefined);
    }
  }

  /**
   * Stops every job the recorder runs for a broadcast's room that no part
   * being recorded holds, and deletes the given files, for a start this
   * server lost track of (refused, timed out, or never answered): such a job
   * must not run on, nor leave a file. A file the recorder closes after this
   * is left to the nightly clean-up. Never throws.
   */
  private async stopStrayJobs(
    streamId: string,
    files: string[],
  ): Promise<void> {
    try {
      const held = await this.prisma.liveRecordingPart.findMany({
        where: { streamId, status: 'RECORDING', egressId: { not: null } },
        select: { egressId: true },
      });
      const kept = new Set(held.map((part) => part.egressId));
      const jobs = await this.egress().listEgress({
        roomName: streamId,
        active: true,
      });
      for (const job of jobs) {
        if (!kept.has(job.egressId)) await this.stopJob(job.egressId);
      }
    } catch (error: unknown) {
      this.logger.warn(
        `Stray recordings of broadcast ${streamId} could not be stopped: ${errorText(error)}`,
      );
    }
    await this.removeFiles(files);
  }

  /**
   * Asks the recorder to record one person's camera and microphone, as they
   * send them, to the part's file. A job that answers after its part was
   * given up is stopped at once.
   */
  private async startPart(
    streamId: string,
    identity: string,
    part: { id: string; file: string },
  ): Promise<void> {
    const info = await this.egress().startParticipantEgress(
      streamId,
      identity,
      {
        file: new EncodedFileOutput({
          fileType: EncodedFileType.MP4,
          filepath: `${RECORDER_FOLDER}/${part.file}`,
          // The recorder would leave a description of the job beside each
          // recording: what it says is asked of the recorder instead.
          disableManifest: true,
        }),
      },
      {
        encodingOptions: new EncodingOptions({
          width: RECORDING_ENCODING.width,
          height: RECORDING_ENCODING.height,
          framerate: RECORDING_ENCODING.framerate,
          videoCodec: VideoCodec.H264_MAIN,
          videoBitrate: RECORDING_ENCODING.videoBitrateKbps,
          keyFrameInterval: RECORDING_ENCODING.keyFrameIntervalSec,
          audioCodec: AudioCodec.AAC,
          audioBitrate: RECORDING_ENCODING.audioBitrateKbps,
        }),
      },
    );
    const attached = await this.prisma.liveRecordingPart.updateMany({
      where: { id: part.id, status: 'RECORDING', egressId: null },
      data: { egressId: info.egressId },
    });
    if (attached.count === 0) {
      // The minute check gave this part up while the recorder was still
      // answering: the job it started is tracked by no row.
      this.logger.warn(
        `Recording ${part.file} was given up before its job started: stopping it`,
      );
      await this.stopJob(info.egressId);
      await this.removeFiles([part.file]);
      return;
    }
    this.logger.log(`Recording ${part.file} (${info.egressId})`);
  }

  /**
   * Opens the recording of a broadcast that has just begun, of its host's
   * camera and microphone, when recording is on: quick, so the host is told at
   * once whether the broadcast is recorded. However many are being recorded,
   * it is too, unless the disk is nearly full. begin() then asks the recorder.
   * Never throws.
   */
  async place(streamId: string): Promise<RecordingPlace> {
    if (!this.isEnabled()) return { status: 'OFF' };
    try {
      if (await this.diskNearlyFull()) {
        this.logger.error(
          `Broadcast ${streamId} not recorded: the disk is nearly full`,
        );
        await this.prisma.liveStream.update({
          where: { id: streamId },
          data: { recordingStatus: 'FAILED' },
        });
        return { status: 'FAILED' };
      }
      const part = await this.prisma.$transaction(async (tx) => {
        await tx.liveStream.update({
          where: { id: streamId },
          data: {
            recordingStatus: 'RECORDING',
            recordingStartedAt: new Date(),
          },
        });
        return tx.liveRecordingPart.create({
          data: { streamId, role: 'HOST', file: hostFileName(streamId) },
          select: { id: true },
        });
      });
      return { status: 'RECORDING', partId: part.id };
    } catch (error: unknown) {
      this.logger.error(
        `The recording of broadcast ${streamId} could not be placed: ${errorText(error)}`,
      );
      return { status: 'FAILED' };
    }
  }

  /**
   * Asks the recorder to record the host of a broadcast place() opened,
   * marking the part and the recording failed when it cannot. Never throws.
   */
  async begin(
    streamId: string,
    hostProfileId: string,
    partId: string,
  ): Promise<RecordingStart> {
    const file = hostFileName(streamId);
    try {
      // The recorder joins a room that exists: it is made now, before the
      // host's device joins it.
      await this.rooms().createRoom({ name: streamId, emptyTimeout: 300 });
      await this.startPart(streamId, hostProfileId, { id: partId, file });
      return 'RECORDING';
    } catch (error: unknown) {
      this.logger.error(
        `The recording of broadcast ${streamId} could not start: ${errorText(error)}`,
      );
      // The recorder may have started the job all the same.
      await this.failPart(partId).catch(() => undefined);
      await this.stopStrayJobs(streamId, [file]);
      await this.markFailed(streamId).catch(() => undefined);
      return 'FAILED';
    }
  }

  /**
   * Starts recording a guest who has just gone on air in a broadcast being
   * recorded, as a part of its own that names them. A guest already being
   * recorded is not recorded twice; one who joins again has a new part. The
   * guests of a broadcast keep COHOST_PARTS_MAX parts at most, all together.
   * Never throws.
   */
  async startCoHost(streamId: string, guestProfileId: string): Promise<void> {
    if (!this.isEnabled()) return;
    let part: { id: string; file: string };
    try {
      const stream = await this.prisma.liveStream.findUnique({
        where: { id: streamId },
        select: {
          status: true,
          recordingStatus: true,
          recordingParts: {
            where: { role: 'COHOST' },
            select: { egressId: true, status: true, profileId: true },
          },
        },
      });
      if (stream?.status !== 'LIVE' || stream.recordingStatus !== 'RECORDING') {
        return;
      }
      const parts = stream.recordingParts;
      if (parts.length >= COHOST_PARTS_MAX) return;
      const own = parts.filter((other) => other.profileId === guestProfileId);
      for (const other of own) {
        if (other.status === 'RECORDING' && (await this.running(other))) {
          return;
        }
      }
      // Two joins of one guest at the same moment name the same file: one
      // of them is refused by the file's uniqueness.
      part = await this.prisma.liveRecordingPart.create({
        data: {
          streamId,
          role: 'COHOST',
          profileId: guestProfileId,
          file: guestFileName(streamId, guestProfileId, own.length + 1),
        },
        select: { id: true, file: true },
      });
    } catch (error: unknown) {
      this.logger.warn(
        `A guest of broadcast ${streamId} could not be placed for recording: ${errorText(error)}`,
      );
      return;
    }

    try {
      await this.startPart(streamId, guestProfileId, part);
    } catch (error: unknown) {
      this.logger.error(
        `A guest of broadcast ${streamId} could not be recorded: ${errorText(error)}`,
      );
      await this.failPart(part.id).catch(() => undefined);
      await this.stopStrayJobs(streamId, [part.file]);
    }
  }

  // Whether a part's job is still being started or recording.
  private async running(part: { egressId: string | null }): Promise<boolean> {
    // Not answered yet: still being started.
    if (!part.egressId) return true;
    const [info] = await this.egress().listEgress({ egressId: part.egressId });
    return (
      info?.status === EgressStatus.EGRESS_STARTING ||
      info?.status === EgressStatus.EGRESS_ACTIVE
    );
  }

  /**
   * Asks the recorder to finish one guest's part of a broadcast, when that
   * guest leaves it; the other guests go on being recorded. Never throws: a
   * part not stopped now ends when the guest's device leaves, or with the
   * broadcast.
   */
  async stopCoHost(streamId: string, guestProfileId: string): Promise<void> {
    await this.stopParts(streamId, {
      role: 'COHOST',
      profileId: guestProfileId,
    });
  }

  /**
   * Asks the recorder to finish every part of the recording of a broadcast
   * that ended. The recorder closes the files; the check below takes them
   * from there. Never throws: a part not stopped now is stopped by that
   * check.
   */
  async stop(streamId: string): Promise<void> {
    await this.stopParts(streamId);
  }

  /**
   * Takes one participant out of a broadcast's room at the live service,
   * the broadcast going on for the others. One already gone counts as taken
   * out; any other failure is logged and asked again a little later, if they
   * may still not be in it, while the caller goes on.
   *
   * It revokes no token. The live service we run ignores the option of its
   * library to do so, and the default the library tells of: the token they
   * hold, and the newer ones it hands to those connected, let them back in
   * until they pass. One who comes back is taken out again as the live
   * service tells of their arrival, and one allowed again comes in at once.
   */
  async removeFromRoom(streamId: string, identity: string): Promise<void> {
    if (await this.tryRemoving(streamId, identity)) return;
    void this.removeLater(streamId, identity);
  }

  private async tryRemoving(
    streamId: string,
    identity: string,
  ): Promise<boolean> {
    try {
      await this.rooms().removeParticipant(streamId, identity);
      return true;
    } catch (error: unknown) {
      if (alreadyStopped(error)) return true;
      this.logger.warn(
        `Could not take ${identity} out of the room of stream ${streamId}: ${errorText(error)}`,
      );
      return false;
    }
  }

  private async removeLater(streamId: string, identity: string) {
    for (const wait of REMOVAL_AGAIN_MS) {
      await new Promise((done) => {
        setTimeout(done, wait).unref();
      });
      if (!(await this.mustBeOut(streamId, identity))) return;
      if (await this.tryRemoving(streamId, identity)) return;
    }
  }

  // Whether a Profile may not be in a broadcast's room now: one that may not
  // be seen any more (banned, suspended, its account closed), or that may not
  // watch the broadcast. With no answer, `withNoAnswer`: true for one who was
  // asked out a moment ago.
  private async mustBeOut(
    streamId: string,
    profileId: string,
    withNoAnswer = true,
  ): Promise<boolean> {
    try {
      const profile = await this.prisma.profile.findUnique({
        where: { id: profileId },
        select: HOST_SHOWN_SELECT,
      });
      return (
        !profile ||
        !hostShown(profile) ||
        !(await canEnterStreamRoom(this.prisma, streamId, profileId))
      );
    } catch {
      return withNoAnswer;
    }
  }

  /**
   * Takes out of the open rooms whoever a recent block keeps out and is still
   * in one: those no try took out. The blocks of the hosts and of the guests
   * on air are read, almost always none that recent; only for one is its
   * person asked out, whether in the room or not, so it costs the same
   * however many are watching. Never throws.
   */
  private async takeOutBlocked(open: Set<string>, now: Date): Promise<void> {
    try {
      const streams = await this.prisma.liveStream.findMany({
        where: { id: { in: [...open] }, status: 'LIVE' },
        select: {
          id: true,
          hostId: true,
          guests: { where: { status: 'ON_AIR' }, select: { profileId: true } },
        },
      });
      const onAir = streams.map(({ id, hostId, guests }) => ({
        id,
        hostId,
        people: new Set([hostId, ...guests.map(({ profileId }) => profileId)]),
      }));
      const everyone = [...new Set(onAir.flatMap(({ people }) => [...people]))];
      if (everyone.length === 0) return;
      const blocks = await this.prisma.block.findMany({
        where: {
          createdAt: { gte: new Date(now.getTime() - RECENT_BLOCK_MS) },
          OR: [
            { blockerId: { in: everyone } },
            { blockedId: { in: everyone } },
          ],
        },
        select: { blockerId: true, blockedId: true },
      });
      for (const { id, hostId, people } of onAir) {
        const others = new Set(
          blocks.flatMap(({ blockerId, blockedId }) => [
            ...(people.has(blockerId) ? [blockedId] : []),
            ...(people.has(blockedId) ? [blockerId] : []),
          ]),
        );
        others.delete(hostId);
        for (const identity of others) {
          // Not one unblocked since, nor a guest of a block between guests.
          // With no answer they are left for the next time.
          if (await this.mustBeOut(id, identity, false)) {
            await this.tryRemoving(id, identity);
          }
        }
      }
    } catch (error: unknown) {
      this.logger.warn(
        `Those a block keeps out could not be looked for: ${errorText(error)}`,
      );
    }
  }

  /**
   * Takes away one participant's right to publish in a broadcast's room, so
   * their camera and microphone stop for everyone while they may go on
   * watching. One no longer there counts as done; any other failure is
   * logged and the caller goes on.
   */
  async stopPublishing(streamId: string, identity: string): Promise<void> {
    try {
      await this.rooms().updateParticipant(streamId, identity, {
        permission: {
          canPublish: false,
          canPublishData: true,
          canSubscribe: true,
        },
      });
    } catch (error: unknown) {
      if (alreadyStopped(error)) return;
      this.logger.warn(
        `Could not stop ${identity} publishing in the room of stream ${streamId}: ${errorText(error)}`,
      );
    }
  }

  /**
   * Closes a broadcast's room at the live service, so whoever is still in it,
   * host and viewers, is taken out at once. A room already gone counts as
   * closed; any other failure is logged and the caller goes on, as
   * `closeRoomsLeftOpen` tries again.
   */
  async closeRoom(streamId: string): Promise<void> {
    try {
      await this.rooms().deleteRoom(streamId);
    } catch (error: unknown) {
      if (alreadyStopped(error)) return;
      this.logger.warn(
        `Could not close the room of stream ${streamId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Closes the rooms still open of broadcasts that are over, at most a minute
   * after they ended: one the live service did not close when it was asked
   * would leave whoever is in it on air. Then takes out of the others whoever
   * a recent block keeps out. Read from the rooms themselves, so it needs no
   * memory of what failed. A room of no known broadcast is left alone. Never
   * throws.
   */
  @Cron(CronExpression.EVERY_30_SECONDS)
  async closeRoomsLeftOpen(now: Date = new Date()): Promise<number> {
    const open = await this.openRooms();
    if (!open?.size) return 0;
    const closed = await this.closeRoomsOver(open, now);
    await this.takeOutBlocked(open, now);
    return closed;
  }

  private async closeRoomsOver(open: Set<string>, now: Date): Promise<number> {
    try {
      const over = await this.prisma.liveStream.findMany({
        where: {
          id: { in: [...open] },
          status: 'ENDED',
          endedAt: { lt: new Date(now.getTime() - ROOM_CLOSING_MS) },
        },
        select: { id: true },
      });
      for (const { id } of over) await this.closeRoom(id);
      return over.length;
    } catch (error: unknown) {
      this.logger.warn(
        `The rooms left open could not be closed: ${errorText(error)}`,
      );
      return 0;
    }
  }

  private async stopParts(
    streamId: string,
    only: { role: LiveRecordingRole; profileId: string } | null = null,
  ): Promise<void> {
    try {
      const parts = await this.prisma.liveRecordingPart.findMany({
        where: {
          streamId,
          status: 'RECORDING',
          egressId: { not: null },
          ...(only ?? {}),
        },
        select: { egressId: true },
      });
      // Only parts with a job are read.
      for (const part of parts) await this.stopJob(part.egressId as string);
    } catch (error: unknown) {
      this.logger.warn(
        `The recording of broadcast ${streamId} could not be stopped now: ${errorText(error)}`,
      );
    }
  }

  /**
   * Every minute, asks the recorder about each part of each running
   * recording: stops the parts of a broadcast that ended, or of every one
   * when the disk is nearly full or recording is switched off (and a co-host's once the host's is over),
   * takes the file of a
   * part that finished, and gives up a part that failed or was lost. A
   * recording whose parts are all over is made into its replay, when the
   * host's part holds a file. A recording still waiting for its replay with
   * no job kept for it is asked for again.
   * Goes on where recording is switched off, for the recordings that had
   * begun: left as they were, their files would never go.
   * Safe on two servers: each change is made only from the state it was
   * read in. Never throws.
   */
  @Cron(CronExpression.EVERY_MINUTE)
  async check(now: Date = new Date()): Promise<number> {
    if (this.checking) return 0;
    this.checking = true;
    let finished = 0;
    try {
      if (!this.isEnabled() && !(await this.someUnfinished())) return 0;
      const diskNearlyFull = await this.diskNearlyFull();
      if (diskNearlyFull) {
        this.logger.error('The disk is nearly full: recordings are stopped');
      }
      for await (const stream of this.runningRecordings()) {
        try {
          if (await this.checkOne(stream, now, diskNearlyFull)) finished++;
        } catch (error: unknown) {
          this.logger.warn(
            `The recording of broadcast ${stream.id} could not be checked: ${errorText(error)}`,
          );
        }
      }
      // A recording whose replay was never asked for, or whose job is gone.
      for await (const stream of this.waitingReplays()) {
        try {
          if ((await this.replays.recover(stream.id)) !== 'failed') continue;
          this.logger.error(`The replay of broadcast ${stream.id} was lost`);
          await this.prisma.liveStream.updateMany({
            where: { id: stream.id, recordingStatus: 'PROCESSING' },
            data: { recordingStatus: 'FAILED' },
          });
        } catch (error: unknown) {
          this.logger.warn(
            `The replay of broadcast ${stream.id} could not be asked for: ${errorText(error)}`,
          );
        }
      }
    } catch (error: unknown) {
      this.logger.error(`Checking the recordings stopped: ${errorText(error)}`);
    } finally {
      this.checking = false;
    }
    return finished;
  }

  // Whether some recording is still running, or waits for its replay.
  private async someUnfinished(): Promise<boolean> {
    const one = await this.prisma.liveStream.findFirst({
      where: { recordingStatus: { in: ['RECORDING', 'PROCESSING'] } },
      select: { id: true },
    });
    return one !== null;
  }

  // Every running recording, read a page at a time: however many there are,
  // each is checked every minute.
  private async *runningRecordings(): AsyncGenerator<RunningStream> {
    let after: string | undefined;
    for (;;) {
      const page: RunningStream[] = await this.prisma.liveStream.findMany({
        where: {
          recordingStatus: 'RECORDING',
          ...(after ? { id: { gt: after } } : {}),
        },
        select: {
          id: true,
          status: true,
          endedAt: true,
          recordingParts: {
            select: {
              id: true,
              role: true,
              egressId: true,
              file: true,
              status: true,
              startedAt: true,
            },
            orderBy: { startedAt: 'asc' },
          },
        },
        orderBy: { id: 'asc' },
        take: POLL_PAGE,
      });
      yield* page;
      if (page.length < POLL_PAGE) return;
      after = page[page.length - 1]?.id;
    }
  }

  // Every recording waiting for its replay, a page at a time: replays are
  // made one by one, so many can wait.
  private async *waitingReplays(): AsyncGenerator<{ id: string }> {
    let after: string | undefined;
    for (;;) {
      const page: { id: string }[] = await this.prisma.liveStream.findMany({
        where: {
          recordingStatus: 'PROCESSING',
          ...(after ? { id: { gt: after } } : {}),
        },
        select: { id: true },
        orderBy: { id: 'asc' },
        take: POLL_PAGE,
      });
      yield* page;
      if (page.length < POLL_PAGE) return;
      after = page[page.length - 1]?.id;
    }
  }

  private async checkOne(
    stream: RunningStream,
    now: Date,
    diskNearlyFull: boolean,
  ): Promise<boolean> {
    const over =
      stream.status === 'ENDED' || diskNearlyFull || !this.isEnabled();
    // The host's part first: a co-host's is stopped once the host's is over.
    const host = stream.recordingParts.find((part) => part.role === 'HOST');
    let hostStatus = host?.status ?? 'FAILED';
    if (host && hostStatus === 'RECORDING') {
      hostStatus = await this.checkPart(stream, host, over, now);
    }
    for (const part of stream.recordingParts) {
      if (part.role !== 'COHOST' || part.status !== 'RECORDING') continue;
      await this.checkPart(
        stream,
        part,
        over || hostStatus !== 'RECORDING',
        now,
      );
    }
    return this.finish(stream.id);
  }

  private async checkPart(
    stream: RunningStream,
    part: Part,
    stopNow: boolean,
    now: Date,
  ): Promise<LiveRecordingPartStatus> {
    if (!part.egressId) {
      // The server that started it stopped before the recorder answered.
      if (now.getTime() - part.startedAt.getTime() > START_LOST_MS) {
        const given = await this.failPart(part.id, { egressId: null });
        if (given.count > 0) {
          await this.stopStrayJobs(stream.id, [part.file]);
          return 'FAILED';
        }
      }
      return 'RECORDING';
    }
    const [info] = await this.egress().listEgress({ egressId: part.egressId });
    if (!info) {
      const endedAt = stream.endedAt?.getTime();
      if (endedAt && now.getTime() - endedAt > UNKNOWN_GIVEN_UP_MS) {
        await this.failPart(part.id, { egressId: part.egressId });
        return 'FAILED';
      }
      return 'RECORDING';
    }
    switch (info.status) {
      case EgressStatus.EGRESS_STARTING:
      case EgressStatus.EGRESS_ACTIVE:
        if (stopNow) await this.stopJob(part.egressId);
        return 'RECORDING';
      case EgressStatus.EGRESS_COMPLETE:
      case EgressStatus.EGRESS_LIMIT_REACHED:
        return this.takePart(part, part.egressId, info, now);
      case EgressStatus.EGRESS_FAILED:
      case EgressStatus.EGRESS_ABORTED:
        this.logger.warn(`Recording ${part.file} failed: ${info.error}`);
        await this.failPart(part.id, { egressId: part.egressId });
        return 'FAILED';
      default:
        // Ending: the recorder is closing the file.
        return 'RECORDING';
    }
  }

  // The file the recorder wrote for a part, if it is the one asked for and
  // holds something, with the moments it began and ended.
  private async takePart(
    part: Part,
    egressId: string,
    info: EgressInfo,
    now: Date,
  ): Promise<LiveRecordingPartStatus> {
    const result = info.fileResults[0];
    const file = result ? path.posix.basename(result.filename) : '';
    if (!result || file !== part.file || result.size <= 0n) {
      this.logger.warn(`Recording ${part.file} ended with no usable file`);
      await this.failPart(part.id, { egressId });
      return 'FAILED';
    }
    await this.prisma.liveRecordingPart.updateMany({
      where: { id: part.id, status: 'RECORDING', egressId },
      data: {
        status: 'DONE',
        durationMs: Math.min(nsToMs(result.duration), DURATION_MAX_MS),
        sizeBytes: result.size,
        ...(result.startedAt > 0n
          ? { startedAt: new Date(nsToMs(result.startedAt)) }
          : {}),
        endedAt: result.endedAt > 0n ? new Date(nsToMs(result.endedAt)) : now,
      },
    });
    return 'DONE';
  }

  /**
   * A recording whose parts are all over: made into its replay when the
   * host's part holds a file, given up otherwise (its other files deleted).
   */
  private async finish(streamId: string): Promise<boolean> {
    const parts = await this.prisma.liveRecordingPart.findMany({
      where: { streamId },
      select: {
        role: true,
        file: true,
        status: true,
        durationMs: true,
        sizeBytes: true,
      },
    });
    if (parts.some((part) => part.status === 'RECORDING')) return false;
    const done = parts.filter((part) => part.status === 'DONE');
    const host = done.find((part) => part.role === 'HOST');
    if (!host) {
      const given = await this.markFailed(streamId);
      if (given.count > 0) {
        this.logger.warn(
          `The recording of broadcast ${streamId} has no file of its host`,
        );
        await this.removeFiles(done.map((part) => part.file));
      }
      return false;
    }
    const taken = await this.prisma.liveStream.updateMany({
      where: { id: streamId, recordingStatus: 'RECORDING' },
      data: {
        recordingStatus: 'PROCESSING',
        recordingFile: host.file,
        recordingDurationMs: host.durationMs,
        recordingSizeBytes: done.reduce(
          (sum, part) => sum + (part.sizeBytes ?? 0n),
          0n,
        ),
      },
    });
    if (taken.count === 0) return false;
    this.logger.log(`Recording of broadcast ${streamId} finished`);
    // Not asked now, it is asked again by the next check.
    await this.replays
      .enqueue(streamId)
      .catch((error: unknown) =>
        this.logger.warn(
          `The replay of broadcast ${streamId} could not be asked for now: ${errorText(error)}`,
        ),
      );
    return true;
  }

  private failPart(partId: string, where: { egressId?: string | null } = {}) {
    return this.prisma.liveRecordingPart.updateMany({
      where: { id: partId, status: 'RECORDING', ...where },
      data: { status: 'FAILED', endedAt: new Date() },
    });
  }

  private markFailed(streamId: string) {
    return this.prisma.liveStream.updateMany({
      where: { id: streamId, recordingStatus: 'RECORDING' },
      data: { recordingStatus: 'FAILED' },
    });
  }
}
