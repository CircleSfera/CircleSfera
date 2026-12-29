import { ErrorCode } from '@circlesfera/shared';
import { describe, expect, it } from 'vitest';
import {
  type PromotableStory,
  whyStoryNotPromotable,
} from './promotable-story.js';

const NOW = new Date('2026-06-15T12:00:00Z');
const story = (over: Partial<PromotableStory> = {}): PromotableStory => ({
  id: 'story-1',
  moderationStatus: 'VISIBLE',
  moderationPassedAt: new Date('2026-06-15T09:00:00Z'),
  deletedAt: null,
  expiresAt: new Date(NOW.getTime() + 1),
  scheduledStatus: 'PUBLISHED',
  isCloseFriendsOnly: false,
  profile: { privacyLevel: 'PUBLIC', isAccountBanned: false },
  ...over,
});

describe('whyStoryNotPromotable', () => {
  it('has nothing against a public story that passed moderation, until it ends', () => {
    expect(whyStoryNotPromotable(story(), NOW)).toBeNull();
  });

  it.each([
    ['none', null],
    ['one removed', story({ moderationStatus: 'REMOVED' })],
    ['one deleted', story({ deletedAt: NOW })],
    ['one whose time is over', story({ expiresAt: NOW })],
    [
      'one of a banned Profile',
      story({ profile: { privacyLevel: 'PUBLIC', isAccountBanned: true } }),
    ],
    [
      'one deleted while it waited for the check',
      story({ deletedAt: NOW, moderationPassedAt: null }),
    ],
  ])('says %s is not there', (_what, given) => {
    expect(whyStoryNotPromotable(given, NOW)).toBe(ErrorCode.STORY_NOT_FOUND);
  });

  it.each([
    ['not checked yet', story({ moderationPassedAt: null })],
    ['held for staff to look at', story({ moderationStatus: 'FLAGGED' })],
    ['hidden while staff look at it', story({ moderationStatus: 'HIDDEN' })],
  ])('says to wait for one %s', (_what, given) => {
    expect(whyStoryNotPromotable(given, NOW)).toBe(
      ErrorCode.CONTENT_UNDER_REVIEW,
    );
  });

  it.each([
    ['for close friends', story({ isCloseFriendsOnly: true })],
    ['not published yet', story({ scheduledStatus: 'SCHEDULED' })],
    [
      'of a private Profile',
      story({ profile: { privacyLevel: 'PRIVATE', isAccountBanned: false } }),
    ],
  ])('says one %s is not public', (_what, given) => {
    expect(whyStoryNotPromotable(given, NOW)).toBe(
      ErrorCode.PROMOTION_CONTENT_NOT_PUBLIC,
    );
  });
});
