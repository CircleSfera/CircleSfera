import * as fs from 'node:fs';
import * as path from 'node:path';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type LiveRecordingRole } from '@prisma/client';
import {
  type EgressInfo,
  EncodingOptionsPreset,
  FileOutput,
  MediaSource,
  Output,
  StartEgressRequest,
  TrackSource,
} from 'livekit-server-sdk';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  alreadyStopped,
  errorText,
  inTime,
  ROOMS_ANSWER_MS,
} from '../live-media-answers.js';
import { LiveMediaServer } from '../live-media-server.service.js';
import {
  isTrackId,
  PART_EXTENSIONS,
  PERSON_PARTS_MAX,
  partFileName,
  RECORDER_FOLDER,
  RECORDING_FREE_DISK_SHARE,
  recordingsFolder,
  TRACK_TRIES_MAX,
} from './live-recording.constants.js';
import { type Part } from './live-recording-parts.js';

// How long the count of what is being recorded may take.
const COUNT_ANSWER_MS = 3000;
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

  constructor(
    private readonly server: LiveMediaServer,
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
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
    return ![
      this.server.apiUrl(),
      this.config.get<string>('LIVEKIT_URL') ?? '',
    ].some((url) => hosted.test(url));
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

  // Stops one job; one already ending or over counts as stopped.
  async stopJob(egressId: string): Promise<void> {
    try {
      await this.server.egress().stopEgress(egressId);
    } catch (error: unknown) {
      if (!alreadyStopped(error)) throw error;
    }
  }

  // Deletes the files of some parts. One whose extension the recorder had not
  // said yet is looked for with each.
  async removeFiles(names: string[]): Promise<void> {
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
  async stopStrayJobs(streamId: string, files: string[]): Promise<void> {
    try {
      // The jobs first: a part is there before its job is, so one that starts
      // meanwhile is not taken for a stray one.
      const jobs = await this.server.egress().listEgress({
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
    const info = await this.server.egress().startEgress(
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
  async recordWhatIsMissed(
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
        this.server.rooms().listParticipants(streamId),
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
   * that ended. The recorder closes the files; the check of every minute
   * takes them from there. Never throws: a part not stopped now is stopped
   * by that check.
   */
  async stop(streamId: string): Promise<void> {
    await this.stopParts(streamId);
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

  notStopped(streamId: string, error: unknown): void {
    this.logger.warn(
      `The recording of broadcast ${streamId} could not be stopped now: ${errorText(error)}`,
    );
  }

  failPart(partId: string, where: { egressId?: string | null } = {}) {
    return this.prisma.liveRecordingPart.updateMany({
      where: { id: partId, status: 'RECORDING', ...where },
      data: { status: 'FAILED', endedAt: new Date() },
    });
  }
}
