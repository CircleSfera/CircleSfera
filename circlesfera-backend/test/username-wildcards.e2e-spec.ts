import type { INestApplication } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Prisma } from '@prisma/client';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { CommentsService } from '../src/comments/comments.service.js';
import {
  usernameEquals,
  usernameIn,
} from '../src/common/utils/like-filter.util.js';
import { FollowsService } from '../src/follows/follows.service.js';
import { PostCollaboratorsService } from '../src/posts/post-collaborators.service.js';
import { PostDistributionService } from '../src/posts/services/post-distribution.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { ProfileNamesService } from '../src/profiles/profile-names.service.js';
import { ProfilesService } from '../src/profiles/profiles.service.js';
import { SearchService } from '../src/search/search.service.js';
import { TeamService } from '../src/team/team.service.js';
import { uniqueSuffix } from './utils/unique-id.js';
import { retryOnWriteConflict } from './utils/write-conflict.js';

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
  // For renaming: one Profile that renames, one holding a name with an
  // underscore, one holding a name with a dot.
  const renamer = person('renamer', `jr${id}`);
  const holderUnder = person('hunder', `jd_${id}`);
  const holderDot = person('hdot', `jc.${id}`);
  const emails = [
    under,
    dot,
    ex,
    takenDot,
    askedUnder,
    upper,
    renamer,
    holderUnder,
    holderDot,
  ].map((p) => p.email);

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
    // Following, inviting and mentioning notify in the background: the
    // cleanup can meet a notification still being created.
    await retryOnWriteConflict(() =>
      prisma.user.deleteMany({ where: { email: { in: emails } } }),
    );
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
      const names = app.get(ProfileNamesService);
      // `j__` would match ja. and jax.
      await expect(
        names.checkUsernameAvailability(`j__${id}`),
      ).resolves.toMatchObject({ available: true });
      await expect(
        names.checkUsernameAvailability(`JA.${id}`),
      ).resolves.toMatchObject({ available: false });
    });
  });

  describe('renaming', () => {
    // There is one /jd_, whatever the case: a rename to a name another
    // Profile has in any case is refused, and only the name itself counts,
    // never a pattern of it.
    let session: string[];

    const rename = (username: string) =>
      request(app.getHttpServer())
        .put('/api/v1/profiles/me')
        .set('Cookie', session)
        .set('x-csrf-token', csrfToken)
        .send({ username });

    beforeAll(async () => {
      for (const p of [renamer, holderUnder, holderDot]) {
        await register(p).expect(201);
      }
      const row = await prisma.profile.findUniqueOrThrow({
        where: { username: renamer.username },
        select: { id: true, userId: true, signInId: true },
      });
      profiles[renamer.username] = row;
      await prisma.signIn.update({
        where: { id: row.signInId! },
        data: { emailVerified: new Date() },
      });
      const res = await login(renamer.username, renamer.password).expect(200);
      const cookies = (res.get('Set-Cookie') as string[]) || [];
      const access = cookies.find((c) => c.startsWith('access_token='));
      expect(access).toBeDefined();
      const csrf =
        cookies.find((c) => c.startsWith('x-csrf-token=')) ?? csrfCookie;
      session = [access!.split(';')[0], csrf.split(';')[0]];
    });

    it('refuses JD_ while jd_ is another Profile', async () => {
      const res = await rename(`JD_${id}`.toUpperCase()).expect(400);
      expect(res.body.errorCode).toBe('USERNAME_TAKEN');
      expect(res.body.message).toBe('This username is already taken');
      const row = await prisma.profile.findUniqueOrThrow({
        where: { id: profiles[renamer.username].id },
        select: { username: true },
      });
      expect(row.username).toBe(renamer.username);
    });

    it('takes jd. while jd_ exists, and jc_ while jc. exists: _ is not a wildcard', async () => {
      const toDot = await rename(`jd.${id}`).expect(200);
      expect(toDot.body.username).toBe(`jd.${id}`);
      // Unescaped, `jc_` would match jc. and be refused.
      const toUnder = await rename(`jc_${id}`).expect(200);
      expect(toUnder.body.username).toBe(`jc_${id}`);
    });

    it('lets a Profile change only the case of its own name: it is still the same name', async () => {
      const res = await rename(`JC_${id}`.toUpperCase()).expect(200);
      expect(res.body.username).toBe(`JC_${id}`.toUpperCase());
      // /jc_ in any case opens this Profile, and jc. stays the other one's.
      const profilesService = app.get(ProfilesService);
      const found = await profilesService.getProfile(`jc_${id}`);
      expect(found.id).toBe(profiles[renamer.username].id);
      const other = await profilesService.getProfile(holderDot.username);
      expect(other.id).not.toBe(profiles[renamer.username].id);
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
      await login(`jA.${id.toUpperCase()}`, dot.password).expect(200);
      // ja_ names ja_, so the password of ja. does not open it.
      const wrong = await login(under.username, dot.password).expect(401);
      expect(wrong.body.message).toBe('Invalid email, username or password');
    });

    it('answers a wrong password exactly as a username that names nobody', async () => {
      const answer = ({ body }: { body: Record<string, unknown> }) => {
        const { timestamp: _moment, correlationId: _id, ...rest } = body;
        return rest;
      };
      const wrong = await login(under.username, dot.password).expect(401);
      const nobody = await login(`nobody_${id}`, dot.password).expect(401);
      // All but the moment and the request's id: the same.
      expect(answer(nobody)).toEqual(answer(wrong));
      expect(answer(wrong)).toMatchObject({
        statusCode: 401,
        message: 'Invalid email, username or password',
        errorCode: 'SIGN_IN_REFUSED',
      });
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

    it('opens each Profile by its username written in any case', async () => {
      const profilesService = app.get(ProfilesService);
      for (const p of [dot, ex, under]) {
        const mixed = [...p.username]
          .map((c, i) => (i % 2 ? c.toUpperCase() : c))
          .join('');
        const found = await profilesService.getProfile(mixed);
        expect(found.id).toBe(profiles[p.username].id);
        expect(found.username).toBe(p.username);
      }
    });

    // The lookups compare lower(username) with lower() of each name, by
    // value: in a list too, `_` and `%` are only themselves, a name written
    // in several cases finds its Profile once, and no name finds nobody.
    it('finds by value through the shared lookups, alone or in a list', async () => {
      const named = async (where: Prisma.ProfileWhereInput) =>
        (await prisma.profile.findMany({ where, select: { username: true } }))
          .map((p) => p.username)
          .sort();

      expect(await named(usernameEquals(`JA_${id}`))).toEqual([under.username]);
      expect(await named(usernameEquals(`j%${id}`))).toEqual([]);
      expect(await named(usernameEquals(`ja%`))).toEqual([]);
      expect(
        await named(
          usernameIn([
            '%',
            '_',
            `j_.${id}`,
            `j__${id}`,
            `JA_${id}`,
            `ja_${id}`,
            `JA.${id}`,
          ]),
        ),
      ).toEqual([dot.username, under.username].sort());
      expect(await named(usernameIn([]))).toEqual([]);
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
      // Searched by a Profile in no block with ja_.
      const found = await profilesService.searchProfiles(
        typed,
        profiles[ex.username].id,
      );
      expect(found.map((p) => p.username)).toEqual([under.username]);

      const search = app.get(SearchService);
      const people = await search.searchUsers(typed);
      expect(people.map((p: { username: string }) => p.username)).toEqual([
        under.username,
      ]);
    });

    it('reads a typed % as a %', async () => {
      const profilesService = app.get(ProfilesService);
      await expect(
        profilesService.searchProfiles(`ja%${id}`, profiles[ex.username].id),
      ).resolves.toEqual([]);
    });
  });

  // A username is one name whatever its case: a mention written in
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
        app.get(PostDistributionService).sendOut(post.id),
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
