import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type { AccountType, CompanyVerificationStatus } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AdminAccountStateService } from '../src/admin/admin-account-state.service.js';
import { AppModule } from '../src/app.module.js';
import {
  endedVerificationsBefore,
  markEndedVerifications,
} from '../src/company-verification/company-retention.js';
import { CompanyVerificationReviewService } from '../src/company-verification/company-verification-review.service.js';
import { KeptCompanyService } from '../src/company-verification/kept-company.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { ProfileEditingService } from '../src/profiles/profile-editing.service.js';
import { AccountErasureService } from '../src/users/account-erasure.service.js';
import { createUserWithProfile } from './factories/index.js';
import { uniqueSuffix } from './utils/unique-id.js';

// What is kept of a company verification, against the database: the approved
// one with its documents, also once its account is erased, until its time is
// over; nothing of what was not approved.
describe('Retention of company verifications (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminId = '';

  const id = uniqueSuffix();
  const users: string[] = [];
  const DAY = 24 * 60 * 60 * 1000;

  const business = async (accountType: AccountType = 'BUSINESS') => {
    const { user, profile } = await createUserWithProfile(prisma, {
      profile: { accountType, verificationLevel: 'BUSINESS' },
    });
    users.push(user.id);
    return { userId: user.id, profileId: profile.id };
  };

  const application = async (
    profileId: string,
    status: CompanyVerificationStatus,
    documentsKept: boolean[] = [],
  ) =>
    (
      await prisma.companyVerification.create({
        data: {
          profileId,
          status,
          kind: 'COMPANY',
          legalName: `Company ${id}`,
          country: 'ES',
          domainToken: `token-${id}`,
          documents: {
            create: documentsKept.map((keptIfApproved, i) => ({
              fileName: `document-${i}.pdf`,
              contentType: 'application/pdf',
              sizeBytes: 4,
              content: 'sealed',
              keptIfApproved,
            })),
          },
        },
      })
    ).id;

  const kept = (ids: string[]) =>
    prisma.companyVerification.findMany({
      where: { id: { in: ids } },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        profileId: true,
        status: true,
        endedAt: true,
        documents: { select: { fileName: true } },
      },
    });

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    adminId = (
      await prisma.adminIdentity.create({
        data: {
          email: `cvr_${id}@staff.example.com`,
          passwordHash: 'x',
          displayName: 'Company reviewer',
        },
      })
    ).id;
  });

  afterAll(async () => {
    await prisma.companyVerification.deleteMany({
      where: { legalName: `Company ${id}` },
    });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.adminAuditLog.deleteMany({ where: { adminId } });
    await prisma.adminIdentity.delete({ where: { id: adminId } });
    await app.close();
  });

  it('an approved one outlives its account with its documents, and what was not approved goes with it', async () => {
    const { userId, profileId } = await business();
    const first = await application(profileId, 'APPROVED', [true]);
    const rejected = await application(profileId, 'REJECTED');
    const second = await application(profileId, 'PENDING', [false, true]);

    await app
      .get(CompanyVerificationReviewService)
      .decide(adminId, second, { approve: true });
    const draft = await application(profileId, 'DRAFT', [true]);
    const all = [first, rejected, second, draft];

    const [replaced, , approved] = await kept(all);
    expect(replaced).toMatchObject({
      id: first,
      status: 'REPLACED',
      endedAt: expect.any(Date),
      documents: [{ fileName: 'document-0.pdf' }],
    });
    // The one uploaded while the form said it would be deleted is.
    expect(approved).toMatchObject({
      id: second,
      status: 'APPROVED',
      endedAt: null,
      documents: [{ fileName: 'document-1.pdf' }],
    });

    const deletedAt = new Date(Date.now() - 30 * DAY);
    await prisma.user.update({
      where: { id: userId },
      data: { isActive: false, deletedAt, scheduledDeletionAt: new Date() },
    });
    await expect(
      app.get(AccountErasureService).deleteScheduledUser(userId),
    ).resolves.toBe(true);
    // Staff still find the proof of an erased account, and nothing else.
    const found = await app
      .get(KeptCompanyService)
      .search(`company ${id}`.toUpperCase());
    expect(found.items.map((item) => item.id).sort()).toEqual(
      [first, second].sort(),
    );
    expect(found.items[0]).toMatchObject({ username: null });
    const following = await app
      .get(KeptCompanyService)
      .search(`company ${id}`, found.items[0].id);
    expect(following.items.map((item) => item.id)).toEqual([found.items[1].id]);

    expect(await kept(all)).toEqual([
      { ...replaced, profileId: null },
      { ...approved, profileId: null, endedAt: deletedAt },
    ]);

    // Its time is not over, and then it is.
    const deleteBefore = (cutoff: Date) =>
      prisma.companyVerification.deleteMany({
        where: { AND: [{ id: { in: all } }, endedVerificationsBefore(cutoff)] },
      });
    expect(await deleteBefore(deletedAt)).toEqual({ count: 0 });
    expect(await deleteBefore(new Date(Date.now() + DAY))).toEqual({
      count: 2,
    });
    expect(
      await prisma.companyVerificationDocument.count({
        where: { verificationId: { in: all } },
      }),
    ).toBe(0);
  });

  it('an end from before its Profile was a Business Profile again does not shorten what is kept', async () => {
    const { userId, profileId } = await business();
    const approved = await application(profileId, 'APPROVED');
    await prisma.companyVerification.update({
      where: { id: approved },
      data: { endedAt: new Date(Date.now() - 300 * DAY) },
    });
    const deletedAt = new Date();
    await prisma.user.update({
      where: { id: userId },
      data: { isActive: false, deletedAt, scheduledDeletionAt: deletedAt },
    });

    await app.get(AccountErasureService).deleteScheduledUser(userId);

    expect(await kept([approved])).toMatchObject([
      { profileId: null, endedAt: deletedAt },
    ]);
  });

  it('ends the day its Profile last stopped being a Business Profile, also when it returned and left the same day', async () => {
    const { userId, profileId } = await business('CREATOR');
    const approved = await application(profileId, 'APPROVED');
    const before = new Date(Date.now() - 300 * DAY);
    await prisma.companyVerification.update({
      where: { id: approved },
      data: { endedAt: before },
    });
    const since = new Date();

    // By the person, and by staff.
    await app
      .get(ProfileEditingService)
      .updateProfile(profileId, { accountType: 'BUSINESS' });
    expect((await kept([approved]))[0].endedAt).toBeNull();
    await app
      .get(AdminAccountStateService)
      .updateUserStatus(adminId, userId, { accountType: 'PERSONAL' });

    const [{ endedAt }] = await kept([approved]);
    expect(endedAt?.getTime()).toBeGreaterThanOrEqual(since.getTime());
  });

  it('ends when its Profile stops being a Business Profile, and stands again when it returns', async () => {
    const { profileId } = await business('CREATOR');
    const approved = await application(profileId, 'APPROVED');
    const standing = await application(
      (await business()).profileId,
      'APPROVED',
    );
    const both = [approved, standing];
    const now = new Date();

    await markEndedVerifications(prisma, now);
    expect((await kept(both)).map(({ endedAt }) => endedAt)).toEqual([
      now,
      null,
    ]);

    await prisma.profile.update({
      where: { id: profileId },
      data: { accountType: 'BUSINESS' },
    });
    await markEndedVerifications(prisma, new Date());
    expect((await kept(both)).map(({ endedAt }) => endedAt)).toEqual([
      null,
      null,
    ]);
  });
});
