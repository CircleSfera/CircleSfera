import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KeptCompanyService } from './kept-company.service.js';

const KEPT = { status: { in: ['APPROVED', 'REPLACED'] } };

describe('KeptCompanyService', () => {
  const prisma = {
    companyVerification: { findMany: vi.fn(), findFirst: vi.fn() },
    companyVerificationDocument: { findFirst: vi.fn() },
    adminAuditLog: { create: vi.fn() },
  };
  const crypto = {
    decrypt: vi.fn((text: string) => text.replace(/^enc\((.*)\)$/, '$1')),
  };
  let service: KeptCompanyService;

  const row = (over: object = {}) => ({
    id: 'app-1',
    status: 'APPROVED',
    legalName: 'Acme SL',
    endedAt: null,
    profile: { username: 'acme' },
    documents: [],
    ...over,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.adminAuditLog.create.mockResolvedValue({});
    service = new KeptCompanyService(prisma as never, crypto as never);
  });

  it('finds what was approved by legal name, domain or username, and never shows a number or a content', async () => {
    prisma.companyVerification.findMany.mockResolvedValue([row()]);
    await expect(service.search('50%_acme')).resolves.toEqual({
      items: [
        {
          id: 'app-1',
          status: 'APPROVED',
          legalName: 'Acme SL',
          endedAt: null,
          deletedFrom: null,
          username: 'acme',
          documents: [],
        },
      ],
      more: false,
    });
    const query = prisma.companyVerification.findMany.mock.calls[0][0];
    // What the person typed is text, never a pattern.
    const text = { contains: '50\\%\\_acme', mode: 'insensitive' };
    expect(query.where).toEqual({
      ...KEPT,
      OR: [
        { legalName: text },
        { domain: text },
        { profile: { is: { username: text } } },
      ],
    });
    expect(query.select).not.toHaveProperty('taxId');
    expect(query.select).not.toHaveProperty('registrationNumber');
    expect(query.select.documents.select).toEqual({ id: true });
    expect(prisma.adminAuditLog.create).not.toHaveBeenCalled();
  });

  it.each([
    ['2026-12-28T10:00:00.000Z', '2027-12-28T10:00:00.000Z'],
    ['2028-02-29T10:00:00.000Z', '2029-03-01T10:00:00.000Z'],
  ])(
    'one that ended on %s, of an erased account, is deleted from %s',
    async (ended, deleted) => {
      prisma.companyVerification.findMany.mockResolvedValue([
        row({ endedAt: new Date(ended), profile: null }),
      ]);
      const { items } = await service.search('acme');
      expect(items[0]).toMatchObject({
        username: null,
        deletedFrom: new Date(deleted),
      });
    },
  );

  it('shows twenty at most, and says when there are more', async () => {
    prisma.companyVerification.findMany.mockResolvedValue(
      Array.from({ length: 21 }, (_, i) => row({ id: `app-${i}` })),
    );
    const { items, more } = await service.search('acme');
    expect(items).toHaveLength(20);
    expect(more).toBe(true);
    const first = prisma.companyVerification.findMany.mock.calls[0][0];
    expect(first).not.toHaveProperty('cursor');

    prisma.companyVerification.findMany.mockResolvedValue([
      row({ id: 'app-20' }),
    ]);
    const next = await service.search('acme', 'app-19');
    expect(next).toMatchObject({ items: [{ id: 'app-20' }], more: false });
    expect(prisma.companyVerification.findMany.mock.calls[1][0]).toEqual({
      ...first,
      cursor: { id: 'app-19' },
      skip: 1,
    });
  });

  it('opens a document of a kept verification, and records who and why', async () => {
    prisma.companyVerificationDocument.findFirst.mockResolvedValue({
      fileName: 'cif.pdf',
      contentType: 'application/pdf',
      content: `enc(${Buffer.from('%PDF-1.7').toString('base64')})`,
    });
    const file = await service.document('admin-1', 'app-1', 'doc-1', 'CLAIM');
    expect(file.content.toString()).toBe('%PDF-1.7');
    expect(
      prisma.companyVerificationDocument.findFirst.mock.calls[0][0].where,
    ).toEqual({
      id: 'doc-1',
      verificationId: 'app-1',
      verification: { is: KEPT },
    });
    expect(prisma.adminAuditLog.create).toHaveBeenCalledWith({
      data: {
        adminId: 'admin-1',
        action: 'COMPANY_DOCUMENT_VIEWED',
        targetType: 'company_verification',
        targetId: 'app-1',
        details: 'Kept document doc-1. Reason: CLAIM',
      },
    });
  });

  it('gives the number of a company in full, and records the reading without it', async () => {
    prisma.companyVerification.findFirst.mockResolvedValue({
      kind: 'COMPANY',
      taxId: 'enc(B12345674)',
      registrationNumber: null,
    });
    await expect(
      service.number('admin-1', 'app-1', 'AUTHORITY'),
    ).resolves.toEqual({ taxId: 'B12345674', registrationNumber: null });
    expect(prisma.companyVerification.findFirst.mock.calls[0][0].where).toEqual(
      { id: 'app-1', ...KEPT },
    );
    expect(prisma.adminAuditLog.create.mock.calls[0][0].data).toMatchObject({
      action: 'COMPANY_IDENTITY_VIEWED',
      details: 'Kept number. Reason: AUTHORITY',
    });
  });

  it('never gives the number of a sole trader in full', async () => {
    prisma.companyVerification.findFirst.mockResolvedValue({
      kind: 'SOLE_TRADER',
      taxId: 'enc(12345678Z)',
      registrationNumber: 'enc(AB-998877)',
    });
    await expect(service.number('admin-1', 'app-1', 'CLAIM')).resolves.toEqual({
      taxId: '••••678Z',
      registrationNumber: '••••8877',
    });
  });

  it('opens nothing that is not kept, nor when the opening cannot be recorded', async () => {
    prisma.companyVerification.findFirst.mockResolvedValue(null);
    prisma.companyVerificationDocument.findFirst.mockResolvedValue(null);
    const missing = { errorCode: 'COMPANY_VERIFICATION_NOT_FOUND' };
    await expect(
      service.number('admin-1', 'app-1', 'CLAIM'),
    ).rejects.toMatchObject(missing);
    await expect(
      service.document('admin-1', 'app-1', 'doc-1', 'CLAIM'),
    ).rejects.toMatchObject(missing);
    expect(prisma.adminAuditLog.create).not.toHaveBeenCalled();

    prisma.companyVerification.findFirst.mockResolvedValue({ taxId: 'enc(B)' });
    prisma.adminAuditLog.create.mockRejectedValue(new Error('db'));
    await expect(service.number('admin-1', 'app-1', 'CLAIM')).rejects.toThrow(
      'db',
    );
    expect(crypto.decrypt).not.toHaveBeenCalled();
  });
});
