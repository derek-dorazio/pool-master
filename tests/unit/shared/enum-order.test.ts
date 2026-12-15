import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { join } from 'node:path';
// The enums module itself, not the contract's entry: the entry also holds what is not an enum.
import * as enums from '../../../packages/contract/enums';
import {
  alphabeticalOrder,
  compareByEnumOrder,
  explicitOrder,
  explicitOrderValues,
} from '@poolmaster/contract';
import { enumLabel } from '@poolmaster/shared/display-strings';
import {
  ContestStatus,
  ContestStatusOrder,
  LEAGUE_PLANS,
  LeaguePlan,
  SportEventStatus,
  SportEventStatusOrder,
  Severity,
  SeverityOrder,
} from '@poolmaster/shared/domain';

const Tone = { LOUD: 'LOUD', QUIET: 'QUIET', MIDDLE: 'MIDDLE' } as const;
type Tone = (typeof Tone)[keyof typeof Tone];
const ToneOrder = explicitOrder<Tone>({ [Tone.QUIET]: 0, [Tone.MIDDLE]: 1, [Tone.LOUD]: 2 });

describe('enum orders', () => {
  it('sorts an explicit order by each value\'s place, whatever the values are called', () => {
    expect([Tone.LOUD, Tone.QUIET, Tone.MIDDLE].sort(compareByEnumOrder(ToneOrder))).toEqual(['QUIET', 'MIDDLE', 'LOUD']);
  });

  it('sorts an alphabetical order A to Z by the display strings, not by the codes', () => {
    const values = Object.values(enums.RecordType);
    const sorted = [...values].sort(compareByEnumOrder(enums.RecordTypeOrder));

    const words = sorted.map((value) => enumLabel('RecordType', value));
    expect(words).toEqual([...words].sort((left, right) => left.localeCompare(right, undefined, { sensitivity: 'base' })));
    expect(sorted).not.toEqual([...values].sort());
  });

  it('sorts an alphabetical order by a given label instead, ignoring case, where a screen still keeps its own words', () => {
    const labels: Record<string, string> = { TEAM: 'apple', INDIVIDUAL: 'Banana' };

    expect([enums.ParticipantType.INDIVIDUAL, enums.ParticipantType.TEAM].sort(compareByEnumOrder(alphabeticalOrder('ParticipantType'), (value) => labels[value]))).toEqual(['TEAM', 'INDIVIDUAL']);
  });

  it('compares two values as a sort callback would: negative, zero or positive', () => {
    const compare = compareByEnumOrder(ToneOrder);

    expect(compare(Tone.QUIET, Tone.LOUD)).toBeLessThan(0);
    expect(compare(Tone.LOUD, Tone.LOUD)).toBe(0);
    expect(compare(Tone.LOUD, Tone.QUIET)).toBeGreaterThan(0);
  });

  it('lists an explicit order\'s values first to last', () => {
    expect(explicitOrderValues(ToneOrder)).toEqual(['QUIET', 'MIDDLE', 'LOUD']);
  });

  it('refuses at compile time an explicit order that leaves a value without a place', () => {
    // @ts-expect-error LOUD has no place, so the order is not exhaustive over Tone.
    const partial = explicitOrder<Tone>({ [Tone.QUIET]: 0, [Tone.MIDDLE]: 1 });

    expect(partial.kind).toBe('explicit');
  });
});

/** An order's export name: `<Name>Order`, or a named priority order such as `ContestStatusOrderForHomeCurrent`. */
const ORDER_NAME = /Order(?:For[A-Z]\w*)?$/;

/**
 * Every `as const` enum object in enums.ts: string values, each equal to its own key. The orders
 * beside them are told apart by name, not by shape, so no enum is skipped for holding a member
 * an order also has.
 */
function sharedEnums(): [string, Record<string, string>][] {
  return Object.entries(enums as Record<string, unknown>).filter((entry): entry is [string, Record<string, string>] => {
    const [name, value] = entry;
    return !ORDER_NAME.test(name)
      && typeof value === 'object' && value !== null && !Array.isArray(value)
      && Object.entries(value).every(([key, member]) => key === member);
  });
}

/** An enum whose order is a column on its own reference row, so no order sits beside it in code. */
const ORDERED_BY_ROW: Readonly<Record<string, string>> = {
  Sport: 'each sport row carries its displayOrder (#2042), and every list of sports sorts by it',
};

describe('every shared enum declares its order', () => {
  it('declares no order in code for an enum its reference rows order', () => {
    const declared: Record<string, unknown> = { ...enums };
    for (const name of Object.keys(ORDERED_BY_ROW)) {
      expect(declared[`${name}Order`]).toBeUndefined();
    }
  });


  const declared: Record<string, unknown> = { ...enums };

  it.each(sharedEnums().filter(([name]) => !(name in ORDERED_BY_ROW)))('%s has an order beside it: a place for every value, or the alphabetical marker', (name, values) => {
    const order = orderBeside(declared, name);

    expect(order).toBeDefined();
    if (order?.kind === 'explicit') {
      expect(Object.keys(order.orderIndex).sort()).toEqual(Object.values(values).sort());
      expect(new Set(Object.values(order.orderIndex)).size).toBe(Object.keys(values).length);
    } else {
      expect(order).toEqual({ kind: 'alphabetical', enumName: name });
    }
  });

  it('finds the enums to check', () => {
    expect(sharedEnums().length).toBeGreaterThan(80);
  });
});

describe('the orders Derek settled (#1841)', () => {
  it('orders an event through its lifecycle with a cancelled one last', () => {
    expect(explicitOrderValues(SportEventStatusOrder)).toEqual([
      SportEventStatus.DRAFT, SportEventStatus.SCHEDULED,
      SportEventStatus.IN_PROGRESS, SportEventStatus.COMPLETED, SportEventStatus.CANCELLED,
    ]);
  });

  it('orders severity from least to most severe', () => {
    expect(explicitOrderValues(SeverityOrder)).toEqual([Severity.INFO, Severity.WARNING, Severity.ERROR, Severity.CRITICAL]);
  });

  it('keeps the plans lowest first and the contest lifecycle in its order, as before', () => {
    expect(LEAGUE_PLANS).toEqual([LeaguePlan.FREE, LeaguePlan.PRO, LeaguePlan.PREMIUM, LeaguePlan.PLATINUM]);
    expect(explicitOrderValues(ContestStatusOrder)).toEqual([
      ContestStatus.DRAFT, ContestStatus.OPEN, ContestStatus.ACTIVE, ContestStatus.COMPLETED,
    ]);
  });
});

/**
 * Where a database enum's declaration order (what an SQL ORDER BY uses) differs from the shared
 * enum's order, no read sorts by it in SQL: the read sorts in code with `compareByEnumOrder`.
 * The list lives in scripts/enums-sorted-in-code.json, which `rules:check:enum-sorted-in-code`
 * reads to refuse an orderBy on those columns.
 */
const SORTED_IN_CODE: ReadonlyMap<string, { prismaEnum: string; reason: string }> = new Map(
  Object.entries(z.record(z.string(), z.unknown()).parse(JSON.parse(readFileSync(join(__dirname, '../../../scripts/enums-sorted-in-code.json'), 'utf8'))))
    // `$comment` says what the list is; every other key is an enum.
    .filter(([name]) => !name.startsWith('$'))
    .map(([name, entry]) => [name, z.object({ prismaEnum: z.string(), reason: z.string() }).parse(entry)]),
);

/** An `XOrder` export as the module namespace hands it (`unknown`), parsed. */
const EnumOrderSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('explicit'), orderIndex: z.record(z.string(), z.number()) }),
  z.object({ kind: z.literal('alphabetical'), enumName: z.string() }),
]);

/** The order declared beside the shared enum `name`, or undefined when there is none. */
function orderBeside(declared: Record<string, unknown>, name: string) {
  return EnumOrderSchema.optional().parse(declared[`${name}Order`]);
}

/** A shared enum's name in schema.prisma, where it differs from both `X` and `PrismaX`. */
const PRISMA_NAME: Readonly<Record<string, string>> = {
  FormTrend: 'PrismaParticipantFormTrend',
  InvitationStatus: 'PrismaLeagueInvitationStatus',
  InviteType: 'PrismaLeagueInviteType',
  TeamIconKey: 'PrismaSquadIconKey',
  AuthProvider: 'UserAuthProvider',
  ColorScheme: 'UserColorScheme',
  TimeFormat: 'UserTimeFormat',
};

function prismaEnums(): Map<string, string[]> {
  const schema = readFileSync(join(__dirname, '../../../packages/core-api/prisma/schema.prisma'), 'utf8');
  const found = new Map<string, string[]>();
  for (const match of schema.matchAll(/^enum (\w+) \{([^}]*)\}/gm)) {
    const values = match[2]
      .split('\n')
      .map((line) => line.trim().split(/\s/)[0])
      .filter((value) => /^[A-Z][A-Z0-9_]*$/.test(value));
    found.set(match[1], values);
  }
  return found;
}

describe('database enums declare their values in the shared order', () => {
  const declared: Record<string, unknown> = { ...enums };
  const database = prismaEnums();
  const pairs = sharedEnums().flatMap(([name]) => {
    const order = orderBeside(declared, name);
    const prismaName = [PRISMA_NAME[name], `Prisma${name}`, name].find((candidate) => candidate && database.has(candidate));
    return order?.kind === 'explicit' && prismaName ? [{ name, prismaName, order }] : [];
  });

  it.each(pairs)('$prismaName matches $name\'s order, or its reads sort in code', ({ name, prismaName, order }) => {
    const inShared = explicitOrderValues(order);
    const inDatabase = database.get(prismaName) ?? [];

    expect([...inDatabase].sort()).toEqual([...inShared].sort());
    const sortedInCode = SORTED_IN_CODE.get(name);
    if (sortedInCode === undefined) {
      expect(inDatabase).toEqual(inShared);
    } else {
      expect(inDatabase).not.toEqual(inShared);
      expect(sortedInCode.prismaEnum).toBe(prismaName);
    }
  });

  it('lists as sorted in code only enums it pairs, so the scanner reads no stale entry', () => {
    const paired = new Set(pairs.map(({ name }) => name));
    expect([...SORTED_IN_CODE.keys()].filter((name) => !paired.has(name))).toEqual([]);
  });

  it('pairs most explicit enums with their database enum', () => {
    expect(pairs.length).toBeGreaterThan(25);
  });
});
