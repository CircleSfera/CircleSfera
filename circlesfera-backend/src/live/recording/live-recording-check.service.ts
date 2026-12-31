import * as path from 'node:path';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { type LiveRecordingPartStatus, type Prisma } from '@prisma/client';
import { type EgressInfo, EgressStatus } from 'livekit-server-sdk';
import { PrismaService } from '../../prisma/prisma.service.js';
import { LiveReplaysService } from '../../uploads/services/live-replays.service.js';
import { errorText } from '../live-media-answers.js';
import { LiveMediaServer } from '../live-media-server.service.js';
import {
  PART_EXTENSIONS,
  UNRECORDED_TRIES,
} from './live-recording.constants.js';
import { LiveRecordingService } from './live-recording.service.js';
import {
  NOTHING_OF_HOST,
  PART_SELECT,
  type Part,
  type RunningStream,
} from './live-recording-parts.js';

// A part whose job the recorder never answered for after this long.
const START_LOST_MS = 2 * 60 * 1000;
// A part the recorder does not finish, or no longer knows, is given up this
// long after the broadcast ended: a recorder that was stopped at once leaves
// its jobs as if they went on.
const GIVEN_UP_MS = 60 * 60 * 1000;
const POLL_PAGE = 50;
const nsToMs = (ns: bigint): number => Number(ns / 1_000_000n);

// The longest time the database keeps for a recording, over 24 days. A longer
// one is saved whole, as lasting this.
const DURATION_MAX_MS = 2 ** 31 - 1;

// How long what a part may have left behind is looked for once it ended.
const LEFT_LOOKED_FOR_MS = 10 * 60 * 1000;

// How many parts of broadcasts not recorded any more are let go a minute.
const LET_GO_PAGE = 200;

// Looks every minute at what is being recorded: takes what the recorder finished,
// gives up what it lost, and hands an ended broadcast to its replay.
@Injectable()
export class LiveRecordingCheckService {
  private readonly logger = new Logger(LiveRecordingCheckService.name);

  // One check at a time on this server: a slow recorder must not make the
  // minute's checks overlap.
  private checking = false;

  constructor(
    private readonly server: LiveMediaServer,
    private readonly recording: LiveRecordingService,
    private readonly prisma: PrismaService,
    private readonly replays: LiveReplaysService,
  ) {}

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
      if (!this.recording.isEnabled() && !(await this.someUnfinished()))
        return 0;
      const diskNearlyFull = await this.recording.diskNearlyFull();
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
        if (status !== 'RECORDING')
          await this.recording.removeFiles([part.file]);
      } catch (error: unknown) {
        this.recording.notStopped(stream.id, error);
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
      if (status === 'DONE') await this.recording.removeFiles([file]);
      else givenUp.set(streamId, [...(givenUp.get(streamId) ?? []), file]);
    }
    for (const [streamId, files] of givenUp) {
      await this.recording.stopStrayJobs(streamId, files);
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
      stream.status === 'ENDED' ||
      diskNearlyFull ||
      !this.recording.isEnabled();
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
      await this.recording.stop(stream.id);
      await this.recording.removeFiles(
        stream.recordingParts
          .filter((part) => part.status === 'DONE')
          .map((part) => part.file),
      );
      return false;
    }
    await this.recording.recordWhatIsMissed(stream.id, stream.recordingParts);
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
        const given = await this.recording.failPart(part.id, {
          egressId: null,
        });
        if (given.count > 0) {
          await this.recording.stopStrayJobs(stream.id, [part.file]);
          return 'FAILED';
        }
      }
      return 'RECORDING';
    }
    const [info] = await this.server
      .egress()
      .listEgress({ egressId: part.egressId });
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
        await this.recording.failPart(part.id, { egressId: part.egressId });
        return 'FAILED';
      default:
        // Recording still, closing the file, or not known to the recorder.
        if (giveUp) {
          this.logger.warn(`Recording ${part.file} was never finished`);
          await this.recording.failPart(part.id, { egressId: part.egressId });
          return 'FAILED';
        }
        if (
          stopNow &&
          (info?.status === EgressStatus.EGRESS_STARTING ||
            info?.status === EgressStatus.EGRESS_ACTIVE)
        ) {
          await this.recording.stopJob(part.egressId);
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
      await this.recording.failPart(part.id, { egressId });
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
        await this.recording.removeFiles(done.map((part) => part.file));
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
