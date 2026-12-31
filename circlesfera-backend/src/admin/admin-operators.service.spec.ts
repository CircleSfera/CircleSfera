import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service.js';
import { AdminOperatorsService } from './admin-operators.service.js';
import { UNUSED_STAFF_PASSWORD_HASH } from './staff-password.constants.js';

describe('AdminOperatorsService', () => {
  let service: AdminOperatorsService;
  let prisma: any;
  let proof: {
    sendLink: ReturnType<typeof vi.fn>;
    issueCode: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    prisma = {
      adminIdentity: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn(),
        update: vi.fn(),
      },
      signIn: { findUnique: vi.fn() },
      adminAuditLog: { create: vi.fn().mockResolvedValue({}) },
      adminRefreshToken: { deleteMany: vi.fn().mockResolvedValue({}) },
      adminPasskey: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    };
    proof = {
      sendLink: vi.fn().mockResolvedValue(undefined),
      issueCode: vi.fn().mockResolvedValue('ABCD-EFGH-JKLM'),
    };
    service = new AdminOperatorsService(
      prisma as unknown as PrismaService,
      proof as never,
    );
  });

  describe('createOperator', () => {
    const dto = {
      email: ' Person@Example.com ',
      displayName: 'Person',
      roleIds: ['arole_support'],
    };

    it('needs no CircleSfera account, links none and stores no password until the person sets one', async () => {
      // Even when an account has that email, it is not linked.
      prisma.signIn.findUnique.mockResolvedValue({ userId: 'user-9' });
      prisma.adminIdentity.create.mockResolvedValue({
        id: 'op-1',
        email: 'person@example.com',
        roles: [],
      });

      await expect(
        service.createOperator('actor-1', dto),
      ).resolves.toMatchObject({ id: 'op-1', ownPassword: false });

      expect(prisma.signIn.findUnique).not.toHaveBeenCalled();
      const { data } = prisma.adminIdentity.create.mock.calls[0][0];
      expect(data).toMatchObject({
        email: 'person@example.com',
        passwordHash: UNUSED_STAFF_PASSWORD_HASH,
      });
      expect(data).not.toHaveProperty('linkedUserId');
      // The person sets up their access with the link sent to them.
      expect(proof.sendLink).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'op-1', email: 'person@example.com' }),
      );
      expect(prisma.adminAuditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'ADMIN_ENROLMENT_ISSUED',
          targetId: 'op-1',
        }),
      });
    });

    it('keeps the new operator when the link cannot be sent, so it can be sent again', async () => {
      prisma.signIn.findUnique.mockResolvedValue({ userId: 'user-9' });
      prisma.adminIdentity.create.mockResolvedValue({
        id: 'op-1',
        email: 'person@example.com',
        roles: [],
      });
      proof.sendLink.mockRejectedValueOnce(new Error('queue down'));

      await expect(
        service.createOperator('actor-1', dto),
      ).resolves.toMatchObject({ id: 'op-1' });
      expect(prisma.adminAuditLog.create).not.toHaveBeenCalledWith({
        data: expect.objectContaining({ action: 'ADMIN_ENROLMENT_ISSUED' }),
      });
    });

    it('refuses an email that already is an operator', async () => {
      prisma.adminIdentity.findUnique.mockResolvedValue({ id: 'op-0' });

      await expect(
        service.createOperator('actor-1', dto),
      ).rejects.toMatchObject({
        errorCode: 'OPERATOR_ALREADY_EXISTS',
        status: 409,
      });
    });

    it.each([
      ['no role', [], 'OPERATOR_ROLE_REQUIRED'],
      ['a role that does not exist', ['arole_king'], 'INVALID_INPUT'],
    ])('refuses %s', async (_name, roleIds, errorCode) => {
      await expect(
        service.createOperator('actor-1', { ...dto, roleIds }),
      ).rejects.toMatchObject({ errorCode, status: 400 });
      expect(prisma.adminIdentity.create).not.toHaveBeenCalled();
    });
  });

  it('nobody disables their own access', async () => {
    await expect(
      service.updateStatus('op-1', 'op-1', 'DISABLED'),
    ).rejects.toMatchObject({ errorCode: 'OPERATOR_IS_YOURSELF', status: 403 });
    expect(prisma.adminIdentity.update).not.toHaveBeenCalled();
  });

  describe('enrolment proofs', () => {
    const awaiting = {
      id: 'op-1',
      email: 'p@example.com',
      totpEnabled: false,
      status: 'ACTIVE',
      roles: [],
    };

    it('resetting the access removes every passkey, so none added by an intruder outlives it', async () => {
      prisma.adminIdentity.findUnique.mockResolvedValue({ id: 'op-1' });
      prisma.adminIdentity.update.mockResolvedValue({ ...awaiting, roles: [] });

      await service.resetMfa('actor-1', 'op-1');

      expect(prisma.adminPasskey.deleteMany).toHaveBeenCalledWith({
        where: { adminId: 'op-1' },
      });
    });

    it('resetting the authenticator forgets the old proof and sends a new link', async () => {
      prisma.adminIdentity.findUnique.mockResolvedValue({ id: 'op-1' });
      prisma.adminIdentity.update.mockResolvedValue({ ...awaiting, roles: [] });

      await service.resetMfa('actor-1', 'op-1');

      expect(prisma.adminIdentity.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            totpSecret: null,
            totpEnabled: false,
            // The last code's step belonged to the old secret.
            totpLastTimeStep: null,
            enrolmentProofHash: null,
            enrolmentProofExpiresAt: null,
            enrolmentProofPasswordMark: null,
          },
        }),
      );
      expect(proof.sendLink).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'op-1', email: 'p@example.com' }),
      );
    });

    it('resetting someone who had access sends no link: they are given a code in person', async () => {
      prisma.adminIdentity.findUnique.mockResolvedValue({ id: 'op-1' });
      for (const had of [
        { lastLoginAt: new Date() },
        { passwordSetAt: new Date() },
      ]) {
        prisma.adminIdentity.update.mockResolvedValueOnce({
          ...awaiting,
          ...had,
          roles: [],
        });
        await service.resetMfa('actor-1', 'op-1');
      }
      expect(proof.sendLink).not.toHaveBeenCalled();
    });

    it('never sends a link to someone who had access, but gives a code', async () => {
      for (const had of [
        { lastLoginAt: new Date() },
        { passwordSetAt: new Date() },
      ]) {
        prisma.adminIdentity.findUnique.mockResolvedValue({
          ...awaiting,
          ...had,
        });
        await expect(
          service.sendEnrolmentLinkAgain('actor-1', 'op-1'),
        ).rejects.toMatchObject({
          errorCode: 'OPERATOR_HAD_ACCESS',
          status: 409,
        });
        await expect(
          service.issueEnrolmentCode('actor-1', 'op-1'),
        ).resolves.toMatchObject({ code: 'ABCD-EFGH-JKLM' });
      }
      expect(proof.sendLink).not.toHaveBeenCalled();
    });

    it('sends the link again, and audits it', async () => {
      prisma.adminIdentity.findUnique.mockResolvedValue(awaiting);

      await expect(
        service.sendEnrolmentLinkAgain('actor-1', 'op-1'),
      ).resolves.toEqual({ sent: true });
      expect(proof.sendLink).toHaveBeenCalledWith(awaiting);
      expect(prisma.adminAuditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          adminId: 'actor-1',
          action: 'ADMIN_ENROLMENT_ISSUED',
          targetId: 'op-1',
        }),
      });
    });

    it('issues a code shown only in its answer, and audits it without the code', async () => {
      prisma.adminIdentity.findUnique.mockResolvedValue(awaiting);

      await expect(
        service.issueEnrolmentCode('actor-1', 'op-1'),
      ).resolves.toEqual({ code: 'ABCD-EFGH-JKLM', expiresInHours: 24 });
      const [{ data }] = prisma.adminAuditLog.create.mock.calls[0];
      expect(data.action).toBe('ADMIN_ENROLMENT_ISSUED');
      expect(JSON.stringify(data)).not.toContain('ABCD');
    });

    it.each([
      ['an unknown operator', null, 'OPERATOR_NOT_FOUND', 404],
      [
        'an operator who already has an authenticator',
        { ...awaiting, totpEnabled: true },
        'OPERATOR_HAS_AUTHENTICATOR',
        409,
      ],
      [
        'an operator who is not active',
        { ...awaiting, status: 'DISABLED' },
        'OPERATOR_NOT_ACTIVE',
        409,
      ],
    ])('issues nothing for %s', async (_name, found, errorCode, status) => {
      prisma.adminIdentity.findUnique.mockResolvedValue(found);

      await expect(
        service.issueEnrolmentCode('actor-1', 'op-1'),
      ).rejects.toMatchObject({ errorCode, status });
      await expect(
        service.sendEnrolmentLinkAgain('actor-1', 'op-1'),
      ).rejects.toMatchObject({ errorCode, status });
      expect(proof.issueCode).not.toHaveBeenCalled();
      expect(proof.sendLink).not.toHaveBeenCalled();
    });
  });

  describe('unlock', () => {
    it('clears the lockout and leaves the password alone', async () => {
      prisma.adminIdentity.findUnique.mockResolvedValue({ id: 'op-1' });
      prisma.adminIdentity.update.mockResolvedValue({
        id: 'op-1',
        email: 'person@example.com',
        roles: [],
      });

      await service.unlock('actor-1', 'op-1');

      expect(prisma.adminIdentity.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'op-1' },
          data: { failedLoginCount: 0, lockedUntil: null },
        }),
      );
      expect(prisma.adminAuditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ action: 'MANUAL_OVERRIDE' }),
      });
    });

    it('refuses an unknown operator', async () => {
      await expect(service.unlock('actor-1', 'nope')).rejects.toMatchObject({
        errorCode: 'OPERATOR_NOT_FOUND',
        status: 404,
      });
    });
  });
  describe('external reviewers', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const reviewerDto = {
      email: 'stripereview@circlesfera.com',
      displayName: 'Stripe review',
      roleIds: ['arole_external_reviewer'],
    };
    const created = () =>
      prisma.adminIdentity.create.mockImplementation(
        async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'rev-1',
          ...data,
          roles: [
            {
              role: {
                id: 'arole_external_reviewer',
                name: 'EXTERNAL_REVIEWER',
              },
            },
          ],
        }),
      );

    beforeEach(() => {
      prisma.signIn.findUnique.mockResolvedValue({ userId: 'user-9' });
      prisma.$transaction = vi.fn().mockResolvedValue([]);
      prisma.adminIdentityRole = {
        deleteMany: vi.fn().mockReturnValue('delete-roles'),
        createMany: vi.fn().mockReturnValue('create-roles'),
      };
      prisma.adminIdentity.findUniqueOrThrow = vi.fn();
    });

    it('is given 30 days by default, and a link to set its password', async () => {
      created();
      const result = await service.createOperator('actor-1', reviewerDto);

      const { data } = prisma.adminIdentity.create.mock.calls[0][0];
      const days = (data.accessExpiresAt.getTime() - Date.now()) / DAY;
      expect(days).toBeGreaterThan(29.99);
      expect(days).toBeLessThanOrEqual(30);
      expect(proof.sendLink).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ externalReviewer: true });
    });

    it('takes an end date asked for, up to 90 days', async () => {
      created();
      const end = new Date(Date.now() + 10 * DAY).toISOString();
      await service.createOperator('actor-1', {
        ...reviewerDto,
        accessExpiresAt: end,
      });
      expect(
        prisma.adminIdentity.create.mock.calls[0][0].data.accessExpiresAt,
      ).toEqual(new Date(end));

      await expect(
        service.createOperator('actor-1', {
          ...reviewerDto,
          accessExpiresAt: new Date(Date.now() + 91 * DAY).toISOString(),
        }),
      ).rejects.toMatchObject({
        errorCode: 'REVIEWER_ACCESS_TOO_LONG',
        status: 400,
        details: { maxDays: 90 },
      });
    });

    it('never holds the role with another', async () => {
      await expect(
        service.createOperator('actor-1', {
          ...reviewerDto,
          roleIds: ['arole_external_reviewer', 'arole_support'],
        }),
      ).rejects.toMatchObject({
        errorCode: 'REVIEWER_ROLE_ALONE',
        status: 400,
      });
      expect(prisma.adminIdentity.create).not.toHaveBeenCalled();
    });

    it('an end in the past is refused for anyone; a member of staff may have none', async () => {
      await expect(
        service.createOperator('actor-1', {
          email: 'p@example.com',
          displayName: 'P',
          roleIds: ['arole_support'],
          accessExpiresAt: new Date(Date.now() - DAY).toISOString(),
        }),
      ).rejects.toMatchObject({
        errorCode: 'OPERATOR_ACCESS_END_PAST',
        status: 400,
      });

      prisma.adminIdentity.create.mockResolvedValue({ id: 'op-1', roles: [] });
      await service.createOperator('actor-1', {
        email: 'p@example.com',
        displayName: 'P',
        roleIds: ['arole_support'],
      });
      expect(
        prisma.adminIdentity.create.mock.calls[0][0].data.accessExpiresAt,
      ).toBeNull();
    });

    it('is sent a link only until it has set its password, and a code at any time', async () => {
      prisma.adminIdentity.findUnique.mockResolvedValue({
        id: 'rev-1',
        email: 'rev@example.com',
        totpEnabled: false,
        status: 'ACTIVE',
        passwordHash: UNUSED_STAFF_PASSWORD_HASH,
        roles: [{ roleId: 'arole_external_reviewer' }],
      });
      await expect(
        service.sendEnrolmentLinkAgain('actor-1', 'rev-1'),
      ).resolves.toEqual({ sent: true });
      await expect(
        service.issueEnrolmentCode('actor-1', 'rev-1'),
      ).resolves.toMatchObject({ expiresInHours: 24 });

      prisma.adminIdentity.findUnique.mockResolvedValue({
        id: 'rev-1',
        totpEnabled: false,
        status: 'ACTIVE',
        passwordHash: '$argon2id$own',
        passwordSetAt: new Date(),
        roles: [{ roleId: 'arole_external_reviewer' }],
      });
      // Once it has a password, a forgotten one is recovered with a code
      // given in person, never with a link to its email.
      await expect(
        service.sendEnrolmentLinkAgain('actor-1', 'rev-1'),
      ).rejects.toMatchObject({
        errorCode: 'OPERATOR_HAD_ACCESS',
        status: 409,
      });
      await expect(
        service.issueEnrolmentCode('actor-1', 'rev-1'),
      ).resolves.toMatchObject({ expiresInHours: 24 });
    });

    it('with an authenticator, is given no link nor code, like a member of staff', async () => {
      prisma.adminIdentity.findUnique.mockResolvedValue({
        id: 'rev-1',
        totpEnabled: true,
        status: 'ACTIVE',
        passwordHash: UNUSED_STAFF_PASSWORD_HASH,
        roles: [{ roleId: 'arole_external_reviewer' }],
      });
      await expect(
        service.sendEnrolmentLinkAgain('actor-1', 'rev-1'),
      ).rejects.toMatchObject({
        errorCode: 'OPERATOR_HAS_AUTHENTICATOR',
        status: 409,
      });
      await expect(
        service.issueEnrolmentCode('actor-1', 'rev-1'),
      ).rejects.toMatchObject({
        errorCode: 'OPERATOR_HAS_AUTHENTICATOR',
        status: 409,
      });
      expect(proof.sendLink).not.toHaveBeenCalled();
    });

    it('is refused a link while it is not active', async () => {
      prisma.adminIdentity.findUnique.mockResolvedValue({
        id: 'rev-1',
        status: 'DISABLED',
        passwordHash: UNUSED_STAFF_PASSWORD_HASH,
        roles: [{ roleId: 'arole_external_reviewer' }],
      });
      await expect(
        service.sendEnrolmentLinkAgain('actor-1', 'rev-1'),
      ).rejects.toMatchObject({
        errorCode: 'OPERATOR_NOT_ACTIVE',
        status: 409,
      });
    });

    describe('access end', () => {
      const identity = (roleId: string) =>
        prisma.adminIdentity.findUnique.mockResolvedValue({
          id: 'rev-1',
          roles: [{ roleId }],
        });
      beforeEach(() => {
        prisma.adminIdentity.update.mockImplementation(
          async ({ data }: { data: Record<string, unknown> }) => ({
            id: 'rev-1',
            ...data,
            roles: [],
          }),
        );
      });

      it("extends a reviewer's access, and writes it down", async () => {
        identity('arole_external_reviewer');
        const end = new Date(Date.now() + 20 * DAY).toISOString();

        await service.setAccessExpiry('actor-1', 'rev-1', end);

        expect(prisma.adminIdentity.update).toHaveBeenCalledWith(
          expect.objectContaining({ data: { accessExpiresAt: new Date(end) } }),
        );
        expect(prisma.adminAuditLog.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            action: 'ADMIN_ACCESS_EXPIRY_SET',
            targetId: 'rev-1',
          }),
        });
      });

      it('never leaves a reviewer without an end', async () => {
        identity('arole_external_reviewer');
        await expect(
          service.setAccessExpiry('actor-1', 'rev-1', null),
        ).rejects.toMatchObject({
          errorCode: 'REVIEWER_NEEDS_ACCESS_END',
          status: 400,
        });
        expect(prisma.adminIdentity.update).not.toHaveBeenCalled();
      });

      it('lets a member of staff have no end', async () => {
        identity('arole_support');
        await service.setAccessExpiry('actor-1', 'rev-1', null);
        expect(prisma.adminIdentity.update).toHaveBeenCalledWith(
          expect.objectContaining({ data: { accessExpiresAt: null } }),
        );
        expect(prisma.adminAuditLog.create).toHaveBeenCalledWith({
          data: expect.objectContaining({ details: 'Access has no end' }),
        });
      });

      it('is not changed by its own holder, nor for someone unknown', async () => {
        identity('arole_support');
        await expect(
          service.setAccessExpiry('rev-1', 'rev-1', null),
        ).rejects.toMatchObject({
          errorCode: 'OPERATOR_IS_YOURSELF',
          status: 403,
        });
        prisma.adminIdentity.findUnique.mockResolvedValue(null);
        await expect(
          service.setAccessExpiry('actor-1', 'nobody', null),
        ).rejects.toMatchObject({
          errorCode: 'OPERATOR_NOT_FOUND',
          status: 404,
        });
      });
    });

    describe('changing roles', () => {
      const rolesAfter = (roleId: string, totpEnabled = false) =>
        prisma.adminIdentity.findUniqueOrThrow.mockResolvedValue({
          id: 'op-1',
          email: 'p@example.com',
          totpEnabled,
          roles: [{ role: { id: roleId, name: 'X' } }],
        });

      it('becoming a reviewer gives an end and ends the sessions', async () => {
        prisma.adminIdentity.findUnique.mockResolvedValue({
          id: 'op-1',
          accessExpiresAt: null,
          roles: [{ roleId: 'arole_support' }],
        });
        rolesAfter('arole_external_reviewer');

        await service.replaceRoles('actor-1', 'op-1', [
          'arole_external_reviewer',
        ]);

        const { data } = prisma.adminIdentity.update.mock.calls[0][0];
        expect(data.accessExpiresAt.getTime()).toBeGreaterThan(
          Date.now() + 29 * DAY,
        );
        expect(prisma.adminRefreshToken.deleteMany).toHaveBeenCalledWith({
          where: { adminId: 'op-1' },
        });
        expect(prisma.$transaction.mock.calls[0][0]).toHaveLength(4);
        expect(proof.sendLink).not.toHaveBeenCalled();
      });

      it('becoming a reviewer with an end already past gives a new one', async () => {
        prisma.adminIdentity.findUnique.mockResolvedValue({
          id: 'op-1',
          accessExpiresAt: new Date(Date.now() - DAY),
          roles: [{ roleId: 'arole_support' }],
        });
        rolesAfter('arole_external_reviewer');

        await service.replaceRoles('actor-1', 'op-1', [
          'arole_external_reviewer',
        ]);

        const { data } = prisma.adminIdentity.update.mock.calls[0][0];
        expect(data.accessExpiresAt.getTime()).toBeGreaterThan(
          Date.now() + 29 * DAY,
        );
      });

      it('a reviewer keeps an end already within 90 days', async () => {
        const end = new Date(Date.now() + 5 * DAY);
        prisma.adminIdentity.findUnique.mockResolvedValue({
          id: 'op-1',
          accessExpiresAt: end,
          roles: [{ roleId: 'arole_external_reviewer' }],
        });
        rolesAfter('arole_external_reviewer');

        await service.replaceRoles('actor-1', 'op-1', [
          'arole_external_reviewer',
        ]);

        expect(prisma.adminIdentity.update.mock.calls[0][0].data).toEqual({
          accessExpiresAt: end,
        });
        // Still a reviewer: the sessions are not ended.
        expect(prisma.$transaction.mock.calls[0][0]).toHaveLength(3);
      });

      it('no longer a reviewer: the sessions end and nothing is sent, the access being set up the same way', async () => {
        prisma.adminIdentity.findUnique.mockResolvedValue({
          id: 'op-1',
          accessExpiresAt: new Date(Date.now() + DAY),
          roles: [{ roleId: 'arole_external_reviewer' }],
        });
        rolesAfter('arole_support');

        await service.replaceRoles('actor-1', 'op-1', ['arole_support']);

        expect(prisma.$transaction.mock.calls[0][0]).toHaveLength(4);
        expect(proof.sendLink).not.toHaveBeenCalled();
      });

      it('a reviewer who signed in before and becomes staff gets no link: a code instead', async () => {
        prisma.adminIdentity.findUnique.mockResolvedValue({
          id: 'op-1',
          accessExpiresAt: new Date(Date.now() + DAY),
          roles: [{ roleId: 'arole_external_reviewer' }],
        });
        prisma.adminIdentity.findUniqueOrThrow.mockResolvedValue({
          id: 'op-1',
          email: 'p@example.com',
          totpEnabled: false,
          lastLoginAt: new Date(),
          roles: [{ role: { id: 'arole_support', name: 'X' } }],
        });

        await service.replaceRoles('actor-1', 'op-1', ['arole_support']);

        expect(proof.sendLink).not.toHaveBeenCalled();
      });

      it('a member of staff with an authenticator changing roles gets no link', async () => {
        prisma.adminIdentity.findUnique.mockResolvedValue({
          id: 'op-1',
          accessExpiresAt: null,
          roles: [{ roleId: 'arole_support' }],
        });
        rolesAfter('arole_content', true);

        await service.replaceRoles('actor-1', 'op-1', ['arole_content']);

        expect(prisma.$transaction.mock.calls[0][0]).toHaveLength(3);
        expect(proof.sendLink).not.toHaveBeenCalled();
      });

      it('refuses someone unknown', async () => {
        prisma.adminIdentity.findUnique.mockResolvedValue(null);
        await expect(
          service.replaceRoles('actor-1', 'op-1', ['arole_support']),
        ).rejects.toMatchObject({
          errorCode: 'OPERATOR_NOT_FOUND',
          status: 404,
        });
      });
    });
  });
});
