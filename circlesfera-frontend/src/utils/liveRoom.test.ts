import { describe, expect, it } from 'vitest';
import { LIVE_ROOM } from './liveRoom';

describe('LIVE_ROOM', () => {
  it('sends cameras as VP8, of which the recorder keeps the moment they began', () => {
    expect(LIVE_ROOM.publishDefaults?.videoCodec).toBe('vp8');
  });
});
