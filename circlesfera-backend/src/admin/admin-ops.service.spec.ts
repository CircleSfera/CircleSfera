import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminOpsService } from './admin-ops.service.js';

describe('AdminOpsService', () => {
  const featureFlag = {
    upsert: vi.fn(),
    findUnique: vi.fn(),
    delete: vi.fn(),
  };
  const userExperiment = { upsert: vi.fn() };
  const audit = { create: vi.fn() };
  const retention = { endOthersThan: vi.fn() };
  const service = new AdminOpsService(
    { featureFlag, userExperiment, adminAuditLog: audit } as never,
    {} as never,
    {} as never,
    { del: vi.fn() } as never,
    retention as never,
  );

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('ends the test on ads as soon as its switch changes, or put back it would go on', async () => {
    const off = { id: 'f', isEnabled: false, percentage: 10 };
    featureFlag.upsert.mockResolvedValue(off);
    await service.upsertFeatureFlag('admin', {
      key: 'ads_withheld',
      isEnabled: false,
    });
    expect(retention.endOthersThan).toHaveBeenCalledWith(off);

    featureFlag.findUnique.mockResolvedValue(off);
    await service.deleteFeatureFlag('admin', 'ads_withheld');
    expect(retention.endOthersThan).toHaveBeenLastCalledWith(
      expect.objectContaining({ isEnabled: false }),
    );
    expect(retention.endOthersThan).toHaveBeenCalledTimes(2);
  });

  it('writes down who changed the switch even when the test cannot be ended', async () => {
    featureFlag.upsert.mockResolvedValue({ id: 'f', isEnabled: false });
    retention.endOthersThan.mockRejectedValueOnce(new Error('down'));
    await expect(
      service.upsertFeatureFlag('admin', { key: 'ads_withheld' }),
    ).rejects.toThrow('down');
    expect(audit.create).toHaveBeenCalledTimes(1);
  });

  it('leaves it be when another switch changes', async () => {
    featureFlag.upsert.mockResolvedValue({ id: 'g', isEnabled: true });
    await service.upsertFeatureFlag('admin', {
      key: 'another',
      isEnabled: true,
    });
    expect(retention.endOthersThan).not.toHaveBeenCalled();
  });

  it('puts nobody by hand in the test of ads, whose people are taken by chance', async () => {
    await expect(
      service.assignUserExperiment('admin', 'eva', 'ads_withheld', 'treatment'),
    ).rejects.toThrow('by hand');
    expect(userExperiment.upsert).not.toHaveBeenCalled();
  });
});
