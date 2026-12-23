import { Matches } from 'class-validator';

// A name written on one line: no line breaks nor other control characters,
// one of which the database does not store.
export const IsOneLine = () =>
  Matches(/^\P{Cc}*$/u, { message: '$property must be one line of text' });
