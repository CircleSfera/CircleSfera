/**
 * When a promotion bought at a moment ends: once its days have passed, or with
 * its story if that ends first.
 */
export function promotionEndDate(
  durationDays: number,
  from: Date,
  story?: { expiresAt: Date } | null,
): Date {
  const end = new Date(from);
  end.setDate(end.getDate() + durationDays);
  return story ? endWithStory(end, story) : end;
}

/** The end asked for, or that of the story when it comes first. */
export function endWithStory(end: Date, story: { expiresAt: Date }): Date {
  return story.expiresAt < end ? story.expiresAt : end;
}
