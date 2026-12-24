import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { EmailService } from '../src/email/email.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { WaitlistService } from '../src/waitlist/waitlist.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

// An email is on the Waitlist once, however many times and at the same
// moment it is sent, and is written to once.
describe('Waitlist (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const email = `waitlist_${uniqueSuffix()}@example.com`;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    try {
      await prisma?.waitlist.deleteMany({ where: { email } });
    } finally {
      await app?.close();
    }
  });

  it('keeps an email once, in the language it was first left in', async () => {
    const confirm = vi
      .spyOn(app.get(EmailService), 'sendWaitlistJoinedEmail')
      .mockResolvedValue(undefined);
    const waitlist = app.get(WaitlistService);

    await waitlist.join(email, 'en');
    await Promise.all([waitlist.join(email, 'es'), waitlist.join(email, 'es')]);

    const rows = await prisma.waitlist.findMany({ where: { email } });
    expect(rows).toMatchObject([{ email, locale: 'en', status: 'VALID' }]);
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});
