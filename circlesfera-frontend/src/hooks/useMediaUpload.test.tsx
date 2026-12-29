import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_MB } from '../constants/uploadLimits';
import i18n from '../i18n';
import { api } from '../services';
import { useMediaUpload } from './useMediaUpload';

vi.mock('../services', () => ({ api: { post: vi.fn() } }));
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn() } }));

const file = (name: string, size = 10) => {
  const made = new File(['x'], name, { type: 'image/jpeg' });
  Object.defineProperty(made, 'size', { value: size });
  return made;
};
const refused = (extra: object) =>
  Object.assign(new Error('server text, never shown'), extra);

describe('useMediaUpload', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const upload = async (
    items: Parameters<ReturnType<typeof useMediaUpload>['uploadFiles']>[0],
    alt: Record<number, string> = {},
  ) => {
    const { result } = renderHook(() => useMediaUpload());
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current
        .uploadFiles(items, alt)
        .catch((error: Error) => error);
    });
    return { outcome, isUploading: result.current.isUploading };
  };

  it('uploads each file and keeps its filter and its alt text', async () => {
    vi.mocked(api.post).mockResolvedValueOnce({
      data: {
        url: 'https://cdn/a.jpg',
        thumbnailUrl: 'https://cdn/a-t.jpg',
        type: 'image',
      },
    } as never);

    const { outcome, isUploading } = await upload(
      [{ file: file('a.jpg'), filter: 'grayscale', type: 'image' }],
      { 0: 'A red door' },
    );

    expect(outcome).toEqual([
      {
        url: 'https://cdn/a.jpg',
        thumbnailUrl: 'https://cdn/a-t.jpg',
        type: 'image',
        filter: 'grayscale',
        altText: 'A red door',
      },
    ]);
    const [path, body, options] = vi.mocked(api.post).mock.calls[0];
    expect(path).toBe('/uploads');
    expect((body as FormData).get('file')).toBeInstanceOf(File);
    expect(options).toEqual({
      headers: { 'Content-Type': 'multipart/form-data' },
      onUploadProgress: expect.any(Function),
    });
    expect(isUploading).toBe(false);
  });

  it('tells how much of all the files has been sent, each by its size', async () => {
    vi.mocked(api.post).mockImplementation(async (_path, body, options) => {
      const { name } = (body as FormData).get('file') as File;
      options?.onUploadProgress?.({
        loaded: name === 'small.jpg' ? 100 : 150,
        total: name === 'small.jpg' ? 100 : 300,
      } as never);
      return { data: { url: `https://cdn/${name}`, type: 'image' } } as never;
    });
    const told: number[] = [];
    const { result } = renderHook(() => useMediaUpload());
    await act(async () => {
      await result.current.uploadFiles(
        [
          { file: file('small.jpg', 100), type: 'image' },
          { file: file('large.jpg', 300), type: 'image' },
          // Already there: it has nothing to send.
          {
            file: file('kept.jpg', 900),
            type: 'image',
            remoteUrl: '/kept.jpg',
          },
        ],
        {},
        (sent) => told.push(sent),
      );
    });

    expect(told).toEqual([0, 0.25, 0.625, 0.625, 1]);
  });

  it('says nothing more once a file has failed, though another goes on', async () => {
    let goOn = () => {};
    vi.mocked(api.post).mockImplementation((_path, body, options) => {
      const { name } = (body as FormData).get('file') as File;
      if (name === 'bad.jpg') return Promise.reject(refused({ status: 400 }));
      return new Promise((resolve) => {
        goOn = () => {
          options?.onUploadProgress?.({ loaded: 5, total: 10 } as never);
          resolve({ data: { url: '/slow.jpg', type: 'image' } } as never);
        };
      });
    });
    const told = vi.fn();
    const { result } = renderHook(() => useMediaUpload());
    await act(async () => {
      await result.current
        .uploadFiles(
          [
            { file: file('slow.jpg'), type: 'image' },
            { file: file('bad.jpg'), type: 'image' },
          ],
          {},
          told,
        )
        .catch(() => {});
    });
    told.mockClear();
    await act(async () => goOn());
    expect(told).not.toHaveBeenCalled();
  });

  it('does not upload again a file that is already stored, and gives it an empty alt text when none was written', async () => {
    const { outcome } = await upload([
      { file: file('a.jpg'), type: 'image', remoteUrl: 'https://cdn/kept.jpg' },
    ]);

    expect(outcome).toEqual([
      {
        url: 'https://cdn/kept.jpg',
        type: 'image',
        filter: undefined,
        altText: '',
      },
    ]);
    expect(api.post).not.toHaveBeenCalled();
  });

  it('refuses a file over the limit before sending it, naming the file and the limit', async () => {
    const { outcome } = await upload([
      { file: file('big.mp4', MAX_UPLOAD_BYTES + 1), type: 'video' },
    ]);

    expect((outcome as Error).message).toBe(
      i18n.t('createPost.upload.file_too_large', {
        name: 'big.mp4',
        maxMb: MAX_UPLOAD_MB,
      }),
    );
    expect(api.post).not.toHaveBeenCalled();
  });

  it('says the file is too large when the server answers 413', async () => {
    vi.mocked(api.post).mockRejectedValueOnce(refused({ status: 413 }));

    const { outcome } = await upload([{ file: file('a.jpg'), type: 'image' }]);

    expect((outcome as Error).message).toBe(
      i18n.t('createPost.upload.file_too_large', {
        name: 'a.jpg',
        maxMb: MAX_UPLOAD_MB,
      }),
    );
  });

  it('says an image has too many megapixels, not that its file weighs too much', async () => {
    vi.mocked(api.post).mockRejectedValueOnce(
      refused({
        status: 413,
        data: {
          errorCode: 'IMAGE_TOO_MANY_PIXELS',
          details: { maxMegapixels: 50 },
        },
      }),
    );

    const { outcome } = await upload([{ file: file('a.jpg'), type: 'image' }]);

    expect((outcome as Error).message).toBe(
      i18n.t('errors.codes.IMAGE_TOO_MANY_PIXELS', { maxMegapixels: 50 }),
    );
    expect((outcome as Error).message).toContain('50');
  });

  it.each([
    ['being offline', { isNetworkError: true }, 'errors.generic.network'],
    ['too many uploads', { status: 429 }, 'errors.generic.rate_limited'],
    ['a server error', { status: 503 }, 'errors.generic.server'],
  ])(
    'says so for %s, in the language of the reader',
    async (_case, extra, key) => {
      vi.mocked(api.post).mockRejectedValueOnce(refused(extra));

      const { outcome, isUploading } = await upload([
        { file: file('a.jpg'), type: 'image' },
      ]);

      expect((outcome as Error).message).toBe(i18n.t(key));
      expect(isUploading).toBe(false);
    },
  );

  it('names the file for any other failure, and never shows the text of the server', async () => {
    vi.mocked(api.post).mockRejectedValueOnce(refused({ status: 400 }));

    const { outcome } = await upload([{ file: file('a.jpg'), type: 'image' }]);

    expect((outcome as Error).message).toBe(
      i18n.t('createPost.upload.upload_failed', { name: 'a.jpg' }),
    );
    expect((outcome as Error).message).not.toContain('server text');
  });

  it('fails the whole upload when one file fails', async () => {
    vi.mocked(api.post)
      .mockResolvedValueOnce({
        data: { url: 'https://cdn/a.jpg', type: 'image' },
      } as never)
      .mockRejectedValueOnce(refused({ status: 400 }));

    const { outcome } = await upload([
      { file: file('a.jpg'), type: 'image' },
      { file: file('b.jpg'), type: 'image' },
    ]);

    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as Error).message).toContain('b.jpg');
  });
});
