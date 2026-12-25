import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';

// Runs the ffmpeg and ffprobe programs installed on the machine. Each call
// starts the program with a list of arguments and no shell, so nothing in a
// file name or an address is ever read as a command.

/** The lines of what the program wrote to stderr kept to explain a failure. */
const STDERR_TAIL_LINES = 100;
/** Above this, only the end of stderr is kept while the program runs. */
const STDERR_KEEP_CHARS = 64 * 1024;
/** A line longer than this is not one of those asked for. */
const LINE_MAX_CHARS = 64 * 1024;
/**
 * What is kept at most of what a program writes: a file made of notes and
 * little else would have it write without end.
 */
const STDOUT_KEEP_CHARS = 4 * 1024 * 1024;
/** What the last piece of a file is taken to last at most, in seconds. */
const LAST_PIECE_MAX_SEC = 1;
/**
 * The pieces of a file read at most to find how long it is: some three hours
 * of picture and sound. One made of more, so that reading it never ends, has
 * no length.
 */
const LENGTH_MAX_PIECES = 1_000_000;

export interface FfmpegRunOptions {
  /** Aborting it kills the program at once and rejects with its reason. */
  signal?: AbortSignal;
}

/** What ffprobe reports of a file, as JSON. */
export interface FfprobeData {
  format?: { duration?: string; [key: string]: unknown };
  streams?: Array<{
    codec_type?: string;
    width?: number;
    height?: number;
    duration?: string;
    [key: string]: unknown;
  }>;
}

/** FFMPEG_PATH names the program when set; otherwise it is found on PATH. */
function ffmpegBinary(): string {
  return process.env.FFMPEG_PATH || 'ffmpeg';
}

/** FFPROBE_PATH names the program when set; otherwise it is found on PATH. */
function ffprobeBinary(): string {
  return process.env.FFPROBE_PATH || 'ffprobe';
}

/**
 * The end of what the program wrote to stderr: its last lines, from the last
 * one that is not indented or a "[component]" line on. That is the program's
 * own explanation of why it stopped.
 */
export function stderrTail(stderr: string): string {
  const lines = stderr.split(/\r\n|\r|\n/).slice(-STDERR_TAIL_LINES);
  const message: string[] = [];
  for (const line of lines) {
    if (line.startsWith(' ') || line.startsWith('[')) {
      message.length = 0;
    } else {
      message.push(line);
    }
  }
  return message.join('\n');
}

/** The program ran and gave up by itself: the file it was given is at fault. */
export class RefusedFileError extends Error {}

interface RunResult {
  stdout: string;
  /** Its reader had enough, or could not read it: it did not finish. */
  stopped?: boolean;
}

function run(
  name: 'ffmpeg' | 'ffprobe',
  binary: string,
  args: readonly string[],
  // Kept whole, given line by line to be let go of at once, or not read. A
  // reader that answers false has had enough: the program is stopped.
  output: 'keep' | 'ignore' | ((line: string) => boolean),
  signal: AbortSignal | undefined,
): Promise<RunResult> {
  return new Promise<RunResult>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }

    const child = spawn(binary, [...args], {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', output === 'ignore' ? 'ignore' : 'pipe', 'pipe'],
    });

    let settled = false;
    let stdout = '';
    let stderr = '';

    const settle = (error: unknown, result?: RunResult) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      if (result) resolve(result);
      else reject(error);
    };

    function stop() {
      try {
        child.kill('SIGKILL');
      } catch {
        // Already gone.
      }
    }
    function onAbort() {
      stop();
      settle(signal?.reason);
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (settled) return;
      stdout += chunk;
      if (typeof output !== 'function') {
        if (stdout.length <= STDOUT_KEEP_CHARS) return;
        stdout = '';
        stop();
        settle(new Error(`${name} wrote more than can be kept`));
        return;
      }
      const lines = stdout.split('\n');
      stdout = lines.pop() ?? '';
      if (lines.every(output) && stdout.length < LINE_MAX_CHARS) return;
      stdout = '';
      stop();
      settle(undefined, { stdout, stopped: true });
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
      if (stderr.length > STDERR_KEEP_CHARS * 2) {
        stderr = stderr.slice(-STDERR_KEEP_CHARS);
      }
    });

    // The program could not be started at all, e.g. it is not installed.
    child.on('error', (error) => settle(error));

    // Fired once the program has exited and its output is all read.
    child.on('close', (code: number | null, killedBy: string | null) => {
      if (killedBy) {
        settle(new Error(`${name} was killed with signal ${killedBy}`));
      } else if (code) {
        settle(
          new RefusedFileError(
            `${name} exited with code ${code}: ${stderrTail(stderr)}`,
          ),
        );
      } else {
        if (typeof output === 'function' && stdout) output(stdout);
        settle(undefined, { stdout });
      }
    });
  });
}

/**
 * Runs ffmpeg with exactly these arguments. Resolves once it exits with 0;
 * rejects with "ffmpeg exited with code N: <end of stderr>" otherwise.
 */
export async function runFfmpeg(
  args: readonly string[],
  options: FfmpegRunOptions = {},
): Promise<void> {
  await run('ffmpeg', ffmpegBinary(), args, 'ignore', options.signal);
}

/**
 * Reads what a file or address holds: its format and its streams. A video
 * recorded by some browsers does not say how long it is; its length is then
 * read from the file itself, to its end. Only of a file on this machine, named
 * by its whole path: one at an address could have no end.
 */
export async function ffprobe(
  input: string,
  options: FfmpegRunOptions = {},
): Promise<FfprobeData> {
  const { stdout } = await run(
    'ffprobe',
    ffprobeBinary(),
    [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      input,
    ],
    'keep',
    options.signal,
  );
  const data = JSON.parse(stdout) as FfprobeData;
  if (data.format && !(Number(data.format.duration) > 0) && isAbsolute(input)) {
    const length = await lengthByReading(input, data, options);
    if (length !== null) data.format.duration = String(length);
  }
  return data;
}

/**
 * The length of a file in seconds: from where its first piece of picture or
 * sound starts to where the last one ends. Null when it cannot be told: a
 * file with a single piece is an image. Nothing is decoded nor kept.
 */
async function lengthByReading(
  input: string,
  data: FfprobeData,
  options: FfmpegRunOptions,
): Promise<number | null> {
  const tracks = new Map<
    number,
    {
      pieces: number;
      start: number;
      end: number;
      last: number;
      lastSays: boolean;
    }
  >();
  for (const [index, stream] of (data.streams ?? []).entries()) {
    if (stream.codec_type === 'video' || stream.codec_type === 'audio') {
      tracks.set(Number(stream.index ?? index), {
        pieces: 0,
        start: Number.POSITIVE_INFINITY,
        end: Number.NEGATIVE_INFINITY,
        last: Number.NEGATIVE_INFINITY,
        lastSays: false,
      });
    }
  }
  if (tracks.size === 0) return null;

  let read = 0;
  const readPiece = (line: string): boolean => {
    read += 1;
    if (read > LENGTH_MAX_PIECES) return false;
    const [index, at, lasts] = line.split(',', 3).map(Number.parseFloat);
    const track = tracks.get(index);
    if (!track || !Number.isFinite(at)) return true;
    track.pieces += 1;
    track.start = Math.min(track.start, at);
    if (lasts > 0) track.end = Math.max(track.end, at + lasts);
    if (at >= track.last) {
      track.last = at;
      track.lastSays = lasts > 0;
    }
    return true;
  };
  const { stopped } = await run(
    'ffprobe',
    ffprobeBinary(),
    [
      '-v',
      'error',
      '-show_entries',
      'packet=stream_index,pts_time,duration_time',
      '-print_format',
      'csv=print_section=0',
      input,
    ],
    readPiece,
    options.signal,
  );
  if (stopped) return null;

  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  for (const track of tracks.values()) {
    if (track.pieces < 2) continue;
    start = Math.min(start, track.start);
    end = Math.max(end, track.end);
    if (track.lastSays) continue;
    // It does not say how long it lasts: as long as the others.
    const usual = (track.last - track.start) / (track.pieces - 1);
    end = Math.max(end, track.last + Math.min(usual, LAST_PIECE_MAX_SEC));
  }
  return end > start ? end - start : null;
}

/** A stretch of a file, in seconds of its own time. */
export interface FileStretch {
  from: number;
  to: number;
}

/** What the last picture before a pause is taken to last, in seconds. */
const PICTURE_LASTS_SEC = 0.1;

/**
 * When a file on this machine holds something: from its first piece to its
 * last, cut wherever nothing comes for longer than `pauseSec`. What is sent
 * live stops while a camera is off, and the file goes on with nothing in it.
 * Read from its pieces, which are neither decoded nor kept. Empty when it
 * holds nothing.
 */
export async function stretchesOf(
  file: string,
  pauseSec: number,
  options: FfmpegRunOptions = {},
): Promise<FileStretch[]> {
  const stretches: FileStretch[] = [];
  await run(
    'ffprobe',
    ffprobeBinary(),
    [
      '-v',
      'error',
      '-show_entries',
      'packet=pts_time,duration_time',
      '-print_format',
      'csv=print_section=0',
      file,
    ],
    (line) => {
      const [at, lasts] = line.split(',', 2).map(Number.parseFloat);
      if (!Number.isFinite(at)) return true;
      const to = at + (lasts > 0 ? lasts : PICTURE_LASTS_SEC);
      const last = stretches.at(-1);
      if (last && at - last.to <= pauseSec) last.to = Math.max(last.to, to);
      else stretches.push({ from: at, to });
      return true;
    },
    options.signal,
  );
  return stretches;
}

// The longest a timer can wait; a longer one would end at once.
const TIMER_MAX_MS = 2 ** 31 - 1;

/**
 * Runs `work` with a signal that is aborted after `ms`. When the time is up
 * the answer is a rejection with `message` at once, and a program started
 * with that signal is killed; whatever `work` does later changes nothing.
 */
export function withTimeout<T>(
  ms: number,
  message: string,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => {
        const error = new Error(message);
        reject(error);
        controller.abort(error);
      },
      Math.min(ms, TIMER_MAX_MS),
    );
    work(controller.signal).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * The arguments that write one image of a video at a moment, `width` pixels
 * wide with the height that keeps its shape (rounded to an even number).
 */
export function screenshotArgs(
  input: string,
  atSec: number,
  width: number,
  file: string,
): string[] {
  return [
    '-ss',
    String(atSec),
    '-i',
    input,
    '-y',
    '-filter_complex',
    `scale=w=${width}:h=trunc(ow/a/2)*2[size0];[size0]split=1[screen0]`,
    '-vframes',
    '1',
    '-map',
    '[screen0]',
    file,
  ];
}

/**
 * The moment at `percent` of a video's length, in seconds. The length is the
 * one of its largest video stream, or the file's when that stream has none.
 */
export function momentAtPercent(data: FfprobeData, percent: number): number {
  const largest = (data.streams ?? []).reduce<{
    width: number;
    height: number;
    duration?: string;
  }>(
    (biggest, stream) =>
      stream.codec_type === 'video' &&
      Number(stream.width) * Number(stream.height) >
        biggest.width * biggest.height
        ? {
            width: Number(stream.width),
            height: Number(stream.height),
            duration: stream.duration,
          }
        : biggest,
    { width: 0, height: 0 },
  );
  if (largest.width === 0) {
    throw new Error('No video stream in input, cannot take screenshots');
  }
  let duration = Number(largest.duration);
  if (Number.isNaN(duration)) {
    duration = Number(data.format?.duration);
  }
  if (Number.isNaN(duration)) {
    throw new Error(
      'Could not get input duration, please specify fixed timemarks',
    );
  }
  return (duration * percent) / 100;
}
