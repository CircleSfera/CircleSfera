import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { expect } from 'vitest';

/**
 * Sign in an account made by the factories (password `Password123!`) and
 * return its session cookie, `access_token=...`, for reads that ask for a
 * session (PD-095: content is read with an account only).
 */
export async function signIn(
  app: INestApplication,
  email: string,
  password = 'Password123!',
): Promise<string> {
  const csrfRes = await request(app.getHttpServer()).get('/api/v1/csrf-token');
  const csrfToken = csrfRes.body.csrfToken as string;
  const csrfCookie =
    ((csrfRes.get('Set-Cookie') as string[]) ?? [])
      .find((c) => c.startsWith('x-csrf-token='))
      ?.split(';')[0] ?? '';

  const res = await request(app.getHttpServer())
    .post('/api/v1/auth/login')
    .set('Cookie', [csrfCookie])
    .set('x-csrf-token', csrfToken)
    .send({ identifier: email, password })
    .expect(200);
  const cookie = ((res.get('Set-Cookie') as string[]) ?? [])
    .find((c) => c.startsWith('access_token='))
    ?.split(';')[0];
  expect(cookie).toBeDefined();
  return cookie as string;
}
