import { afterEach, describe, expect, it, vi } from 'vitest';
import { getVisitorId } from './visitorId';

// With the real library: whatever the draw that decides when it reports
// itself, working the visitor id out never asks a server of its maker.
describe('getVisitorId with the real FingerprintJS', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('never sends a request to openfpcdn.io', async () => {
    // The library reports itself when this draw is under 0.001.
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const open = vi.spyOn(XMLHttpRequest.prototype, 'open');
    const send = vi
      .spyOn(XMLHttpRequest.prototype, 'send')
      .mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await getVisitorId();

    const asked = [
      ...open.mock.calls.map((c) => String(c[1])),
      ...fetchSpy.mock.calls.map((c) => String(c[0])),
    ];
    expect(asked.filter((url) => url.includes('openfpcdn'))).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  }, 20_000);
});
