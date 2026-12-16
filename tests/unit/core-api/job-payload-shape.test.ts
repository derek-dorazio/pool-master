import { z } from 'zod';
import type { PayloadShapeRefusal } from '../../../packages/core-api/src/modules/background-jobs/payload-shape';

/**
 * The payload-shape type (#3416) is checked by the compiler, not at run time: each case below is a
 * type equality that fails `typecheck:tests` when the type refuses something else, or names it
 * differently. A refusal names the job type, the field's path and why.
 */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type RefusalOf<S> = PayloadShapeRefusal<S, 'CASE'>;

const Id = z.string().min(1);
const At = z.iso.datetime();

const refused = {
  optional: z.object({ a: Id.optional() }),
  nullable: z.object({ a: Id.nullable() }),
  nullish: z.object({ a: Id.nullish() }),
  defaulted: z.object({ a: Id.default('x') }),
  partial: z.object({ a: z.object({ b: Id }).partial() }),
  nullInUnion: z.object({ a: z.union([Id, z.null()]) }),
  undefinedField: z.object({ a: z.undefined() }),
  flag: z.object({ a: z.boolean() }),
  listOfObjects: z.object({ a: z.array(z.object({ b: Id })) }),
  listOfNumbers: z.object({ a: z.number().array() }),
  unknownValue: z.object({ a: z.unknown() }),
  anyValue: z.object({ a: z.any() }),
  recordValue: z.object({ a: z.record(z.string(), Id) }),
  transformed: z.object({ a: Id.transform((value) => value.length) }),
  nestedInCase: z.discriminatedUnion('of', [
    z.object({ of: z.literal('ONE'), a: Id }),
    z.object({ of: z.literal('TWO'), a: z.object({ b: z.boolean() }) }),
  ]),
};

const heldPayload = z.discriminatedUnion('of', [
  z.object({ of: z.literal('MOVED'), sportEventId: Id, contestIds: z.array(Id), movedAt: At, attempt: z.number().int() }),
  z.object({ of: z.literal('CANCELLED'), sportEventId: z.uuid(), kind: z.enum(['A', 'B']) }),
]);

describe('the job payload-shape type', () => {
  it('names each refused field as job type, path and reason, and holds a payload of ids, moments and cases', () => {
    const refusals: [
      Same<RefusalOf<typeof refused.optional>, 'CASE.a: optional field'>,
      Same<RefusalOf<typeof refused.nullable>, 'CASE.a: optional field'>,
      Same<RefusalOf<typeof refused.nullish>, 'CASE.a: optional field'>,
      Same<RefusalOf<typeof refused.defaulted>, 'CASE.a: optional field'>,
      Same<RefusalOf<typeof refused.partial>, 'CASE.a.b: optional field'>,
      Same<RefusalOf<typeof refused.nullInUnion>, 'CASE.a: optional field'>,
      Same<RefusalOf<typeof refused.undefinedField>, 'CASE.a: optional field'>,
      Same<RefusalOf<typeof refused.flag>, 'CASE.a: flag'>,
      Same<RefusalOf<typeof refused.listOfObjects>, 'CASE.a: list of anything but ids'>,
      Same<RefusalOf<typeof refused.listOfNumbers>, 'CASE.a: list of anything but ids'>,
      Same<RefusalOf<typeof refused.unknownValue>, 'CASE.a: open value'>,
      Same<RefusalOf<typeof refused.anyValue>, 'CASE.a: open value'>,
      Same<RefusalOf<typeof refused.recordValue>, 'CASE.a: open value'>,
      Same<RefusalOf<typeof refused.transformed>, 'CASE.a: a schema kind no payload holds'>,
      Same<RefusalOf<typeof refused.nestedInCase>, 'CASE.a.b: flag'>,
    ] = [true, true, true, true, true, true, true, true, true, true, true, true, true, true, true];
    const held: Same<RefusalOf<typeof heldPayload>, never> = true;

    expect([...refusals, held].every(Boolean)).toBe(true);
    // The schemas are values only so that the cases above can name their types: a schema the test
    // reads only as a type is refused by lint (no-unused-vars).
    expect(heldPayload.safeParse({ of: 'CANCELLED', sportEventId: '7f1c2a9e-0c4b-4d2e-9a51-3b8e6f0d1c22', kind: 'A' }).success).toBe(true);
    expect(Object.keys(refused)).toHaveLength(refusals.length);
  });
});
