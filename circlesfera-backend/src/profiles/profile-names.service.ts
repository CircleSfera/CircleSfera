import {
  ErrorCode,
  isReservedUsername,
  isValidNewUsername,
  NEW_USERNAME_RULE_MESSAGE,
} from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { AppException } from '../common/errors/app.exception.js';
import { usernameEquals } from '../common/utils/like-filter.util.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { isUsernameTaken } from './username-lock.js';

// What a new Profile or a rename is told when its name is another Profile's,
// in any case.
function usernameTaken(): AppException {
  return AppException.BadRequest(
    ErrorCode.USERNAME_TAKEN,
    'This username is already taken',
  );
}

// Why nobody may take this name, whoever has it: it breaks the rule of a new
// one, or it is the name of an address of the site, which the Profile's page
// (circlesfera.com/<username>) would hide or be hidden by.
function refusalOfName(username: string): AppException | null {
  if (!isValidNewUsername(username)) {
    return AppException.BadRequest(
      ErrorCode.INVALID_INPUT,
      NEW_USERNAME_RULE_MESSAGE,
    );
  }
  if (isReservedUsername(username)) {
    return AppException.BadRequest(
      ErrorCode.USERNAME_RESERVED,
      'This username is reserved',
    );
  }
  return null;
}

// The database refuses the name too, in any case: a writer that
// skipped the lock and took it since gets the same answer as the check under
// the lock gives. Any other error goes on as it is.
export function refuseTakenUsername(error: unknown): never {
  if (isUsernameTaken(error)) throw usernameTaken();
  throw error;
}

// The names of Profiles: which may be taken, by a new one or by a change.
@Injectable()
export class ProfileNamesService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  // Check whether a username may be taken as a new name: the rule of a new
  // one (isValidNewUsername, shared), not reserved, and nobody's.
  // Param username: The username to validate
  async checkUsernameAvailability(
    username: string,
  ): Promise<{ available: boolean; message: string }> {
    const refusal = await this.refusalOfNewUsername(username);
    return refusal
      ? { available: false, message: refusal.message }
      : { available: true, message: 'Username is available' };
  }

  // Why a new Profile may not have this name, or null when it may.
  async refusalOfNewUsername(username: string): Promise<AppException | null> {
    const refusal = refusalOfName(username);
    if (refusal) return refusal;

    // Check if username exists, whatever its case
    const existingProfile = await this.prisma.profile.findFirst({
      where: usernameEquals(username),
      select: { id: true },
    });
    return existingProfile ? usernameTaken() : null;
  }

  // A name given to a Profile, read against the name it has. Its own name
  // in any case is not a new one. A new one follows the rule of a new name
  // and may not be an address of the site; a Profile whose name breaks
  // either keeps it, and is refused only when it changes.
  assertNameMayChange(current: string, wanted: string): void {
    if (wanted.toLowerCase() === current.toLowerCase()) return;
    const refusal = refusalOfName(wanted);
    if (refusal) throw refusal;
  }

  // Refuses a name that another Profile has, whatever the case of either:
  // there is one /ana, and ana, Ana and ANA are that one name.
  // Param profileId: the Profile being renamed, which keeps its own name in
  // any case; null for a Profile not created yet
  async assertUsernameFree(
    db: Pick<Prisma.TransactionClient, 'profile'>,
    profileId: string | null,
    username: string,
  ): Promise<void> {
    const taken = await db.profile.findFirst({
      where: {
        ...usernameEquals(username),
        ...(profileId ? { id: { not: profileId } } : {}),
      },
      select: { id: true },
    });
    if (taken) {
      throw usernameTaken();
    }
  }
}
