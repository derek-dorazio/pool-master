/**
 * The builders of an entity's answers (#4085): a list returns Summary rows, an id returns the
 * Detail. Used instead of a bare `z.object` plus `registerSchema` for an entity's answers.
 *
 * - `summarySchema`: the row of every list of the entity. Its own fields are simple values and
 *   named references (`namedRef`); an array, an optional field or any other nested object does
 *   not compile there. What a row loads from child rows, an aggregate or another branch is
 *   declared one entry per field in `loadedFromElsewhere`, with the table it comes from and why.
 * - `detailSchema`: the by-id answer, built by extending the Summary, so the two cannot drift.
 * - `oneShapeSchema`: an entity whose by-id answer would add nothing to its row (a sport, a
 *   position). One shape, the plain `FooDto` name, the same refusals as a Summary.
 * - `listResponse`: the envelope of a list route. It takes only a Summary or a one-shape row, so a
 *   list of Details does not compile, and it carries the one list. A plain value may stand beside
 *   the list, declared as worked out from the rows (`fromRows`) or as loaded from elsewhere
 *   (`loadedFromElsewhere`, as on a row). A list whose views are different reads declares
 *   `noneInAnyView`, the one member this builder writes itself, so every such list says it alike.
 *   `listResponseRef` is the only
 *   reference a route whose operation id starts with `list` accepts as its 200
 *   (`packages/core-api/src/core/typed-routes.ts`).
 *
 * Each builder writes the schema's description from its typed `doc`, and `listResponse` writes
 * the route's (`Purpose:`, `Returns:`, `Detail:`, `Don't use for:`, `Loads:`), so those lines are
 * never written by hand and the generated client carries them.
 *
 * What the types hold: every array, optional field and nested object on a list row is refused
 * unless it is declared, so each is visible in a diff and found by one search for
 * `loadedFromElsewhere`; and no list envelope of a typed route file exists outside `listResponse`.
 * What they do not hold: a field put in the wrong member, whether a declared entry was approved,
 * or what a declared field's own schema holds inside (a list under one `CHILD_JOIN` may itself
 * carry a grandchild list or an optional field). Review reads each `decision` against the
 * decisions log and opens each declared schema.
 *
 * Don't use for: a screen answer (a board, a pick room, a menu), which keeps its own name and is
 * never called Summary or Detail; a request body; an error.
 */
import { z } from 'zod';
import type { ModelName } from '../db/model-owners';
import { registerSchema } from './schema-registry';

/** How a row's field is loaded when it is not the row's own. */
export const LoadedKind = {
  /** A join to the row's child rows. Needs its reason. */
  CHILD_JOIN: 'CHILD_JOIN',
  /** A count, total or flag worked out from child rows. Needs its reason and the owner's decision. */
  AGGREGATE: 'AGGREGATE',
  /** Grandchildren, or data from another branch of the graph. Needs its reason and the owner's decision. */
  BRANCH: 'BRANCH',
} as const;
export type LoadedKind = (typeof LoadedKind)[keyof typeof LoadedKind];

interface LoadedBase {
  /** The table the field is loaded from. */
  readonly from: ModelName;
  /** Why the list cannot do without it. */
  readonly why: string;
  /** The field's schema. Described like any other field. */
  readonly schema: z.ZodType;
}
interface LoadedByChildJoin extends LoadedBase {
  readonly kind: typeof LoadedKind.CHILD_JOIN;
}
interface LoadedByDecision extends LoadedBase {
  readonly kind: typeof LoadedKind.AGGREGATE | typeof LoadedKind.BRANCH;
  /** The decision that approved it: its date and its entry in the decisions log. */
  readonly decision: string;
}
/** One field a row loads from elsewhere than its own table and its 1:1 names. */
export type LoadedField = LoadedByChildJoin | LoadedByDecision;
type LoadedFields = Readonly<Record<string, LoadedField>>;

// The marks the builders put on what they return. Plain keys, so a DTO module's exported schema
// type can be written out; nothing reads them but the builders here.
const ROW_KIND = 'builtAsRow';
const NAMED_REF = 'builtAsNamedRef';
const LIST_ENVELOPE = 'builtAsListEnvelope';
/** On a list route's 200 reference: the description `listResponse` wrote for the route. */
export const LIST_ROUTE_DESCRIPTION = Symbol('listRouteDescription');

const RowKind = { SUMMARY: 'SUMMARY', DETAIL: 'DETAIL', ONE_SHAPE: 'ONE_SHAPE' } as const;

/** A field's schema that a row refuses, named by why. Nothing is assignable to it. */
interface Refused<Why extends string> {
  readonly refused: Why;
}
type Simple = string | number | boolean | null;
type NamedRefSchema = z.core.$ZodType & { readonly [NAMED_REF]: true };

/** A row's own field: a simple value or a named reference, either of which may be nullable. */
type OwnField<Field extends z.core.$ZodType> =
  Field extends NamedRefSchema | z.ZodNullable<NamedRefSchema> ? Field
    : undefined extends z.output<Field> ? Refused<'an optional field: a row always holds each field, so make it nullable'>
      : [z.output<Field>] extends [Simple] ? Field
        : z.output<Field> extends readonly unknown[] ? Refused<'an array: a list comes from somewhere, so declare it in loadedFromElsewhere or leave it to the detail'>
          : Refused<'a nested object: use namedRef for an id and a name, or declare it in loadedFromElsewhere'>;
type OwnFields<Own extends z.ZodRawShape> = { [Key in keyof Own]: OwnField<Own[Key]> };

/** A field that is always present: nullable or empty, never optional. */
type AlwaysPresent<Field extends z.core.$ZodType> = undefined extends z.output<Field>
  ? Refused<'an optional field: an answer always holds each field, so make it nullable or empty'>
  : Field;
type AlwaysPresentFields<Shape extends z.ZodRawShape> = { [Key in keyof Shape]: AlwaysPresent<Shape[Key]> };
type AlwaysPresentLoaded<Loaded extends LoadedFields> = { [Key in keyof Loaded]: Loaded[Key] & { readonly schema: AlwaysPresent<Loaded[Key]['schema']> } };

type SchemasOf<Loaded extends Readonly<Record<string, { readonly schema: z.ZodType }>>> = { [Key in keyof Loaded]: Loaded[Key]['schema'] };

/** What every builder's `doc` says about the entity's row. */
interface RowDoc {
  /** What the entity is, as a noun phrase: "A contest entry". */
  readonly what: string;
  /** What a row holds, in words: "its id, its name and the team that made it". */
  readonly holds: string;
}
interface SummaryDoc extends RowDoc {
  /** The child data a row leaves out, in words: "picks, pick count or slot statuses". */
  readonly leavesOut: string;
  /** The Detail's component name. */
  readonly detail: `${string}DetailDto`;
}
interface DetailDoc {
  /** What the Detail adds to the Summary, in words. */
  readonly adds: string;
  /** The operations that answer it: the by-id read, and the writes that return the entity. */
  readonly returnedBy: readonly string[];
}
interface RowMeta {
  readonly name: string;
  readonly doc: RowDoc & { readonly leavesOut: string | null };
  readonly loaded: LoadedFields;
}

const rows = new Map<z.core.$ZodType, RowMeta>();

function loadedSentence(field: string, loaded: LoadedField): string {
  const kind = { [LoadedKind.CHILD_JOIN]: 'a join to its child rows in', [LoadedKind.AGGREGATE]: 'worked out from', [LoadedKind.BRANCH]: 'read from another branch,' }[loaded.kind];
  const approved = loaded.kind === LoadedKind.CHILD_JOIN ? '' : ` (approved ${loaded.decision})`;
  return `\`${field}\`, ${kind} ${loaded.from}: ${loaded.why}${approved}`;
}

/** The `Loads:` sentence of a row's declarations; empty when it loads only itself and its 1:1 names. */
function loadsSentence(loaded: LoadedFields): string {
  const fields = Object.entries(loaded);
  return fields.length === 0 ? '' : ` Loads: ${fields.map(([field, each]) => loadedSentence(field, each)).join('; ')}.`;
}

function rowShape<Own extends z.ZodRawShape, Loaded extends LoadedFields>(name: string, own: Own, loaded: Loaded): Own & SchemasOf<Loaded> {
  const twice = Object.keys(loaded).find((field) => field in own);
  if (twice !== undefined) {
    throw new Error(`${name}: "${twice}" is both one of the row's own fields and declared as loaded from elsewhere.`);
  }
  const blank = Object.values(loaded).find((each) => each.why.trim() === '' || (each.kind !== LoadedKind.CHILD_JOIN && each.decision.trim() === ''));
  if (blank !== undefined) {
    throw new Error(`${name}: a field loaded from ${blank.from} gives no reason or no decision.`);
  }
  const schemas = Object.fromEntries(Object.entries(loaded).map(([field, each]) => [field, each.schema])) as SchemasOf<Loaded>;
  return { ...own, ...schemas };
}

/**
 * A reference to another row by its id and its name: "the team that made it". The one nested
 * object a row's own fields may hold; the name is a 1:1 read.
 * Don't use for: anything more of the other row than its name. That is its own Detail.
 */
export function namedRef(describes: string) {
  const schema = z.object({
    id: z.string().describe('Its id.'),
    name: z.string().describe('Its name, as it is shown.'),
  }).describe(describes);
  return Object.assign(schema, { [NAMED_REF]: true } as const);
}

/**
 * The row of every list of an entity, registered as `name`. `own` refuses an array, an optional
 * field and any nested object but a `namedRef`; anything loaded from child rows, an aggregate or
 * another branch is one entry of `loadedFromElsewhere`.
 * Don't use for: an entity with one shape (`oneShapeSchema`), or a screen answer.
 */
export function summarySchema<Own extends z.ZodRawShape, Loaded extends LoadedFields>(
  name: `${string}SummaryDto`,
  own: Own & OwnFields<Own>,
  loadedFromElsewhere: Loaded & AlwaysPresentLoaded<Loaded>,
  doc: SummaryDoc,
) {
  const description = `${doc.what}, as a list row: ${doc.holds}. No ${doc.leavesOut}: those are on \`${doc.detail}\`. The row of every list of these.${loadsSentence(loadedFromElsewhere)}`;
  const schema = registerSchema(name, z.object<Own & SchemasOf<Loaded>>(rowShape(name, own, loadedFromElsewhere)).describe(description));
  rows.set(schema, { name, doc, loaded: loadedFromElsewhere });
  return Object.assign(schema, { [ROW_KIND]: RowKind.SUMMARY } as const);
}

/** A one-shape entity's name: the plain `FooDto`, never a Summary's or a Detail's. */
type OneShapeName<Name extends string> = Name extends `${string}SummaryDto` | `${string}DetailDto`
  ? Refused<'a one-shape entity is named FooDto: it has no Summary and no Detail'>
  : Name;

/**
 * An entity with one shape, registered as `name`: its by-id answer would add nothing to its list
 * row, so it is both. The same refusals as `summarySchema`.
 * Don't use for: an entity whose by-id page shows more than its row (`summarySchema` and `detailSchema`).
 */
export function oneShapeSchema<Name extends `${string}Dto`, Own extends z.ZodRawShape, Loaded extends LoadedFields>(
  name: Name & OneShapeName<Name>,
  own: Own & OwnFields<Own>,
  loadedFromElsewhere: Loaded & AlwaysPresentLoaded<Loaded>,
  doc: RowDoc,
) {
  const description = `${doc.what}: ${doc.holds}. It has one shape, as a list row and by id.${loadsSentence(loadedFromElsewhere)}`;
  const schema = registerSchema(name, z.object<Own & SchemasOf<Loaded>>(rowShape(name, own, loadedFromElsewhere)).describe(description));
  rows.set(schema, { name, doc: { ...doc, leavesOut: null }, loaded: loadedFromElsewhere });
  return Object.assign(schema, { [ROW_KIND]: RowKind.ONE_SHAPE } as const);
}

/** A Detail's extension adds fields: a field its Summary already holds is refused. */
type AddsOnly<Shape extends z.ZodRawShape> = { readonly [Key in keyof Shape]?: Refused<'a field of the Summary: a Detail adds to its Summary and replaces nothing'> };

interface SummaryMark { readonly [ROW_KIND]: typeof RowKind.SUMMARY }
type ListRowSchema = z.ZodObject & { readonly [ROW_KIND]: typeof RowKind.SUMMARY | typeof RowKind.ONE_SHAPE };

function metaOf(row: z.core.$ZodType, builder: string): RowMeta {
  const meta = rows.get(row);
  if (meta === undefined) {
    throw new Error(`${builder} was given a schema no row builder made: pass what summarySchema or oneShapeSchema returned, unchanged.`);
  }
  return meta;
}

/**
 * The by-id answer of an entity, registered as `name`: every field of its Summary, and
 * `extension`. A child list may sit here when something other than league or season size bounds
 * it; every field is always present, and a field the Summary already holds is refused when the
 * module loads.
 * Don't use for: a list's row. A list of Details does not build (`listResponse`).
 */
export function detailSchema<Shape extends z.ZodRawShape, Extension extends z.ZodRawShape>(
  name: `${string}DetailDto`,
  summary: z.ZodObject<Shape> & SummaryMark,
  extension: Extension & AlwaysPresentFields<Extension> & AddsOnly<Shape>,
  doc: DetailDoc,
) {
  const of = metaOf(summary, 'detailSchema');
  const replaced = Object.keys(extension).find((field) => field in summary.shape);
  if (replaced !== undefined) {
    throw new Error(`${name}: "${replaced}" is already a field of ${of.name}. A Detail adds to its Summary and replaces nothing.`);
  }
  const description = `${of.doc.what}, whole: every field of \`${of.name}\`, and ${doc.adds}. Returned by ${doc.returnedBy.map((operation) => `\`${operation}\``).join(', ')}. Don't use for: a list page. A list returns \`${of.name}\` rows.`;
  const schema = registerSchema(name, z.object<Shape & Extension>({ ...summary.shape, ...extension }).describe(description));
  return Object.assign(schema, { [ROW_KIND]: RowKind.DETAIL } as const);
}

/** What a list is not for, and the operation that is. */
interface NotFor {
  readonly what: string;
  readonly use: string;
}
interface ListDoc {
  /** The one question the list answers, and the screen and actor it is for. */
  readonly purpose: string;
  /** The operation that returns one row's detail, or `ONE_SHAPE` for an entity with one shape. */
  readonly detail: `get${string}` | 'ONE_SHAPE';
  /** The near neighbours. The row's detail is added by the builder. */
  readonly dontUseFor: readonly NotFor[];
}

/** A plain value a list's service works out from the rows of the same answer. It adds no read. */
interface FromRowsField {
  /** What the value means that a count of the rows does not. */
  readonly why: string;
  /** The value's schema. Described like any other field. */
  readonly schema: z.ZodType;
}
type FromRowsFields = Readonly<Record<string, FromRowsField>>;

/** An envelope's member holds one plain value: a list answer has one list. */
type PlainValue<Field extends z.core.$ZodType> = undefined extends z.output<Field>
  ? Refused<'an optional field: an answer always holds each field, so make it nullable'>
  : [z.output<Field>] extends [Simple] ? Field
    : Refused<'an array or an object: a list answer carries its one list, and plain values beside it'>;
type PlainMembers<Members extends Readonly<Record<string, { readonly schema: z.ZodType }>>> = {
  [Key in keyof Members]: Members[Key] & { readonly schema: PlainValue<Members[Key]['schema']> };
};

/** The mark `listResponse` puts on an envelope. Exported so a DTO module's envelope type can be written out. */
export interface ListEnvelopeMark { readonly [LIST_ENVELOPE]: { readonly name: string; readonly routeDescription: string } }
/** What `listResponse` returns: the envelope's schema, marked with its name and its route's description. */
type ListEnvelope<Shape extends z.ZodRawShape> = z.ZodObject<Shape> & ListEnvelopeMark;

/** What stands beside the list, by where each value comes from. */
interface ListMembers<FromRows extends FromRowsFields, Loaded extends LoadedFields> {
  /**
   * Values worked out from this answer's own rows: no read, so no decision; the list's statement
   * pin shows none was added. Only on a list that returns every row it has. On a list that is
   * paged or filtered the rows are not the whole set, and the value is an aggregate, declared in
   * `loadedFromElsewhere`.
   */
  readonly fromRows: FromRows & PlainMembers<FromRows>;
  /** Values read from another table, declared as on a row. */
  readonly loadedFromElsewhere: Loaded & PlainMembers<Loaded>;
}

/**
 * Declared by a list whose views are different reads, such as current contests and finished ones,
 * where an empty view does not say whether the list has ever held anything. The builder writes the
 * member, `noneInAnyView`, and what the route says of it, so no route words or names its own.
 *
 * The service asks its owner one exists question, and only when this view came back empty: with
 * rows in the view the answer is already false. The list's statement pin shows both.
 *
 * Don't use for: a list whose views filter rows the client already holds, or a list with no views;
 * its own rows say it.
 */
interface NoneInAnyViewMember {
  /** The table the exists question is asked of. */
  readonly from: ModelName;
  /** What the views show rows of, in words: "the league's contests". */
  readonly of: string;
  /** What it counts for every viewer though some are never shown it, when there is such a row: "a contest still being set up". */
  readonly countsUnseen?: string;
}
/** What the answer must not be used to say, for a list that counts rows some viewers are not shown. */
function unseenSentence({ countsUnseen }: NoneInAnyViewMember): string {
  return countsUnseen === undefined ? '' : ` It counts ${countsUnseen} for every viewer, also one whose list leaves it out, so never use it to tell such a viewer that there is nothing here yet.`;
}
/** The name every such list gives it. */
const NONE_IN_ANY_VIEW = 'noneInAnyView';

function noneInAnyViewSentence(member: NoneInAnyViewMember | undefined): string {
  return member === undefined ? '' : ` \`${NONE_IN_ANY_VIEW}\` says whether there are none of ${member.of} in any view: one exists read of ${member.from}, made only when this view has no rows.${unseenSentence(member)}`;
}

function besideRows(fromRows: FromRowsFields): string {
  const fields = Object.entries(fromRows);
  return fields.length === 0 ? '' : ` Beside the rows, worked out from them: ${fields.map(([field, { why }]) => `\`${field}\` (${why})`).join('; ')}.`;
}

/**
 * The envelope of a list route, registered as `name`: `{ [key]: row[] }`, one list, and beside it
 * only the plain values `members` declares. `row` is a Summary or a one-shape schema; a Detail or
 * a plain object does not compile.
 * The route's description is written from `doc`, the row's declarations and the members'
 * (`listResponseRef`).
 * Don't use for: an answer with several lists. That is a screen answer, named `get<Screen>`.
 */
export function listResponse<
  Key extends string,
  Row extends ListRowSchema,
  FromRows extends FromRowsFields,
  Loaded extends LoadedFields,
>(
  name: `${string}ListResponse`,
  key: Key,
  row: Row,
  doc: ListDoc,
  members: ListMembers<FromRows, Loaded> & { readonly noneInAnyView: NoneInAnyViewMember },
): ListEnvelope<{ [Each in Key]: z.ZodArray<Row> } & SchemasOf<FromRows> & SchemasOf<Loaded> & { [NONE_IN_ANY_VIEW]: z.ZodBoolean }>;
export function listResponse<Key extends string, Row extends ListRowSchema>(
  name: `${string}ListResponse`,
  key: Key,
  row: Row,
  doc: ListDoc,
): ListEnvelope<{ [Each in Key]: z.ZodArray<Row> }>;
export function listResponse<Key extends string, Row extends ListRowSchema>(
  name: `${string}ListResponse`,
  key: Key,
  row: Row,
  doc: ListDoc,
  members: { readonly noneInAnyView: NoneInAnyViewMember },
): ListEnvelope<{ [Each in Key]: z.ZodArray<Row> } & { [NONE_IN_ANY_VIEW]: z.ZodBoolean }>;
export function listResponse<
  Key extends string,
  Row extends ListRowSchema,
  FromRows extends FromRowsFields,
  Loaded extends LoadedFields,
>(
  name: `${string}ListResponse`,
  key: Key,
  row: Row,
  doc: ListDoc,
  members: ListMembers<FromRows, Loaded>,
): ListEnvelope<{ [Each in Key]: z.ZodArray<Row> } & SchemasOf<FromRows> & SchemasOf<Loaded>>;
export function listResponse(
  name: `${string}ListResponse`,
  key: string,
  row: ListRowSchema,
  doc: ListDoc,
  members?: { readonly fromRows?: FromRowsFields; readonly loadedFromElsewhere?: LoadedFields; readonly noneInAnyView?: NoneInAnyViewMember },
): ListEnvelope<z.ZodRawShape> {
  const fromRows: FromRowsFields = members?.fromRows ?? {};
  const loaded: LoadedFields = members?.loadedFromElsewhere ?? {};
  const of = metaOf(row, 'listResponse');
  const detail = doc.detail === 'ONE_SHAPE' ? `none: ${of.doc.what.toLowerCase()} has one shape` : `\`${doc.detail}\``;
  const left = of.doc.leavesOut === null ? '' : ` No ${of.doc.leavesOut}.`;
  const neighbours = [
    ...(doc.detail === 'ONE_SHAPE' || of.doc.leavesOut === null ? [] : [{ what: `one row's ${of.doc.leavesOut}`, use: doc.detail }]),
    ...doc.dontUseFor,
  ];
  const notFor = neighbours.length === 0 ? '' : ` Don't use for: ${neighbours.map(({ what, use }) => `${what} (use \`${use}\`)`).join('; ')}.`;
  const routeDescription = `Purpose: ${doc.purpose} Returns: \`${of.name}\` rows: ${of.doc.holds}.${left} Detail: ${detail}.${besideRows(fromRows)}${noneInAnyViewSentence(members?.noneInAnyView)}${notFor}${loadsSentence({ ...of.loaded, ...loaded })}`;
  const unexplained = Object.entries(fromRows).find(([, each]) => each.why.trim() === '');
  if (unexplained !== undefined) {
    throw new Error(`${name}: "${unexplained[0]}" is worked out from the rows and gives no reason.`);
  }
  const reserved = [fromRows, loaded].some((each) => NONE_IN_ANY_VIEW in each);
  if (reserved) {
    throw new Error(`${name}: "${NONE_IN_ANY_VIEW}" is a member of its own, never one of fromRows or loadedFromElsewhere.`);
  }
  const list = { [key]: z.array(row).describe(`The rows, each a \`${of.name}\`.`), ...Object.fromEntries(Object.entries(fromRows).map(([field, each]) => [field, each.schema])) };
  if (Object.keys(list).length !== Object.keys(fromRows).length + 1) {
    throw new Error(`${name}: "${key}" is both the list and a value beside it.`);
  }
  const viewMember: z.ZodRawShape = members?.noneInAnyView === undefined ? {} : {
    [NONE_IN_ANY_VIEW]: z.boolean().describe(`True when there are none of ${members.noneInAnyView.of} in any view of this list, so it is new and not just empty here. Always false when this view has rows.${unseenSentence(members.noneInAnyView)}`),
  };
  const shape = { ...rowShape(name, list, loaded), ...viewMember };
  const beside = Object.keys(shape).filter((field) => field !== key).map((field) => `\`${field}\``);
  const holds = beside.length === 0 ? 'and nothing else' : `and beside them ${beside.join(' and ')}`;
  const schema = registerSchema(name, z.object(shape).describe(`The answer of a list route: \`${of.name}\` rows ${holds}.`));
  return Object.assign(schema, { [LIST_ENVELOPE]: { name, routeDescription } } as const);
}

/** A list route's 200: the reference to an envelope `listResponse` built, carrying the route's description. */
export interface ListResponseRef {
  readonly $ref: string;
  readonly [LIST_ROUTE_DESCRIPTION]: string;
}

/**
 * The route-level reference to a list envelope: the only 200 a `list...` route of a typed route
 * file accepts.
 * Don't use for: any other answer. Use `schemaRef`.
 */
export function listResponseRef(envelope: z.ZodType & ListEnvelopeMark): ListResponseRef {
  const { name, routeDescription } = envelope[LIST_ENVELOPE];
  return { $ref: `${name}#`, [LIST_ROUTE_DESCRIPTION]: routeDescription };
}
