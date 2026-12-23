import { describe, expect, it } from 'vitest';
import type { MediaFile } from '../../hooks/useCreatePostState';
import { hasPostWork, type PostWork } from './postWork';

const photo = {
  file: new File(['p'], 'p.jpg'),
  url: 'blob:p',
  type: 'image',
} as MediaFile;
const video = (over = {}) =>
  ({
    ...photo,
    type: 'video',
    videoData: { startTime: 0, endTime: 20, muted: false, ...over },
  }) as MediaFile;

const post = (over: Partial<PostWork> = {}): PostWork => ({
  caption: '',
  mediaFiles: [photo],
  postShape: 'PORTRAIT',
  frameSourceDurationSec: 0,
  altTextMap: {},
  tagsMap: {},
  location: '',
  selectedAudio: null,
  coverTimeMs: null,
  coverImage: null,
  interactiveDraft: null,
  scheduledAt: '',
  hideLikes: false,
  turnOffComments: false,
  isSensitive: false,
  ...over,
});

describe('hasPostWork', () => {
  it('has none with only files chosen, which are still in the gallery', () => {
    expect(hasPostWork(post())).toBe(false);
    expect(hasPostWork(post({ caption: '  ' }))).toBe(false);
    // A Frame comes with the longest window it may have.
    expect(
      hasPostWork(post({ mediaFiles: [video()], frameSourceDurationSec: 20 })),
    ).toBe(false);
  });

  it.each<[string, Partial<PostWork>]>([
    ['a text', { caption: 'Hola' }],
    ['a text with no file', { caption: 'Hola', mediaFiles: [] }],
    ['a photo just taken', { mediaFiles: [{ ...photo, taken: true }] }],
    ['another shape', { postShape: 'SQUARE' }],
    ['a filter', { mediaFiles: [{ ...photo, filter: 'sepia' }] }],
    [
      'something painted',
      {
        mediaFiles: [
          { ...photo, canvasEdit: { base: photo.file, elements: [] } },
        ],
      },
    ],
    [
      'a Frame trimmed',
      { mediaFiles: [video({ startTime: 2 })], frameSourceDurationSec: 20 },
    ],
    ['the video of a post trimmed', { mediaFiles: [video()] }],
    ['a description', { altTextMap: { 0: 'A beach' } }],
    [
      'someone tagged',
      { tagsMap: { 0: [{ profileId: 'a', username: 'ana', x: 0, y: 0 }] } },
    ],
    ['a place', { location: 'Cádiz' }],
    ['a cover', { coverTimeMs: 0 }],
    ['a date', { scheduledAt: '2099-01-01T10:00' }],
  ])('has some with %s', (_what, over) => {
    expect(hasPostWork(post(over))).toBe(true);
  });
});
