/**
 * What a background job payload may hold, as a type (#3416, `rules/architecture-rules.md` §4
 * *Background jobs run on one server task*): the ids of its subject, the moment of the change and
 * the case it names, each required. A fact a row already holds is read as the job runs, and feed
 * data is never carried (#3014).
 *
 * `PayloadShapeRefusal` walks a payload schema's own zod type, not the payload it infers (a
 * `.default()` field is not optional in its output, a `.partial()` sub-object reads as plain), and
 * resolves to `never` for a schema a payload may be, or else to "<job type>.<field path>: <reason>".
 * It allows, and refuses everything else by kind:
 * - an id (`z.string()`, `z.uuid()`, `z.guid()`), a moment (`z.iso.datetime()`), a number, a
 *   literal or an enum;
 * - a list of ids;
 * - an object, a discriminated union or a union of the above.
 * So an optional, nullable, defaulted or absent field, a flag, an open value (`unknown`, `any`,
 * `record`), a list of anything but ids, and any other schema kind (a transform, a pipe, a
 * catch) fail typecheck where the payload map is declared, naming the field.
 */
import type { z } from 'zod';

type IdSchema = z.ZodString | z.ZodUUID | z.ZodGUID;
type Leaf = IdSchema | z.ZodISODateTime | z.ZodNumber | z.ZodLiteral | z.ZodEnum;

/** The refusal of schema `S` at `Path`, named; never when a payload may hold it. */
export type PayloadShapeRefusal<S, Path extends string> =
  S extends z.ZodOptional<z.ZodType> | z.ZodNullable<z.ZodType> | z.ZodDefault<z.ZodType> | z.ZodNull | z.ZodUndefined ? `${Path}: optional field` :
  S extends z.ZodBoolean ? `${Path}: flag` :
  S extends z.ZodUnknown | z.ZodAny | z.ZodRecord ? `${Path}: open value` :
  S extends z.ZodArray<infer Element> ? (Element extends IdSchema ? never : `${Path}: list of anything but ids`) :
  S extends z.ZodObject<infer Shape> ? { [K in keyof Shape & string]: PayloadShapeRefusal<Shape[K], `${Path}.${K}`> }[keyof Shape & string] :
  S extends z.ZodDiscriminatedUnion<infer Options> ? PayloadShapeRefusal<Options[number], Path> :
  S extends z.ZodUnion<infer Options> ? PayloadShapeRefusal<Options[number], Path> :
  S extends Leaf ? never :
  `${Path}: a schema kind no payload holds`;

/** The refusals of every schema in a payload map, each named by its job type. */
export type PayloadShapeRefusals<Map extends Record<string, z.ZodType>> = { [K in keyof Map & string]: PayloadShapeRefusal<Map[K], K> }[keyof Map & string];

/**
 * Compiles only when `Refusals` is never: a refused payload's message shows as the type that does
 * not satisfy `never`. With two or more refusals the compiler prints the refusals' alias instead of
 * the messages; hovering the type that applies this one lists every message. (`& string` at the
 * use site would print them all, but lint refuses an intersection with `never`, and an alias
 * around it prints its own name again.)
 */
export type PayloadShapesHold<Refusals extends never> = Refusals;
