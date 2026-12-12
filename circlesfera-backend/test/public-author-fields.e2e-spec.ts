import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createPost, createUserWithProfile } from './factories/index.js';
import { signIn } from './utils/sign-in.js';

/* eslint-disable @typescript-eslint/no-unsafe-member-access */

// Whoever wrote a post comes with it, to anyone who may read the post: any
// other signed-in account (PD-095). What comes of them never tells who the
// person or the sign-in behind the Profile is, nor how it was sanctioned or
// how it is set up.
describe('Public author fields (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let userId: string;
  let viewerUserId: string;
  let viewerCookie: string;
  let username: string;
  let postId: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);

    const author = await createUserWithProfile(prisma);
    userId = author.user.id;
    username = author.profile.username;
    await prisma.profile.update({
      where: { id: author.profile.id },
      data: { accountBanReason: 'What staff wrote', pushMessages: false },
    });
    postId = (
      await createPost(prisma, author.profile.id, { visibility: 'PUBLIC' })
    ).id;

    const viewer = await createUserWithProfile(prisma);
    viewerUserId = viewer.user.id;
    viewerCookie = await signIn(app, viewer.user.email);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({
      where: { id: { in: [userId, viewerUserId] } },
    });
    await app.close();
  });

  it('a post and the posts of a Profile, read by another account, carry its author without the person behind it', async () => {
    const answers = await Promise.all([
      request(app.getHttpServer())
        .get(`/api/v1/posts/${postId}`)
        .set('Cookie', [viewerCookie])
        .expect(200),
      request(app.getHttpServer())
        .get(`/api/v1/posts/user/${username}`)
        .set('Cookie', [viewerCookie])
        .expect(200),
    ]);

    const [one, list] = answers.map((a) => a.body);
    const listed = (list.data ?? list.items ?? list).find(
      (p: { id: string }) => p.id === postId,
    );
    for (const post of [one, listed]) {
      expect(post.profile.username).toBe(username);
      for (const hidden of [
        'userId',
        'signInId',
        'user',
        'accountBanReason',
        'pushMessages',
        'isAccountBanned',
      ]) {
        expect(post.profile).not.toHaveProperty(hidden);
      }
    }
    for (const { text } of answers) {
      expect(text).not.toContain(userId);
      expect(text).not.toContain('What staff wrote');
    }
  });

  it('a post and the posts of a Profile are not read without a session (PD-095)', async () => {
    for (const path of [
      `/api/v1/posts/${postId}`,
      `/api/v1/posts/user/${username}`,
    ]) {
      const res = await request(app.getHttpServer()).get(path).expect(401);
      // The error echoes the path; it carries nothing of the post.
      expect(res.body).not.toHaveProperty('profile');
      expect(res.body).not.toHaveProperty('data');
    }
  });
});
