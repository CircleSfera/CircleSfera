import { Prisma } from '@prisma/client';

/**
 * Runs `write` again when the database aborted it as a write conflict or a
 * deadlock (P2034). A spec's cleanup can meet work the app still does after
 * answering, such as a notification an event listener creates for a Profile
 * the cleanup is deleting; one of the two is aborted, and the cleanup tries
 * again.
 */
export async function retryOnWriteConflict<T>(
  write: () => Promise<T>,
  attempts = 5,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await write();
    } catch (error) {
      const conflict =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2034';
      if (!conflict || attempt >= attempts) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
    }
  }
}
