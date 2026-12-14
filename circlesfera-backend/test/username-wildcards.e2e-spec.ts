import type { INestApplication } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, type TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { CommentsService } from '../src/comments/comments.service.js';
import { FollowsService } from '../src/follows/follows.service.js';
import { PostCollaboratorsService } from '../src/posts/post-collaborators.service.js';
import { PostDistributionService } from '../src/posts/services/post-distribution.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { ProfilesService } from '../src/profiles/profiles.service.js';
import { SearchService } from '../src/search/search.service.js';
import { TeamService } from '../src/team/team.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment */

// A case-insensitive lookup by username compiles to Postgres ILIKE: unless
// the value is escaped, `_` matches any one character and `%` any run, so
// one username finds another Profile. A mocked database cannot see this; a
// real one does. Three Profiles whose usernames differ only where `_` would
// match: each lookup must find its own, and a pattern must find nobody.
describe('Usernames are looked up by value, never as a pattern (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let csrfToken: string;
  let csrfCookie: string;

  const id = uniqueSuffix();
  const person = (key: string, username: string) => ({
    email: `wild_${key}_${id}@example.com`,
    password: `Password-${key}-123!`,
    username,
    dateOfBirth: '1990-01-15',
  });
  // Registered in this order, which a pattern cannot get in the way of: the
  // underscore first, then the dot and the x, which it would match.
  const under = person('under', `ja_${id}`);
  const dot = person('dot', `ja.${id}`);
  const ex = person('x', `jax${id}`);
  // For signing up: the dot taken, then the underscore asked for.
  const takenDot = person('taken', `jb.${id}`);
  const askedUnder = person('asked', `jb_${id}`);
  const upper = person('upper', `JA_${id}`.toUpperCase());
  const emails = [under, dot, ex, takenDot, askedUnder, upper].map(
    (p) => p.email,
  );

  const profiles: Record<string, { id: string; userId: string }> = {};

  const register = (body: object) =>
    request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send(body);

  const login = (identifier: string, password: string) =>
    request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send({ identifier, password });

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);
    await prisma.user.deleteMany({ where: { email: { in: emails } } });

    const csrfRes = await request(app.getHttpServer()).get(
      '/api/v1/csrf-token',
    );
    csrfToken = csrfRes.body.csrfToken;
    csrfCookie =
      ((csrfRes.get('Set-Cookie') as string[]) || []).find((c) =>
        c.startsWith('x-csrf-token='),
      ) || '';

    for (const p of [under, dot, ex, takenDot]) {
      await register(p).expect(201);
    }
    for (const p of [under, dot, ex]) {
      const row = await prisma.profile.findUniqueOrThrow({
        where: { username: p.username },
        select: { id: true, userId: true, signInId: true },
      });
      profiles[p.username] = row;
      // Following and inviting are writes that ask for a confirmed email.
      await prisma.signIn.update({
        where: { id: row.signInId! },
        data: { emailVerified: new Date() },
      });
    }
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
    await app.close();
  });

  describe('signing up', () => {
    it('takes jb_ while jb. exists, and still refuses JA_ while ja_ exists', async () => {
      // A dot is not an underscore.
      await register(askedUnder).expect(201);
      // The same username in other case is the same username.
      const res = await register(upper).expect(409);
      expect(res.body.message).toBe('Username already taken');
    });

    it('tells a username is free when only a pattern of it is taken', async () => {
      const profilesService = app.get(ProfilesService);
      // `j__` would match ja. and jax.
      await expect(
        profilesService.checkUsernameAvailability(`j__${id}`),
      ).resolves.toMatchObject({ available: true });
      await expect(
        profilesService.checkUsernameAvailability(`JA.${id}`),
      ).resolves.toMatchObject({ available: false });
    });
  });

  describe('signing in by username', () => {
    it('never resolves an account through % or _', async () => {
      for (const identifier of ['%', '_', '%%', `%${id}`, `j%`]) {
        const res = await login(identifier, under.password).expect(401);
        // The answer for an identifier that names nobody: no account was
        // found, so no password was checked against one.
        expect(res.body.message).toBe('Invalid email, username or password');
      }
    });

    it('signs in each Profile with its own username only: j_. does not stand for ja.', async () => {
      const res = await login(`j_.${id}`, dot.password).expect(401);
      expect(res.body.message).toBe('Invalid email, username or password');

      await login(under.username, under.password).expect(200);
      await login(dot.username, dot.password).expect(200);
      await login(ex.username, ex.password).expect(200);
      // The case of the username does not matter.
      await login(under.username.toUpperCase(), under.password).expect(200);
      // ja_ names ja_, so the password of ja. does not open it.
      const wrong = await login(under.username, dot.password).expect(401);
      expect(wrong.body.message).toBe('Invalid credentials');
    });
  });

  describe('looking a Profile up', () => {
    it('opens each Profile by its own username, and none by a pattern', async () => {
      const profilesService = app.get(ProfilesService);
      for (const p of [dot, ex, under]) {
        const found = await profilesService.getProfile(p.username);
        expect(found.id).toBe(profiles[p.username].id);
      }
      await expect(profilesService.getProfile(`j_.${id}`)).rejects.toThrow(
        'Profile not found',
      );
      await expect(profilesService.getProfile(`%${id}`)).rejects.toThrow(
        'Profile not found',
      );
    });

    it('follows the Profile named, and nobody for a pattern', async () => {
      const follows = app.get(FollowsService);
      const follower = profiles[ex.username];
      await follows.toggle(under.username, follower.id, follower.userId);
      const rows = await prisma.follow.findMany({
        where: { followerId: follower.id },
        select: { followingId: true },
      });
      expect(rows).toEqual([{ followingId: profiles[under.username].id }]);

      await expect(
        follows.toggle(`j_.${id}`, follower.id, follower.userId),
      ).rejects.toThrow('User not found');
    });

    it('blocks the Profile named, and nobody for a pattern', async () => {
      const follows = app.get(FollowsService);
      const blocker = profiles[dot.username];
      await follows.blockUser(blocker.id, under.username);
      const rows = await prisma.block.findMany({
        where: { blockerId: blocker.id },
        select: { blockedId: true },
      });
      expect(rows).toEqual([{ blockedId: profiles[under.username].id }]);

      await expect(follows.blockUser(blocker.id, `j_x${id}`)).rejects.toThrow(
        'User not found',
      );
      expect(
        await prisma.block.count({ where: { blockerId: blocker.id } }),
      ).toBe(1);
    });

    it('invites to a team the person of the username named, and nobody for a pattern', async () => {
      const team = app.get(TeamService);
      const owner = profiles[ex.username];
      await prisma.profile.update({
        where: { id: owner.id },
        data: { accountType: 'BUSINESS', verificationLevel: 'BUSINESS' },
      });

      await expect(
        team.invite(owner.userId, owner.id, {
          username: `j_.${id}`,
          role: 'EDITOR',
        }),
      ).rejects.toThrow('No profile with that username');

      await team.invite(owner.userId, owner.id, {
        username: under.username,
        role: 'EDITOR',
      });
      const members = await prisma.profileMember.findMany({
        where: { profileId: owner.id },
        select: { userId: true },
      });
      expect(members).toEqual([{ userId: profiles[under.username].userId }]);
    });

    it('invites as collaborator the Profile named, and nobody for a pattern', async () => {
      const collaborators = app.get(PostCollaboratorsService);
      const post = await prisma.post.create({
        data: { profileId: profiles[under.username].id, caption: 'wildcards' },
        select: { id: true },
      });

      // `j_x` would match jax, which is not blocked by or blocking ja_.
      await expect(collaborators.invite(post.id, `j_x${id}`)).rejects.toThrow(
        'User not found',
      );

      await collaborators.invite(post.id, ex.username);
      const row = await prisma.postCollaborator.findUniqueOrThrow({
        where: { postId: post.id },
        select: { profileId: true },
      });
      expect(row.profileId).toBe(profiles[ex.username].id);
    });
  });

  describe('searching', () => {
    it('reads a typed underscore as an underscore', async () => {
      const typed = `a_${id}`;
      const profilesService = app.get(ProfilesService);
      const found = await profilesService.searchProfiles(typed);
      expect(found.map((p) => p.username)).toEqual([under.username]);

      const search = app.get(SearchService);
      const people = await search.searchUsers(typed);
      expect(people.map((p: { username: string }) => p.username)).toEqual([
        under.username,
      ]);
    });

    it('reads a typed % as a %', async () => {
      const profilesService = app.get(ProfilesService);
      await expect(profilesService.searchProfiles(`ja%${id}`)).resolves.toEqual(
        [],
      );
    });
  });

  // A username is one name whatever its case (PD-110): a mention written in
  // any case reaches its Profile, once, and `_` in it is an underscore.
  describe('mentioning', () => {
    // ja_ written in three cases, none of them the one it was registered in;
    // ja., which an unescaped `_` would match, is not mentioned at all.
    const text = `hola @JA_${id} @Ja_${id} @jA_${id.toUpperCase()} y adios`;

    const mentioned = async (write: () => Promise<unknown>) => {
      const emit = vi.spyOn(app.get(EventEmitter2), 'emit');
      try {
        await write();
        return emit.mock.calls
          .filter(([event, payload]) => {
            const p = payload as { type?: string };
            return event === 'notification.create' && p.type === 'MENTION';
          })
          .map(
            ([, payload]) => (payload as { recipientId: string }).recipientId,
          );
      } finally {
        emit.mockRestore();
      }
    };

    it('reaches the Profile from a post, once, whatever the case', async () => {
      const post = await prisma.post.create({
        data: { profileId: profiles[ex.username].id, caption: text },
        select: { id: true },
      });

      const reached = await mentioned(() =>
        app
          .get(PostDistributionService)
          .dispatchScheduledPostPublished(post.id),
      );

      expect(reached).toEqual([profiles[under.username].id]);
    });

    it('reaches the Profile from a comment, once, whatever the case', async () => {
      const author = profiles[ex.username];
      const post = await prisma.post.create({
        data: { profileId: author.id, caption: 'comments' },
        select: { id: true },
      });

      const reached = await mentioned(() =>
        app.get(CommentsService).create(post.id, author.id, { content: text }),
      );

      expect(reached).toEqual([profiles[under.username].id]);
    });
  });
});
