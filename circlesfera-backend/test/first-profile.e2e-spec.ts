import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AdminUsersService } from '../src/admin/admin-users.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

// Staff see an account by its first Profile, the oldest, and give a level to
// that one. The database moves a row when it changes and answers in no fixed
// order unless it is asked for one, which only a real database shows.
describe('The first Profile of an account (e2e)', () => {
  const id = uniqueSuffix()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  const email = `first_${id}@example.com`;
  const oldest = `first_old_${id}`.slice(0, 30);
  const newest = `first_new_${id}`.slice(0, 30);
  const prisma = new PrismaService(process.env.DATABASE_URL ?? '');
  const users = new AdminUsersService(
    prisma,
    {} as never,
    {} as never,
    { del: vi.fn() } as never,
    {} as never,
    {} as never,
    { emit: vi.fn() } as never,
    {} as never,
    {} as never,
  );
  // Empty until they are known: with no value at all, the clean-up of a set-up
  // that failed would delete every row.
  let userId = '';
  let adminId = '';

  beforeAll(async () => {
    adminId = (
      await prisma.adminIdentity.create({
        data: {
          email: `staff_${id}@example.com`,
          passwordHash: 'x',
          displayName: 'Staff',
        },
      })
    ).id;
    const user = await prisma.user.create({
      data: { email, dateOfBirth: new Date('1990-01-15') },
    });
    userId = user.id;
    // The oldest is written last: the order of the rows is not that of age.
    await prisma.profile.create({
      data: { userId, username: newest, createdAt: new Date('2026-05-01') },
    });
    await prisma.profile.create({
      data: { userId, username: oldest, createdAt: new Date('2026-01-01') },
    });
  });

  afterAll(async () => {
    await prisma.adminAuditLog.deleteMany({ where: { adminId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.adminIdentity.deleteMany({ where: { id: adminId } });
    await prisma.$disconnect();
  });

  it('is the one whose level staff change, however many times', async () => {
    await users.updateUserStatus(adminId, userId, {
      verificationLevel: 'VERIFIED',
    });
    await users.updateUserStatus(adminId, userId, {
      verificationLevel: 'ELITE',
    });

    const profiles = await prisma.profile.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
      select: { username: true, verificationLevel: true },
    });
    expect(profiles).toEqual([
      { username: oldest, verificationLevel: 'ELITE' },
      { username: newest, verificationLevel: 'BASIC' },
    ]);
  });

  it('is the one the list and the panel of the account show', async () => {
    const detail = await users.getUserDetail(userId);
    expect(detail.profile?.username).toBe(oldest);
    expect(detail.profiles.map((profile) => profile.username)).toEqual([
      oldest,
      newest,
    ]);

    const list = await users.getUsers(1, 10, email);
    expect(list.data).toHaveLength(1);
    expect(list.data[0].profile?.username).toBe(oldest);
  });
});
