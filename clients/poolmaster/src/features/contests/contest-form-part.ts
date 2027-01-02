import type { ComponentProps } from 'react';
import { z } from 'zod';
import type { FormFieldBuilder, FormPage } from '@/features/shared/ui';

/**
 * A contest's rules are one form made of parts: the contest type's own rules, the entry limit
 * every type shares, and the scoring settings. Create and Edit contest join the parts their
 * contest has into one schema, one set of fields and one write, so neither page names a contest
 * type or a scoring definition, and each part says everything about its own fields in one place.
 */

/** The values a part's fields hold, by the request schema's own keys. */
type PartValues<Shape extends z.ZodRawShape> = { [Key in keyof Shape]: Exclude<z.input<Shape[Key]>, null | undefined> };
/** What a part starts from: its values, where an optional one not set is empty in a box, and null where it has none. */
type PartStart<Shape extends z.ZodRawShape> = { [Key in keyof Shape]: PartValues<Shape>[Key] | (null extends z.input<Shape[Key]> ? '' | null : never) };
/** One field, as the form's builder makes it. */
export type FormEntry = ReturnType<FormFieldBuilder<{ key: string }>['text']>;
/** The fields of the form page, as it hands them to a screen. */
type PageFields = Parameters<ComponentProps<typeof FormPage>['fields']>[0];

/** One part of a contest's form, whatever its fields are. */
export type ContestFormPart<Said> = {
  /** Its keys with their checks, picked from the API's request schema. */
  shape: z.ZodRawShape;
  /** What its fields start from: the chosen preset's, or the contest's. */
  values: Record<string, unknown>;
  /** Its fields, in order. */
  fields: (field: PageFields) => readonly FormEntry[];
  /** Its piece of the request, from values the form has checked. */
  said: (checked: Record<string, unknown>) => Said;
  /** The same from values still being typed: null while one of them does not pass its check. */
  read: (held: Record<string, unknown>) => Said | null;
};

/**
 * Makes a part, typed by its own shape: a field for a value the shape does not have, or a start
 * without one it has, does not compile. `said` turns its checked values into its piece of the request.
 */
export function contestFormPart<Shape extends z.ZodRawShape, Said>({ fields, said, shape, values }: {
  shape: Shape;
  values: PartStart<Shape>;
  fields: (field: FormFieldBuilder<PartValues<Shape>>) => readonly FormEntry[];
  said: (checked: z.output<z.ZodObject<Shape>>) => Said;
}): ContestFormPart<Said> {
  const schema = z.object(shape);
  return {
    shape,
    values,
    // The page's builder makes a field of any key of the whole form, so of any key of this part.
    fields: (field) => fields(field as FormFieldBuilder<PartValues<Shape>>),
    said: (checked) => said(schema.parse(withoutEmpty(checked))),
    read: (held) => {
      const checked = schema.safeParse(withoutEmpty(held));
      return checked.success ? said(checked.data) : null;
    },
  };
}

/** An empty box is no value, as the form sends it. */
function withoutEmpty(held: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(held).map(([key, value]) => [key, value === '' ? null : value]));
}

/**
 * Two parts as one: one shape, one set of values, one piece of the request. Each part's fields can
 * still be placed from the part itself, so a screen can put them under headings of their own.
 */
export function joinFormParts<First extends object, Second extends object>(first: ContestFormPart<First>, second: ContestFormPart<Second>): ContestFormPart<First & Second> {
  return {
    shape: { ...first.shape, ...second.shape },
    values: { ...first.values, ...second.values },
    fields: (field) => [...first.fields(field), ...second.fields(field)],
    said: (checked) => ({ ...first.said(checked), ...second.said(checked) }),
    read: (held) => {
      const [one, other] = [first.read(held), second.read(held)];
      return one === null || other === null ? null : { ...one, ...other };
    },
  };
}
