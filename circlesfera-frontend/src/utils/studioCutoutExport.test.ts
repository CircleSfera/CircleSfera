import type { FFmpeg } from '@ffmpeg/ffmpeg';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mediaClip } from '../test/studio-fixtures';
import { CUTOUT_PIXELS } from './studioCutout';
import { writeCutoutMasks } from './studioCutoutExport';
import { personMask } from './studioCutoutModel';

vi.mock('./studioCutoutModel', () => ({ personMask: vi.fn() }));

const files = { input: 'in_1.mp4', masks: 'cutout_1.gray' };

describe('the masks of an exported clip', () => {
  let pictures: number;
  const exec = vi.fn(async (_args: string[]) => 0);
  const writeFile = vi.fn(async (_name: string, _data: Uint8Array) => true);
  const ffmpeg = {
    exec,
    writeFile,
    readFile: vi.fn(async () => new Uint8Array(pictures * CUTOUT_PIXELS * 4)),
    deleteFile: vi.fn(async () => true),
  } as unknown as FFmpeg;
  const arg = (name: string, call = 0) => {
    const args = exec.mock.calls[call][0];
    return args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    exec.mockResolvedValue(0);
    let n = 0;
    vi.mocked(personMask).mockImplementation(async () =>
      new Uint8Array(CUTOUT_PIXELS).fill(++n),
    );
  });

  it('reads the clip at the moments it shows, a few seconds at a time', async () => {
    pictures = 150;
    const clip = mediaClip('a', { mediaStart: 2, duration: 6, speed: 2 });
    const shares: number[] = [];
    const input = await writeCutoutMasks(ffmpeg, clip, files, 60, (s) =>
      shares.push(s),
    );
    // Six seconds at thirty a second at most, whatever the video's rate.
    expect(exec).toHaveBeenCalledTimes(2);
    expect([arg('-ss'), arg('-frames:v')]).toEqual(['2', '150']);
    // Five seconds of the timeline are ten of a file played twice as fast.
    expect([arg('-ss', 1), arg('-frames:v', 1)]).toEqual(['12', '30']);
    expect(arg('-vf')).toBe('setpts=0.5*(PTS-STARTPTS),fps=30,scale=256:256');
    const [name, masks] = writeFile.mock.calls[0];
    expect(name).toBe('cutout_1.gray');
    expect(masks).toHaveLength(180 * CUTOUT_PIXELS);
    expect(masks[0]).toBe(1);
    expect(masks[179 * CUTOUT_PIXELS]).toBe(180);
    expect(shares).toHaveLength(180);
    expect(shares.at(-1)).toBe(1);
    expect(input).toEqual([
      '-f',
      'rawvideo',
      '-pixel_format',
      'gray',
      '-video_size',
      '256x256',
      '-framerate',
      '30',
      '-i',
      'cutout_1.gray',
    ]);
  });

  it('makes one mask for a photo', async () => {
    pictures = 1;
    const clip = mediaClip('a', { type: 'image' });
    await writeCutoutMasks(ffmpeg, clip, files, 30);
    expect(arg('-ss')).toBeUndefined();
    expect(arg('-vf')).toBe('scale=256:256');
    expect(writeFile.mock.calls[0][1]).toHaveLength(CUTOUT_PIXELS);
  });

  it('keeps the last mask when the file ends before its clip', async () => {
    pictures = 2;
    const clip = mediaClip('a', { duration: 0.1 });
    await writeCutoutMasks(ffmpeg, clip, files, 30);
    const masks = writeFile.mock.calls[0][1];
    expect([0, 1, 2].map((i) => masks[i * CUTOUT_PIXELS])).toEqual([1, 2, 2]);
    expect(personMask).toHaveBeenCalledTimes(2);
  });

  it('fails when nothing of the clip can be read', async () => {
    exec.mockResolvedValue(1);
    await expect(
      writeCutoutMasks(ffmpeg, mediaClip('a'), files, 30),
    ).rejects.toThrow('studio.export_errors.encode_failed');
    expect(writeFile).not.toHaveBeenCalled();
  });
});
