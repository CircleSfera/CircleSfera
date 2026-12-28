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
      items: [
        { id: 'app-1', taxIdMasked: false, registrationNumberMasked: false },
      ],
      total: 1,
    });
    const query = prisma.companyVerification.findMany.mock.calls[0][0];
    expect(query.where).toEqual({
      status: 'PENDING',
      profileId: { not: null },
    });
    expect(query.orderBy).toEqual({ submittedAt: 'asc' });
    expect(query.select.emailCodeHash).toBeUndefined();
    expect(query.select.documents.select.content).toBeUndefined();
  });

  it('shows staff where the company is registered, its number there and the day of its registry document', async () => {
    await service.queue();
    await service.decide('admin-1', 'app-1', { approve: true });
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

  it('shows staff the numbers decrypted, and a sole trader’s, VAT or registration number, in any country, with its last 4 characters only', async () => {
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
      // Outside the EU a sole trader's number is a registration number, and
      // may be a personal one: an Indian PAN, a US Social Security number
      // run together.
      row({
        id: 'in-sole',
        kind: 'SOLE_TRADER',
        country: 'IN',
        registrationNumber: 'enc(ABCPE1234F)',
      }),
      row({
        id: 'us-sole',
        kind: 'SOLE_TRADER',
        country: 'US',
        registrationNumber: 'enc(123456789)',
      }),
      // Stored before numbers were encrypted.
      row({ id: 'old', country: null, taxId: 'B12345674' }),
      row({ id: 'bg-none', kind: 'SOLE_TRADER', country: 'BG' }),
    ]);
    const { items } = await service.queue();
    expect(
      items.map(
        ({
          id,
          taxId,
          registrationNumber,
          taxIdMasked,
          registrationNumberMasked,
        }) => [
          id,
          taxId,
          registrationNumber,
          taxIdMasked,
          registrationNumberMasked,
        ],
      ),
    ).toEqual([
      ['se-sole', '••••1801', null, true, false],
      ['se-co', '556036079301', null, false, false],
      ['it-sole', '••••8901', null, true, false],
      ['es-sole', '••••678Z', null, true, false],
      ['us', null, '123456789', false, false],
      ['in-sole', null, '••••234F', false, true],
      ['us-sole', null, '••••6789', false, true],
      ['old', 'B12345674', null, false, false],
      ['bg-none', null, null, false, false],
    ]);

    prisma.companyVerification.findUnique
      .mockResolvedValueOnce(
        row({
          id: 'hr',
          kind: 'SOLE_TRADER',
          country: 'HR',
          taxId: 'enc(12345678901)',
        }),
      )
      .mockResolvedValueOnce(
        row({
          id: 'in',
          kind: 'SOLE_TRADER',
          country: 'IN',
          registrationNumber: 'enc(ABCPE1234F)',
        }),
      );
    await expect(
      service.decide('admin-1', 'hr', { approve: true }),
    ).resolves.toMatchObject({
      taxId: '••••8901',
      taxIdMasked: true,
    });
    await expect(
      service.decide('admin-1', 'in', { approve: true }),
    ).resolves.toMatchObject({
      registrationNumber: '••••234F',
      registrationNumberMasked: true,
    });
  });

  it('answers a decision with a sole trader’s number masked, as every staff view shows it', async () => {
    prisma.companyVerification.findUnique.mockResolvedValueOnce({
      id: 'app-1',
      kind: 'SOLE_TRADER',
      country: 'IN',
      taxId: null,
      registrationNumber: 'enc(ABCPE1234F)',
    });
    const decided = await service.decide('admin-1', 'app-1', {
      approve: true,
    });
    expect(decided).toMatchObject({
      registrationNumber: '••••234F',
      registrationNumberMasked: true,
    });
    expect(JSON.stringify(decided)).not.toContain('ABCPE1234F');
  });

  it('gives a sole trader’s masked number in full when staff ask, whichever it is, while the application waits, and records the reading', async () => {
    prisma.companyVerification.findFirst
      .mockResolvedValueOnce({
        taxId: 'enc(750102001801)',
        registrationNumber: null,
      })
      .mockResolvedValueOnce({
        taxId: null,
        registrationNumber: 'enc(ABCPE1234F)',
      });
    await expect(service.number('admin-1', 'app-1')).resolves.toEqual({
      taxId: '750102001801',
      registrationNumber: null,
    });
    await expect(service.number('admin-1', 'app-2')).resolves.toEqual({
      taxId: null,
      registrationNumber: 'ABCPE1234F',
    });
    expect(prisma.companyVerification.findFirst.mock.calls[0][0]).toEqual({
      where: { id: 'app-1', status: 'PENDING' },
      select: { taxId: true, registrationNumber: true },
    });
    const recorded = (targetId: string, details: string) => ({
      data: {
        adminId: 'admin-1',
        action: 'COMPANY_IDENTITY_VIEWED',
        targetType: 'company_verification',
        targetId,
        details,
      },
    });
    expect(prisma.adminAuditLog.create.mock.calls).toEqual([
      [recorded('app-1', 'VAT number read')],
      [recorded('app-2', 'Registration number read')],
    ]);
    // The record never carries the number.
    const records = JSON.stringify(prisma.adminAuditLog.create.mock.calls);
    expect(records).not.toContain('750102001801');
    expect(records).not.toContain('ABCPE1234F');

    prisma.companyVerification.findFirst.mockResolvedValueOnce(null);
    prisma.adminAuditLog.create.mockClear();
    await expect(service.number('admin-1', 'app-x')).rejects.toMatchObject({
      errorCode: 'COMPANY_VERIFICATION_NOT_FOUND',
    });
    expect(prisma.adminAuditLog.create).not.toHaveBeenCalled();
  });

  it('answers a decision with the application, or says there is none', async () => {
    await expect(
      service.decide('admin-1', 'app-1', { approve: true }),
    ).resolves.toEqual({
      id: 'app-1',
      taxIdMasked: false,
      registrationNumberMasked: false,
    });
    prisma.companyVerification.findUnique.mockResolvedValueOnce(null);
    await expect(
      service.decide('admin-1', 'app-x', { approve: true }),
    ).rejects.toMatchObject({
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

  it('approves a waiting application, ends an earlier approval and tells the person', async () => {
    await service.decide('admin-1', 'app-1', { approve: true });

    const decision = prisma.companyVerification.updateMany.mock.calls[0][0];
    expect(decision.where).toEqual({ id: 'app-1', status: 'PENDING' });
    expect(decision.data).toMatchObject({
      status: 'APPROVED',
      decidedById: 'admin-1',
      rejectionReason: null,
      rejectionNote: null,
    });
    // The earlier one ends now, or stays ended since it did; a stale end is
    // taken back first.
    const earlier = {
      profileId: 'prof-1',
      status: 'APPROVED',
      id: { not: 'app-1' },
    };
    expect(
      prisma.companyVerification.updateMany.mock.calls
        .slice(1)
        .map(([call]: [unknown]) => call),
    ).toEqual([
      {
        where: {
          status: 'APPROVED',
          endedAt: { not: null },
          profile: { is: { id: 'prof-1', accountType: 'BUSINESS' } },
        },
        data: { endedAt: null },
      },
      {
        where: { ...earlier, endedAt: null },
        data: { endedAt: decision.data.decidedAt },
      },
      { where: earlier, data: { status: 'REPLACED' } },
    ]);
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

  it('keeps the documents of an approved application, except those uploaded while the form said they would be deleted', async () => {
    await service.decide('admin-1', 'app-1', { approve: true });
    expect(prisma.companyVerificationDocument.deleteMany.mock.calls).toEqual([
      [
        {
          where: {
            verificationId: 'app-1',
            keptIfApproved: false,
          },
        },
      ],
    ]);
  });

  it('decides nothing on an application whose account was erased meanwhile', async () => {
    prisma.companyVerification.findUniqueOrThrow.mockResolvedValueOnce({
      profileId: null,
      rejectionReason: null,
      rejectionNote: null,
    });
    await expect(
      service.decide('admin-1', 'app-1', { approve: true }),
    ).rejects.toMatchObject({ errorCode: 'COMPANY_VERIFICATION_NOT_FOUND' });
    expect(prisma.adminAuditLog.create).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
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
    // Every document of it goes, whenever it was uploaded.
    expect(prisma.companyVerificationDocument.deleteMany).toHaveBeenCalledWith({
      where: { verificationId: 'app-1' },
    });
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
    ).resolves.toEqual({
      id: 'app-1',
      taxIdMasked: false,
      registrationNumberMasked: false,
    });
    expect(prisma.companyVerificationDocument.deleteMany).toHaveBeenCalled();
  });

  it('a failed email does not undo the decision', async () => {
    email.sendCompanyVerificationDecided.mockRejectedValueOnce(new Error('x'));
    await expect(
      service.decide('admin-1', 'app-1', { approve: true }),
    ).resolves.toEqual({
      id: 'app-1',
      taxIdMasked: false,
      registrationNumberMasked: false,
    });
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
