import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { LIVE_GUESTS_MAX } from '@circlesfera/shared';
import { Injectable, Logger } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import {
  RefusedFileError,
  runFfmpeg,
  screenshotArgs,
  stretchesOf,
  withTimeout,
} from '../../common/media/ffmpeg-runner.js';
import {
  isPartFile,
  REPLAY_BEING_MADE_FILE,
  REPLAY_FREE_DISK_SHARE,
  recordingsFolder,
} from '../../live/recording/live-recording.constants.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { StoredFilesService } from '../services/stored-files.service.js';

/** The shortest time a replay is given to be made. */
const REPLAY_MIN_MS = 10 * 60 * 1000;

/**
 * The most a replay takes, by its length: the ceilings of its picture and
 * its sound (1296 kbps, as encoded below) and what the pieces add, 1400 kbps
 * in all; twice, as it is kept in pieces and as one video.
 */
const REPLAY_BYTES_PER_MS = 350;

/**
 * A picture that does not come for longer than this is a camera turned off,
 * or a connection lost: nothing is seen meanwhile. For less, the last one
 * stays.
 */
const PICTURE_PAUSE_SEC = 1.5;

/** How many times a source comes and goes at most, for the converter. */
const SHOWN_MAX = 300;

/**
 * A silence longer than this is given to the converter as a sound. It would
 * otherwise hold the whole of it in memory, over a gigabyte for each hour a
 * microphone is off.
 */
const SILENCE_MS = 30_000;

/** How long the file of silence is, laid as many times as it is needed. */
const SILENT_FILE_MS = 10 * 60 * 1000;

/**
 * How many guests a replay has at most, in all of the broadcast: the converter
 * keeps some pictures of each in memory, and works beside the rest of the app.
 */
const REPLAY_GUESTS_MAX = 20;

/**
 * A guest whose camera and microphone stop for longer than this left the
 * broadcast: they lose their place on the screen until they come back.
 */
const GUEST_AWAY_MS = 15_000;

/**
 * The replay of a broadcast, kept small: one 720p rendition, quality-based
 * (CRF 26) as a talking head moves little, with a ceiling for the moments
 * that move more; preset medium, as the server's processors are shared;
 * two threads, so one replay never takes the whole server; 4-second pieces
 * on 2-second key frames. Post videos keep their own settings.
 */
function encodeArgs(outputDir: string, playlist: string): string[] {
  return [
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-profile:v',
    'main',
    '-pix_fmt',
    'yuv420p',
    '-crf',
    '26',
    '-maxrate',
    '1200k',
    '-bufsize',
    '2400k',
    '-g',
    '60',
    '-keyint_min',
    '60',
    '-sc_threshold',
    '0',
    '-threads',
    '2',
    '-c:a',
    'aac',
    '-b:a',
    '96k',
    '-ar',
    '48000',
    '-f',
    'hls',
    '-hls_time',
    '4',
    '-hls_playlist_type',
    'vod',
    '-hls_segment_filename',
    path.join(outputDir, '720p_%03d.ts'),
    playlist,
  ];
}

/** A stretch of the replay, in milliseconds from its start. */
interface Stretch {
  fromMs: number;
  toMs: number;
}

/**
 * The files of one person's picture, or of their sound, one after another:
 * a list the converter reads as one file. When the first begins in the
 * replay, and when something comes from them.
 */
export interface ReplaySource {
  list: string;
  fromMs: number;
  shown: Stretch[];
}

/** What was recorded of a person. */
export interface ReplayPerson {
  pictures: ReplaySource[];
  sounds: ReplaySource[];
}

/**
 * Each time a guest was on air: how long after the replay's start they came
 * and for how long they stayed, and their column of the lower half, counted
 * from 0: their place, from the left, among those on with them. With no
 * column they have no picture, and are only heard.
 */
export interface GuestStay {
  offsetMs: number;
  durationMs: number;
  column: number | null;
}

/** A guest, with all that was recorded of them and when they were on air. */
export interface ReplayGuest extends ReplayPerson {
  stays: GuestStay[];
}

/** When a guest was on air, before they are given a column. */
export interface GuestPartTiming {
  offsetMs: number;
  durationMs: number;
  profileId: string;
}

/**
 * Gives each guest part a column of the lower half, at most `columnsMax`:
 * a guest keeps the column they had when it is free again, and otherwise
 * takes the first column free when they begin. As no more guests are on air
 * at once than there are columns, every part finds one; a part that does
 * not (its times overlapping beyond them) is left out, as null.
 */
export function placeInColumns(
  parts: GuestPartTiming[],
  columnsMax: number = LIVE_GUESTS_MAX,
): (number | null)[] {
  const freeFrom: number[] = [];
  const lastColumn = new Map<string, number>();
  const placed: (number | null)[] = parts.map(() => null);
  const order = parts
    .map((part, index) => ({ part, index }))
    .sort((a, b) => a.part.offsetMs - b.part.offsetMs || a.index - b.index);
  for (const { part, index } of order) {
    const free = (column: number): boolean =>
      (freeFrom[column] ?? Number.NEGATIVE_INFINITY) <= part.offsetMs;
    const kept = lastColumn.get(part.profileId);
    let column: number | null = kept !== undefined && free(kept) ? kept : null;
    for (let c = 0; column === null && c < columnsMax; c++) {
      if (free(c)) column = c;
    }
    if (column === null) continue;
    freeFrom[column] = part.offsetMs + part.durationMs;
    lastColumn.set(part.profileId, column);
    placed[index] = column;
  }
  return placed;
}

const FULL_WIDTH = 720;
const FULL_HEIGHT = 1280;
const HALF_HEIGHT = 640;

// One tile of the upright screen: the picture filled to the width given and
// half the height, its edges cut.
const tile = (width: number): string =>
  `scale=${width}:${HALF_HEIGHT}:force_original_aspect_ratio=increase,crop=${width}:${HALF_HEIGHT},setsar=1`;

/**
 * A stretch of the replay with the same guests on air throughout: from one
 * moment to another, and the guests' stays on in it, by their index, from the
 * left to the right.
 */
export interface GuestPeriod extends Stretch {
  parts: number[];
}

/**
 * The stretches of a replay with some guest to be seen, in order: a new one
 * begins each time one goes on or leaves. While none is on there is no
 * stretch, and a guest with no picture has no part in them.
 */
export function guestPeriods(parts: GuestStay[]): GuestPeriod[] {
  const seen = parts.flatMap(({ offsetMs, durationMs, column }, index) =>
    column === null
      ? []
      : [
          {
            index,
            column,
            from: offsetMs,
            to: offsetMs + durationMs,
          },
        ],
  );
  const moments = [
    ...new Set(seen.flatMap((part) => [part.from, part.to])),
  ].sort((a, b) => a - b);
  const periods: GuestPeriod[] = [];
  moments.forEach((fromMs, at) => {
    const on = seen
      .filter((part) => part.from <= fromMs && part.to > fromMs)
      .sort((a, b) => a.column - b.column);
    if (on.length === 0) return;
    periods.push({
      fromMs,
      // Someone is on past this moment, so it is not the last one.
      toMs: moments[at + 1],
      parts: on.map(({ index }) => index),
    });
  });
  return periods;
}

const seconds = (ms: number): string => (ms / 1000).toFixed(3);

// Whether a moment is within some of the given stretches, as the converter
// reads it.
const within = (stretches: Stretch[]): string =>
  stretches
    .map(
      ({ fromMs, toMs }) => `gte(t,${seconds(fromMs)})*lt(t,${seconds(toMs)})`,
    )
    .join('+') || '0';

// The filter option that applies a filter only within every one of the given
// sets of stretches.
const during = (...sets: Stretch[][]): string =>
  `enable='${sets.map((set) => (sets.length > 1 ? `(${within(set)})` : within(set))).join('*')}'`;

/**
 * The replay of a broadcast, laid out as it was at each moment: the host alone
 * fills the screen; while guests are on, the host has the upper half and those
 * on share the width of the lower half. Each picture and sound is placed at
 * the moment it began; while a camera is off, its place is black. The sound of
 * everyone is mixed at its own level.
 *
 * The bottom layer is black, as long as the replay, with the host's picture
 * over it; while guests are on, its lower half is painted black, each guest's
 * tile is laid over it, and the host's own half over the upper half.
 *
 * What is to be done with each picture and sound is answered apart, as
 * `graph`, to be written in `graphFile`: that of a long live is longer than
 * what a program may be told when it is started.
 */
export function composeArgs(
  host: ReplayPerson,
  guests: ReplayGuest[],
  lastsMs: number,
  {
    graphFile,
    outputDir,
    playlist,
  }: { graphFile: string; outputDir: string; playlist: string },
): { args: string[]; graph: string } {
  const stays = guests.flatMap((guest, index) =>
    guest.stays.map((stay) => ({ ...stay, guest: index })),
  );
  const periods = guestPeriods(stays);
  const inputs: string[] = [];
  const graph: string[] = [];
  // One more file for the converter to read, by one thread: left to itself,
  // the program starts one for each processor and file, and each keeps
  // pictures of its own, which with many guests took more than half of the
  // server's memory. A picture changes size as whoever sends it has more or
  // less of a connection, or turns the phone, so nothing is to be set up again
  // when it does.
  const read = ({ list }: ReplaySource): number => {
    const at = inputs.filter((arg) => arg === '-i').length;
    inputs.push('-threads', '1', '-reinit_filter', '0');
    inputs.push('-f', 'concat', '-safe', '0', '-i', list);
    return at;
  };
  // A picture as it is sent, made upright and always of one size, at the
  // moment it came. Each is laid until the next one comes, so none is made
  // twice.
  const upright = (source: ReplaySource): string =>
    `[${read(source)}:v]setpts=PTS-STARTPTS+${seconds(source.fromMs)}/TB,scale=${FULL_WIDTH}:${FULL_HEIGHT}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${FULL_WIDTH}:${FULL_HEIGHT}:(ow-iw)/2:(oh-ih)/2:eval=frame,setsar=1`;

  let layers = 0;
  let below = 'black';
  const lay = (picture: string, x: number, y: number, when: string) => {
    layers += 1;
    graph.push(
      `[${below}][${picture}]overlay=x=${x}:y=${y}:eof_action=pass:repeatlast=0:${when}[layer${layers}]`,
    );
    below = `layer${layers}`;
  };

  graph.push(
    `color=c=black:s=${FULL_WIDTH}x${FULL_HEIGHT}:r=30:d=${seconds(lastsMs)},format=yuv420p,setsar=1[black]`,
  );
  host.pictures.forEach((source, n) => {
    graph.push(`${upright(source)}[h${n}]`);
    lay(`h${n}`, 0, 0, during(source.shown));
  });
  if (periods.length > 0) {
    graph.push(
      `[${below}]split=2[whole][half]`,
      `[whole]drawbox=x=0:y=${HALF_HEIGHT}:w=${FULL_WIDTH}:h=${HALF_HEIGHT}:color=black:t=fill:${during(periods)}[alone]`,
      `[half]${tile(FULL_WIDTH)}[top]`,
    );
    below = 'alone';
  }
  guests.forEach((guest, index) => {
    // A guest's tile is as wide, and where, as those on with them leave it:
    // one tile for each of those, shown in its own stretches.
    const tiles = new Map<
      string,
      { width: number; x: number; periods: GuestPeriod[] }
    >();
    for (const period of periods) {
      const place = period.parts.findIndex((at) => stays[at].guest === index);
      if (place === -1) continue;
      // Even, as the encoder needs.
      const width = Math.floor(FULL_WIDTH / period.parts.length / 2) * 2;
      const x = place * width;
      const key = `${width}@${x}`;
      const shown = tiles.get(key) ?? { width, x, periods: [] };
      shown.periods.push(period);
      tiles.set(key, shown);
    }
    if (tiles.size === 0) return;
    const views = [...tiles.values()];
    guest.pictures.forEach((source, n) => {
      const name = `g${index}_${n}`;
      graph.push(
        `${upright(source)},split=${views.length}${views.map((_, view) => `[${name}_${view}]`).join('')}`,
      );
      views.forEach(({ width, x, periods: shown }, view) => {
        graph.push(`[${name}_${view}]${tile(width)}[t${name}_${view}]`);
        lay(`t${name}_${view}`, x, HALF_HEIGHT, during(shown, source.shown));
      });
    });
  });
  if (periods.length > 0) lay('top', 0, 0, during(periods));
  graph.push(`[${below}]format=yuv420p[v]`);

  const sounds = [host, ...guests].flatMap((person) => person.sounds);
  if (sounds.length > 0) {
    // Silence first, as long as the replay: the mix lasts as long as it. Where
    // a sound stops for a while, silence takes its place, or what comes after
    // would be heard too soon.
    graph.push(`anullsrc=r=48000:cl=stereo:d=${seconds(lastsMs)}[silence]`);
    const heard = sounds.map((source, n) => {
      graph.push(
        `[${read(source)}:a]asetpts=PTS-STARTPTS,aresample=48000:async=1,aformat=channel_layouts=stereo,adelay=${Math.round(source.fromMs)}:all=1[a${n}]`,
      );
      return `[a${n}]`;
    });
    graph.push(
      `[silence]${heard.join('')}amix=inputs=${sounds.length + 1}:duration=first:normalize=0[a]`,
    );
  }
  const args = [
    ...inputs,
    '-y',
    '-filter_complex_threads',
    '2',
    '-/filter_complex',
    graphFile,
    '-map',
    '[v]',
    ...(sounds.length > 0 ? ['-map', '[a]'] : []),
    '-t',
    seconds(lastsMs),
    ...encodeArgs(outputDir, playlist),
  ];
  return { args, graph: graph.join(';\n') };
}

/** A file of the recorder, with when it holds something, as real time. */
interface RecordedFile {
  // Whose it is: null for the host.
  profileId: string | null;
  kind: 'VIDEO' | 'AUDIO';
  file: string;
  // When its own time counts from, and when it holds something.
  zeroMs: number;
  shown: Stretch[];
}

const begins = (file: RecordedFile): number => file.shown[0].fromMs;
const ends = (file: RecordedFile): number =>
  file.shown[file.shown.length - 1].toMs;

/**
 * The text of a list of files the converter reads as one, each beginning when
 * it did. One still going on when the next begins is cut there. With a file of
 * silence, a long one between two of them is made of it.
 */
export function listOf(
  files: Pick<RecordedFile, 'file' | 'zeroMs' | 'shown'>[],
  silentFile?: string,
): string {
  const lines = ['ffconcat version 1.0'];
  const add = (file: string) =>
    lines.push(`file '${file.replaceAll("'", "'\\''")}'`);
  files.forEach((file, index) => {
    add(file.file);
    const next = files[index + 1];
    if (!next) return;
    const from = file.shown[0].fromMs;
    const to = file.shown[file.shown.length - 1].toMs;
    const until = next.shown[0].fromMs;
    if (to > until) lines.push(`outpoint ${seconds(until - file.zeroMs)}`);
    if (!silentFile || until - to <= SILENCE_MS) {
      lines.push(`duration ${seconds(until - from)}`);
      return;
    }
    lines.push(`duration ${seconds(to - from)}`);
    for (let left = until - to; left > 0; left -= SILENT_FILE_MS) {
      const lasts = seconds(Math.min(left, SILENT_FILE_MS));
      add(silentFile);
      lines.push(`outpoint ${lasts}`, `duration ${lasts}`);
    }
  });
  return `${lines.join('\n')}\n`;
}

/** While a replay is made: where to work, and when to stop. */
interface Making {
  work: string;
  signal: AbortSignal;
}

/** A part of a recording, its file named by its whole path. */
interface RecordedPart {
  role: string;
  kind: string | null;
  file: string;
  startedAt: Date;
  endedAt: Date | null;
  profileId: string | null;
}

/** A guest while they were on air: all they sent, until they left. */
interface GuestTurn {
  profileId: string;
  fromMs: number;
  toMs: number;
  files: RecordedFile[];
}

/** Each time each guest was on air, by what was recorded of them. */
function guestTurns(files: RecordedFile[]): GuestTurn[] {
  const turns: GuestTurn[] = [];
  const latest = new Map<string, GuestTurn>();
  for (const file of files.toSorted((a, b) => begins(a) - begins(b))) {
    const { profileId } = file;
    if (profileId === null) continue;
    const turn = latest.get(profileId);
    if (turn && begins(file) - turn.toMs <= GUEST_AWAY_MS) {
      turn.files.push(file);
      turn.toMs = Math.max(turn.toMs, ends(file));
      continue;
    }
    const next = {
      profileId,
      fromMs: begins(file),
      toMs: ends(file),
      files: [file],
    };
    latest.set(profileId, next);
    turns.push(next);
  }
  return turns;
}

/**
 * Stretches in order, those that touch made one; and, when there are more than
 * the converter is given, the shortest pauses between them passed over.
 */
function joined(stretches: Stretch[]): Stretch[] {
  for (let pauseMs = 0; ; pauseMs = pauseMs * 2 + 1000) {
    const made: Stretch[] = [];
    for (const { fromMs, toMs } of stretches.toSorted(
      (a, b) => a.fromMs - b.fromMs,
    )) {
      const last = made.at(-1);
      if (last && fromMs - last.toMs <= pauseMs) {
        last.toMs = Math.max(last.toMs, toMs);
      } else made.push({ fromMs, toMs });
    }
    if (made.length <= SHOWN_MAX) return made;
  }
}

/**
 * The moment of the replay its cover is taken from: a tenth into what is seen
 * of the host, or of the replay when they never are.
 */
function momentSeen(host: ReplayPerson, lastsMs: number): number {
  const seen = joined(host.pictures.flatMap(({ shown }) => shown));
  const length = ({ fromMs, toMs }: Stretch) => toMs - fromMs;
  let left = seen.reduce((sum, stretch) => sum + length(stretch), 0) / 10;
  for (const stretch of seen) {
    if (left < length(stretch)) return stretch.fromMs + left;
    left -= length(stretch);
  }
  return lastsMs / 10;
}

/**
 * Makes the replay of a recorded broadcast: its picture and its stream in a
 * folder of the uploads, as any video's, recorded as the host's own. The
 * recorder leaves each camera and each microphone in files of their own; they
 * are put together here, each at the moment it was sent.
 * The recorder's files are deleted once the replay is saved; a replay that
 * cannot be made keeps them, for another try, until the nightly clean-up.
 */
@Injectable()
export class LiveReplayMaker {
  private readonly logger = new Logger(LiveReplayMaker.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storedFiles: StoredFilesService,
  ) {}

  /**
   * Whether the disk has room for the replay of a broadcast at its largest,
   * leaving free the share always kept. What cannot be read counts as room:
   * make() says what is wrong with it.
   */
  async hasRoom(streamId: string | undefined): Promise<boolean> {
    if (!streamId) return true;
    try {
      const stream = await this.prisma.liveStream.findUnique({
        where: { id: streamId },
        select: { recordingDurationMs: true },
      });
      const largest = (stream?.recordingDurationMs ?? 0) * REPLAY_BYTES_PER_MS;
      const disk = await fs.promises.statfs(
        path.join(process.cwd(), 'uploads'),
      );
      const kept = disk.blocks * REPLAY_FREE_DISK_SHARE;
      return (disk.bavail - kept) * disk.bsize > largest;
    } catch {
      return true;
    }
  }

  /**
   * Makes the replay of a broadcast, without the files that are damaged. One
   * that cannot be read for another reason stops it, for another try, but on
   * the last one: then it is made without that file too.
   */
  async make(
    streamId: string | undefined,
    { lastTry = false }: { lastTry?: boolean } = {},
  ): Promise<void> {
    if (!streamId) {
      throw new UnrecoverableError('Missing broadcast for its replay');
    }
    const stream = await this.prisma.liveStream.findUnique({
      where: { id: streamId },
      select: {
        id: true,
        hostId: true,
        recordingStatus: true,
        recordingFile: true,
        recordingDurationMs: true,
        recordingParts: {
          where: { status: 'DONE', kind: { not: null } },
          select: {
            role: true,
            kind: true,
            file: true,
            startedAt: true,
            endedAt: true,
            profileId: true,
          },
          orderBy: { startedAt: 'asc' },
        },
      },
    });
    // Deleted meanwhile, or already made: nothing to do.
    if (stream?.recordingStatus !== 'PROCESSING' || !stream.recordingFile) {
      return;
    }
    const parts = this.filesOf(stream.id, stream.recordingParts);
    if (!parts.some((part) => part.role === 'HOST')) {
      throw new UnrecoverableError(
        `The recording of broadcast ${stream.id} is not in the recorder's folder`,
      );
    }

    // A folder named as a video's stream folder, so that media access and
    // the deletion of the replay treat it as one.
    const baseName = randomUUID();
    const outputDir = path.join(process.cwd(), 'uploads', baseName);
    // The same as one video, beside the folder, as every video has one: what
    // is downloaded, and played where the pieces cannot be.
    const video = `${outputDir}.mp4`;
    await fs.promises.mkdir(outputDir, { recursive: true });
    let keepOutput = false;
    // The files left out of the replay: kept, not deleted with the others.
    const leftOut = new Set<string>();
    // Where what the converter is told to do is written.
    const work = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'live-replay-'),
    );
    const mark = path.join(outputDir, REPLAY_BEING_MADE_FILE);
    try {
      // A try cut short by a server that stops deletes nothing: this says
      // whose the folder was to whoever clears it.
      await fs.promises.writeFile(mark, stream.id);
      // Up to twice the recording's length: the replay is encoded again.
      const limitMs = Math.max(
        REPLAY_MIN_MS,
        2 * (stream.recordingDurationMs ?? 0),
      );
      await withTimeout(
        limitMs,
        `The replay of broadcast ${stream.id} timed out`,
        async (signal) => {
          const files = await this.readFiles(
            parts,
            { lastTry, signal },
            leftOut,
          );
          const { host, guests, lastsMs } = await this.layOut(
            files,
            parts,
            { work, signal },
            leftOut,
          );
          const playlist = path.join(outputDir, 'master.m3u8');
          const graphFile = path.join(work, 'graph.txt');
          const { args, graph } = composeArgs(host, guests, lastsMs, {
            graphFile,
            outputDir,
            playlist,
          });
          await fs.promises.writeFile(graphFile, graph);
          await runFfmpeg(args, { signal });
          // Nothing is encoded again. It leaves the folder once it is whole.
          const whole = path.join(outputDir, 'whole.mp4');
          await runFfmpeg(
            [
              '-y',
              '-i',
              playlist,
              '-map',
              '0',
              '-c',
              'copy',
              '-movflags',
              '+faststart',
              whole,
            ],
            { signal },
          );
          await fs.promises.rename(whole, video);
          // Of the replay itself, while the host is seen.
          await runFfmpeg(
            screenshotArgs(
              playlist,
              momentSeen(host, lastsMs) / 1000,
              540,
              path.join(outputDir, 'thumb.jpg'),
            ),
            { signal },
          );
        },
      );

      // Kept on this server, as the recorder's file was.
      const replayUrl = `/uploads/${baseName}/master.m3u8`;
      const thumbnailUrl = `/uploads/${baseName}/thumb.jpg`;

      // Saved only if the recording still waits for this very file. The
      // folder is recorded under the name of the video it stands for, as
      // every stream folder is checked by it.
      const written = await this.prisma.$transaction(async (tx) => {
        const changed = await tx.liveStream.updateMany({
          where: {
            id: stream.id,
            recordingStatus: 'PROCESSING',
            recordingFile: stream.recordingFile,
          },
          data: {
            recordingStatus: 'READY',
            replayUrl,
            thumbnailUrl,
            recordingFile: null,
          },
        });
        if (changed.count > 0) {
          await this.storedFiles.record(
            [`/uploads/${baseName}.mp4`],
            { profileId: stream.hostId },
            tx,
          );
        }
        return changed.count;
      });
      keepOutput = written > 0;
      if (!keepOutput) return;
      // Left there, it is taken away with the folder kept.
      await fs.promises.rm(mark, { force: true }).catch(() => undefined);
    } finally {
      await fs.promises
        .rm(work, { recursive: true, force: true })
        .catch(() => undefined);
      if (!keepOutput) {
        for (const left of [video, outputDir]) {
          await fs.promises
            .rm(left, { recursive: true, force: true })
            .catch(() => undefined);
        }
      }
    }

    const used = parts
      .map(({ file }) => file)
      .filter((file) => !leftOut.has(file));
    for (const file of used) {
      await fs.promises
        .rm(file, { force: true })
        .catch((error: unknown) =>
          this.logger.warn(
            `The recorder's file ${path.basename(file)} is left for the nightly clean-up: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
    }
    this.logger.log(`Replay made for broadcast ${stream.id}`);
  }

  /**
   * The files of a broadcast, in the recorder's folder. Only those named as
   * the recorder was asked to write them; one missing is left out.
   */
  private filesOf(streamId: string, parts: RecordedPart[]): RecordedPart[] {
    return parts.flatMap((part) => {
      if (!isPartFile(streamId, part.file)) return [];
      const file = path.join(recordingsFolder(), part.file);
      if (fs.existsSync(file)) return [{ ...part, file }];
      this.logger.warn(
        `The recording ${part.file} is not in the recorder's folder: left out`,
      );
      return [];
    });
  }

  /**
   * Reads when each file holds something. The recorder says when it began to
   * listen, and the file how long after that something came. One with nothing
   * in it is nothing of the replay. Nor is one that is damaged, or that no
   * try could read, which is kept, added to `leftOut`: the others are worth a
   * replay.
   */
  private async readFiles(
    parts: RecordedPart[],
    { lastTry, signal }: { lastTry: boolean; signal: AbortSignal },
    leftOut: Set<string>,
  ): Promise<RecordedFile[]> {
    const files: RecordedFile[] = [];
    for (const part of parts) {
      const kind = part.kind === 'VIDEO' ? 'VIDEO' : 'AUDIO';
      const zeroMs = part.startedAt.getTime();
      const stretches = await stretchesOf(part.file, PICTURE_PAUSE_SEC, {
        signal,
      }).catch((error: unknown) => {
        // Out of time, or something else than the file: it may be read the
        // next time.
        const damaged = error instanceof RefusedFileError;
        if (signal.aborted || !(damaged || lastTry)) throw error;
        this.logger.warn(
          `The recording ${path.basename(part.file)} cannot be read: left out`,
        );
        leftOut.add(part.file);
        return [];
      });
      if (stretches.length === 0) continue;
      files.push({
        profileId: part.role === 'HOST' ? null : part.profileId,
        kind,
        file: part.file,
        zeroMs,
        shown: stretches.map(({ from, to }) => ({
          fromMs: zeroMs + from * 1000,
          toMs: zeroMs + to * 1000,
        })),
      });
    }
    return files;
  }

  /**
   * Places everyone in the replay, which goes from the first thing recorded
   * to the last while the host was there, silent and with no camera as they
   * may be. A guest who left and came back is placed for each time, in a
   * column of the lower half when they were seen. One that finds no column is
   * left out of the replay, as are the guests past the most it has, and their
   * files added to `leftOut`: they are not deleted with the others, and the
   * nightly clean-up takes them later.
   */
  private async layOut(
    files: RecordedFile[],
    parts: RecordedPart[],
    making: Making,
    leftOut: Set<string>,
  ): Promise<{ host: ReplayPerson; guests: ReplayGuest[]; lastsMs: number }> {
    const ofHost = files.filter((file) => file.profileId === null);
    if (ofHost.length === 0) {
      throw new UnrecoverableError('Nothing was recorded of the host');
    }
    const startMs = Math.min(...files.map(begins));
    const hostThereMs = Math.max(
      ...parts
        .filter((part) => part.role === 'HOST')
        .map((part) => part.endedAt?.getTime() ?? 0),
    );
    const lastsMs =
      Math.max(
        ...ofHost.map(ends),
        Math.min(hostThereMs, Math.max(...files.map(ends))),
      ) - startMs;
    const host = await this.personOf(ofHost, startMs, making, 'host');

    const turns = guestTurns(files);
    const seen = turns.filter((turn) =>
      turn.files.some((file) => file.kind === 'VIDEO'),
    );
    const columns = new Map(
      placeInColumns(
        seen.map(({ profileId, fromMs, toMs }) => ({
          profileId,
          offsetMs: fromMs,
          durationMs: toMs - fromMs,
        })),
      ).map((column, index) => [seen[index], column]),
    );
    const people = new Map<
      string,
      { files: RecordedFile[]; stays: GuestStay[] }
    >();
    for (const turn of turns) {
      const column = columns.get(turn) ?? null;
      const known = people.get(turn.profileId);
      if (
        (column === null && columns.has(turn)) ||
        (!known && people.size >= REPLAY_GUESTS_MAX)
      ) {
        this.logger.warn(
          'There were more guests than the replay shows: one left out, their files kept',
        );
        for (const { file } of turn.files) leftOut.add(file);
        continue;
      }
      const person = known ?? { files: [], stays: [] };
      person.files.push(...turn.files);
      person.stays.push({
        offsetMs: turn.fromMs - startMs,
        durationMs: turn.toMs - turn.fromMs,
        column,
      });
      people.set(turn.profileId, person);
    }
    const guests: ReplayGuest[] = [];
    for (const { files: sent, stays } of people.values()) {
      const name = `guest${guests.length}`;
      guests.push({
        ...(await this.personOf(sent, startMs, making, name)),
        stays,
      });
    }
    return { host, guests, lastsMs };
  }

  // A person's pictures and sounds, each one after another in a list. Those
  // sent in another format go in a list of their own: the converter reads one
  // format in each.
  private async personOf(
    files: RecordedFile[],
    startMs: number,
    making: Making,
    name: string,
  ): Promise<ReplayPerson> {
    const person: ReplayPerson = { pictures: [], sounds: [] };
    const groups = new Map<string, RecordedFile[]>();
    for (const file of files.toSorted((a, b) => begins(a) - begins(b))) {
      const format = `${file.kind}${path.extname(file.file)}`;
      groups.set(format, [...(groups.get(format) ?? []), file]);
    }
    for (const [format, group] of groups) {
      // Two that begin at the same moment: the later one stands for both.
      const inOrder = group.filter(
        (file, index) =>
          index === group.length - 1 ||
          seconds(begins(group[index + 1]) - begins(file)) !== seconds(0),
      );
      const list = path.join(making.work, `${name}-${format}.txt`);
      const read =
        inOrder[0].kind === 'VIDEO'
          ? inOrder
          : await this.withoutSilences(inOrder, making, name);
      const silences =
        inOrder[0].kind === 'AUDIO' &&
        read.some(
          (file, at) =>
            at > 0 && begins(file) - ends(read[at - 1]) > SILENCE_MS,
        );
      await fs.promises.writeFile(
        list,
        listOf(read, silences ? await this.silentFile(making) : undefined),
      );
      const source = {
        list,
        fromMs: begins(inOrder[0]) - startMs,
        shown: joined(
          inOrder.flatMap((file) =>
            file.shown.map(({ fromMs, toMs }) => ({
              fromMs: fromMs - startMs,
              toMs: toMs - startMs,
            })),
          ),
        ),
      };
      (inOrder[0].kind === 'VIDEO' ? person.pictures : person.sounds).push(
        source,
      );
    }
    return person;
  }

  // The files of a sound, one that stops for long cut in what is heard of it,
  // with nothing encoded again.
  private async withoutSilences(
    files: RecordedFile[],
    { work, signal }: Making,
    name: string,
  ): Promise<RecordedFile[]> {
    const heard: RecordedFile[] = [];
    for (const file of files) {
      const pieces: Stretch[][] = [];
      for (const stretch of file.shown) {
        const last = pieces.at(-1);
        const to = last?.at(-1)?.toMs;
        if (last && to !== undefined && stretch.fromMs - to <= SILENCE_MS) {
          last.push(stretch);
        } else pieces.push([stretch]);
      }
      if (pieces.length === 1) {
        heard.push(file);
        continue;
      }
      for (const shown of pieces) {
        const fromMs = shown[0].fromMs;
        const lastsMs = shown[shown.length - 1].toMs - fromMs;
        const piece = path.join(work, `${name}-${heard.length}.ogg`);
        // From a moment before, so that its first piece is not left out.
        const at = Math.max(0, fromMs - file.zeroMs - 5);
        await runFfmpeg(
          [
            '-y',
            '-seek_timestamp',
            '1',
            '-ss',
            seconds(at),
            '-i',
            file.file,
            '-t',
            seconds(lastsMs + 5),
            '-c',
            'copy',
            // A page of the file for each piece of sound: only the end of a
            // page says when it is, and one with a pause inside would move
            // what comes before the pause to the end of it.
            '-page_duration',
            '20000',
            piece,
          ],
          { signal },
        );
        heard.push({ ...file, file: piece, zeroMs: fromMs, shown });
      }
    }
    // One of them may have been heard in a silence of another.
    return heard.toSorted((a, b) => begins(a) - begins(b));
  }

  // A file with nothing to be heard, made once for each replay.
  private async silentFile({ work, signal }: Making): Promise<string> {
    const file = path.join(work, 'silence.ogg');
    if (!fs.existsSync(file)) {
      const silence = 'anullsrc=r=48000:cl=stereo';
      const lasts = seconds(SILENT_FILE_MS);
      await runFfmpeg(
        [
          '-y',
          '-f',
          'lavfi',
          '-i',
          silence,
          '-t',
          lasts,
          '-c:a',
          'libopus',
          file,
        ],
        { signal },
      );
    }
    return file;
  }

  /** A replay that could not be made after every try. */
  async markFailed(streamId: string | undefined): Promise<void> {
    if (!streamId) return;
    await this.prisma.liveStream.updateMany({
      where: { id: streamId, recordingStatus: 'PROCESSING' },
      data: { recordingStatus: 'FAILED' },
    });
  }
}
