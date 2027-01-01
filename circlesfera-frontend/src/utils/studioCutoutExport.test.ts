import type { FFmpeg } from '@ffmpeg/ffmpeg';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mediaClip } from '../test/studio-fixtures';
import { CUTOUT_PIXELS } from './studioCutout';
import { writeCutoutMasks } from './studioCutoutExport';
import { loadCutoutModel, personMask } from './studioCutoutModel';

vi.mock('./studioCutoutModel', () => ({
  personMask: vi.fn(),
  loadCutoutModel: vi.fn(),
}));

const files = { input: 'in_1.mp4', masks: 'cutout_1' };
type Progress = (event: { time: number }) => void;

describe('the masks of an exported clip', () => {
  /** How many pictures the clip has, whatever is asked for. */
  let pictures: number;
  let listeners: Set<Progress>;
  /** The first byte of each mask, in the order they are written. */
  let written: number[][];
  let list: string;
  const exec = vi.fn(async (_args: string[]) => 0);
  const ffmpeg = {
    exec,
    on: (_event: string, listener: Progress) => listeners.add(listener),
    off: (_event: string, listener: Progress) => listeners.delete(listener),
    writeFile: vi.fn(async (name: string, data: Uint8Array) => {
      if (name.endsWith('.txt')) list = new TextDecoder().decode(data);
      else {
        written.push(
          Array.from(
            { length: data.length / CUTOUT_PIXELS },
            (_, i) => data[i * CUTOUT_PIXELS],
          ),
        );
      }
      return true;
    }),
    readFile: vi.fn(async () => {
      const asked = Number(arg('-frames:v', exec.mock.calls.length - 1));
      const size = Math.min(asked, pictures);
      pictures -= size;
      return new Uint8Array(size * CUTOUT_PIXELS * 4);
    }),
    deleteFile: vi.fn(async () => true),
  } as unknown as FFmpeg;
  const arg = (name: string, call = 0) => {
    const args = exec.mock.calls[call][0];
    return args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    listeners = new Set();
    written = [];
    exec.mockImplementation(async () => 0);
    vi.mocked(loadCutoutModel).mockResolvedValue({} as never);
    let n = 0;
    vi.mocked(personMask).mockImplementation(async () =>
      new Uint8Array(CUTOUT_PIXELS).fill(++n),
    );
  });

  it('chooses the pictures as the export does, once, and reads them a few seconds at a time', async () => {
    pictures = 180;
    const clip = mediaClip('a', { mediaStart: 2, duration: 6, speed: 2 });
    const shares: number[] = [];
    exec.mockImplementationOnce(async () => {
      for (const listener of listeners) listener({ time: 3_000_000 });
      return 0;
    });
    const input = await writeCutoutMasks(ffmpeg, clip, files, 60, (s) =>
      shares.push(s),
    );
    // Thirty pictures a second at most, whatever the video's rate.
    expect(arg('-vf')).toBe(
      'trim=start=2:duration=12,setpts=PTS-STARTPTS,setpts=0.5*PTS,fps=30,scale=256:256',
    );
    expect(arg('-g')).toBe('150');
    // The even copy is what is read, from just before each stretch.
    expect([arg('-i', 1), arg('-ss', 1), arg('-frames:v', 1)]).toEqual([
      'cutout_small.mp4',
      undefined,
      '150',
    ]);
    expect([arg('-i', 3), arg('-ss', 3), arg('-frames:v', 3)]).toEqual([
      'cutout_small.mp4',
      String(149.5 / 30),
      '30',
    ]);
    // Never more than a stretch of masks at once, each kept compressed.
    expect(written.map((part) => part.length)).toEqual([150, 30]);
    expect([written[0][0], written[1][29]]).toEqual([1, 180]);
    expect([arg('-c:v', 2), arg('-framerate', 2)]).toEqual(['ffv1', '30']);
    expect(list).toBe("file 'cutout_1_0.avi'\nfile 'cutout_1_1.avi'\n");
    expect(input).toEqual(['-f', 'concat', '-safe', '0', '-i', 'cutout_1.txt']);
    // Half the copy, then each picture.
    expect(shares[0]).toBeCloseTo(0.15);
    expect(shares).toHaveLength(181);
    expect(shares.at(-1)).toBeCloseTo(1);
    expect([...shares].sort((a, b) => a - b)).toEqual(shares);
    expect(listeners.size).toBe(0);
  });

  it('makes one mask for a photo, from the photo', async () => {
    pictures = 1;
    const clip = mediaClip('a', { type: 'image' });
    await writeCutoutMasks(
      ffmpeg,
      clip,
      { input: 'in_1.img', masks: 'cutout_1' },
      30,
    );
    expect(exec).toHaveBeenCalledTimes(2);
    expect([arg('-i'), arg('-ss'), arg('-frames:v')]).toEqual([
      'in_1.img',
      undefined,
      '1',
    ]);
    expect(written).toEqual([[1]]);
  });

  it('stops where the file does, when it ends before its clip', async () => {
    pictures = 150;
    await writeCutoutMasks(ffmpeg, mediaClip('a', { duration: 9 }), files, 30);
    expect(written.map((part) => part.length)).toEqual([150]);
    expect(personMask).toHaveBeenCalledTimes(150);
  });

  it('fails when the clip cannot be read, or has no picture', async () => {
    const failed = 'studio.export_errors.encode_failed';
    exec.mockResolvedValueOnce(1);
    await expect(
      writeCutoutMasks(ffmpeg, mediaClip('a'), files, 30),
    ).rejects.toThrow(failed);
    expect(listeners.size).toBe(0);
    pictures = 0;
    await expect(
      writeCutoutMasks(ffmpeg, mediaClip('a'), files, 30),
    ).rejects.toThrow(failed);
  });

  it('says it was the cut-out when its model does not come', async () => {
    vi.mocked(loadCutoutModel).mockRejectedValueOnce(new Error('offline'));
    await expect(
      writeCutoutMasks(ffmpeg, mediaClip('a'), files, 30),
    ).rejects.toThrow('studio.export_errors.cutout_failed');
    expect(exec).not.toHaveBeenCalled();
  });
});
