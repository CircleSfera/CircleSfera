// How wide a button is. A button is as wide as its words ask for, with a
// floor so a short word is still easy to press, and it never runs from one
// edge of the screen to the other: not on a phone, not on a desktop.
//
// Fields, rows of a list and the bars of a screen are not buttons and keep
// the width of their container.

/** One button on its own: as wide as its label, at least 176 px. */
export const BUTTON_FIT = 'w-fit min-w-44 max-w-full';

/**
 * Puts a button in the middle of its row. A button is drawn inline, so the
 * row does the centring, not the button.
 */
export const BUTTON_ROW = 'flex justify-center';

/**
 * A pair of actions side by side (Cancel and Confirm, Decline and Accept,
 * Back and Next): both as wide as the wider one, in the middle under what
 * they act on. What tells the main one is its colour, never its size.
 */
export const BUTTON_PAIR =
  'mx-auto grid w-fit max-w-full auto-cols-fr grid-flow-col gap-3';

/**
 * The same pair at the end of a row of a list, beside the name it answers:
 * under the name on a phone, and from tablet width at the end of the row, so
 * the buttons of every row line up however long the names are.
 */
export const BUTTON_PAIR_END = `${BUTTON_PAIR} shrink-0 sm:mr-0`;

/**
 * The actions of a record or of a form that may be more than two, or appear
 * and go: all of one width, in the middle, as many in a row as fit.
 */
export const BUTTON_GROUP = 'flex w-full flex-wrap justify-center gap-3 *:w-48';

/**
 * The boxes of a dialog (fields, lists, text): one width for all of them, in
 * the middle and short of its edges.
 */
export const FIELD_COLUMN = 'mx-auto w-64 max-w-full space-y-4 sm:w-80';

/**
 * The column of a form that is a page of its own, or part of a public one:
 * in the middle of the screen and short of its edges, with no panel around
 * it. The bot check fits in it.
 */
export const FORM_COLUMN = 'mx-auto w-76 max-w-full';

/**
 * Two or more buttons of one form that are not next to each other in the
 * page (a line or a field sits between them): the same floor for each, wide
 * enough for the longest of them, so they still line up.
 */
export const BUTTON_FIT_WIDE = 'w-fit min-w-56 max-w-full';

/**
 * Buttons one under another: the group is as wide as its widest label and
 * every button in it takes that width, so they line up. Give each button
 * `w-full`.
 */
export const BUTTON_STACK = 'grid w-fit min-w-44 max-w-full gap-3';

/**
 * One button on a line of its own, centred without a row around it: the
 * same width rule as BUTTON_FIT, for a button that is not inside a flex row.
 */
export const BUTTON_ALONE = 'button-alone';

/** The same, for buttons one under another: a shared wider floor. */
export const BUTTON_ALONE_WIDE = 'button-alone button-alone-wide';
