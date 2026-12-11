// What a one-off script prints when it fails. Its log can be public (an Ops
// workflow's is), and the message of an error may quote the values of a row:
// a Prisma validation error quotes the arguments of the call, a database
// error the key that clashed. So only the kind of the error and its code are
// printed, never its message or its stack, except for a ScriptError, whose
// message the script wrote itself.

// An error whose message holds nothing from the data: it is printed as it is.
export class ScriptError extends Error {
  override name = 'ScriptError';
}

// A code is printed only when it looks like one (P2002, 28P01, ECONNREFUSED).
const CODE = /^[A-Za-z0-9_]{1,32}$/;

export function describeFailure(error: unknown): string {
  if (error instanceof ScriptError) return error.message;
  const name =
    error instanceof Error && CODE.test(error.name) ? error.name : 'Error';
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' && CODE.test(code) ? `${name} ${code}` : name;
}
