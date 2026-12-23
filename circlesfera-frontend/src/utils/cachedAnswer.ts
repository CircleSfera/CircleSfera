const HEADER = 'x-from-cache';

/** The same answer, marked as one the service worker had kept. */
export function markCached(answer: Response): Response {
  // One from another site that does not say what it is cannot be copied.
  if (answer.type === 'opaque' || answer.type === 'error') return answer;
  const headers = new Headers(answer.headers);
  headers.set(HEADER, '1');
  return new Response(answer.body, {
    status: answer.status,
    statusText: answer.statusText,
    headers,
  });
}

/**
 * Whether an answer is an older one the service worker had kept, given on a
 * slow connection: what it says may no longer be so.
 */
export function isCachedAnswer(answer: { headers?: unknown }): boolean {
  const headers = answer.headers as Record<string, unknown> | undefined;
  return headers?.[HEADER] === '1';
}
