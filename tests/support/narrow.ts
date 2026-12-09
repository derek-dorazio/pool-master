/**
 * Narrowing reads for a value typed `unknown` (#2935): a caught error, a parsed body, a field of
 * an untyped object. `poolmaster/no-test-double-cast` refuses `value as T` on an `unknown` or
 * `any` value, because nothing has checked that the value is a `T`; these helpers check it, and
 * fail the test naming what the value was instead (rules/testing-rules.md §1B).
 *
 * A known shape is parsed with its zod schema (`expectMatchesSchema`, or the job type's payload
 * schema); these cover the two checks that have no schema.
 */

/** The value as an instance of `type`, or a thrown error naming what it was. */
export function instanceOf<T>(value: unknown, type: abstract new (...args: never[]) => T): T {
  if (value instanceof type) return value;
  throw new Error(`Expected an instance of ${type.name}, but got ${describe(value)}`);
}

/** The string `code` a thrown error carries (a Prisma or Node error, an API refusal), or undefined. */
export function codeOf(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') return error.code;
  return undefined;
}

function describe(value: unknown): string {
  if (value === null || typeof value !== 'object') return String(value);
  return `a ${value.constructor.name}: ${JSON.stringify(value)}`;
}

/** What `run` throws, for a test that asserts on the error's fields; fails when it returns. */
export function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('Expected the call to throw, but it returned');
}
