import { ServerError } from 'livekit-server-sdk';

// How long the live service is given to list its rooms, or who is in one.
export const ROOMS_ANSWER_MS = 3000;

export const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

// The recorder refuses to stop a job that is already ending or over; for a
// stop, that is what was wanted.
export const alreadyStopped = (error: unknown): boolean =>
  error instanceof ServerError &&
  (error.code === 'failed_precondition' ||
    error.code === 'not_found' ||
    /EGRESS_(ENDING|COMPLETE|FAILED|ABORTED|LIMIT_REACHED)/.test(
      error.message,
    ));

/** An answer of the live service, given up after a while. */
export async function inTime<T>(answer: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      answer,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('no answer')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
