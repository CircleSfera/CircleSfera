import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HostRefusalLog, REFUSAL_LOG_WINDOW_MS } from './host-refusal-log.js';

describe('the log of refused Help Desk calls', () => {
  const warn = vi.mocked(Logger.prototype.warn);
  const lines = () => warn.mock.calls.map((args) => String(args[0]));
  let log: HostRefusalLog;

  beforeEach(() => {
    vi.useFakeTimers();
    warn.mockClear();
    log = new HostRefusalLog();
  });

  afterEach(() => {
    log.flush();
    vi.useRealTimers();
  });

  it('writes one line per kind for a burst, with the count, once its minute ends', () => {
    expect(REFUSAL_LOG_WINDOW_MS).toBe(60_000);
    for (let i = 0; i < 750; i += 1) log.note('no-signature');
    for (let i = 0; i < 3; i += 1) log.note('stale');

    expect(lines()).toEqual([]);
    vi.advanceTimersByTime(REFUSAL_LOG_WINDOW_MS - 1);
    expect(lines()).toEqual([]);
    vi.advanceTimersByTime(1);

    expect(lines()).toEqual([
      'Help Desk calls refused as no-signature: 750',
      'Help Desk calls refused as stale: 3',
    ]);
  });

  it('writes at most one line per kind per minute, and counts each minute afresh', () => {
    for (let minute = 0; minute < 3; minute += 1) {
      for (let i = 0; i < 100; i += 1) {
        log.note('mismatch');
        vi.advanceTimersByTime(REFUSAL_LOG_WINDOW_MS / 100);
      }
    }

    expect(lines()).toEqual([
      'Help Desk calls refused as mismatch: 100',
      'Help Desk calls refused as mismatch: 100',
      'Help Desk calls refused as mismatch: 100',
    ]);
  });

  it('writes nothing for a quiet minute', () => {
    log.note('replay');
    vi.advanceTimersByTime(REFUSAL_LOG_WINDOW_MS * 5);

    expect(lines()).toEqual(['Help Desk calls refused as replay: 1']);
  });

  it('writes what was counted when the application stops', () => {
    log.note('organization');
    log.note('organization');

    log.onModuleDestroy();
    vi.advanceTimersByTime(REFUSAL_LOG_WINDOW_MS);

    expect(lines()).toEqual(['Help Desk calls refused as organization: 2']);
  });

  it('never keeps the process alive for an open window', () => {
    const unref = vi.fn();
    const timeout = vi
      .spyOn(globalThis, 'setTimeout')
      .mockReturnValue({ unref } as never);

    log.note('malformed');
    log.note('malformed');

    expect(timeout).toHaveBeenCalledTimes(1);
    expect(unref).toHaveBeenCalledTimes(1);
    timeout.mockRestore();
  });
});
