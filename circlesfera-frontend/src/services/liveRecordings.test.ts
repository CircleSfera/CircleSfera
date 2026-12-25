import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  liveRecordingsApi,
  recordingFile,
  recordingLength,
} from './liveRecordings';

const client = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  delete: vi.fn(),
}));
vi.mock('./api', () => ({ apiClient: client }));

describe('liveRecordingsApi', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.get.mockResolvedValue({ data: 'got' });
    client.post.mockResolvedValue({ data: 'posted' });
    client.delete.mockResolvedValue({ data: 'deleted' });
  });

  it('asks for the recordings at their addresses', async () => {
    expect(await liveRecordingsApi.get('s1')).toBe('got');
    expect(client.get).toHaveBeenLastCalledWith('/live-recordings/s1');

    await liveRecordingsApi.listMine();
    expect(client.get).toHaveBeenLastCalledWith('/live-recordings/mine');

    expect(await liveRecordingsApi.share('s1', 'Hello')).toBe('posted');
    expect(client.post).toHaveBeenCalledWith('/live-recordings/s1/publish', {
      caption: 'Hello',
    });

    expect(await liveRecordingsApi.remove('s1')).toBe('deleted');
    expect(client.delete).toHaveBeenCalledWith('/live-recordings/s1');
  });
});

describe('recordingFile', () => {
  it('is the one video beside the folder of the pieces', () => {
    expect(recordingFile('/uploads/x/master.m3u8')).toBe('/uploads/x.mp4');
  });
});

describe('recordingLength', () => {
  it('writes a length as m:ss, or h:mm:ss past an hour', () => {
    expect(recordingLength(null)).toBe('0:00');
    expect(recordingLength(-5)).toBe('0:00');
    expect(recordingLength(65_000)).toBe('1:05');
    expect(recordingLength(3_605_000)).toBe('1:00:05');
  });
});
