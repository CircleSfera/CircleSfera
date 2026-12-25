import type { RoomOptions } from 'livekit-client';

/**
 * How everyone's app joins a live. One object for all, as a room is made again
 * when it is given another.
 *
 * Cameras are sent as VP8, which every phone and browser can send and see.
 * What is sent is what is recorded, and the recorder keeps the moment a VP8
 * picture began, which the replay needs to have the voice match the lips.
 */
export const LIVE_ROOM: RoomOptions = {
  publishDefaults: { videoCodec: 'vp8' },
};
