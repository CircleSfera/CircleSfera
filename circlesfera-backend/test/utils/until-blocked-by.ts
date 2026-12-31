import type { PrismaService } from '../../src/prisma/prisma.service.js';

/**
 * Waits, up to ten seconds, until something waits for what a database
 * connection holds. Answers whether something does.
 */
export async function untilBlockedBy(
  prisma: PrismaService,
  pid: number,
): Promise<boolean> {
  for (let i = 0; i < 400; i++) {
    const blocked = await prisma.$queryRaw<unknown[]>`
      SELECT 1 FROM pg_stat_activity
      WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`;
    if (blocked.length > 0) return true;
    await new Promise((done) => setTimeout(done, 25));
  }
  return false;
}
