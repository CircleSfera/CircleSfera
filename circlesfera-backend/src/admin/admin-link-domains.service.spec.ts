import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service.js';
import { AdminLinkDomainsController } from './admin-link-domains.controller.js';
import {
  AdminLinkDomainsService,
  normaliseDomain,
} from './admin-link-domains.service.js';
import type { LogAdminActionUseCase } from './use-cases/content/commands/log-admin-action.use-case.js';

function setup() {
  const blockedLinkDomain = {
    findMany: vi.fn().mockResolvedValue([]),
    findUnique: vi.fn().mockResolvedValue(null),
    create: vi.fn(async ({ data }) => ({ id: 'd-1', ...data })),
    delete: vi.fn(),
  };
  // The transaction the change and its audit entry are written in.
  const tx = { blockedLinkDomain };
  const prisma = {
    blockedLinkDomain,
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const log = { execute: vi.fn() };
  const service = new AdminLinkDomainsService(
    prisma as unknown as PrismaService,
    log as unknown as LogAdminActionUseCase,
  );
  return { prisma, tx, log, service };
}

describe('the domains staff block for links', () => {
  let s: ReturnType<typeof setup>;
  beforeEach(() => {
    s = setup();
  });

  it('are written as a link’s host, from a domain or a pasted address', () => {
    expect(normaliseDomain(' Shop.Example.COM ')).toBe('shop.example.com');
    expect(normaliseDomain('https://evil.example/path?x')).toBe('evil.example');
    expect(normaliseDomain('bücher.de.')).toBe('xn--bcher-kva.de');
    for (const bad of ['localhost', '10.0.0.1', 'https://[::1]', 'http://']) {
      expect(() => normaliseDomain(bad)).toThrow('DOMAIN_INVALID');
    }
  });

  it('that cannot be read as one are refused with a code the panel has a text for', async () => {
    for (const bad of ['http://', 'localhost']) {
      await expect(s.service.block('admin-1', bad)).rejects.toMatchObject({
        errorCode: 'DOMAIN_INVALID',
        status: 400,
      });
    }
    expect(s.prisma.blockedLinkDomain.create).not.toHaveBeenCalled();
  });

  it('are added once, with who added them and why, and the change is audited', async () => {
    await s.service.block('admin-1', 'Evil.example', ' phishing ');

    expect(s.prisma.blockedLinkDomain.create).toHaveBeenCalledWith({
      data: {
        domain: 'evil.example',
        reason: 'phishing',
        createdByAdminId: 'admin-1',
      },
    });
    expect(s.log.execute).toHaveBeenCalledWith(
      'admin-1',
      'LINK_DOMAIN_BLOCKED',
      'link_domain',
      'd-1',
      'evil.example: phishing',
      undefined,
      s.tx,
    );

    s.prisma.blockedLinkDomain.findUnique.mockResolvedValueOnce({ id: 'd-1' });
    await expect(
      s.service.block('admin-1', 'evil.example'),
    ).rejects.toMatchObject({
      errorCode: 'DOMAIN_ALREADY_BLOCKED',
      status: 409,
    });
  });

  it('say it is already blocked when another staff member blocked it a moment before', async () => {
    s.prisma.blockedLinkDomain.create.mockRejectedValueOnce(
      Object.assign(new Error('unique'), { code: 'P2002' }),
    );
    await expect(
      s.service.block('admin-1', 'evil.example'),
    ).rejects.toMatchObject({
      errorCode: 'DOMAIN_ALREADY_BLOCKED',
      status: 409,
    });

    s.prisma.blockedLinkDomain.create.mockRejectedValueOnce(
      new Error('db down'),
    );
    await expect(s.service.block('admin-1', 'evil.example')).rejects.toThrow(
      'db down',
    );
  });

  it('keep no block without its audit entry', async () => {
    s.log.execute.mockRejectedValueOnce(new Error('audit down'));
    await expect(s.service.block('admin-1', 'evil.example')).rejects.toThrow(
      'audit down',
    );
    expect(s.prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('keep no empty reason', async () => {
    await s.service.block('admin-1', 'evil.example', '  ');

    expect(s.prisma.blockedLinkDomain.create.mock.calls[0][0].data.reason).toBe(
      null,
    );
    expect(s.log.execute.mock.calls[0][4]).toBe('evil.example');
  });

  it('are taken off, audited, and a missing one says so', async () => {
    s.prisma.blockedLinkDomain.findUnique.mockResolvedValueOnce({
      id: 'd-1',
      domain: 'evil.example',
    });
    await expect(s.service.unblock('admin-1', 'd-1')).resolves.toEqual({
      id: 'd-1',
      domain: 'evil.example',
    });
    expect(s.prisma.blockedLinkDomain.delete).toHaveBeenCalledWith({
      where: { id: 'd-1' },
    });
    expect(s.log.execute).toHaveBeenCalledWith(
      'admin-1',
      'LINK_DOMAIN_UNBLOCKED',
      'link_domain',
      'd-1',
      'evil.example',
      undefined,
      s.tx,
    );

    await expect(s.service.unblock('admin-1', 'nope')).rejects.toMatchObject({
      errorCode: 'BLOCKED_DOMAIN_NOT_FOUND',
      status: 404,
    });
  });

  it('are listed in order, and found by a part of their name', async () => {
    await s.service.list();
    expect(s.prisma.blockedLinkDomain.findMany.mock.calls[0][0].where).toBe(
      undefined,
    );

    await s.service.list(' EVIL ');
    expect(s.prisma.blockedLinkDomain.findMany.mock.calls[1][0]).toMatchObject({
      where: { domain: { contains: 'evil' } },
      orderBy: { domain: 'asc' },
    });
  });

  it('are read a page at a time, in order, after the last domain of the page before', async () => {
    const row = (domain: string) => ({ id: domain, domain });
    s.prisma.blockedLinkDomain.findMany.mockResolvedValueOnce([
      row('a.example'),
      row('b.example'),
      row('c.example'),
    ]);

    const first = await s.service.listPage(undefined, undefined, 2);

    expect(first.items.map((r) => r.domain)).toEqual([
      'a.example',
      'b.example',
    ]);
    expect(s.prisma.blockedLinkDomain.findMany.mock.calls[0][0]).toMatchObject({
      where: { domain: {} },
      orderBy: { domain: 'asc' },
      take: 3,
    });
    expect(first.nextCursor).toEqual(expect.any(String));

    s.prisma.blockedLinkDomain.findMany.mockResolvedValueOnce([
      row('c.example'),
    ]);
    const second = await s.service.listPage(' EX ', first.nextCursor ?? '', 2);

    expect(s.prisma.blockedLinkDomain.findMany.mock.calls[1][0].where).toEqual({
      domain: { contains: 'ex', gt: 'b.example' },
    });
    expect(second).toEqual({ items: [row('c.example')], nextCursor: null });
  });

  it('start a page from the top when the cursor is not one they wrote, and keep its length within bounds', async () => {
    await s.service.listPage(
      undefined,
      Buffer.from('<x>').toString('base64url'),
    );
    await s.service.listPage(undefined, undefined, 500);
    await s.service.listPage(undefined, undefined, 0);
    await s.service.listPage();

    const calls = s.prisma.blockedLinkDomain.findMany.mock.calls;
    expect(calls[0][0].where).toEqual({ domain: {} });
    expect(calls.map((c) => c[0].take)).toEqual([31, 51, 2, 31]);
  });

  it('are reached through staff routes that pass the staff member on', async () => {
    const service = {
      list: vi.fn(),
      listPage: vi.fn(),
      block: vi.fn(),
      unblock: vi.fn(),
    };
    const controller = new AdminLinkDomainsController(service as never);
    const admin = { adminId: 'admin-1' } as never;

    controller.list('ev');
    controller.page({ search: 'ev', cursor: 'c', limit: 10 });
    controller.block({ domain: 'evil.example', reason: 'x' }, admin);
    controller.unblock('d-1', admin);

    expect(service.list).toHaveBeenCalledWith('ev');
    expect(service.listPage).toHaveBeenCalledWith('ev', 'c', 10);
    expect(service.block).toHaveBeenCalledWith('admin-1', 'evil.example', 'x');
    expect(service.unblock).toHaveBeenCalledWith('admin-1', 'd-1');
  });
});
