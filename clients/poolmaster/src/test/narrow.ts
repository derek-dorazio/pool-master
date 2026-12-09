/**
 * `instanceOf(value, Class)` — the value as an instance of `Class`, or a thrown error naming
 * what it was (#2935). `poolmaster/no-test-double-cast` refuses `value as T` on an `unknown` or
 * `any` value, because nothing has checked that the value is a `T`; this checks it
 * (rules/testing-rules.md §1B). A known shape is parsed with its zod schema instead.
 */
export function instanceOf<T>(value: unknown, type: abstract new (...args: never[]) => T): T {
  if (value instanceof type) return value;
  throw new Error(`Expected an instance of ${type.name}, but got ${String(value)}`);
}

/** `value`, or a thrown error naming `what` when it is null or undefined (as tests/support/expect-defined.ts). */
export function expectDefined<T>(value: T, what = 'value'): NonNullable<T> {
  if (value === undefined || value === null) throw new Error(`Expected ${what} to be defined`);
  return value;
}
