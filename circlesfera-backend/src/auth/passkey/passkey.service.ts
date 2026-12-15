import { createHmac } from 'node:crypto';
import { ErrorCode } from '@circlesfera/shared';
import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  AuthenticatorTransport,
  GenerateAuthenticationOptionsOpts,
  GenerateRegistrationOptionsOpts,
  VerifiedAuthenticationResponse,
  VerifyAuthenticationResponseOpts,
  VerifyRegistrationResponseOpts,
} from '@simplewebauthn/server';
import type { Redis } from 'ioredis';
import { AppException } from '../../common/errors/app.exception.js';
import { REDIS_CLIENT } from '../../common/redis/redis.module.js';
import {
  EMAIL_MATCHES_READ,
  soleEmailMatch,
} from '../../common/utils/email.util.js';
import {
  emailEquals,
  usernameEquals,
  withUsername,
} from '../../common/utils/like-filter.util.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  getAssurancePolicy,
  type PasskeySensitivity,
  parseWebAuthnConfig,
} from './passkey.config.js';
import { decoyCredentials, throwawayPublicKey } from './passkey-decoy.js';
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

// The one answer to a passkey sign-in that does not go through: an
// identifier that names nobody, a challenge that is not the one issued, a
// credential that is not of the account, an answer that does not verify. So
// signing in with a passkey never tells which emails and usernames have an
// account.
export const PASSKEY_SIGN_IN_REFUSED = 'Passkey authentication failed';

export function passkeySignInRefused(): BadRequestException {
  return new BadRequestException(PASSKEY_SIGN_IN_REFUSED);
}

// An id no row has: what the reads of a sign-in look for when the identifier
// found none, so they still run, and find nothing.
const NO_ROW_ID = '';

// The challenge of a sign-in ceremony (login, step-up), kept in Redis until
// it is answered or expires; the account and sign-in it was issued for, or
// none when the identifier named nobody.
const SIGN_IN_CHALLENGE_PREFIX = 'passkey:sign-in-challenge:';
interface SignInChallengeRecord {
  userId: string | null;
  signInId: string | null;
  scope: 'AUTHENTICATION' | 'AUTHENTICATION:SENSITIVE';
}

// Whom a passkey ceremony is for: the email or username someone typed to
// sign in, or the sign-in of a session.
export type PasskeySignInRef = string | { signInId: string };

// The one value a ceremony is looked up by, and its decoy made from. An
// identifier is read as password sign-in reads it (LoginDto): without
// surrounding spaces and in lower case, so two spellings of it are one.
function lookupKeyOf(who: PasskeySignInRef): string {
  return typeof who === 'string'
    ? who.trim().toLowerCase()
    : `sign-in:${who.signInId}`;
}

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
  if (anyBody.challenge && typeof anyBody.challenge === 'string') {
    return anyBody.challenge;
  }
  const clientDataJSON =
    anyBody.response?.clientDataJSON || anyBody.clientDataJSON;

  if (clientDataJSON && typeof clientDataJSON === 'string') {
    try {
      const raw = Buffer.from(clientDataJSON, 'base64url').toString('utf8');
      const parsed = JSON.parse(raw);
      if (typeof parsed.challenge === 'string') {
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
  private decoyKey: Buffer | undefined;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ConfigService) private readonly configService: ConfigService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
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
  ): Promise<{ id: string; email: string } | null> {
    return this.prisma.signIn.findFirst({
      where: { userId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, email: true },
    });
  }

  // The sign-in of the session, looked for inside its account: the passkeys
  // a person registers, lists and removes are those of the sign-in they are
  // signed in with. A session that names none uses the account's first.
  private async sessionSignInOf(
    userId: string,
    signInId?: string,
  ): Promise<{ id: string; email: string } | null> {
    if (!signInId) return this.firstSignInOf(userId);
    return this.prisma.signIn.findFirst({
      where: { id: signInId, userId },
      select: { id: true, email: true },
    });
  }

  // The credentials a sign-in with no passkey to offer is answered with
  // (passkey-decoy.ts): the same ones every time for the same lookup key
  // (lookupKeyOf), made with a key of its own from the server secret, so
  // asking again does not tell them from real ones. Nobody holds them:
  // signing in with one is refused.
  private decoyCredentialsFor(lookupKey: string) {
    if (!this.decoyKey) {
      const secret = this.configService.get<string>('JWT_SECRET')?.trim();
      if (!secret) throw new Error('JWT_SECRET is not set');
      this.decoyKey = createHmac('sha256', secret)
        .update('passkey-decoy-credentials')
        .digest();
    }
    return decoyCredentials(this.decoyKey, lookupKey);
  }

  // The sign-in a passkey ceremony is for, with its own passkeys; nothing
  // when there is no such sign-in.
  // - An identifier someone typed is read once, by lookupKeyOf, and that one
  //   value is looked for (signInIdByIdentifier). Every spelling that reads
  //   the same finds the same sign-in, or none.
  // - A sign-in of the session is found by its id.
  // The sign-in and its passkeys are then read with queries of their own,
  // never as relations of another read: Prisma loads a relation with a
  // query more only when the row is there. Both run every time, by an id
  // that matches nothing when there is none, so finding a sign-in sends the
  // database the same queries as finding nobody.
  private async signInFor(who: PasskeySignInRef): Promise<{
    id: string;
    signInId: string;
    passkeys: {
      id: string;
      credentialID: string;
      publicKey: Uint8Array;
      counter: bigint;
      transports: string[];
    }[];
  } | null> {
    const signInId =
      typeof who === 'string'
        ? await this.signInIdByIdentifier(lookupKeyOf(who))
        : who.signInId;
    const [signIn, passkeys] = await Promise.all([
      this.prisma.signIn.findUnique({
        where: { id: signInId ?? NO_ROW_ID },
        select: { id: true, userId: true },
      }),
      this.prisma.passkey.findMany({
        where: { signInId: signInId ?? NO_ROW_ID },
        select: {
          id: true,
          credentialID: true,
          publicKey: true,
          counter: true,
          transports: true,
        },
      }),
    ]);
    if (!signIn) return null;
    return { id: signIn.userId, signInId: signIn.id, passkeys };
  }

  // Keeps the challenge of a sign-in ceremony, once, for as long as it may be
  // answered: in Redis, for a sign-in that exists and for an identifier that
  // names nobody alike (one write either way, no row in the database). For
  // nobody the record names no sign-in, so no answer to it can verify.
  private async keepSignInChallenge(
    challenge: string,
    signIn: { id: string; signInId: string } | null,
    scope: SignInChallengeRecord['scope'],
  ): Promise<void> {
    const record: SignInChallengeRecord = {
      userId: signIn?.id ?? null,
      signInId: signIn?.signInId ?? null,
      scope,
    };
    await this.redis.set(
      SIGN_IN_CHALLENGE_PREFIX + challenge,
      JSON.stringify(record),
      'PX',
      PASSKEY_CHALLENGE_TTL_MS,
    );
  }

  // Takes the challenge an answer signs, once: read and removed in one step,
  // whoever the answer is for, so taking it costs the same for an account
  // and for nobody. Nothing for a challenge never issued, expired or taken.
  private async takeSignInChallenge(
    challenge: string | null,
  ): Promise<SignInChallengeRecord | null> {
    const kept = await this.redis.getdel(
      SIGN_IN_CHALLENGE_PREFIX + (challenge ?? ''),
    );
    if (!challenge || !kept) return null;
    return JSON.parse(kept) as SignInChallengeRecord;
  }

  // The id of the sign-in with this email, else of the one of the Profile
  // with exactly this username, else of the one of the Profile with it in
  // other case (PD-110); never one a pattern in the identifier would match.
  // All three are read every time, each a single query.
  // The email is matched in any case, so a sign-in saved with capitals is
  // found by the lower-case key; two sign-ins that hold it in different
  // cases are neither taken (soleEmailMatch), and the key goes on as one
  // that names nobody.
  private async signInIdByIdentifier(
    identifier: string,
  ): Promise<string | null> {
    const named = { username: true, signInId: true } as const;
    const [byEmails, byUsername, byUsernameInAnyCase] = await Promise.all([
      this.prisma.signIn.findMany({
        where: emailEquals(identifier),
        select: { id: true },
        take: EMAIL_MATCHES_READ,
      }),
      this.prisma.profile.findUnique({
        where: { username: identifier },
        select: named,
      }),
      this.prisma.profile.findFirst({
        where: usernameEquals(identifier),
        select: named,
      }),
    ]);
    const byEmail = soleEmailMatch(byEmails, this.logger, 'Passkey sign-in');
    return (
      byEmail?.id ??
      (byUsername ?? withUsername(byUsernameInAnyCase, identifier))?.signInId ??
      null
    );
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
    // Sign-in challenges are kept in Redis (keepSignInChallenge); only
    // registration ones are kept here.
    expectedScope: 'REGISTRATION',
  ): Promise<{ challenge: string; isSensitive: boolean }> {
    const prisma = this.prisma as any;

    const executeConsumption = async (tx: any) => {
      const record = await tx.passkeyChallenge.findUnique({
        where: { challenge },
      });

      if (!record) {
        throw new BadRequestException(
          'Challenge not found or already consumed',
        );
      }

      if (record.userId !== expectedUserId) {
        throw new BadRequestException('Challenge user mismatch');
      }

      if (record.signInId !== expectedSignInId) {
        throw new BadRequestException('Challenge sign-in mismatch');
      }

      const scopePrefix = `${expectedScope}`;
      if (
        record.scope !== scopePrefix &&
        !record.scope.startsWith(`${scopePrefix}:`)
      ) {
        throw new BadRequestException(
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
        throw new BadRequestException('Challenge has expired');
      }

      // Taken once: of two answers that read the row at the same time, the
      // one whose delete finds it gone is refused as one that came later.
      const { count } = await tx.passkeyChallenge.deleteMany({
        where: { id: record.id },
      });
      if (count === 0) {
        throw new BadRequestException(
          'Challenge not found or already consumed',
        );
      }

      const isSensitive =
        typeof record.scope === 'string' && record.scope.includes(':SENSITIVE');

      return { challenge: record.challenge, isSensitive };
    };

    if (typeof prisma.$transaction === 'function') {
      return prisma.$transaction(executeConsumption);
    }
    return executeConsumption(prisma);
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
        publicKey: Buffer;
        counter: bigint | number;
        transports: AuthenticatorTransport[];
      }[];
    } | null;

    if (!user || !signIn) {
      throw new NotFoundException('User not found');
    }
    if (user.passkeys.length >= MAX_PASSKEYS_PER_SIGN_IN) {
      throw passkeyLimitReached();
    }

    const primaryProfile = user.profiles?.[0];
    const policy = getAssurancePolicy(sensitivity);

    const options: GenerateRegistrationOptionsOpts = {
      rpName: this.rpName,
      rpID: this.rpID,
      userID: Buffer.from(user.id),
      userName: primaryProfile?.username || signIn.email,
      userDisplayName: primaryProfile?.fullName || signIn.email,
      attestationType: 'none',
      excludeCredentials: user.passkeys.map((pk) => ({
        id: pk.credentialID,
        type: 'public-key' as const,
      })),
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: policy.userVerification,
      },
    };

    const registrationOptions = await generateRegistrationOptions(options);

    const scope =
      sensitivity === 'sensitive' ? 'REGISTRATION:SENSITIVE' : 'REGISTRATION';

    // Its own row, the only place it is kept: the account's single slot
    // (User.currentChallenge) is no longer written nor read.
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
  // Param userId: The authenticated user's ID
  // Param body: The registration response from the client
  // Returns `{ verified: boolean, userVerified: boolean }`
  // Throws BadRequestException if challenge missing or verification fails
  async verifyRegistration(userId: string, body: unknown, signInId?: string) {
    const challenge = extractChallengeFromClientResponse(body);

    if (!challenge) {
      throw new BadRequestException('Registration challenge not found');
    }

    // The sign-in of the session: the challenge must have been issued for
    // it, and the passkey is stored on it.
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

    try {
      const verification = await verifyRegistrationResponse(opts);

      if (verification.verified && verification.registrationInfo) {
        const { credential } = verification.registrationInfo;
        const { id, publicKey, counter } = credential;
        const userVerified =
          verification.registrationInfo.userVerified !== undefined
            ? verification.registrationInfo.userVerified
            : true;

        if (consumed.isSensitive && userVerified === false) {
          throw new BadRequestException(
            'User verification is required for sensitive operations',
          );
        }

        await this.storePasskeyWithinLimit(userId, {
          userId,
          signInId: signIn.id,
          credentialID: id,
          publicKey: Buffer.from(publicKey),
          counter: BigInt(counter),
          transports:
            (
              body as {
                response: { transports?: AuthenticatorTransport[] };
              }
            ).response.transports || [],
        });

        return { verified: true, userVerified };
      }

      return { verified: false };
    } catch (error: unknown) {
      if (error instanceof AppException) throw error;
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new BadRequestException(`Passkey registration failed: ${message}`);
    }
  }

  // Stores a verified passkey unless the account is already at the limit.
  // The account row is locked first, until the transaction ends, so
  // simultaneous registrations for one account are counted in turn.
  private async storePasskeyWithinLimit(
    userId: string,
    data: {
      userId: string;
      signInId: string;
      credentialID: string;
      publicKey: Buffer;
      counter: bigint;
      transports: AuthenticatorTransport[];
    },
  ): Promise<void> {
    const prisma = this.prisma as any;
    const store = async (tx: any) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
      const registered = await tx.passkey.count({
        where: { signInId: data.signInId },
      });
      if (registered >= MAX_PASSKEYS_PER_SIGN_IN) {
        throw passkeyLimitReached();
      }
      await tx.passkey.create({ data });
    };

    if (typeof prisma.$transaction === 'function') {
      await prisma.$transaction(store);
      return;
    }
    await store(prisma);
  }

  // WebAuthn authentication options (a challenge) for signing in with the
  // email or username given, or for the sign-in of a session. Every
  // identifier gets options of the same shape: those of the sign-in's own
  // passkeys when it has any, otherwise one decoy credential nobody holds.
  // The passkeys stay listed by id because they are registered with
  // residentKey 'preferred': a passkey that is not discoverable is offered
  // only when it is named. The challenge is kept every time, issued for the
  // sign-in or, when the identifier names nobody, for nobody: it is stored
  // and expires the same way, and one issued for nobody never verifies.
  async generateAuthenticationOptions(
    who: PasskeySignInRef,
    sensitivity: PasskeySensitivity = 'standard',
  ) {
    const user = await this.signInFor(who);

    const policy = getAssurancePolicy(sensitivity);

    const opts: GenerateAuthenticationOptionsOpts = {
      rpID: this.rpID,
      allowCredentials: user?.passkeys.length
        ? user.passkeys.map((pk) => ({
            id: pk.credentialID,
            type: 'public-key' as const,
            transports: pk.transports || [],
          }))
        : this.decoyCredentialsFor(lookupKeyOf(who)),
      userVerification: policy.userVerification,
    };

    const authenticationOptions = await generateAuthenticationOptions(opts);

    await this.keepSignInChallenge(
      authenticationOptions.challenge,
      user,
      sensitivity === 'sensitive'
        ? 'AUTHENTICATION:SENSITIVE'
        : 'AUTHENTICATION',
    );

    return authenticationOptions;
  }

  // Verify a WebAuthn authentication response for passwordless login or sensitive operation.
  // Updates the passkey counter on success.
  // Param who: The email or username typed, or the sign-in of a session
  // Param body: The authentication response from the client
  // Returns `{ verified: boolean, userId?: string, userVerified?: boolean }`
  // Throws passkeySignInRefused() for an identifier that names nobody, a
  // missing or foreign challenge, a credential that is not the sign-in's, or
  // an answer that does not verify: one answer for all of them.
  async verifyAuthentication(who: PasskeySignInRef, body: unknown) {
    // The same reads, and the challenge taken, whoever the answer is for.
    const user = await this.signInFor(who);
    const challenge = extractChallengeFromClientResponse(body);
    const kept = await this.takeSignInChallenge(challenge);
    const answeredWith = (body as { id?: unknown } | null)?.id;

    // The passkey the answer is checked against: one of this sign-in's, for
    // a challenge issued for this very sign-in and not expired. One issued
    // for nobody names no sign-in, so it never matches.
    const passkey =
      user && kept && kept.userId === user.id && kept.signInId === user.signInId
        ? user.passkeys.find((pk) => pk.credentialID === answeredWith)
        : undefined;
    const isSensitive = kept?.scope === 'AUTHENTICATION:SENSITIVE';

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
    // (nobody, a foreign challenge or credential, a counter gone back)
    // against a key nobody holds, so refusing it costs what refusing a
    // forged answer for an account does. It is refused whatever the check
    // says.
    const opts: VerifyAuthenticationResponseOpts = {
      response: body as VerifyAuthenticationResponseOpts['response'],
      expectedChallenge: challenge ?? '',
      expectedOrigin: this.origin,
      expectedRPID: this.rpID,
      requireUserVerification: isSensitive,
      credential: checkedWith
        ? {
            id: checkedWith.credentialID,
            publicKey: new Uint8Array(checkedWith.publicKey),
            counter: Number(checkedWith.counter),
            transports: checkedWith.transports as AuthenticatorTransport[],
          }
        : {
            id: typeof answeredWith === 'string' ? answeredWith : '',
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

    if (!user || !checkedWith) {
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

    if (isSensitive && userVerified === false) {
      this.logger.warn(
        'Passkey authentication refused: user verification is required',
      );
      throw passkeySignInRefused();
    }

    // Update counter
    const prisma = this.prisma as unknown as {
      passkey: {
        update: (args: {
          where: { credentialID: string };
          data: { counter: bigint };
        }) => Promise<any>;
      };
    };

    await prisma.passkey.update({
      where: {
        credentialID: checkedWith.credentialID,
      },
      data: {
        counter: BigInt(verification.authenticationInfo.newCounter),
      },
    });

    return {
      verified: true,
      userId: user.id,
      signInId: user.signInId,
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
      return (
        stepUp.verified === true &&
        stepUp.userId === session.userId &&
        stepUp.signInId === session.signInId &&
        stepUp.userVerified === true
      );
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
    return this.generateAuthenticationOptions(
      { signInId: await this.signInIdForStepUp(userId, signInId) },
      'sensitive',
    );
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

  // Delete a passkey by its ID (only if it belongs to the user). Requires a
  // fresh passkey assertion with user verification from the same user, so a
  // stolen session alone cannot remove credentials.
  async deletePasskey(
    userId: string,
    passkeyId: string,
    authenticationResponse: unknown,
    signInId?: string,
  ) {
    const owned = await (
      this.prisma as unknown as {
        passkey: {
          findUnique: (args: { where: { id: string } }) => Promise<{
            id: string;
            userId: string;
            signInId: string | null;
          } | null>;
        };
      }
    ).passkey.findUnique({
      where: { id: passkeyId },
    });

    // Only a passkey of the sign-in of the session, confirmed with that
    // same sign-in.
    const signIn = await this.sessionSignInOf(userId, signInId);
    if (
      !owned ||
      owned.userId !== userId ||
      !signIn ||
      owned.signInId !== signIn.id
    ) {
      throw new NotFoundException('Passkey not found');
    }

    const stepUp = await this.verifyAuthentication(
      { signInId: signIn.id },
      authenticationResponse,
    );
    if (
      !stepUp.verified ||
      stepUp.userId !== userId ||
      stepUp.userVerified !== true
    ) {
      throw new UnauthorizedException(
        'Confirm with your passkey (biometric or PIN) to remove a passkey',
      );
    }

    return this.removePasskey(userId, passkeyId);
  }

  private async removePasskey(userId: string, passkeyId: string) {
    // deleteMany scoped to the owner: a concurrent change cannot make this
    // remove someone else's credential.
    const { count } = await (
      this.prisma as unknown as {
        passkey: {
          deleteMany: (args: {
            where: { id: string; userId: string };
          }) => Promise<{ count: number }>;
        };
      }
    ).passkey.deleteMany({
      where: { id: passkeyId, userId },
    });
    if (count === 0) {
      throw new NotFoundException('Passkey not found');
    }

    return { deleted: true };
  }
}
