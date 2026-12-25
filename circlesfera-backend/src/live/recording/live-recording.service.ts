import * as fs from 'node:fs';
import * as path from 'node:path';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import type {
  LiveRecordingPartStatus,
  LiveRecordingRole,
  Prisma,
} from '@prisma/client';
import {
  EgressClient,
  type EgressInfo,
  EgressStatus,
  EncodingOptionsPreset,
  FileOutput,
  MediaSource,
  Output,
  type Room,
  RoomServiceClient,
  ServerError,
  StartEgressRequest,
  TrackSource,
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
  isTrackId,
  PART_EXTENSIONS,
  PERSON_PARTS_MAX,
  partFileName,
  RECORDER_FOLDER,
  RECORDING_FREE_DISK_SHARE,
  recordingsFolder,
  TRACK_TRIES_MAX,
  UNRECORDED_TRIES,
} from './live-recording.constants.js';

// A part whose job the recorder never answered for after this long.
const START_LOST_MS = 2 * 60 * 1000;
// A part the recorder does not finish, or no longer knows, is given up this
// long after the broadcast ended: a recorder that was stopped at once leaves
// its jobs as if they went on.
const GIVEN_UP_MS = 60 * 60 * 1000;
const POLL_PAGE = 50;
// How long the live service is given to list its rooms, or who is in one.
const ROOMS_ANSWER_MS = 3000;
// How long the count of what is being recorded may take.
const COUNT_ANSWER_MS = 3000;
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

/** A picture or a sound someone sends to a broadcast's room. */
export interface SentTrack {
  sid: string;
  source: TrackSource;
}

// What is recorded of a person: their camera and their microphone. A screen
// shared is not.
const RECORDED_KINDS = new Map<TrackSource, 'VIDEO' | 'AUDIO'>([
  [TrackSource.CAMERA, 'VIDEO'],
  [TrackSource.MICROPHONE, 'AUDIO'],
]);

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

// The files a job writes, as it was asked for them and as it says, without
// what the recorder adds to their names.
const filesOf = ({ request, fileResults }: EgressInfo): string[] => {
  const asked =
    request.case === 'egress'
      ? request.value.outputs.flatMap(({ config }) =>
          config.case === 'file' ? [config.value.filepath] : [],
        )
      : [];
  return [...asked, ...fileResults.map(({ filename }) => filename)].map(
    (file) => path.posix.parse(file).name,
  );
};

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
  trackId: string | null;
  file: string;
  status: LiveRecordingPartStatus;
  startedAt: Date;
}

const PART_SELECT = {
  id: true,
  role: true,
  egressId: true,
  trackId: true,
  file: true,
  status: true,
  startedAt: true,
} as const;

// A broadcast of whose host nothing is kept, nor being kept.
const NOTHING_OF_HOST = {
  recordingParts: { none: { role: 'HOST', status: { not: 'FAILED' } } },
} satisfies Prisma.LiveStreamWhereInput;

// How long what a part may have left behind is looked for once it ended.
const LEFT_LOOKED_FOR_MS = 10 * 60 * 1000;

// How many parts of broadcasts not recorded any more are let go a minute.
const LET_GO_PAGE = 200;

interface RunningStream {
  id: string;
  status: string;
  endedAt: Date | null;
  recordingParts: Part[];
}

/**
 * Records broadcasts with the environment's own recorder (LiveKit egress),
 * keeping what each person sends just as they send it: each picture and each
 * sound in a file of its own, in the recorder's folder, from when it begins
 * to be sent. Nothing is encoded while the broadcast goes on, so recording it
 * takes little of the server; the replay composes the files afterwards.
 * Switched on by LIVE_RECORDING_ENABLED, only where the environment runs its
 * own recorder. Nothing here stops a broadcast: a recording that cannot be
 * made leaves the broadcast as it is.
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
    const rooms = await this.readRooms();
    return rooms && new Set(rooms.map((room) => room.name));
  }

  /**
   * How many times someone on screen is sent to someone else in their room
   * now, over every room: what fills the live service. Null when it could not
   * be read. Never throws.
   */
  async peopleSent(): Promise<number | null> {
    const rooms = await this.readRooms();
    return (
      rooms?.reduce(
        (sent, { numParticipants, numPublishers }) =>
          sent + numPublishers * Math.max(0, numParticipants - 1),
        0,
      ) ?? null
    );
  }

  /**
   * The cameras and microphones being recorded now: what fills the recorder.
   * Null when they could not be counted within COUNT_ANSWER_MS. Never throws.
   */
  async tracksRecorded(): Promise<number | null> {
    try {
      return await inTime(
        this.prisma.liveRecordingPart.count({
          where: { status: 'RECORDING' },
        }),
        COUNT_ANSWER_MS,
      );
    } catch (error: unknown) {
      this.logger.warn(
        `What is being recorded could not be counted: ${errorText(error)}`,
      );
      return null;
    }
  }

  private async readRooms(): Promise<Room[] | null> {
    const [key, secret] = this.credentials();
    if (!key || !secret || !this.apiUrl()) return null;
    try {
      return await inTime(this.rooms().listRooms(), ROOMS_ANSWER_MS);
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

  // Deletes the files of some parts. One whose extension the recorder had not
  // said yet is looked for with each.
  private async removeFiles(names: string[]): Promise<void> {
    const files = names.flatMap((name) =>
      path.extname(name)
        ? [name]
        : PART_EXTENSIONS.map((extension) => `${name}${extension}`),
    );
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
   * must not run on, nor leave a file. While another part waits for its own
   * job, one that may be that one's is left: only those that say they write
   * one of the files are stopped. A file the recorder closes after this is
   * left to the nightly clean-up. Never throws.
   */
  private async stopStrayJobs(
    streamId: string,
    files: string[],
  ): Promise<void> {
    try {
      // The jobs first: a part is there before its job is, so one that starts
      // meanwhile is not taken for a stray one.
      const jobs = await this.egress().listEgress({
        roomName: streamId,
        active: true,
      });
      const held = await this.prisma.liveRecordingPart.findMany({
        where: { streamId, status: 'RECORDING', file: { notIn: files } },
        select: { egressId: true },
      });
      const kept = new Set(held.map((part) => part.egressId));
      for (const job of jobs) {
        if (kept.has(job.egressId)) continue;
        if (kept.has(null) && !filesOf(job).some((f) => files.includes(f))) {
          continue;
        }
        await this.stopJob(job.egressId).catch((error: unknown) =>
          this.notStopped(streamId, error),
        );
      }
    } catch (error: unknown) {
      this.logger.warn(
        `Stray recordings of broadcast ${streamId} could not be stopped: ${errorText(error)}`,
      );
    }
    await this.removeFiles(files);
  }

  /**
   * Asks the recorder to keep one picture or sound, as it is sent, in the
   * part's file. A job that answers after its part was given up is stopped at
   * once.
   */
  private async startPart(
    streamId: string,
    track: { sid: string; kind: 'VIDEO' | 'AUDIO' },
    part: { id: string; file: string },
  ): Promise<void> {
    const info = await this.egress().startEgress(
      new StartEgressRequest({
        roomName: streamId,
        source: {
          case: 'media',
          value: new MediaSource(
            track.kind === 'VIDEO'
              ? { video: { case: 'videoTrackId', value: track.sid } }
              : {
                  audio: {
                    routes: [{ match: { case: 'trackId', value: track.sid } }],
                  },
                },
          ),
        },
        encoding: { case: 'preset', value: EncodingOptionsPreset.PASSTHROUGH },
        outputs: [
          new Output({
            config: {
              case: 'file',
              value: new FileOutput({
                filepath: `${RECORDER_FOLDER}/${part.file}`,
                // The recorder would leave a description of the job beside
                // each recording: what it says is asked of the recorder
                // instead.
                disableManifest: true,
              }),
            },
          }),
        ],
      }),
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
   * Opens the recording of a broadcast that has just begun, when recording is
   * on: quick, so the host is told at once whether the broadcast is recorded.
   * However many are being recorded, it is too, unless the disk is nearly
   * full. What is sent to it is then recorded as recordTrack() is told of it.
   * Never throws.
   */
  async place(streamId: string): Promise<RecordingStart> {
    if (!this.isEnabled()) return 'OFF';
    try {
      const full = await this.diskNearlyFull();
      if (full) {
        this.logger.error(
          `Broadcast ${streamId} not recorded: the disk is nearly full`,
        );
      }
      await this.prisma.liveStream.update({
        where: { id: streamId },
        data: full
          ? { recordingStatus: 'FAILED' }
          : { recordingStatus: 'RECORDING', recordingStartedAt: new Date() },
      });
      return full ? 'FAILED' : 'RECORDING';
    } catch (error: unknown) {
      this.logger.error(
        `The recording of broadcast ${streamId} could not be placed: ${errorText(error)}`,
      );
      return 'FAILED';
    }
  }

  /**
   * Starts recording a camera or a microphone that has begun to be sent to a
   * broadcast's room, in a part of its own, when the broadcast is being
   * recorded: the host's, and those of a guest on air whose app told them of
   * the recording. One already being recorded is not recorded twice; one
   * whose recording ended while it is still sent is asked for again, up to
   * TRACK_TRIES_MAX times. Never throws.
   */
  async recordTrack(
    streamId: string,
    profileId: string,
    track: SentTrack,
  ): Promise<void> {
    const kind = RECORDED_KINDS.get(track.source);
    if (!kind || !isTrackId(track.sid) || !this.isEnabled()) return;
    let part: { id: string; file: string } | null;
    try {
      part = await this.placeTrack(streamId, profileId, {
        sid: track.sid,
        kind,
      });
    } catch (error: unknown) {
      this.logger.warn(
        `What is sent to broadcast ${streamId} could not be placed for recording: ${errorText(error)}`,
      );
      return;
    }
    if (!part) return;

    try {
      await this.startPart(streamId, { sid: track.sid, kind }, part);
    } catch (error: unknown) {
      this.logger.error(
        `Recording ${part.file} could not start: ${errorText(error)}`,
      );
      // The recorder may have started the job all the same.
      await this.failPart(part.id).catch(() => undefined);
      await this.stopStrayJobs(streamId, [part.file]);
    }
  }

  // The part a picture or a sound is recorded to, or null when it is not to
  // be recorded.
  private async placeTrack(
    streamId: string,
    profileId: string,
    track: { sid: string; kind: 'VIDEO' | 'AUDIO' },
  ): Promise<{ id: string; file: string } | null> {
    const stream = await this.prisma.liveStream.findUnique({
      where: { id: streamId },
      select: {
        hostId: true,
        status: true,
        recordingStatus: true,
        guests: {
          where: { profileId, status: 'ON_AIR', toldRecorded: true },
          select: { id: true },
        },
      },
    });
    if (stream?.status !== 'LIVE' || stream.recordingStatus !== 'RECORDING') {
      return null;
    }
    const isHost = stream.hostId === profileId;
    if (!isHost && stream.guests.length === 0) return null;
    const guestId = isHost ? null : profileId;
    const own = await this.prisma.liveRecordingPart.findMany({
      where: { streamId, profileId: guestId },
      select: { trackId: true, status: true },
    });
    if (own.length >= PERSON_PARTS_MAX) return null;
    const tries = own.filter((part) => part.trackId === track.sid);
    if (
      tries.length >= TRACK_TRIES_MAX ||
      tries.some((part) => part.status === 'RECORDING') ||
      (await this.diskNearlyFull())
    ) {
      return null;
    }
    // Told of twice at the same moment, both name the same file: one of them
    // is refused by the file's uniqueness.
    return this.prisma.liveRecordingPart.create({
      data: {
        streamId,
        role: isHost ? 'HOST' : 'COHOST',
        profileId: guestId,
        kind: track.kind,
        trackId: track.sid,
        file: partFileName(streamId, guestId, track.sid, tries.length + 1),
      },
      select: { id: true, file: true },
    });
  }

  /**
   * Records what is being sent to a broadcast's room and no part holds: the
   * live service may not have told of it, or the recorder have ended before
   * its time. Never throws.
   */
  private async recordWhatIsMissed(
    streamId: string,
    parts: Pick<Part, 'trackId' | 'status'>[],
  ): Promise<void> {
    const held = new Set(
      parts
        .filter((part) => part.status === 'RECORDING')
        .map((part) => part.trackId),
    );
    try {
      const people = await inTime(
        this.rooms().listParticipants(streamId),
        ROOMS_ANSWER_MS,
      );
      for (const { identity, tracks } of people) {
        for (const track of tracks) {
          if (held.has(track.sid)) continue;
          await this.recordTrack(streamId, identity, track);
        }
      }
    } catch (error: unknown) {
      // A room nobody is in yet, or any more.
      if (alreadyStopped(error)) return;
      this.logger.warn(
        `What is sent to broadcast ${streamId} could not be read: ${errorText(error)}`,
      );
    }
  }

  /**
   * Asks the recorder to finish one guest's parts of a broadcast, when that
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
      for (const part of parts) {
        // Only parts with a job are read. One not stopped leaves the others.
        await this.stopJob(part.egressId as string).catch((error: unknown) =>
          this.notStopped(streamId, error),
        );
      }
    } catch (error: unknown) {
      this.notStopped(streamId, error);
    }
  }

  private notStopped(streamId: string, error: unknown): void {
    this.logger.warn(
      `The recording of broadcast ${streamId} could not be stopped now: ${errorText(error)}`,
    );
  }

  /**
   * Every minute, asks the recorder about each part of each running
   * recording: stops the parts of a broadcast that ended, or of every one
   * when the disk is nearly full or recording is switched off, takes the file
   * of a part that finished, and gives up a part that failed or was lost.
   * While the broadcast goes on, what is sent to it and no part holds is
   * recorded. Once it is over and so are its parts, it is made into its
   * replay, when some part of the host's holds a file. A recording still
   * waiting for its replay with no job kept for it is asked for again.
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
      await this.letGo(now);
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

  /**
   * Stops what is still recorded of a broadcast that counts as not recorded,
   * a guest's for one, and deletes its files: its people were told that it is
   * not recorded. What cannot be stopped now is tried again the next minute.
   */
  private async letGo(now: Date): Promise<void> {
    const parts = await this.prisma.liveRecordingPart.findMany({
      where: { status: 'RECORDING', stream: { recordingStatus: 'FAILED' } },
      select: {
        ...PART_SELECT,
        stream: { select: { id: true, endedAt: true } },
      },
      orderBy: { startedAt: 'asc' },
      take: LET_GO_PAGE,
    });
    for (const { stream, ...part } of parts) {
      try {
        const status = await this.checkPart(stream, part, true, now);
        if (status !== 'RECORDING') await this.removeFiles([part.file]);
      } catch (error: unknown) {
        this.notStopped(stream.id, error);
      }
    }
    await this.clearWhatWasLeft(now);
  }

  /**
   * Of the parts that ended a moment ago, however their broadcast is by now:
   * stops the job of one whose start was given up, which the recorder may
   * have begun later all the same, and deletes the file of one that finished
   * while its broadcast came to count as not recorded. A broadcast that only
   * lost its replay, with something of its host's kept, is left as it is.
   */
  private async clearWhatWasLeft(now: Date): Promise<void> {
    const parts = await this.prisma.liveRecordingPart.findMany({
      where: {
        endedAt: { gt: new Date(now.getTime() - LEFT_LOOKED_FOR_MS) },
        OR: [
          { status: 'FAILED', egressId: null },
          {
            status: 'DONE',
            stream: { recordingStatus: 'FAILED', ...NOTHING_OF_HOST },
          },
        ],
      },
      select: { streamId: true, status: true, file: true },
      orderBy: { endedAt: 'desc' },
      take: LET_GO_PAGE,
    });
    const givenUp = new Map<string, string[]>();
    for (const { streamId, status, file } of parts) {
      if (status === 'DONE') await this.removeFiles([file]);
      else givenUp.set(streamId, [...(givenUp.get(streamId) ?? []), file]);
    }
    for (const [streamId, files] of givenUp) {
      await this.stopStrayJobs(streamId, files);
    }
  }

  // Whether some recording is still running, or waits for its replay.
  private async someUnfinished(): Promise<boolean> {
    const one = await this.prisma.liveStream.findFirst({
      where: {
        OR: [
          { recordingStatus: { in: ['RECORDING', 'PROCESSING'] } },
          {
            recordingStatus: 'FAILED',
            recordingParts: { some: { status: 'RECORDING' } },
          },
        ],
      },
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
            select: PART_SELECT,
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
    for (const part of stream.recordingParts) {
      if (part.status !== 'RECORDING') continue;
      part.status = await this.checkPart(stream, part, over, now);
    }
    if (over) return this.finish(stream.id);
    if (this.nothingOfHost(stream.recordingParts)) {
      // Unless something of theirs has begun to be kept since it was read.
      const { count } = await this.markFailed(stream.id, NOTHING_OF_HOST);
      if (count === 0) return false;
      this.logger.error(
        `Broadcast ${stream.id} is not being recorded: nothing of its host could be`,
      );
      await this.stop(stream.id);
      await this.removeFiles(
        stream.recordingParts
          .filter((part) => part.status === 'DONE')
          .map((part) => part.file),
      );
      return false;
    }
    await this.recordWhatIsMissed(stream.id, stream.recordingParts);
    return false;
  }

  // Whether the recorder took nothing of the host's, asked again and again.
  // The host is told that the broadcast is not recorded when it says so, and
  // must not go on for hours believing that it is.
  private nothingOfHost(parts: Part[]): boolean {
    const ofHost = parts.filter((part) => part.role === 'HOST');
    if (ofHost.some((part) => part.status !== 'FAILED')) return false;
    const tries = new Map<string | null, number>();
    for (const { trackId } of ofHost) {
      tries.set(trackId, (tries.get(trackId) ?? 0) + 1);
    }
    return Math.max(0, ...tries.values()) >= UNRECORDED_TRIES;
  }

  private async checkPart(
    stream: Pick<RunningStream, 'id' | 'endedAt'>,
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
    const giveUp =
      stream.endedAt !== null &&
      now.getTime() - stream.endedAt.getTime() > GIVEN_UP_MS;
    switch (info?.status) {
      case EgressStatus.EGRESS_COMPLETE:
      case EgressStatus.EGRESS_LIMIT_REACHED:
        return this.takePart(part, part.egressId, info, now);
      case EgressStatus.EGRESS_FAILED:
      case EgressStatus.EGRESS_ABORTED:
        this.logger.warn(`Recording ${part.file} failed: ${info.error}`);
        await this.failPart(part.id, { egressId: part.egressId });
        return 'FAILED';
      default:
        // Recording still, closing the file, or not known to the recorder.
        if (giveUp) {
          this.logger.warn(`Recording ${part.file} was never finished`);
          await this.failPart(part.id, { egressId: part.egressId });
          return 'FAILED';
        }
        if (
          stopNow &&
          (info?.status === EgressStatus.EGRESS_STARTING ||
            info?.status === EgressStatus.EGRESS_ACTIVE)
        ) {
          await this.stopJob(part.egressId);
        }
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
    // The name asked for, with what the recorder adds to it.
    const asked = PART_EXTENSIONS.some(
      (extension) => file === `${part.file}${extension}`,
    );
    if (!result || !asked || result.size <= 0n) {
      this.logger.warn(`Recording ${part.file} ended with no usable file`);
      await this.failPart(part.id, { egressId });
      return 'FAILED';
    }
    await this.prisma.liveRecordingPart.updateMany({
      where: { id: part.id, status: 'RECORDING', egressId },
      data: {
        status: 'DONE',
        file,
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
   * A recording that is over, once all its parts are: made into its replay
   * when some part of the host's holds a file, given up otherwise (its other
   * files deleted). It lasts from the first of the host's to the last.
   */
  private async finish(streamId: string): Promise<boolean> {
    const parts = await this.prisma.liveRecordingPart.findMany({
      where: { streamId },
      select: {
        role: true,
        file: true,
        status: true,
        startedAt: true,
        endedAt: true,
        sizeBytes: true,
      },
      orderBy: { startedAt: 'asc' },
    });
    if (parts.some((part) => part.status === 'RECORDING')) return false;
    const done = parts.filter((part) => part.status === 'DONE');
    const [first, ...others] = done.filter((part) => part.role === 'HOST');
    if (!first) {
      const given = await this.markFailed(streamId);
      if (given.count > 0) {
        this.logger.warn(
          `The recording of broadcast ${streamId} has no file of its host`,
        );
        await this.removeFiles(done.map((part) => part.file));
      }
      return false;
    }
    const endsAt = Math.max(
      ...[first, ...others].map((part) => part.endedAt?.getTime() ?? 0),
    );
    const taken = await this.prisma.liveStream.updateMany({
      where: { id: streamId, recordingStatus: 'RECORDING' },
      data: {
        recordingStatus: 'PROCESSING',
        recordingFile: first.file,
        recordingDurationMs: Math.min(
          Math.max(endsAt - first.startedAt.getTime(), 0),
          DURATION_MAX_MS,
        ),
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

  private markFailed(
    streamId: string,
    where: Prisma.LiveStreamWhereInput = {},
  ) {
    return this.prisma.liveStream.updateMany({
      where: { id: streamId, recordingStatus: 'RECORDING', ...where },
      data: { recordingStatus: 'FAILED' },
    });
  }
}
