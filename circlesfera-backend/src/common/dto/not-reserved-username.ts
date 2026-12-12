import { isReservedUsername } from '@circlesfera/shared';
import { ValidateBy } from 'class-validator';

/**
 * A username may not name an address of the site (RESERVED_USERNAMES): the
 * Profile's page, circlesfera.com/<username>, would hide that address or be
 * hidden by it. Checked at sign-up and whenever a Profile is created or
 * renamed; a Profile that already has such a name keeps it.
 */
export function NotReservedUsername() {
  return ValidateBy({
    name: 'notReservedUsername',
    validator: {
      validate: (value) =>
        typeof value !== 'string' || !isReservedUsername(value),
      defaultMessage: () => 'This username is reserved',
    },
  });
}
