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

// Last labels that are no public site: kept for private networks, for tests
// and for other networks.
const PRIVATE_ENDINGS =
  /\.(localhost|local|localdomain|internal|intranet|lan|home|corp|private|test|invalid|onion|arpa)$/;

// An address an ad may lead to, in its normal form; null when it is not one:
// https only and on its own port, no user or password, and a public host name
// (never an IP address, however it is written, nor a name of a private
// network).
export function normalizeDestination(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.port) return null;
  if (url.username || url.password) return null;
  const host = url.hostname.replace(/\.$/, '');
  if (!PUBLIC_DOMAIN_PATTERN.test(host) || PRIVATE_ENDINGS.test(host)) {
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
