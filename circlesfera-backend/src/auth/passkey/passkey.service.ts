import { ErrorCode } from '@circlesfera/shared';
import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import type {
  AuthenticatorTransport,
  GenerateAuthenticationOptionsOpts,
  GenerateRegistrationOptionsOpts,
  VerifiedAuthenticationResponse,
  VerifiedRegistrationResponse,
  VerifyAuthenticationResponseOpts,
  VerifyRegistrationResponseOpts,
} from '@simplewebauthn/server';
import type { Redis } from 'ioredis';
import { AppException } from '../../common/errors/app.exception.js';
import { REDIS_CLIENT } from '../../common/redis/redis.module.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  hasSamePassword,
  lockOpenSession,
  type SignInSession,
  type SignInThen,
} from '../open-session.js';
import { retryOnDeadlock } from '../refresh-token-deletion.js';
import { SignInNotices } from '../sign-in-notices.js';
import {
  assertPasskeysNotInQuestion,
  stopResetInSession,
} from '../two-factor/second-step-reset-rules.js';
import { isBase64Url } from './base64url.js';
import {
  getAssurancePolicy,
  type PasskeySensitivity,
  parseWebAuthnConfig,
} from './passkey.config.js';
import { throwawayPublicKey } from './passkey-throwaway-key.js';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from './simplewebauthn.js';

const PASSKEY_CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes

// Passkeys a sign-in may register; each sign-in of an account has its own.
// One synced passkey covers a whole device ecosystem, so a few cover phones,
// computers and a hardware key.
export const MAX_PASSKEYS_PER_SIGN_IN = 5;

// The one answer to a passkey ceremony that does not go through: a challenge
// that is not the one issued, a credential nobody has or that is not of the
// sign-in asked, an answer that does not verify.
export const PASSKEY_SIGN_IN_REFUSED = 'Passkey authentication failed';

export function passkeySignInRefused(): AppException {
  return AppException.BadRequest(
    ErrorCode.PASSKEY_REFUSED,
    PASSKEY_SIGN_IN_REFUSED,
  );
}

// A passkey that is not registered: whatever its message says, the person
// is told the same, to start again.
function passkeyNotAdded(message: string): AppException {
  return AppException.BadRequest(ErrorCode.PASSKEY_NOT_ADDED, message);
}

// The answer when a new passkey cannot be verified or stored: why is in the
// log only.
const PASSKEY_REGISTRATION_FAILED = 'Passkey registration failed';

function passkeyNotFound(): AppException {
  return AppException.NotFound(
    ErrorCode.PASSKEY_NOT_FOUND,
    'Passkey not found',
  );
}

// The challenge of a ceremony (sign-in, step-up), kept in Redis until it is
// answered or expires. A step-up is issued for the sign-in of a session; a
// sign-in is for whoever holds a passkey, and names nobody.
const SIGN_IN_CHALLENGE_PREFIX = 'passkey:sign-in-challenge:';
interface SignInChallengeRecord {
  signInId: string | null;
}

// Whose passkey a ceremony asks for: that of the sign-in of a session, or
// anyone's, to sign in.
export type PasskeyOwner = { signInId: string } | 'anyone';

function passkeyLimitReached(): AppException {
  return AppException.Conflict(
    ErrorCode.PASSKEY_LIMIT_REACHED,
    'Passkey limit reached',
    { max: MAX_PASSKEYS_PER_SIGN_IN },
  );
}

// Whether an answer's signature counter fails to move past the stored one,
// as SimpleWebAuthn reads it: the 4 bytes after the RP id hash (32 bytes)
// and the flags (1) of its authenticator data. When both are 0 the
// authenticator keeps no counter, which is no failure. An answer without
// readable authenticator data is left to SimpleWebAuthn to refuse.
export function counterGoesBack(
  body: unknown,
  stored: bigint | number,
): boolean {
  const data = (body as { response?: { authenticatorData?: unknown } } | null)
    ?.response?.authenticatorData;
  if (typeof data !== 'string') return false;
  const bytes = Buffer.from(data, 'base64url');
  if (bytes.length < 37) return false;
  const sent = bytes.readUInt32BE(33);
  const kept = Number(stored);
  return (sent > 0 || kept > 0) && sent <= kept;
}

// The challenge an answer signs: as sent, or read from its client data.
function extractChallengeFromClientResponse(body: unknown): string | null {
  if (!body || typeof body !== 'object') {
    return null;
  }
  const anyBody = body as {
    response?: { clientDataJSON?: string };
    clientDataJSON?: string;
    challenge?: string;
  };
  if (isBase64Url(anyBody.challenge)) {
    return anyBody.challenge;
  }
  const clientDataJSON =
    anyBody.response?.clientDataJSON || anyBody.clientDataJSON;

  if (clientDataJSON && typeof clientDataJSON === 'string') {
    try {
      const raw = Buffer.from(clientDataJSON, 'base64url').toString('utf8');
      const parsed = JSON.parse(raw);
      if (isBase64Url(parsed.challenge)) {
        return parsed.challenge;
      }
    } catch {
      // Unreadable client data names no challenge.
    }
  }

  return null;
}

// Service for FIDO2/WebAuthn passkey registration and authentication.
// Uses @simplewebauthn/server for challenge generation and verification.
@Injectable()
export class PasskeyService {
  private readonly logger = new Logger(PasskeyService.name);
  private readonly rpName: string;
  private readonly rpID: string;
  private readonly origin: string | string[];

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ConfigService) private readonly configService: ConfigService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(SignInNotices) private readonly notices: SignInNotices,
  ) {
    const config = parseWebAuthnConfig(this.configService);
    this.rpID = config.rpID;
    this.rpName = config.rpName;
    this.origin = config.origin;
  }

  // The first sign-in of an account: the one its Profiles share, and the one
  // the passkeys of a signed-in person belong to.
  private async firstSignInOf(
    userId: string,
  ): Promise<(SignInThen & { email: string }) | null> {
    return this.prisma.signIn.findFirst({
      where: { userId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, email: true, password: true },
    });
  }

  // The sign-in of the session, looked for inside its account: the passkeys
  // a person registers, lists and removes are those of the sign-in they are
  // signed in with. A session that names none uses the account's first.
  private async sessionSignInOf(
    userId: string,
    signInId?: string,
  ): Promise<(SignInThen & { email: string }) | null> {
    if (!signInId) return this.firstSignInOf(userId);
    return this.prisma.signIn.findFirst({
      where: { id: signInId, userId },
      select: { id: true, email: true, password: true },
    });
  }

  // Takes the challenge an answer signs, once: read and removed in one step.
  // Nothing for a challenge never issued, expired or taken.
  private async takeSignInChallenge(
    challenge: string | null,
  ): Promise<SignInChallengeRecord | null> {
    const kept = await this.redis.getdel(
      SIGN_IN_CHALLENGE_PREFIX + (challenge ?? ''),
    );
    if (!challenge || !kept) return null;
    return JSON.parse(kept) as SignInChallengeRecord;
  }

  // Takes a registration challenge, once: its row, issued for this account
  // and this sign-in, of this kind, not expired. Without its row there is
  // no challenge: one expired and deleted, taken already, or never issued
  // is refused, and nothing else (the account's old single slot,
  // User.currentChallenge) stands in for it.
  private async consumeChallenge(
    challenge: string,
    expectedUserId: string,
    expectedSignInId: string,
    // Those of a sign-in or a step-up are kept in Redis; only registration
    // ones are kept here.
    expectedScope: 'REGISTRATION',
  ): Promise<{ challenge: string; isSensitive: boolean }> {
    const executeConsumption = async (tx: Prisma.TransactionClient) => {
      const record = await tx.passkeyChallenge.findUnique({
        where: { challenge },
      });

      if (!record) {
        throw passkeyNotAdded('Challenge not found or already consumed');
      }

      if (record.userId !== expectedUserId) {
        throw passkeyNotAdded('Challenge user mismatch');
      }

      if (record.signInId !== expectedSignInId) {
        throw passkeyNotAdded('Challenge sign-in mismatch');
      }

      const scopePrefix = `${expectedScope}`;
      if (
        record.scope !== scopePrefix &&
        !record.scope.startsWith(`${scopePrefix}:`)
      ) {
        throw passkeyNotAdded(
          `Challenge scope mismatch: expected ${expectedScope}, got ${record.scope}`,
        );
      }

      if (
        record.expiresAt &&
        new Date(record.expiresAt).getTime() < Date.now()
      ) {
        await tx.passkeyChallenge
          .delete({ where: { id: record.id } })
          .catch(() => undefined);
        throw passkeyNotAdded('Challenge has expired');
      }

      // Taken once: of two answers that read the row at the same time, the
      // one whose delete finds it gone is refused as one that came later.
      const { count } = await tx.passkeyChallenge.deleteMany({
        where: { id: record.id },
      });
      if (count === 0) {
        throw passkeyNotAdded('Challenge not found or already consumed');
      }

      const isSensitive =
        typeof record.scope === 'string' && record.scope.includes(':SENSITIVE');

      return { challenge: record.challenge, isSensitive };
    };

    return this.prisma.$transaction(executeConsumption);
  }

  // Generate WebAuthn registration options (challenge) for a user.
  // Stores a short-lived scoped challenge record for later verification.
  // Param userId: The authenticated user's ID
  // Throws NotFoundException if user not found
  async generateRegistrationOptions(
    userId: string,
    sensitivity: PasskeySensitivity = 'sensitive',
    signInId?: string,
  ) {
    const signIn = await this.sessionSignInOf(userId, signInId);
    const user = (await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        // The Profile that enters with this sign-in names the passkey.
        profiles: {
          where: { signInId: signIn?.id ?? null },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
        // Those of the sign-in: what it may not register twice, and its limit.
        passkeys: { where: { signInId: signIn?.id ?? null } },
      },
    })) as unknown as {
      id: string;
      email: string;
      profiles?: { username?: string | null; fullName?: string | null }[];
      passkeys: {
        id: string;
        credentialID: string;
        publicKey: Buffer<ArrayBuffer>;
        counter: bigint | number;
        transports: AuthenticatorTransport[];
      }[];
    } | null;

    if (!user || !signIn) {
      throw new NotFoundException('User not found');
    }
    await assertPasskeysNotInQuestion(this.prisma, signIn.id);
    if (user.passkeys.length >= MAX_PASSKEYS_PER_SIGN_IN) {
      throw passkeyLimitReached();
    }

    const primaryProfile = user.profiles?.[0];
    const policy = getAssurancePolicy(sensitivity);

    const options: GenerateRegistrationOptionsOpts = {
      rpName: this.rpName,
      rpID: this.rpID,
      // Its own for each sign-in: a device keeps one passkey per user id, and
      // that of one sign-in must not take the place of another's.
      userID: Buffer.from(signIn.id),
      userName: primaryProfile?.username || signIn.email,
      userDisplayName: primaryProfile?.fullName || signIn.email,
      attestationType: 'none',
      excludeCredentials: user.passkeys.map((pk) => ({
        id: pk.credentialID,
        type: 'public-key' as const,
      })),
      authenticatorSelection: {
        // A passkey the device can offer without being told which: signing
        // in names nobody.
        residentKey: 'required',
        userVerification: policy.userVerification,
      },
    };

    const registrationOptions = await generateRegistrationOptions(options);

    const scope =
      sensitivity === 'sensitive' ? 'REGISTRATION:SENSITIVE' : 'REGISTRATION';

    // Its own row, the only place it is kept: the account's single slot
    // (User.currentChallenge) is neither written nor read.
    await this.prisma.passkeyChallenge.create({
      data: {
        userId,
        signInId: signIn.id,
        scope,
        challenge: registrationOptions.challenge,
        expiresAt: new Date(Date.now() + PASSKEY_CHALLENGE_TTL_MS),
      },
    });

    return registrationOptions;
  }

  // Verify a WebAuthn registration response, storing the new passkey credential.
  // Param session: who asks; it must still be open when the passkey is stored
  // Param body: The registration response from the client
  // Returns `{ verified: boolean, userVerified: boolean }`
  // Throws BadRequestException if challenge missing or verification fails
  async verifyRegistration(session: SignInSession, body: unknown) {
    const { userId, signInId } = session;
    const challenge = extractChallengeFromClientResponse(body);

    if (!challenge) {
      throw passkeyNotAdded('Registration challenge not found');
    }

    // The sign-in of the session: the challenge must have been issued for
    // it, and the passkey is stored on it. It is read before the challenge is
    // taken: a new password written later is then seen when it is stored.
    const signIn = await this.sessionSignInOf(userId, signInId);
    if (!signIn) {
      throw new BadRequestException('Sign-in not found');
    }

    const consumed = await this.consumeChallenge(
      challenge,
      userId,
      signIn.id,
      'REGISTRATION',
    );

    const opts: VerifyRegistrationResponseOpts = {
      response: body as VerifyRegistrationResponseOpts['response'],
      expectedChallenge: consumed.challenge,
      expectedOrigin: this.origin,
      expectedRPID: this.rpID,
      requireUserVerification: consumed.isSensitive,
    };

    let verification: VerifiedRegistrationResponse;
    try {
      verification = await verifyRegistrationResponse(opts);
    } catch (error: unknown) {
      // An answer that cannot be verified: what was wrong is logged, never
      // answered.
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`Passkey registration refused: ${message}`);
      throw passkeyNotAdded(PASSKEY_REGISTRATION_FAILED);
    }

    const { verified, registrationInfo } = verification;
    if (!verified || !registrationInfo) return { verified: false };

    const { id, publicKey, counter } = registrationInfo.credential;
    const userVerified = registrationInfo.userVerified ?? true;
    if (consumed.isSensitive && !userVerified) {
      throw passkeyNotAdded(
        `${PASSKEY_REGISTRATION_FAILED}: User verification is required for sensitive operations`,
      );
    }

    // Read before it is stored: once it is, nothing else can fail it.
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { locale: true },
    });
    try {
      await this.storePasskeyWithinLimit(session, signIn, {
        userId,
        signInId: signIn.id,
        credentialID: id,
        publicKey: Buffer.from(publicKey),
        counter: BigInt(counter),
        transports:
          (body as { response: { transports?: AuthenticatorTransport[] } })
            .response.transports || [],
      });
    } catch (error: unknown) {
      if (error instanceof AppException) throw error;
      // The text of a database error can carry what was being stored: only
      // its name and code are logged.
      const code = (error as { code?: unknown } | null)?.code;
      this.logger.error(
        `Passkey not stored: ${error instanceof Error ? error.name : 'unknown error'}${typeof code === 'string' ? ` ${code}` : ''}`,
      );
      throw passkeyNotAdded(PASSKEY_REGISTRATION_FAILED);
    }

    await this.notices.tellChanged(signIn, user?.locale, 'passkeyAdded');
    return { verified: true, userVerified };
  }

  // Stores a verified passkey unless the account is already at the limit, the
  // session that adds it was closed or the password is no longer the one the
  // sign-in had when the challenge was taken. The account row is locked first,
  // until the transaction ends, so simultaneous registrations for one account
  // are counted in turn.
  private async storePasskeyWithinLimit(
    session: SignInSession,
    signIn: SignInThen,
    data: {
      userId: string;
      signInId: string;
      credentialID: string;
      publicKey: Buffer<ArrayBuffer>;
      counter: bigint;
      transports: AuthenticatorTransport[];
    },
  ): Promise<void> {
    const store = async (tx: Prisma.TransactionClient) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${session.userId} FOR UPDATE`;
      await lockOpenSession(tx, session, signIn.id);
      if (!(await hasSamePassword(tx, signIn))) {
        throw passkeyNotAdded('The password was changed meanwhile');
      }
      // Asked with the sign-in held: a request to remove them comes either
      // before this, and is seen, or after, and removes this one too.
      await assertPasskeysNotInQuestion(tx, signIn.id);
      const registered = await tx.passkey.count({
        where: { signInId: data.signInId },
      });
      if (registered >= MAX_PASSKEYS_PER_SIGN_IN) {
        throw passkeyLimitReached();
      }
      await tx.passkey.create({ data });
    };

    await retryOnDeadlock(() => this.prisma.$transaction(store));
  }

  // WebAuthn authentication options (a challenge). To sign in they name no
  // credential, so they are the same for everyone: the device offers the
  // passkeys it has, and nothing here tells who has an account or which
  // credentials are whose. For a step-up they name those of the sign-in of
  // the session, whose own they are. The person is always verified (biometric
  // or PIN): a passkey stands in for the password and the second step.
  async generateAuthenticationOptions(owner: PasskeyOwner) {
    const signInId = owner === 'anyone' ? null : owner.signInId;
    const passkeys = signInId
      ? await this.prisma.passkey.findMany({
          where: { signInId },
          select: { credentialID: true, transports: true },
        })
      : [];
    const opts: GenerateAuthenticationOptionsOpts = {
      rpID: this.rpID,
      ...(signInId && {
        allowCredentials: passkeys.map((pk) => ({
          id: pk.credentialID,
          type: 'public-key' as const,
          transports: pk.transports as AuthenticatorTransport[],
        })),
      }),
      userVerification: getAssurancePolicy('sensitive').userVerification,
    };

    const options = await generateAuthenticationOptions(opts);

    const record: SignInChallengeRecord = { signInId };
    await this.redis.set(
      SIGN_IN_CHALLENGE_PREFIX + options.challenge,
      JSON.stringify(record),
      'PX',
      PASSKEY_CHALLENGE_TTL_MS,
    );

    return options;
  }

  // Verifies a WebAuthn authentication response, to sign in or as a step-up,
  // and moves on the counter of the passkey.
  // Param owner: whose passkey must answer; to sign in, whoever's it is
  // Param body: The authentication response from the client
  // Returns the account and the sign-in of the passkey
  // Throws passkeySignInRefused() for a missing or foreign challenge, a
  // credential nobody has or not of the sign-in asked, or an answer that
  // does not verify: one answer for all of them.
  async verifyAuthentication(owner: PasskeyOwner, body: unknown) {
    const signInId = owner === 'anyone' ? null : owner.signInId;
    const challenge = extractChallengeFromClientResponse(body);
    const kept = await this.takeSignInChallenge(challenge);
    const sentId = (body as { id?: unknown } | null)?.id;
    const answeredWith = isBase64Url(sentId) ? sentId : null;
    const found =
      answeredWith !== null
        ? await this.prisma.passkey.findUnique({
            where: { credentialID: answeredWith },
            select: {
              id: true,
              userId: true,
              signInId: true,
              credentialID: true,
              publicKey: true,
              counter: true,
              transports: true,
            },
          })
        : null;

    // The passkey the answer is checked against. A challenge serves only what
    // it was issued for: one to sign in never confirms a step-up, and one of
    // a step-up signs nobody in.
    const passkey =
      kept &&
      kept.signInId === signInId &&
      found?.signInId &&
      (signInId === null || found.signInId === signInId)
        ? { ...found, signInId: found.signInId }
        : undefined;

    // An answer whose signature counter has not moved past the one stored
    // (a cloned authenticator, or a replay) is refused too. SimpleWebAuthn
    // would refuse it before checking the signature, which only a passkey
    // with a stored counter can cause: it is checked as a refused one.
    const counterWentBack =
      passkey !== undefined && counterGoesBack(body, passkey.counter);
    if (counterWentBack) {
      this.logger.warn(
        'Passkey authentication refused: the signature counter did not move on',
      );
    }
    const checkedWith = counterWentBack ? undefined : passkey;

    // Every answer is checked once, signature included: one refused already
    // (a foreign challenge or credential, a counter gone back) against a key
    // nobody holds, so refusing it costs what refusing a forged one does. It
    // is refused whatever the check says.
    const opts: VerifyAuthenticationResponseOpts = {
      response: body as VerifyAuthenticationResponseOpts['response'],
      expectedChallenge: challenge ?? '',
      expectedOrigin: this.origin,
      expectedRPID: this.rpID,
      requireUserVerification: true,
      credential: checkedWith
        ? {
            id: checkedWith.credentialID,
            publicKey: new Uint8Array(checkedWith.publicKey),
            counter: Number(checkedWith.counter),
            transports: checkedWith.transports as AuthenticatorTransport[],
          }
        : {
            id: answeredWith ?? '',
            publicKey: new Uint8Array(throwawayPublicKey()),
            counter: 0,
          },
    };

    let verification: VerifiedAuthenticationResponse;
    try {
      verification = await verifyAuthenticationResponse(opts);
    } catch (error: unknown) {
      // An answer that cannot be verified (wrong signature, origin, RP or
      // challenge): what was wrong is logged, never answered.
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`Passkey authentication refused: ${message}`);
      throw passkeySignInRefused();
    }

    if (!checkedWith) {
      throw passkeySignInRefused();
    }

    if (!verification.verified) {
      this.logger.warn('Passkey verification failed: verified is false');
      return { verified: false };
    }

    const userVerified =
      verification.authenticationInfo?.userVerified !== undefined
        ? verification.authenticationInfo.userVerified
        : true;

    if (userVerified === false) {
      this.logger.warn(
        'Passkey authentication refused: user verification is required',
      );
      throw passkeySignInRefused();
    }

    // Update counter
    try {
      await this.prisma.passkey.update({
        where: {
          credentialID: checkedWith.credentialID,
        },
        data: {
          counter: BigInt(verification.authenticationInfo.newCounter),
        },
      });
    } catch (error: unknown) {
      // Removed since it was read: it proves nothing any more.
      if ((error as { code?: string } | null)?.code === 'P2025') {
        throw passkeySignInRefused();
      }
      throw error;
    }

    return {
      verified: true,
      userId: checkedWith.userId,
      signInId: checkedWith.signInId,
      passkeyId: checkedWith.id,
      userVerified,
    };
  }

  // Whether a passkey answer proves the person behind a session: verified,
  // with user verification (biometric or PIN), by a passkey of that same
  // sign-in. Anything else, and any failure, is a no.
  async provesSignIn(
    session: { userId: string; signInId: string; email: string },
    authenticationResponse: unknown,
  ): Promise<boolean> {
    try {
      const stepUp = await this.verifyAuthentication(
        { signInId: session.signInId },
        authenticationResponse,
      );
      const isProven =
        stepUp.verified === true &&
        stepUp.userId === session.userId &&
        stepUp.signInId === session.signInId &&
        stepUp.userVerified === true;
      // Whoever has a passkey of the sign-in can come in with it: its second
      // step is not taken off as for somebody who lost everything.
      if (isProven) await stopResetInSession(this.prisma, session.signInId);
      return isProven;
    } catch {
      return false;
    }
  }

  // List all registered passkeys for a user (returns safe fields only).
  async getUserPasskeys(userId: string, signInId?: string) {
    // Those of the sign-in the person is signed in with.
    const signIn = await this.sessionSignInOf(userId, signInId);
    if (!signIn) return [];
    return this.prisma.passkey.findMany({
      where: { userId, signInId: signIn.id },
      select: {
        id: true,
        credentialID: true,
        transports: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  // Step-up for a signed-in user: sensitive authentication options (biometric
  // or PIN required) bound to that user's own passkeys.
  async generateStepUpOptions(userId: string, signInId?: string) {
    return this.generateAuthenticationOptions({
      signInId: await this.signInIdForStepUp(userId, signInId),
    });
  }

  // The sign-in of the session, looked for inside its account; the first
  // sign-in of the account for a session that names none.
  private async signInIdForStepUp(
    userId: string,
    signInId?: string,
  ): Promise<string> {
    const signIn = signInId
      ? await this.prisma.signIn.findFirst({
          where: { id: signInId, userId },
          select: { id: true, email: true },
        })
      : await this.firstSignInOf(userId);
    if (!signIn) {
      throw new NotFoundException('User not found');
    }
    return signIn.id;
  }

  // Delete a passkey by its ID, only one of the sign-in of the session. Who
  // is at that session was proven before, with its password or a passkey.
  // `assertProven` asks again, as it is removed, whether what proved who the
  // person is still does.
  async deletePasskey(
    userId: string,
    passkeyId: string,
    signInId: string | undefined,
    assertProven: (tx: Prisma.TransactionClient) => Promise<void>,
  ) {
    const owned = await this.prisma.passkey.findUnique({
      where: { id: passkeyId },
    });

    const signIn = await this.sessionSignInOf(userId, signInId);
    if (
      !owned ||
      owned.userId !== userId ||
      !signIn ||
      owned.signInId !== signIn.id
    ) {
      throw passkeyNotFound();
    }

    // deleteMany scoped to the owner: a concurrent change cannot make this
    // remove someone else's credential.
    const { count } = await this.prisma.$transaction(async (tx) => {
      await assertProven(tx);
      return tx.passkey.deleteMany({ where: { id: passkeyId, userId } });
    });
    if (count === 0) {
      throw passkeyNotFound();
    }

    // The name the passkey was kept under, for the device to stop offering it.
    return { deleted: true, rpId: this.rpID };
  }
}
