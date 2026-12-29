import { ValidateBy } from 'class-validator';
import {
  PROMOTION_DURATIONS_DAYS,
  STORY_PROMOTION_DURATIONS_DAYS,
} from '../../common/constants/promotion.constants.js';

// Every length on sale, whatever is promoted.
export const ALL_PROMOTION_DURATIONS_DAYS = [
  ...STORY_PROMOTION_DURATIONS_DAYS,
  ...PROMOTION_DURATIONS_DAYS,
];

/**
 * The days are one of the lengths on sale for what is promoted: those of a
 * story or those of a post, told apart by the rest of the request.
 */
export function IsDurationOnSale<T extends object>(
  isStory: (dto: T) => boolean,
): PropertyDecorator {
  const choices = (dto: object | undefined): readonly unknown[] =>
    isStory(dto as T)
      ? STORY_PROMOTION_DURATIONS_DAYS
      : PROMOTION_DURATIONS_DAYS;
  return ValidateBy({
    name: 'isDurationOnSale',
    validator: {
      validate: (value, args) => choices(args?.object).includes(value),
      defaultMessage: (args) =>
        `durationDays must be one of the following values: ${choices(args?.object).join(', ')}`,
    },
  });
}
