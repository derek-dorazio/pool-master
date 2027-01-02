import { type FieldValues } from "react-hook-form";
import { z } from "zod";

/**
 * What a form's request schema says for the values the form holds. A request may be one object, or
 * one of several (a league's points come from a profile, or are typed): a **case** is one of those
 * objects, and its case keys are the keys that take one value only in it (`pointsSource: "CUSTOM"`).
 * The form reads everything it asks of a schema from the case in force, found here and nowhere else.
 */

/** A generated request schema: one object, or a union of them, which may itself hold unions. */
export type FormSchema = z.ZodObject | z.ZodUnion<readonly (z.ZodObject | z.ZodUnion<readonly z.ZodObject[]>)[]>;

/** The case in force: its keys with their checks, and the check of the values as they will be sent. */
export type FormCase<Schema extends FormSchema> = { object: z.ZodObject; check: (sent: unknown) => z.ZodSafeParseResult<z.output<Schema>> };

const casesRead = new WeakMap<FormSchema, readonly z.ZodObject[]>();

/** The one value a key takes, as a list of one; empty where it takes more, or anything. */
function onlyValueOf(described: unknown): readonly unknown[] {
  const values = described instanceof z.ZodEnum ? described.options : described instanceof z.ZodLiteral ? [...described.values] : [];
  return values.length === 1 ? values : [];
}

/** Whether some key takes one value in the one case and another in the other. */
function differ(one: z.ZodObject, other: z.ZodObject): boolean {
  return Object.keys(one.shape).some((key) => {
    const [value] = onlyValueOf(one.shape[key]);
    const [otherValue] = onlyValueOf(other.shape[key]);
    return value !== undefined && otherValue !== undefined && value !== otherValue;
  });
}

/** Every case of a schema, in its order. One object is its own only case. */
export function casesOf(schema: FormSchema): readonly z.ZodObject[] {
  const read = casesRead.get(schema);
  if (read !== undefined) return read;
  const cases = schema instanceof z.ZodObject ? [schema] : schema.options.flatMap(casesOf);
  if (cases.some((one, index) => cases.slice(index + 1).some((other) => !differ(one, other)))) {
    throw new Error("Two cases of the form's request schema have no key that tells them apart.");
  }
  casesRead.set(schema, cases);
  return cases;
}

/** What several cases have in common: the keys every one of them has, each taking what any of them takes. */
function sharedBy(cases: readonly z.ZodObject[]): z.ZodObject {
  const keys = [...new Set(cases.flatMap((each) => Object.keys(each.shape)))].filter((key) => cases.every((each) => key in each.shape));
  return z.object(Object.fromEntries(keys.map((key) => [key, z.union(cases.map((each) => each.shape[key] as z.ZodType))])));
}

/**
 * The case in force for these values: the one whose case keys all equal what the form holds. While
 * a key that decides it is still empty, what the cases still open have in common.
 */
export function caseOf<Schema extends FormSchema>(schema: Schema, values: FieldValues): FormCase<Schema> {
  const cases = casesOf(schema);
  const open = cases.filter((each) => Object.keys(each.shape).every((key) => {
    const [only] = onlyValueOf(each.shape[key]);
    const held: unknown = values[key];
    return only === undefined || held === "" || held === undefined || held === null || held === only;
  }));
  // The only case of a request is in force whatever is held.
  const left = cases.length === 1 ? cases : open;
  const [inForce] = left;
  type Checked = z.ZodSafeParseResult<z.output<Schema>>;
  if (left.length === 1) return { object: inForce, check: (sent) => inForce.safeParse(sent) as Checked };
  const object = sharedBy(left.length === 0 ? cases : left);
  return {
    object,
    // Values no case has together pass one by one, so the whole request then says no.
    check: (sent) => {
      const shared = object.safeParse(sent);
      return (shared.success ? schema.safeParse(sent) : shared) as Checked;
    },
  };
}
