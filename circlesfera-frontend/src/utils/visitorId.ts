import FingerprintJS from '@fingerprintjs/fingerprintjs';

let cachedVisitorId: string | null = null;
let loading: Promise<string | null> | null = null;

// First-party FingerprintJS OSS visitor id (not Pro). Cached per page load.
export async function getVisitorId(): Promise<string | null> {
  if (cachedVisitorId) return cachedVisitorId;
  if (loading) return loading;

  loading = (async () => {
    try {
      // monitoring off: the library otherwise sends, now and then, a request
      // to its maker's server (openfpcdn.io), a third party.
      const agent = await FingerprintJS.load({ monitoring: false });
      const result = await agent.get();
      cachedVisitorId = result.visitorId;
      return cachedVisitorId;
    } catch {
      return null;
    } finally {
      loading = null;
    }
  })();

  return loading;
}
