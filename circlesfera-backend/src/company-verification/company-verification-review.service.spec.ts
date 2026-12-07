import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CompanyVerificationReviewService } from './company-verification-review.service.js';

describe('CompanyVerificationReviewService', () => {
  let prisma: any;
  let crypto: { decrypt: ReturnType<typeof vi.fn> };
  let email: { sendCompanyVerificationDecided: ReturnType<typeof vi.fn> };
  let events: { emit: ReturnType<typeof vi.fn> };
  let stripe: { getIdentityVerificationSession: ReturnType<typeof vi.fn> };
  let service: CompanyVerificationReviewService;

  beforeEach(() => {
    prisma = {
      companyVerification: {
        findMany: vi.fn().mockResolvedValue([{ id: 'app-1' }]),
        count: vi.fn().mockResolvedValue(1),
        findUnique: vi.fn().mockResolvedValue({ id: 'app-1' }),
        findFirst: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: vi.fn().mockResolvedValue({
          profileId: 'prof-1',
          rejectionReason: 'DETAILS_DO_NOT_MATCH',
          rejectionNote: 'The CIF ends in 4.',
          profile: { user: { email: 'ana@example.com' } },
        }),
      },
      companyVerificationDocument: {
        findFirst: vi.fn().mockResolvedValue({
          fileName: 'cif.pdf',
          contentType: 'application/pdf',
          content: 'enc',
        }),
        deleteMany: vi.fn().mockResolvedValue({ count: 2 }),
      },
      adminAuditLog: { create: vi.fn().mockResolvedValue({}) },
      // The Profile decided on: its own verified sign-in for the email.
      profile: {
        findUnique: vi.fn().mockResolvedValue({
          username: 'acme',
          userId: 'u-1',
          signIn: { email: 'ana@example.com', emailVerified: true },
        }),
      },
      $transaction: vi.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
    };
    // A document's content, or a number sealed as enc(…); anything else
    // comes back as it is, as CryptoService does.
    crypto = {
      decrypt: vi.fn((text: string) =>
        text === 'enc'
          ? Buffer.from('%PDF-1.7').toString('base64')
          : text.replace(/^enc\((.*)\)$/, '$1'),
      ),
    };
    email = {
      sendCompanyVerificationDecided: vi.fn().mockResolvedValue(undefined),
    };
    events = { emit: vi.fn() };
    stripe = {
      getIdentityVerificationSession: vi.fn().mockResolvedValue({
        status: 'verified',
        verified_outputs: { first_name: 'Ana', last_name: 'Ruiz Gil' },
      }),
    };
    service = new CompanyVerificationReviewService(
      prisma,
      crypto as never,
      email as never,
      events as never,
      stripe as never,
    );
  });

  it('lists the applications waiting, oldest first, never with documents or the code', async () => {
    await expect(service.queue()).resolves.toEqual({
      items: [{ id: 'app-1', taxIdMasked: false }],
      total: 1,
    });
    const query = prisma.companyVerification.findMany.mock.calls[0][0];
    expect(query.where).toEqual({ status: 'PENDING' });
    expect(query.orderBy).toEqual({ submittedAt: 'asc' });
    expect(query.select.emailCodeHash).toBeUndefined();
    expect(query.select.documents.select.content).toBeUndefined();
  });

  it('shows staff where the company is registered, its number there and the day of its registry document', async () => {
    await service.queue();
    await service.detail('app-1');
    for (const query of [
      prisma.companyVerification.findMany.mock.calls[0][0],
      prisma.companyVerification.findUnique.mock.calls[0][0],
    ]) {
      expect(query.select).toMatchObject({
        country: true,
        taxId: true,
        registrationNumber: true,
        registryDocumentIssuedOn: true,
      });
    }
  });

  it('shows staff the numbers decrypted, and a sole trader’s VAT number, in any country, with its last 4 characters only', async () => {
    const row = (over: object) => ({
      kind: 'COMPANY',
      country: 'ES',
      taxId: null,
      registrationNumber: null,
      ...over,
    });
    prisma.companyVerification.findMany.mockResolvedValueOnce([
      row({
        id: 'se-sole',
        kind: 'SOLE_TRADER',
        country: 'SE',
        taxId: 'enc(750102001801)',
      }),
      row({ id: 'se-co', country: 'SE', taxId: 'enc(556036079301)' }),
      row({
        id: 'it-sole',
        kind: 'SOLE_TRADER',
        country: 'IT',
        taxId: 'enc(12345678901)',
      }),
      row({
        id: 'es-sole',
        kind: 'SOLE_TRADER',
        country: 'ES',
        taxId: 'enc(12345678Z)',
      }),
      row({ id: 'us', country: 'US', registrationNumber: 'enc(123456789)' }),
      // Stored before numbers were encrypted.
      row({ id: 'old', country: null, taxId: 'B12345674' }),
      row({ id: 'bg-none', kind: 'SOLE_TRADER', country: 'BG' }),
    ]);
    const { items } = await service.queue();
    expect(
      items.map(({ id, taxId, registrationNumber, taxIdMasked }) => ({
        id,
        taxId,
        registrationNumber,
        taxIdMasked,
      })),
    ).toEqual([
      {
        id: 'se-sole',
        taxId: '••••1801',
        registrationNumber: null,
        taxIdMasked: true,
      },
      {
        id: 'se-co',
        taxId: '556036079301',
        registrationNumber: null,
        taxIdMasked: false,
      },
      {
        id: 'it-sole',
        taxId: '••••8901',
        registrationNumber: null,
        taxIdMasked: true,
      },
      {
        id: 'es-sole',
        taxId: '••••678Z',
        registrationNumber: null,
        taxIdMasked: true,
      },
      {
        id: 'us',
        taxId: null,
        registrationNumber: '123456789',
        taxIdMasked: false,
      },
      {
        id: 'old',
        taxId: 'B12345674',
        registrationNumber: null,
        taxIdMasked: false,
      },
      {
        id: 'bg-none',
        taxId: null,
        registrationNumber: null,
        taxIdMasked: false,
      },
    ]);

    prisma.companyVerification.findUnique.mockResolvedValueOnce(
      row({
        id: 'hr',
        kind: 'SOLE_TRADER',
        country: 'HR',
        taxId: 'enc(12345678901)',
      }),
    );
    await expect(service.detail('hr')).resolves.toMatchObject({
      taxId: '••••8901',
      taxIdMasked: true,
    });
  });

  it('gives the masked VAT number in full when staff ask, while the application waits, and records the reading', async () => {
    prisma.companyVerification.findFirst.mockResolvedValueOnce({
      taxId: 'enc(750102001801)',
    });
    await expect(service.taxId('admin-1', 'app-1')).resolves.toEqual({
      taxId: '750102001801',
    });
    expect(prisma.companyVerification.findFirst.mock.calls[0][0].where).toEqual(
      { id: 'app-1', status: 'PENDING' },
    );
    expect(prisma.adminAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        adminId: 'admin-1',
        action: 'COMPANY_IDENTITY_VIEWED',
        targetType: 'company_verification',
        targetId: 'app-1',
        details: 'VAT number read',
      }),
    });
    // The record never carries the number.
    expect(
      JSON.stringify(prisma.adminAuditLog.create.mock.calls),
    ).not.toContain('750102001801');

    prisma.companyVerification.findFirst.mockResolvedValueOnce(null);
    prisma.adminAuditLog.create.mockClear();
    await expect(service.taxId('admin-1', 'app-x')).rejects.toMatchObject({
      errorCode: 'COMPANY_VERIFICATION_NOT_FOUND',
    });
    expect(prisma.adminAuditLog.create).not.toHaveBeenCalled();
  });

  it('shows one application, or says there is none', async () => {
    await expect(service.detail('app-1')).resolves.toEqual({
      id: 'app-1',
      taxIdMasked: false,
    });
    prisma.companyVerification.findUnique.mockResolvedValueOnce(null);
    await expect(service.detail('app-x')).rejects.toMatchObject({
      errorCode: 'COMPANY_VERIFICATION_NOT_FOUND',
    });
  });

  it('opens a document of that application only, decrypted, and records who opened it', async () => {
    const file = await service.document('admin-1', 'app-1', 'doc-1');
    expect(file.content.toString()).toBe('%PDF-1.7');
    expect(file.contentType).toBe('application/pdf');
    // Only while the application waits for a decision.
    expect(
      prisma.companyVerificationDocument.findFirst.mock.calls[0][0].where,
    ).toEqual({
      id: 'doc-1',
      verificationId: 'app-1',
      verification: { status: 'PENDING' },
    });
    expect(prisma.adminAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        adminId: 'admin-1',
        action: 'COMPANY_DOCUMENT_VIEWED',
        targetId: 'app-1',
      }),
    });

    prisma.companyVerificationDocument.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.document('admin-1', 'app-1', 'doc-x'),
    ).rejects.toMatchObject({ errorCode: 'COMPANY_VERIFICATION_NOT_FOUND' });
  });

  it('approves a waiting application, deletes its documents, replaces an earlier approval and tells the person', async () => {
    await service.decide('admin-1', 'app-1', { approve: true });

    const decision = prisma.companyVerification.updateMany.mock.calls[0][0];
    expect(decision.where).toEqual({ id: 'app-1', status: 'PENDING' });
    expect(decision.data).toMatchObject({
      status: 'APPROVED',
      decidedById: 'admin-1',
      rejectionReason: null,
      rejectionNote: null,
    });
    expect(prisma.companyVerificationDocument.deleteMany).toHaveBeenCalledWith({
      where: { verificationId: 'app-1' },
    });
    expect(prisma.companyVerification.updateMany.mock.calls[1][0]).toEqual({
      where: {
        profileId: 'prof-1',
        status: 'APPROVED',
        id: { not: 'app-1' },
      },
      data: { status: 'REPLACED' },
    });
    expect(prisma.adminAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'COMPANY_VERIFICATION_APPROVED',
      }),
    });
    expect(events.emit).toHaveBeenCalledWith(
      'notification.create',
      expect.objectContaining({
        recipientId: 'prof-1',
        type: 'SYSTEM',
        notice: { key: 'company_verified' },
      }),
    );
    expect(email.sendCompanyVerificationDecided).toHaveBeenCalledWith(
      'ana@example.com',
      { key: 'company_verified' },
    );
  });

  it('rejects with a reason and a note the person reads, and replaces nothing', async () => {
    await service.decide('admin-1', 'app-1', {
      approve: false,
      reason: 'DETAILS_DO_NOT_MATCH',
      note: 'The CIF ends in 4.',
    });
    expect(
      prisma.companyVerification.updateMany.mock.calls[0][0].data,
    ).toMatchObject({
      status: 'REJECTED',
      rejectionReason: 'DETAILS_DO_NOT_MATCH',
      rejectionNote: 'The CIF ends in 4.',
    });
    expect(prisma.companyVerification.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.companyVerificationDocument.deleteMany).toHaveBeenCalled();
    expect(events.emit.mock.calls[0][1].notice).toEqual({
      key: 'company_rejected',
      reason: 'DETAILS_DO_NOT_MATCH',
      note: 'The CIF ends in 4.',
    });
  });

  it('a rejection without a reason is "other", and without a note has none', async () => {
    prisma.companyVerification.findUniqueOrThrow.mockResolvedValueOnce({
      profileId: 'prof-1',
      rejectionReason: null,
      rejectionNote: null,
      profile: { user: null },
    });
    await service.decide('admin-1', 'app-1', { approve: false });
    expect(
      prisma.companyVerification.updateMany.mock.calls[0][0].data,
    ).toMatchObject({ rejectionReason: 'OTHER', rejectionNote: null });
    expect(events.emit.mock.calls[0][1].notice).toEqual({
      key: 'company_rejected',
      reason: 'OTHER',
      note: null,
    });
    expect(email.sendCompanyVerificationDecided).toHaveBeenCalled();

    // A Profile gone meanwhile is told nothing by email.
    prisma.profile.findUnique.mockResolvedValue(null);
    email.sendCompanyVerificationDecided.mockClear();
    await service.decide('admin-1', 'app-1', { approve: false });
    expect(email.sendCompanyVerificationDecided).not.toHaveBeenCalled();
  });

  it('decides only an application that is waiting: once, never twice', async () => {
    prisma.companyVerification.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      service.decide('admin-1', 'app-1', { approve: true }),
    ).rejects.toMatchObject({ errorCode: 'COMPANY_VERIFICATION_LOCKED' });
    expect(
      prisma.companyVerificationDocument.deleteMany,
    ).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('a failure telling the person never reports the committed decision as failed', async () => {
    prisma.profile.findUnique.mockRejectedValueOnce(new Error('db down'));
    await expect(
      service.decide('admin-1', 'app-1', { approve: true }),
    ).resolves.toEqual({ id: 'app-1', taxIdMasked: false });
    expect(prisma.companyVerificationDocument.deleteMany).toHaveBeenCalled();
  });

  it('a failed email does not undo the decision', async () => {
    email.sendCompanyVerificationDecided.mockRejectedValueOnce(new Error('x'));
    await expect(
      service.decide('admin-1', 'app-1', { approve: true }),
    ).resolves.toEqual({ id: 'app-1', taxIdMasked: false });
  });

  describe('the verified name of a sole trader', () => {
    const soleTrader = (sessionId: string | null = 'vs_1') => ({
      kind: 'SOLE_TRADER',
      profile: { user: { stripeIdentitySessionId: sessionId } },
    });

    it('is read from the provider when asked, never stored, and each reading recorded', async () => {
      prisma.companyVerification.findFirst.mockResolvedValueOnce(soleTrader());
      await expect(service.identityName('admin-1', 'app-1')).resolves.toEqual({
        name: { firstName: 'Ana', lastName: 'Ruiz Gil' },
      });
      expect(stripe.getIdentityVerificationSession).toHaveBeenCalledWith(
        'vs_1',
      );
      expect(prisma.companyVerification.updateMany).not.toHaveBeenCalled();
      expect(prisma.adminAuditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          adminId: 'admin-1',
          action: 'COMPANY_IDENTITY_VIEWED',
          details: 'Identity name read',
        }),
      });
    });

    it('is none without a verified session, or when the provider cannot answer', async () => {
      prisma.companyVerification.findFirst.mockResolvedValueOnce(
        soleTrader(null),
      );
      await expect(service.identityName('admin-1', 'app-1')).resolves.toEqual({
        name: null,
      });
      expect(stripe.getIdentityVerificationSession).not.toHaveBeenCalled();

      prisma.companyVerification.findFirst.mockResolvedValueOnce(soleTrader());
      stripe.getIdentityVerificationSession.mockResolvedValueOnce({
        status: 'requires_input',
        verified_outputs: { first_name: 'X' },
      });
      await expect(service.identityName('admin-1', 'app-1')).resolves.toEqual({
        name: null,
      });

      prisma.companyVerification.findFirst.mockResolvedValueOnce(soleTrader());
      stripe.getIdentityVerificationSession.mockRejectedValueOnce(
        new Error('down'),
      );
      await expect(service.identityName('admin-1', 'app-1')).resolves.toEqual({
        name: null,
      });
      expect(prisma.adminAuditLog.create).toHaveBeenLastCalledWith({
        data: expect.objectContaining({ details: 'No identity name to read' }),
      });
    });

    it('a last name alone is enough, and a company is not matched against a person', async () => {
      prisma.companyVerification.findFirst.mockResolvedValueOnce(soleTrader());
      stripe.getIdentityVerificationSession.mockResolvedValueOnce({
        status: 'verified',
        verified_outputs: { last_name: 'Ruiz' },
      });
      await expect(service.identityName('admin-1', 'app-1')).resolves.toEqual({
        name: { firstName: '', lastName: 'Ruiz' },
      });

      prisma.companyVerification.findFirst.mockResolvedValueOnce({
        kind: 'COMPANY',
        profile: { user: null },
      });
      await expect(
        service.identityName('admin-1', 'app-1'),
      ).rejects.toMatchObject({ errorCode: 'COMPANY_VERIFICATION_LOCKED' });

      prisma.companyVerification.findFirst.mockResolvedValueOnce(null);
      await expect(
        service.identityName('admin-1', 'app-x'),
      ).rejects.toMatchObject({ errorCode: 'COMPANY_VERIFICATION_NOT_FOUND' });
    });
  });
});
