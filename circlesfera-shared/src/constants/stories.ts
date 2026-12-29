/** How long a story is shown, in hours. */
export const STORY_HOURS = 24;

/** How long it can be shown when the Profile's plan includes Stories Plus. */
export const STORY_PLUS_HOURS = 48;

/** The lengths a story can be shared with. */
export const STORY_LENGTHS_HOURS = [STORY_HOURS, STORY_PLUS_HOURS] as const;

export type StoryLengthHours = (typeof STORY_LENGTHS_HOURS)[number];
