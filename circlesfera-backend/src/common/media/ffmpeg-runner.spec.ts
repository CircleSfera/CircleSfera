import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** A started program: its output streams, how it was started, and kill. */
class FakeChild extends EventEmitter {
  stdout: (EventEmitter & { setEncoding: () => void }) | null = Object.assign(
    new EventEmitter(),
    { setEncoding: vi.fn() },
  );
  stderr: (EventEmitter & { setEncoding: () => void }) | null = Object.assign(
    new EventEmitter(),
    { setEncoding: vi.fn() },
  );
  kill = vi.fn();
}

const started = vi.hoisted(() => ({
  children: [] as Array<{
    binary: string;
    args: string[];
    options: Record<string, unknown>;
    child: FakeChild;
  }>,
}));

vi.mock('node:child_process', () => ({
  spawn: vi.fn(
    (binary: string, args: string[], options: Record<string, unknown>) => {
      const child = new FakeChild();
      started.children.push({ binary, args, options, child });
      return child;
    },
  ),
}));

import {
  ffprobe,
  momentAtPercent,
  RefusedFileError,
  runFfmpeg,
  screenshotArgs,
  stderrTail,
  stretchesOf,
  withTimeout,
} from './ffmpeg-runner.js';

const last = () => {
  const found = started.children.at(-1);
  if (!found) throw new Error('nothing was started');
  return found;
};

describe('ffmpeg runner', () => {
  const env = { ...process.env };

  beforeEach(() => {
    started.children = [];
    delete process.env.FFMPEG_PATH;
    delete process.env.FFPROBE_PATH;
  });

  afterEach(() => {
    process.env = { ...env };
    vi.useRealTimers();
  });

  describe('runFfmpeg', () => {
    it('starts ffmpeg with exactly the arguments given, with no shell and no input', async () => {
      const running = runFfmpeg(['-i', 'in; rm -rf /', '-y', 'out $(x).mp4']);
      const { binary, args, options, child } = last();

      expect(binary).toBe('ffmpeg');
      expect(args).toEqual(['-i', 'in; rm -rf /', '-y', 'out $(x).mp4']);
      expect(options).toEqual({
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe'],
      });

      child.emit('close', 0, null);
      await expect(running).resolves.toBeUndefined();
    });

    it('starts the program FFMPEG_PATH names when it is set', async () => {
      process.env.FFMPEG_PATH = '/opt/ffmpeg/bin/ffmpeg';
      const running = runFfmpeg(['-version']);

      expect(last().binary).toBe('/opt/ffmpeg/bin/ffmpeg');
      last().child.emit('close', 0, null);
      await running;
    });

    it('rejects with the code and the program’s own explanation on a failed exit', async () => {
      const running = runFfmpeg(['-i', 'missing.mp4']);
      const { child } = last();

      child.stderr?.emit(
        'data',
        'ffmpeg version 8\n  built with clang\n[in#0 @ 0x1] Error opening\n',
      );
      child.stderr?.emit(
        'data',
        'Error opening input file missing.mp4.\nError opening input files: No such file or directory\n',
      );
      child.emit('close', 254, null);

      await expect(running).rejects.toThrow(
        'ffmpeg exited with code 254: Error opening input file missing.mp4.\nError opening input files: No such file or directory\n',
      );
    });

    it('rejects when the program was ended by a signal', async () => {
      const running = runFfmpeg([]);
      last().child.emit('close', null, 'SIGTERM');

      await expect(running).rejects.toThrow(
        'ffmpeg was killed with signal SIGTERM',
      );
      // Which says nothing of the file.
      await expect(running).rejects.not.toBeInstanceOf(RefusedFileError);
    });

    it('rejects with the start error when the program cannot be started', async () => {
      const running = runFfmpeg([]);
      const notInstalled = new Error('spawn ffmpeg ENOENT');
      last().child.emit('error', notInstalled);
      // A close after the error changes nothing.
      last().child.emit('close', -2, null);

      await expect(running).rejects.toBe(notInstalled);
    });

    it('keeps only the end of a long stderr', async () => {
      const running = runFfmpeg([]);
      const { child } = last();
      // Far more than is kept, then the explanation.
      for (let i = 0; i < 20; i += 1) {
        child.stderr?.emit('data', `${'x'.repeat(10_000)}\r`);
      }
      child.stderr?.emit('data', '\nConversion failed!\n');
      child.emit('close', 1, null);

      const error = await running.catch((e: Error) => e);
      expect((error as Error).message.length).toBeLessThan(140 * 1024);
      expect((error as Error).message).toMatch(/Conversion failed!\n$/);
    });

    it('kills the program at once and rejects with the reason when aborted', async () => {
      const controller = new AbortController();
      const running = runFfmpeg(['-i', 'a.mp4'], {
        signal: controller.signal,
      });
      const { child } = last();
      const reason = new Error('time is up');

      controller.abort(reason);

      await expect(running).rejects.toBe(reason);
      expect(child.kill).toHaveBeenCalledWith('SIGKILL');
      // Its exit after that changes nothing.
      child.emit('close', null, 'SIGKILL');
    });

    it('rejects when aborted even if the program is already gone', async () => {
      const controller = new AbortController();
      const running = runFfmpeg([], { signal: controller.signal });
      last().child.kill.mockImplementation(() => {
        throw new Error('no such process');
      });
      const reason = new Error('time is up');

      controller.abort(reason);

      await expect(running).rejects.toBe(reason);
    });

    it('starts nothing when the signal is already aborted', async () => {
      const reason = new Error('too late');

      await expect(
        runFfmpeg([], { signal: AbortSignal.abort(reason) }),
      ).rejects.toBe(reason);
      expect(started.children).toHaveLength(0);
    });

    it('works with a program that has no output streams', async () => {
      const running = runFfmpeg([]);
      const { child } = last();
      child.stdout = null;
      child.stderr = null;
      child.emit('close', 0, null);

      await expect(running).resolves.toBeUndefined();
    });
  });

  describe('stretchesOf', () => {
    const read = async (pieces: string[]) => {
      const answer = stretchesOf('/data/in.webm', 1.5);
      for (const some of pieces) last().child.stdout?.emit('data', some);
      last().child.emit('close', 0, null);
      return answer;
    };

    it('says when the file holds something, cut where nothing comes for a while', async () => {
      expect(
        await read([
          '0.500000,0.033000\n0.9',
          '00000,0.033000\n2.400000,0.033000\n9.000000,0.500000\n9.200000,0.033000\n',
        ]),
      ).toEqual([
        { from: 0.5, to: 2.433 },
        { from: 9, to: 9.5 },
      ]);
      const { binary, args } = last();
      expect(binary).toBe('ffprobe');
      expect(args).toContain('packet=pts_time,duration_time');
      expect(args.at(-1)).toBe('/data/in.webm');
    });

    it('gives a piece that does not say how long it lasts a moment', async () => {
      expect(await read(['1.0,N/A\n'])).toEqual([{ from: 1, to: 1.1 }]);
    });

    it('answers none for a file that holds nothing', async () => {
      expect(await read(['\nN/A,N/A\n'])).toEqual([]);
    });

    it('is stopped when its reader gives up', async () => {
      const gone = new AbortController();
      const answer = stretchesOf('/data/in.webm', 1, { signal: gone.signal });
      gone.abort(new Error('too slow'));
      await expect(answer).rejects.toThrow('too slow');
      expect(last().child.kill).toHaveBeenCalledWith('SIGKILL');
    });
  });

  describe('ffprobe', () => {
    it('asks for the format and the streams as JSON and answers them parsed', async () => {
      const probing = ffprobe('/uploads/a.mp4');
      const { binary, args, options, child } = last();

      expect(binary).toBe('ffprobe');
      expect(args).toEqual([
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        '/uploads/a.mp4',
      ]);
      expect(options).toEqual({
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      child.stdout?.emit('data', '{"format":{"duration":"2.0');
      child.stdout?.emit('data', '00000"},"streams":[]}');
      child.emit('close', 0, null);

      await expect(probing).resolves.toEqual({
        format: { duration: '2.000000' },
        streams: [],
      });
    });

    describe('with a file that does not say how long it is', () => {
      const sound = { index: 0, codec_type: 'audio' };
      const picture = { index: 1, codec_type: 'video' };
      const probe = async (
        first: object,
        pieces?: string[],
        input = '/data/in.webm',
      ) => {
        const answer = ffprobe(input);
        const before = last();
        before.child.stdout?.emit('data', JSON.stringify(first));
        before.child.emit('close', 0, null);
        if (pieces) {
          await vi.waitFor(() => expect(last()).not.toBe(before));
          for (const some of pieces) last().child.stdout?.emit('data', some);
          last().child.emit('close', 0, null);
        }
        const { format } = await answer;
        return { length: Number(format?.duration), reading: last() };
      };
      const unsaid = { format: {}, streams: [sound, picture] };

      it.each([
        ['nothing', {}],
        ['N/A', { duration: 'N/A' }],
        ['a length of nothing', { duration: '0.000000' }],
      ])('reads it to its end when it says %s', async (_, format) => {
        const { length, reading } = await probe({ ...unsaid, format }, [
          // Not always in order, nor cut where a line ends.
          '1,0.000000,0.033000\n0,0.000000,0.020000\n1,3.9670',
          '00,0.033000\n1,3.933000,0.033000\n0,3.960000,0.020000\n',
        ]);
        expect(length).toBeCloseTo(4, 6);
        expect(reading.args.at(-1)).toBe('/data/in.webm');
        expect(reading.child.kill).not.toHaveBeenCalled();
      });

      it('counts the sound that goes on after the picture', async () => {
        const { length } = await probe(unsaid, [
          '1,0.0,0.04\n0,0.0,0.02\n1,2.0,0.04\n0,39.98,0.02',
        ]);
        expect(length).toBeCloseTo(40, 6);
      });

      it('counts from where it starts', async () => {
        const { length } = await probe(unsaid, [
          '1,5.0,0.04\n0,5.02,0.02\n1,59.96,0.04\n0,59.9,0.02\n',
        ]);
        expect(length).toBeCloseTo(55, 6);
      });

      it('gives a last piece that does not say how long it lasts what the others do', async () => {
        const { length } = await probe(unsaid, [
          '1,0.0,N/A\n1,0.5,N/A\n1,1.0,N/A\n1,1.5,N/A\n',
        ]);
        expect(length).toBeCloseTo(2, 6);
      });

      it.each([
        ['an image', '1,0.000000,0.040000\n'],
        ['a file with nothing in it', '\n'],
        ['pieces with no time, or of another kind', '1,N/A,N/A\n7,3.0,1.0\n'],
      ])('gives no length to %s', async (_, pieces) => {
        expect((await probe(unsaid, [pieces])).length).toBeNaN();
      });

      it('stops reading one made of too many pieces, and gives it no length', async () => {
        const many = '1,1.0,0.001\n'.repeat(250_000);
        const { length, reading } = await probe(
          unsaid,
          // It may still be writing when it is stopped.
          Array.from({ length: 6 }, () => many),
        );
        expect(length).toBeNaN();
        expect(reading.child.kill).toHaveBeenCalledWith('SIGKILL');
      });

      it('does not take a last piece for longer than a second', async () => {
        const { length } = await probe(unsaid, [
          '1,0.0,N/A\n1,40.0,N/A\n0,0.0,0.02\n0,39.98,0.02\n',
        ]);
        expect(length).toBeCloseTo(41, 6);
      });

      it('is stopped when its reader gives up', async () => {
        const gone = new AbortController();
        const answer = ffprobe('/data/in.webm', { signal: gone.signal });
        const before = last();
        before.child.stdout?.emit('data', JSON.stringify(unsaid));
        before.child.emit('close', 0, null);
        await vi.waitFor(() => expect(last()).not.toBe(before));

        gone.abort(new Error('too slow'));
        await expect(answer).rejects.toThrow('too slow');
        expect(last().child.kill).toHaveBeenCalledWith('SIGKILL');
      });

      it('stops reading a line without end', async () => {
        const { length, reading } = await probe(unsaid, [
          '1,0.0,0.04\n1,2.0,0.04\n',
          '1'.repeat(70_000),
        ]);
        // What was read before it is not the length of the file.
        expect(length).toBeNaN();
        expect(reading.child.kill).toHaveBeenCalledWith('SIGKILL');
      });

      it.each([
        ['says how long it is', { ...unsaid, format: { duration: '3.9' } }],
        ['has neither picture nor sound', { format: {}, streams: [] }],
        ['is at an address', unsaid, 'https://cdn.example/endless.webm'],
        ['is at one written otherwise', unsaid, 'cache:http:cdn.example/x'],
      ])('reads nothing more of one that %s', async (_, first, input?) => {
        const from = started.children.length;
        await probe(first, undefined, input);
        expect(started.children.length).toBe(from + 1);
      });
    });

    it('stops a program that writes more than can be kept', async () => {
      const answer = ffprobe('/data/in.webm');
      const { child } = last();
      const some = 'x'.repeat(1024 * 1024);
      for (let at = 0; at < 6; at += 1) child.stdout?.emit('data', some);

      await expect(answer).rejects.toThrow('wrote more than can be kept');
      expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
    });

    it('starts the program FFPROBE_PATH names when it is set', async () => {
      process.env.FFPROBE_PATH = '/opt/ffmpeg/bin/ffprobe';
      const probing = ffprobe('a.mp4');

      expect(last().binary).toBe('/opt/ffmpeg/bin/ffprobe');
      last().child.stdout?.emit('data', '{}');
      last().child.emit('close', 0, null);
      await expect(probing).resolves.toEqual({});
    });

    it('rejects with the end of stderr on a failed exit', async () => {
      const probing = ffprobe('missing.mp4');
      last().child.stderr?.emit(
        'data',
        'missing.mp4: No such file or directory\n',
      );
      last().child.emit('close', 1, null);

      await expect(probing).rejects.toThrow(
        'ffprobe exited with code 1: missing.mp4: No such file or directory\n',
      );
      await expect(probing).rejects.toBeInstanceOf(RefusedFileError);
    });

    it('passes the signal on to the program', async () => {
      const controller = new AbortController();
      const probing = ffprobe('a.mp4', { signal: controller.signal });
      const reason = new Error('time is up');

      controller.abort(reason);

      await expect(probing).rejects.toBe(reason);
      expect(last().child.kill).toHaveBeenCalledWith('SIGKILL');
    });
  });

  describe('stderrTail', () => {
    it('keeps the lines after the last indented or "[component]" line', () => {
      expect(stderrTail('a\n  b\nc\n[x] d\ne\nf')).toBe('e\nf');
      expect(stderrTail('only\r\nlines\rhere')).toBe('only\nlines\nhere');
      expect(stderrTail('')).toBe('');
    });

    it('reads only the last hundred lines', () => {
      const lines = Array.from({ length: 150 }, (_, i) => `line ${i}`);
      const tail = stderrTail(lines.join('\n')).split('\n');

      expect(tail).toHaveLength(100);
      expect(tail[0]).toBe('line 50');
    });
  });

  describe('withTimeout', () => {
    it('answers what the work answers in time, and aborts nothing', async () => {
      let seen: AbortSignal | undefined;

      await expect(
        withTimeout(1_000, 'too slow', async (signal) => {
          seen = signal;
          return 42;
        }),
      ).resolves.toBe(42);
      expect(seen?.aborted).toBe(false);
    });

    it('gives work longer than a timer can wait its time, not none', async () => {
      const work = new Promise<number>((done) => setTimeout(done, 30, 7));

      await expect(
        withTimeout(50 * 24 * 3_600_000, 'too slow', () => work),
      ).resolves.toBe(7);
    });

    it('rejects with the work’s error in time', async () => {
      const failure = new Error('broken');

      await expect(
        withTimeout(1_000, 'too slow', async () => {
          throw failure;
        }),
      ).rejects.toBe(failure);
    });

    it('rejects with the message at once when the time is up, and aborts the signal with it', async () => {
      vi.useFakeTimers();
      let seen: AbortSignal | undefined;
      let finish: () => void = () => {};

      const running = withTimeout(5_000, 'too slow', (signal) => {
        seen = signal;
        return new Promise<void>((resolve) => {
          finish = resolve;
        });
      });
      const refused = expect(running).rejects.toThrow('too slow');
      await vi.advanceTimersByTimeAsync(5_000);
      await refused;

      expect(seen?.aborted).toBe(true);
      expect(seen?.reason).toEqual(new Error('too slow'));
      // The work ending later changes nothing.
      finish();
      await expect(running).rejects.toThrow('too slow');
    });
  });

  describe('screenshotArgs', () => {
    it('seeks before the input and writes one frame scaled to the width', () => {
      expect(screenshotArgs('/in/a.mp4', 0.2, 300, '/out/thumb.jpg')).toEqual([
        '-ss',
        '0.2',
        '-i',
        '/in/a.mp4',
        '-y',
        '-filter_complex',
        'scale=w=300:h=trunc(ow/a/2)*2[size0];[size0]split=1[screen0]',
        '-vframes',
        '1',
        '-map',
        '[screen0]',
        '/out/thumb.jpg',
      ]);
    });
  });

  describe('momentAtPercent', () => {
    it('reads the length of the largest video stream', () => {
      expect(
        momentAtPercent(
          {
            format: { duration: '99.000000' },
            streams: [
              { codec_type: 'audio', duration: '50.000000' },
              {
                codec_type: 'video',
                width: 320,
                height: 240,
                duration: '30.000000',
              },
              {
                codec_type: 'video',
                width: 1280,
                height: 720,
                duration: '20.000000',
              },
              {
                codec_type: 'video',
                width: 640,
                height: 360,
                duration: '10.000000',
              },
            ],
          },
          10,
        ),
      ).toBe(2);
    });

    it('falls back to the length of the file when the stream has none', () => {
      expect(
        momentAtPercent(
          {
            format: { duration: '4.000000' },
            streams: [{ codec_type: 'video', width: 2, height: 2 }],
          },
          10,
        ),
      ).toBeCloseTo(0.4);
    });

    it('refuses a file with no video stream', () => {
      expect(() =>
        momentAtPercent(
          { format: { duration: '4' }, streams: [{ codec_type: 'audio' }] },
          10,
        ),
      ).toThrow('No video stream in input, cannot take screenshots');
      expect(() => momentAtPercent({}, 10)).toThrow(
        'No video stream in input, cannot take screenshots',
      );
    });

    it('refuses a video whose length is not known', () => {
      expect(() =>
        momentAtPercent(
          {
            format: { duration: 'N/A' },
            streams: [{ codec_type: 'video', width: 2, height: 2 }],
          },
          10,
        ),
      ).toThrow('Could not get input duration, please specify fixed timemarks');
    });
  });
});
