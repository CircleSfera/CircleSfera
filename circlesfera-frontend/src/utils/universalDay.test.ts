import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addDays,
  daysBetween,
  formatUniversalDay,
  universalDay,
} from './universalDay';

describe('days in universal time', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-31T23:30:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('says today, and so many days from it', () => {
    expect(universalDay()).toBe('2026-03-31');
    expect(universalDay(1)).toBe('2026-04-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('counts both days, and none when they are not in order or not days', () => {
    expect(daysBetween('2026-03-31', '2026-04-06')).toBe(7);
    expect(daysBetween('2026-03-31', '2026-03-31')).toBe(1);
    expect(daysBetween('2026-04-02', '2026-03-31')).toBe(0);
    expect(daysBetween('', '2026-03-31')).toBe(0);
  });

  it('is read as the same day wherever the reader is', () => {
    expect(formatUniversalDay('2026-04-01', 'en')).toBe('Apr 1, 2026');
  });
});
