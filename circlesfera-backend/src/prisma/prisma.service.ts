import {
  Injectable,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import pkg, { type PoolConfig } from 'pg';
import { SerialTransactionPrismaPg } from './serial-transaction-adapter.js';

const { Pool } = pkg;

/**
 * How long a query may wait for a connection: a new one to the database, or a
 * free one when the pool is full. Without it, pg waits for ever on a database
 * that drops packets or a pool that never frees up, and so does every request
 * behind it. Ten seconds is the pool timeout Prisma applied before the driver
 * adapter, so a query that waited then still waits now.
 */
export const DATABASE_CONNECT_TIMEOUT_MS = 10_000;

/** The pool settings of CircleSfera's database. */
export function databasePoolConfig(
  dbUrl: string,
  connectTimeoutMs: number = DATABASE_CONNECT_TIMEOUT_MS,
): PoolConfig {
  return { connectionString: dbUrl, connectionTimeoutMillis: connectTimeoutMs };
}

// Columns of the account that no query returns by default. A read that
// really needs one opts in with `omit: { <field>: false }`; everything else,
// including any future `include: { user: true }`, can no longer leak them.
// Runtime only: the generated TS types still list these fields, so a new
// reader must opt in explicitly or it gets `undefined`.
// The account holds no credentials; only its old passkey challenge slot is
// left out. Nothing writes or reads that slot any more (a registration
// challenge has a row of its own), but what older releases left in it stays
// hidden. The date of birth is left out too: support tells a person by it, so
// no answer to staff may carry it, and what needs it selects it by name.
export const USER_SECRET_OMIT = {
  currentChallenge: true,
  dateOfBirth: true,
} as const;

// The same rule for the sign-in, which holds the credentials.
export const SIGN_IN_SECRET_OMIT = {
  password: true,
  twoFactorSecret: true,
  resetToken: true,
  verificationToken: true,
} as const;

// And for a recovery code: that it exists and whether it was used, never what
// it is found by.
export const RECOVERY_CODE_SECRET_OMIT = { codeHash: true } as const;

// And for the way back of whoever lost the second step: never what its link is
// found by, nor what staff wrote, which only staff read, by name.
export const SECOND_STEP_RESET_SECRET_OMIT = {
  tokenHash: true,
  checks: true,
  note: true,
} as const;

// What a member of a chat chose for themselves (muted, pinned). Every read of
// a chat lists its members, and nobody else may learn these; the readers
// that need them select them by name, for the member's own row.
export const PARTICIPANT_PRIVATE_OMIT = {
  mutedUntil: true,
  pinnedAt: true,
} as const;

// What a post is about: for contextual ads, never shown to people
// and in no public response. Every read of a post leaves it out; the code that
// needs it selects it by name.
export const POST_INTERNAL_OMIT = {
  topic: true,
  moderationNote: true,
} as const;

// Why moderation acted on content, as staff or the automatic check wrote it:
// for staff only, who read it by name.
export const MODERATION_NOTE_OMIT = { moderationNote: true } as const;

export const CLIENT_OMIT = {
  user: USER_SECRET_OMIT,
  signIn: SIGN_IN_SECRET_OMIT,
  recoveryCode: RECOVERY_CODE_SECRET_OMIT,
  secondStepReset: SECOND_STEP_RESET_SECRET_OMIT,
  participant: PARTICIPANT_PRIVATE_OMIT,
  post: POST_INTERNAL_OMIT,
  story: MODERATION_NOTE_OMIT,
  comment: MODERATION_NOTE_OMIT,
} as const;

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnApplicationShutdown
{
  constructor(dbUrl: string) {
    const pool = new Pool(databasePoolConfig(dbUrl));
    // Each transaction runs its queries one after another on its connection.
    const adapter = new SerialTransactionPrismaPg(pool);
    super({ adapter, omit: CLIENT_OMIT });
  }

  async onModuleInit() {
    await this.$connect();
  }

  // Last on a stop, after the server and its sockets have closed: queue
  // workers finishing their jobs and requests still being answered keep the
  // database until then.
  async onApplicationShutdown() {
    await this.$disconnect();
  }
}
