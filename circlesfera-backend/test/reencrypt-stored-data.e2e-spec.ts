import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CryptoService } from '../src/common/services/crypto.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  reencryptColumn,
  STORED_CIPHERTEXTS,
} from '../src/scripts/stored-ciphertexts.js';
import {
  createDirectConversation,
  createMessage,
  createUserWithProfile,
} from './factories/index.js';
import { uniqueSuffix } from './utils/unique-id.js';

const LAST_CHANGE = new Date('2026-03-01T10:00:00.000Z');

// Changing the encryption key, against the real database: one value of every
// kind that is kept encrypted opens with the new key alone afterwards. Rows
// of others, which neither key opens, stay as they are.
describe('Encrypting what is stored with a new key (e2e)', () => {
  const id = uniqueSuffix();
  const prisma = new PrismaService(process.env.DATABASE_URL ?? '');
  const oldKey = CryptoService.deriveKey(`the-key-before-${id}-of-32-chars!!`);
  const newKey = CryptoService.deriveKey(`the-new-key-${id}-of-32-characters!`);
  const seal = (text: string) => CryptoService.encryptWithKey(text, oldKey);
  const userIds: string[] = [];
  let adminId: string;
  let conversationId: string;
  // One row of each, by where it is kept.
  const rows: Record<string, { id: string; text: string }> = {};

  const readAll = async () =>
    Object.fromEntries(
      await Promise.all(
        STORED_CIPHERTEXTS.map(async ({ model, column }) => {
          const key = `${model}.${column}`;
          const row = await (
            prisma[model] as unknown as {
              findUnique(args: object): Promise<Record<string, string>>;
            }
          ).findUnique({
            where: { id: rows[key].id },
            select: { [column]: true },
          });
          return [key, row[column]] as const;
        }),
      ),
    );
  const reencryptAll = async () => {
    let updated = 0;
    for (const stored of STORED_CIPHERTEXTS) {
      updated += (await reencryptColumn(prisma, stored, oldKey, newKey))
        .updated;
    }
    return updated;
  };

  beforeAll(async () => {
    const ana = await createUserWithProfile(prisma);
    const leo = await createUserWithProfile(prisma);
    userIds.push(ana.user.id, leo.user.id);
    const conversation = await createDirectConversation(
      prisma,
      ana.profile.id,
      leo.profile.id,
    );
    conversationId = conversation.id;
    const message = await createMessage(
      prisma,
      conversationId,
      ana.profile.id,
      seal('hello'),
    );
    const signIn = await prisma.signIn.findFirstOrThrow({
      where: { userId: ana.user.id },
      select: { id: true },
    });
    await prisma.signIn.update({
      where: { id: signIn.id },
      data: { twoFactorSecret: seal('SECRET-OF-ANA') },
    });
    const admin = await prisma.adminIdentity.create({
      data: {
        email: `staff_${id}@example.com`,
        passwordHash: 'none',
        displayName: 'Staff',
        totpSecret: seal('SECRET-OF-STAFF'),
      },
      select: { id: true },
    });
    adminId = admin.id;
    const company = await prisma.companyVerification.create({
      data: {
        profileId: ana.profile.id,
        kind: 'COMPANY',
        legalName: `Company ${id}`,
        country: 'ES',
        domainToken: `token-${id}`,
        updatedAt: LAST_CHANGE,
        taxId: seal('B00000000'),
        registrationNumber: seal('REG/1'),
        documents: {
          create: {
            fileName: 'document.pdf',
            contentType: 'application/pdf',
            sizeBytes: 4,
            content: seal(Buffer.from('%PDF').toString('base64')),
          },
        },
      },
      select: { id: true, documents: { select: { id: true } } },
    });
    Object.assign(rows, {
      'message.content': { id: message.id, text: 'hello' },
      'signIn.twoFactorSecret': { id: signIn.id, text: 'SECRET-OF-ANA' },
      'adminIdentity.totpSecret': { id: adminId, text: 'SECRET-OF-STAFF' },
      'companyVerification.taxId': { id: company.id, text: 'B00000000' },
      'companyVerification.registrationNumber': {
        id: company.id,
        text: 'REG/1',
      },
      'companyVerificationDocument.content': {
        id: company.documents[0].id,
        text: Buffer.from('%PDF').toString('base64'),
      },
    });
  });

  afterAll(async () => {
    await prisma.conversation.deleteMany({ where: { id: conversationId } });
    await prisma.companyVerification.deleteMany({
      where: { legalName: `Company ${id}` },
    });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.adminIdentity.deleteMany({ where: { id: adminId } });
    await prisma.$disconnect();
  });

  it('leaves one of every kind open with the new key alone, and nothing to do again', async () => {
    expect(await reencryptAll()).toBe(STORED_CIPHERTEXTS.length);

    const kept = await readAll();
    for (const [key, { text }] of Object.entries(rows)) {
      expect(CryptoService.decryptWithKey(kept[key], newKey), key).toBe(text);
      expect(() => CryptoService.decryptWithKey(kept[key], oldKey)).toThrow();
    }

    expect(await reencryptAll()).toBe(0);
    expect(await readAll()).toEqual(kept);

    // What is deleted some time after its last change still is.
    const company = await prisma.companyVerification.findUniqueOrThrow({
      where: { id: rows['companyVerification.taxId'].id },
      select: { updatedAt: true },
    });
    expect(company.updatedAt).toEqual(LAST_CHANGE);
  });
});
