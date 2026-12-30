import type { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import type { AccountStateService } from '../auth/services/account-state.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { MediaGrantService } from './media-grant.service.js';

const VIEWER = {
  userId: '0b8f6a52-3c1d-4e7a-9f20-1a2b3c4d5e6f',
  profileId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
  signInId: '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b',
};
const OTHER_VIEWER = {
  ...VIEWER,
  profileId: 'c4d5e6f7-a8b9-4c0d-9e1f-2a3b4c5d6e7f',
};
const FOLDER = '3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d';
const OTHER_FOLDER = '7d6c5b4a-3f2e-4d1c-8b0a-9f8e7d6c5b4a';
const NOW = Date.UTC(2026, 11, 18, 12, 3, 20);
const MINUTE = 60_000;
// The one VIEWER had for posts/a.jpg at NOW when grants had one form only.
const EARLIER_GRANT =
  'AViu-MTHPtD5-VOy-lYR2V4NGcs1v_VR5-6JW8P8LGxURzM01T6NTHlvmaCWUG1rJDQ3e1-Klur7hH1uBKCsUxFK6-jEzoHldi4BD6a0ga6C';

function grantsWith(secret: string | undefined): MediaGrantService {
  const config = { get: () => secret } as unknown as ConfigService;
  return new MediaGrantService(
    config,
    {} as PrismaService,
    {} as AccountStateService,
  );
}

const grants = grantsWith('a-session-secret-for-tests');

describe('MediaGrantService', () => {
  it('reads back the viewer of a grant for the file it was issued for', () => {
    const token = grants.issue(VIEWER, 'posts/a.jpg', NOW);

    expect(grants.read(token, 'posts/a.jpg', NOW + MINUTE)).toEqual(VIEWER);
  });

  it('refuses the grant of one file for another file', () => {
    const token = grants.issue(VIEWER, 'posts/a.jpg', NOW);

    expect(grants.read(token, 'posts/b.jpg', NOW)).toBeNull();
    expect(grants.read(token, 'posts/a.jpg.mp4', NOW)).toBeNull();
  });

  it("covers every file of a video's stream folder, and no other folder", () => {
    const token = grants.issue(VIEWER, `${FOLDER}/master.m3u8`, NOW);

    expect(grants.read(token, `${FOLDER}/720p_003.ts`, NOW)).toEqual(VIEWER);
    expect(grants.read(token, `${FOLDER}/720p/index.m3u8`, NOW)).toEqual(
      VIEWER,
    );
    expect(grants.read(token, `${OTHER_FOLDER}/720p_003.ts`, NOW)).toBeNull();
    // The video file beside the folder is a file of its own.
    expect(grants.read(token, `${FOLDER}.mp4`, NOW)).toBeNull();
  });

  it('gives a file in an ordinary folder no folder scope', () => {
    const token = grants.issue(VIEWER, 'avatars/a.jpg', NOW);

    expect(grants.read(token, 'avatars/b.jpg', NOW)).toBeNull();
  });

  it('lasts at least ten minutes and less than twenty, then is refused', () => {
    const token = grants.issue(VIEWER, 'posts/a.jpg', NOW);
    const expiresAt = grants.expiresAt(NOW);

    expect(expiresAt - NOW).toBeGreaterThanOrEqual(10 * MINUTE);
    expect(expiresAt - NOW).toBeLessThan(20 * MINUTE);
    expect(grants.read(token, 'posts/a.jpg', expiresAt - 1)).toEqual(VIEWER);
    expect(grants.read(token, 'posts/a.jpg', expiresAt)).toBeNull();
    expect(grants.read(token, 'posts/a.jpg', NOW + 30 * MINUTE)).toBeNull();
  });

  it.each([
    ['late in a second', Date.parse('2026-12-18T12:00:00.999Z')],
    ['on a boundary', Date.parse('2026-12-18T12:00:00.000Z')],
    ['just after a boundary', Date.parse('2026-12-18T12:00:00.001Z')],
  ])('lasts at least ten minutes when issued %s', (_, issuedAt) => {
    const expiresAt = grants.expiresAt(issuedAt);

    expect(expiresAt - issuedAt).toBeGreaterThanOrEqual(10 * MINUTE);
    expect(expiresAt - issuedAt).toBeLessThan(20 * MINUTE);
    expect(expiresAt % 1000).toBe(0);
    const token = grants.issue(VIEWER, 'posts/a.jpg', issuedAt);
    expect(
      grants.read(token, 'posts/a.jpg', issuedAt + 10 * MINUTE - 1),
    ).toEqual(VIEWER);
  });

  it('refuses a grant with any one byte changed', () => {
    const token = grants.issue(VIEWER, 'posts/a.jpg', NOW);
    const raw = Buffer.from(token, 'base64url');

    for (let i = 0; i < raw.length; i++) {
      const changed = Buffer.from(raw);
      changed[i] ^= 0x01;
      expect(
        grants.read(changed.toString('base64url'), 'posts/a.jpg', NOW),
      ).toBeNull();
    }
  });

  it('refuses what is not a grant, without throwing', () => {
    const token = grants.issue(VIEWER, 'posts/a.jpg', NOW);

    for (const bad of [
      '',
      'x',
      token.slice(1),
      `${token}A`,
      `${token.slice(0, -1)}+`,
      'A'.repeat(100_000),
    ]) {
      expect(grants.read(bad, 'posts/a.jpg', NOW)).toBeNull();
    }
  });

  it('gives the same address for the same viewer, file and expiry', () => {
    const token = grants.issue(VIEWER, 'posts/a.jpg', NOW);

    expect(grants.issue(VIEWER, 'posts/a.jpg', NOW + MINUTE)).toBe(token);
    // The next expiry is another grant.
    expect(grants.issue(VIEWER, 'posts/a.jpg', NOW + 20 * MINUTE)).not.toBe(
      token,
    );
  });

  it('gives another viewer another grant', () => {
    expect(grants.issue(OTHER_VIEWER, 'posts/a.jpg', NOW)).not.toBe(
      grants.issue(VIEWER, 'posts/a.jpg', NOW),
    );
  });

  it("marks a team member's grant in a form of its own, which cannot be passed off as the owner's", () => {
    const member = { ...VIEWER, memberRole: 'EDITOR' as const };
    const token = grants.issue(member, 'posts/a.jpg', NOW);
    const raw = Buffer.from(token, 'base64url');

    // The first byte is the form: the owner's is the one there always was.
    expect(raw[0]).toBe(2);
    const owners = grants.issue(VIEWER, 'posts/a.jpg', NOW);
    expect(Buffer.from(owners, 'base64url')[0]).toBe(1);
    // It reads back to the person alone: their role is looked up at each use.
    expect(grants.read(token, 'posts/a.jpg', NOW)).toEqual(VIEWER);
    raw[0] = 1;
    expect(
      grants.read(raw.toString('base64url'), 'posts/a.jpg', NOW),
    ).toBeNull();
  });

  it('reads a grant given before team members had any', () => {
    // As this secret signed it, for this viewer and file.
    expect(grants.read(EARLIER_GRANT, 'posts/a.jpg', NOW)).toEqual(VIEWER);
    expect(grants.issue(VIEWER, 'posts/a.jpg', NOW)).toBe(EARLIER_GRANT);
  });

  it('names nobody in the address', () => {
    const token = grants.issue(VIEWER, 'posts/a.jpg', NOW);
    const hex = Buffer.from(token, 'base64url').toString('hex');

    for (const id of Object.values(VIEWER)) {
      expect(token).not.toContain(id);
      expect(hex).not.toContain(id.replace(/-/g, ''));
      expect(hex).not.toContain(id.replace(/-/g, '').slice(0, 8));
    }
  });

  it('issues for UUIDs only', () => {
    expect(() =>
      grants.issue({ ...VIEWER, profileId: 'profile-1' }, 'posts/a.jpg', NOW),
    ).toThrow();
  });

  it('is not read with keys of another secret', () => {
    const token = grants.issue(VIEWER, 'posts/a.jpg', NOW);

    expect(
      grantsWith('another-secret').read(token, 'posts/a.jpg', NOW),
    ).toBeNull();
  });

  it('issues nothing and reads nothing without the session secret', () => {
    const token = grants.issue(VIEWER, 'posts/a.jpg', NOW);
    const unset = grantsWith(undefined);

    expect(() => unset.issue(VIEWER, 'posts/a.jpg', NOW)).toThrow(
      'JWT_SECRET is not set',
    );
    expect(unset.read(token, 'posts/a.jpg', NOW)).toBeNull();
    expect(grantsWith('  ').read(token, 'posts/a.jpg', NOW)).toBeNull();
  });
});
