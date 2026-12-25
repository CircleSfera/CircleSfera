import { beforeEach, describe, expect, it, vi } from 'vitest';
import { saveVideo } from './saveVideo';

const native = vi.hoisted(() => ({
  downloadFile: vi.fn(),
  getUri: vi.fn(),
  share: vi.fn(),
  requestGrant: vi.fn(),
}));
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Cache: 'CACHE' },
  Filesystem: { downloadFile: native.downloadFile, getUri: native.getUri },
}));
vi.mock('@capacitor/share', () => ({ Share: { share: native.share } }));
vi.mock('../services/mediaGrants', async (original) => ({
  ...(await original<typeof import('../services/mediaGrants')>()),
  requestGrant: native.requestGrant,
}));

const GRANTED = 'https://api.example/uploads/g/abc/x.mp4';

describe('saveVideo', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    native.requestGrant.mockResolvedValue({ url: GRANTED, expiresAt: 1 });
    native.getUri.mockResolvedValue({ uri: 'file:///cache/x.mp4' });
  });

  it('downloads the video with a grant and asks where to keep it', async () => {
    await saveVideo('/uploads/x.mp4');
    expect(native.requestGrant).toHaveBeenCalledWith('/uploads/x.mp4');
    expect(native.downloadFile).toHaveBeenCalledWith({
      url: GRANTED,
      path: 'x.mp4',
      directory: 'CACHE',
    });
    expect(native.share).toHaveBeenCalledWith({
      files: ['file:///cache/x.mp4'],
    });
  });

  it('is no failure when the person changes their mind', async () => {
    native.share.mockRejectedValue(new Error('Share canceled'));
    await expect(saveVideo('/uploads/x.mp4')).resolves.toBeUndefined();
  });

  it('fails when it cannot be read, downloaded or handed over', async () => {
    native.share.mockRejectedValueOnce(new Error('no app'));
    await expect(saveVideo('/uploads/x.mp4')).rejects.toThrow('no app');
    native.downloadFile.mockRejectedValueOnce(new Error('offline'));
    await expect(saveVideo('/uploads/x.mp4')).rejects.toThrow('offline');
    native.requestGrant.mockResolvedValueOnce(null);
    await expect(saveVideo('/uploads/x.mp4')).rejects.toThrow();
    await expect(saveVideo('https://other.example/x.mp4')).rejects.toThrow();
  });
});
