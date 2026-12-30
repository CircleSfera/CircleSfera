import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
} from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ProfileMemberRole } from '@prisma/client';
import { AccountStateService } from '../auth/services/account-state.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { resolveSessionProfile } from '../team/member-session.js';
import { STREAM_FOLDER } from './media-auth.service.js';

/** The person a grant was issued to, as their session named them. */
export interface MediaGrantViewer {
  userId: string;
  profileId: string;
  signInId: string;
}

/** Who a grant is used by now. */
export interface GrantedViewer extends MediaGrantViewer {
  // The role the person has at this moment, when the Profile is one they work
  // on as a team member; null when it is their own.
  memberRole: ProfileMemberRole | null;
}

const VERSION = 1;
// A grant asked for by a team member. It says no role: that is looked up at
// each use. It is told apart only so that a server that does not know of
// members' grants refuses it, and never takes the member for the owner of the
// Profile it names.
const MEMBER_VERSION = 2;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const ID_BYTES = 16;
const EXPIRY_BYTES = 4;
const PLAINTEXT_BYTES = 3 * ID_BYTES + EXPIRY_BYTES;
const TOKEN_BYTES = 1 + IV_BYTES + PLAINTEXT_BYTES + TAG_BYTES;
// base64url of TOKEN_BYTES, a multiple of three: no padding.
const TOKEN_LENGTH = (TOKEN_BYTES / 3) * 4;
const TOKEN_CHARACTERS = /^[A-Za-z0-9_-]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A grant lasts until the next ten-minute boundary at least ten minutes
// away: between 10 and 20 minutes, about as long as an access token.
const BUCKET_SECONDS = 10 * 60;

interface GrantKeys {
  encryption: Buffer;
  iv: Buffer;
}

function idToBytes(id: string): Buffer {
  if (!UUID.test(id)) {
    throw new Error('A media grant names its viewer by UUIDs only');
  }
  return Buffer.from(id.replace(/-/g, ''), 'hex');
}

function bytesToId(bytes: Buffer): string {
  const hex = bytes.toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

/**
 * Short-lived grants to read stored files, carried in the file's address
 * (/uploads/g/<token>/<path>) for clients that cannot send the session
 * cookie with a file request: the native apps load files from another
 * origin. A grant names the person, the Profile and the sign-in of the
 * session that asked for it, and one file, or one video's stream folder so
 * that the relative addresses of its playlists inherit it. It never decides
 * access by itself: each use runs the file's own rules for that viewer, and
 * for the role they have then if they act as a Profile they are a team member
 * of. One removed, or paused with the plan, has none left.
 *
 * The viewer's ids are encrypted (AES-256-GCM), so a copied address names
 * nobody; the scope is bound as associated data. Keys are derived from the
 * session secret.
 */
@Injectable()
export class MediaGrantService {
  private keys?: GrantKeys;

  constructor(
    @Inject(ConfigService) private readonly configService: ConfigService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AccountStateService)
    private readonly accountState: AccountStateService,
  ) {}

  /** When a grant issued at `now` (milliseconds) stops working. */
  expiresAt(now: number = Date.now()): number {
    // Counted in milliseconds: a grant issued late in a second still lasts
    // its ten minutes at least. A boundary is a whole number of seconds.
    const bucket = BUCKET_SECONDS * 1000;
    return Math.ceil((now + bucket) / bucket) * bucket;
  }

  /**
   * A grant for `viewer` to read the file at `canonicalPath` (as
   * canonicalUploadPath returns it). Throws when the session secret is not
   * set or an id is not a UUID. `memberRole` is that of the session that
   * asks, when it acts as a Profile the person is a team member of.
   */
  issue(
    viewer: MediaGrantViewer & { memberRole?: ProfileMemberRole | null },
    canonicalPath: string,
    now: number = Date.now(),
  ): string {
    const version = viewer.memberRole ? MEMBER_VERSION : VERSION;
    const keys = this.grantKeys();
    if (!keys) {
      throw new Error('JWT_SECRET is not set');
    }
    const expiry = Buffer.alloc(EXPIRY_BYTES);
    expiry.writeUInt32BE(this.expiresAt(now) / 1000);
    const plaintext = Buffer.concat([
      idToBytes(viewer.userId),
      idToBytes(viewer.profileId),
      idToBytes(viewer.signInId),
      expiry,
    ]);
    const aad = this.aad(version, scopesOf(canonicalPath)[0]);
    // The IV is derived from everything the grant says (a synthetic IV):
    // the same viewer, scope and expiry always give the same address, so a
    // client's cache keeps working, and an IV repeats only for identical
    // inputs, which give identical ciphertext and reveal nothing more.
    const iv = createHmac('sha256', keys.iv)
      .update(aad)
      .update(plaintext)
      .digest()
      .subarray(0, IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', keys.encryption, iv, {
      authTagLength: TAG_BYTES,
    });
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([
      cipher.update(plaintext),
      cipher.final(),
    ]);
    return Buffer.concat([
      Buffer.from([version]),
      iv,
      ciphertext,
      cipher.getAuthTag(),
    ]).toString('base64url');
  }

  /**
   * The viewer a grant names, when it is a grant this server issued for
   * `canonicalPath` (or for the stream folder holding it) and it has not
   * expired; null otherwise. Never throws.
   */
  read(
    token: string,
    canonicalPath: string,
    now: number = Date.now(),
  ): MediaGrantViewer | null {
    if (
      typeof token !== 'string' ||
      token.length !== TOKEN_LENGTH ||
      !TOKEN_CHARACTERS.test(token)
    ) {
      return null;
    }
    const keys = this.grantKeys();
    if (!keys) {
      return null;
    }
    const raw = Buffer.from(token, 'base64url');
    const version = raw[0];
    if (
      raw.length !== TOKEN_BYTES ||
      (version !== VERSION && version !== MEMBER_VERSION)
    ) {
      return null;
    }
    const iv = raw.subarray(1, 1 + IV_BYTES);
    const ciphertext = raw.subarray(1 + IV_BYTES, TOKEN_BYTES - TAG_BYTES);
    const tag = raw.subarray(TOKEN_BYTES - TAG_BYTES);

    for (const scope of scopesOf(canonicalPath)) {
      let plaintext: Buffer;
      try {
        const decipher = createDecipheriv('aes-256-gcm', keys.encryption, iv, {
          authTagLength: TAG_BYTES,
        });
        decipher.setAAD(this.aad(version, scope));
        decipher.setAuthTag(tag);
        plaintext = Buffer.concat([
          decipher.update(ciphertext),
          decipher.final(),
        ]);
      } catch {
        continue;
      }
      const expiresAt = plaintext.readUInt32BE(3 * ID_BYTES) * 1000;
      if (expiresAt <= now) {
        return null;
      }
      return {
        userId: bytesToId(plaintext.subarray(0, ID_BYTES)),
        profileId: bytesToId(plaintext.subarray(ID_BYTES, 2 * ID_BYTES)),
        signInId: bytesToId(plaintext.subarray(2 * ID_BYTES, 3 * ID_BYTES)),
      };
    }
    return null;
  }

  /**
   * The viewer of a grant, when it reads (`read`) and the viewer may still
   * come in as a session cookie would (JwtStrategy): the account exists and
   * is in good standing, the session's Profile still resolves to the one
   * the grant names, and the sign-in is still there. Null otherwise. The
   * Profile resolves as the person's own, or as one they are an active team
   * member of: then with the role they have now, whatever it was when the
   * grant was given.
   */
  async grantedViewer(
    token: string,
    canonicalPath: string,
    now: number = Date.now(),
  ): Promise<GrantedViewer | null> {
    const grant = this.read(token, canonicalPath, now);
    if (!grant) {
      return null;
    }
    const user = await this.prisma.user.findUnique({
      where: { id: grant.userId },
      select: {
        id: true,
        isActive: true,
        isRootBanned: true,
        rootBanReason: true,
        deletedAt: true,
        scheduledDeletionAt: true,
      },
    });
    if (!user) {
      return null;
    }
    const { profile, memberRole } = await resolveSessionProfile(
      this.prisma,
      user.id,
      grant.profileId,
    );
    if (
      profile?.id !== grant.profileId ||
      !this.accountState.isOperational(user, profile)
    ) {
      return null;
    }
    const signIn = await this.prisma.signIn.findFirst({
      where: { id: grant.signInId, userId: user.id },
      select: { id: true },
    });
    return signIn ? { ...grant, memberRole: memberRole ?? null } : null;
  }

  private aad(version: number, scope: string): Buffer {
    return Buffer.concat([Buffer.from([version]), Buffer.from(scope, 'utf8')]);
  }

  // Derived once, on first use; nothing when the secret is not set.
  private grantKeys(): GrantKeys | null {
    if (this.keys) {
      return this.keys;
    }
    const secret = this.configService.get<string>('JWT_SECRET')?.trim();
    if (!secret) {
      return null;
    }
    const derive = (label: string) =>
      Buffer.from(hkdfSync('sha256', secret, '', label, 32));
    this.keys = {
      encryption: derive('media-grant-encryption'),
      iv: derive('media-grant-iv'),
    };
    return this.keys;
  }
}

// What a grant for a file may be bound to, the one it is issued for first:
// a file of a video's stream folder goes with the folder, so the segments a
// playlist names by relative address are covered by the playlist's grant.
function scopesOf(canonicalPath: string): string[] {
  const [first, ...inFolder] = canonicalPath.split('/');
  return inFolder.length > 0 && STREAM_FOLDER.test(first)
    ? [`d:${first}`, `f:${canonicalPath}`]
    : [`f:${canonicalPath}`];
}
