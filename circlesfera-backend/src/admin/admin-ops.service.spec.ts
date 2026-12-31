import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminOpsService } from './admin-ops.service.js';

describe('AdminOpsService', () => {
  const featureFlag = {
    upsert: vi.fn(),
    findUnique: vi.fn(),
    delete: vi.fn(),
  };
  const userExperiment = { upsert: vi.fn() };
  const webhookEvent = { findUnique: vi.fn(), updateMany: vi.fn() };
  const payments = { processWebhookEvent: vi.fn() };
  const audit = { create: vi.fn() };
  const retention = { endOthersThan: vi.fn() };
  const service = new AdminOpsService(
    {
      featureFlag,
      userExperiment,
      webhookEvent,
      adminAuditLog: audit,
    } as never,
    {} as never,
    payments as never,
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
    ).rejects.toMatchObject({
      errorCode: 'EXPERIMENT_PEOPLE_BY_CHANCE',
      status: 400,
    });
    expect(userExperiment.upsert).not.toHaveBeenCalled();
  });

  it.each([
    ['no key', { key: ' ' }, 'FEATURE_FLAG_KEY_INVALID'],
    ['a key of another shape', { key: 'New-Feed' }, 'FEATURE_FLAG_KEY_INVALID'],
    [
      'more than everybody',
      { key: 'new_feed', percentage: 101 },
      'INVALID_INPUT',
    ],
  ])('saves no feature with %s', async (_name, flag, errorCode) => {
    await expect(
      service.upsertFeatureFlag('admin', flag),
    ).rejects.toMatchObject({ errorCode, status: 400 });
    expect(featureFlag.upsert).not.toHaveBeenCalled();
  });

  it('says that a feature to delete is gone', async () => {
    featureFlag.findUnique.mockResolvedValue(null);
    await expect(
      service.deleteFeatureFlag('admin', 'new_feed'),
    ).rejects.toMatchObject({
      errorCode: 'FEATURE_FLAG_NOT_FOUND',
      status: 404,
    });
    expect(featureFlag.delete).not.toHaveBeenCalled();
  });

  it.each([
    ['is not kept', null, 'WEBHOOK_EVENT_NOT_FOUND', 404],
    [
      'was processed already',
      { status: 'PROCESSED', provider: 'stripe' },
      'WEBHOOK_EVENT_ALREADY_PROCESSED',
      400,
    ],
    [
      'comes from another provider',
      { status: 'FAILED', provider: 'other' },
      'WEBHOOK_REPLAY_NOT_SUPPORTED',
      400,
    ],
    [
      'was kept without its id, and leaves it as it was',
      { status: 'FAILED', provider: 'stripe', payload: {} },
      'WEBHOOK_REPLAY_NOT_SUPPORTED',
      400,
    ],
  ])('processes no event that %s', async (_name, stored, errorCode, status) => {
    webhookEvent.findUnique.mockResolvedValue(stored);
    await expect(
      service.replayWebhookEvent('admin', 'e'),
    ).rejects.toMatchObject({ errorCode, status });
    expect(webhookEvent.updateMany).not.toHaveBeenCalled();
    expect(payments.processWebhookEvent).not.toHaveBeenCalled();
  });
});
