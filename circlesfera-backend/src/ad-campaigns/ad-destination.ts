import {
  AD_DESTINATION_URL_MAX_LENGTH,
  type AdObjective,
  ErrorCode,
} from '@circlesfera/shared';
import { AppException } from '../common/errors/app.exception.js';
import { PUBLIC_DOMAIN_PATTERN } from '../company-verification/company-domain.js';

// The only objective whose ads lead to an address outside CircleSfera.
export const usesDestination = (objective: AdObjective) =>
  objective === 'LINK_CLICKS';

// An address an ad may lead to, in its normal form; null when it is not one:
// https only, no user or password, and a public host name (never an IP
// address, however it is written, nor localhost).
export function normalizeDestination(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  const host = url.hostname.replace(/\.$/, '');
  if (!PUBLIC_DOMAIN_PATTERN.test(host) || host.endsWith('.localhost')) {
    return null;
  }
  url.hostname = host;
  return url.href.length <= AD_DESTINATION_URL_MAX_LENGTH ? url.href : null;
}

// The destination to store for an ad of a campaign with this objective. None
// is right for a draft: what is missing is told with the campaign.
export function destinationFor(
  objective: AdObjective,
  given: string | null | undefined,
): string | null {
  if (given == null) return null;
  if (!usesDestination(objective)) {
    throw AppException.BadRequest(
      ErrorCode.AD_DESTINATION_NOT_ALLOWED,
      'Only an ad for clicks on a link has a destination',
    );
  }
  const url = normalizeDestination(given);
  if (!url) {
    throw AppException.BadRequest(
      ErrorCode.AD_DESTINATION_INVALID,
      'The destination is not a public https address',
    );
  }
  return url;
}
