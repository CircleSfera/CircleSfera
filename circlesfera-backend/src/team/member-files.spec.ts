import type { ProfileMemberRole } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { ArchiveController } from '../archive/archive.controller.js';
import { CommentsController } from '../comments/comments.controller.js';
import { PostsController } from '../posts/posts.controller.js';
import { RecentlyDeletedController } from '../recently-deleted/recently-deleted.controller.js';
import { StoriesController } from '../stories/stories.controller.js';
import { UploadsController } from '../uploads/uploads.controller.js';
import { MEMBER_ALLOWED } from './member-allowed.decorator.js';
import {
  isFileAreaOpen,
  MEMBER_FILE_ACCESS,
  type MemberFileArea,
} from './member-files.js';

const AREAS = Object.keys(MEMBER_FILE_ACCESS) as MemberFileArea[];
const openTo = (role: ProfileMemberRole | null) =>
  AREAS.filter((area) => isFileAreaOpen(role, area));

describe('the files of a Profile open to its team members', () => {
  it('are these areas for each role; what the Profile keeps to itself is closed to all', () => {
    const opened = ['shown', 'authorOnly', 'heldComments', 'uploaded'];
    expect(openTo('ADMINISTRATOR')).toEqual(opened);
    expect(openTo('EDITOR')).toEqual(opened);
    expect(AREAS.filter((area) => !opened.includes(area))).toEqual([
      'messages',
      'collections',
      'drafts',
      'recordings',
    ]);
  });

  it('are all for the owner, and none for a role or an area not foreseen', () => {
    expect(openTo(null)).toEqual(AREAS);
    for (const role of ['GUEST', 'constructor', undefined]) {
      expect(openTo(role as ProfileMemberRole)).toEqual([]);
    }
    expect(isFileAreaOpen('EDITOR', 'exports' as MemberFileArea)).toBe(false);
  });

  it.each([
    ['shown', PostsController, 'findAll'],
    ['shown', StoriesController, 'findAll'],
    ['shown', CommentsController, 'findByPost'],
    ['authorOnly', ArchiveController, 'list'],
    ['authorOnly', RecentlyDeletedController, 'list'],
    ['heldComments', CommentsController, 'hidden'],
    ['uploaded', UploadsController, 'uploadFile'],
  ] as Array<[MemberFileArea, { prototype: object }, string]>)(
    'follow the route that shows them: %s, %s.%s',
    (area, controller, method) => {
      const handler = (controller.prototype as Record<string, object>)[method];
      expect(Reflect.getMetadata(MEMBER_ALLOWED, handler)).toBe(
        MEMBER_FILE_ACCESS[area],
      );
    },
  );
});
