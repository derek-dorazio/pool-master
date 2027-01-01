/**
 * #3140 — an entry's picks as its lineup shows them: each pick's tier or price from its event's
 * set, in lineup order, and a budget entry's spend in each event against that event's cap.
 */
import { ContestType, LineupValue } from '@poolmaster/shared/domain';
import type { ContestEntryPickWithParticipant } from '@poolmaster/shared/db';
import { entryLineup } from '../../../packages/core-api/src/modules/contests/entry-lineup';
import type { EventPickValues } from '../../../packages/core-api/src/modules/events/sport-event-tier-service';
import { typeDefinitionOf } from '../../support/contest-type-definitions';

const PICKED = new Date('2026-04-01T00:00:00.000Z');

function pick(id: string, name: string, sportEventId = 'event-1'): ContestEntryPickWithParticipant {
  return {
    id,
    entryId: 'entry-1',
    sportEventParticipantId: `row-${id}`,
    isAutoPicked: false,
    sportEventId,
    pickedAt: PICKED,
    createdAt: PICKED,
    updatedAt: PICKED,
    participant: { participantId: `participant-${id}`, participantName: name },
  };
}

function values(byRow: Record<string, { tierNumber?: number; price?: number }>, salaryCap: number | null = null): EventPickValues {
  return {
    salaryCap,
    byRowId: new Map(Object.entries(byRow).map(([rowId, value]) => [rowId, { tierNumber: value.tierNumber ?? null, price: value.price ?? null }])),
  };
}

describe('entryLineup (#3140)', () => {
  it('gives a tiered entry\'s picks their tiers, tier 1 first, a pick in no tier last, a tie by name, and no spends', () => {
    const lineup = entryLineup(
      { typeDefinition: typeDefinitionOf(ContestType.TIERED), sportEventIds: ['event-1'] },
      [pick('a', 'Zed'), pick('b', 'Amy'), pick('c', 'Bob'), pick('d', 'Cal')],
      new Map([['event-1', values({ 'row-a': { tierNumber: 1, price: 9 }, 'row-b': { tierNumber: 2 }, 'row-c': { tierNumber: 1 } })]]),
    );

    expect(lineup.participants.map((row) => [row.participantName, row.tierNumber, row.price])).toEqual([
      ['Bob', 1, null],
      ['Zed', 1, null],
      ['Amy', 2, null],
      ['Cal', null, null],
    ]);
    expect(lineup.lineupValue).toBe(LineupValue.TIER);
    expect(lineup.spends).toEqual([]);
  });

  it('gives a budget entry\'s picks their prices, dearest first, an unpriced one last, and its spend in each event it has picks in against that event\'s cap, summed in cents', () => {
    const lineup = entryLineup(
      { typeDefinition: typeDefinitionOf(ContestType.BUDGET_PICK), sportEventIds: ['event-1', 'event-2', 'event-3'] },
      [pick('a', 'Amy', 'event-2'), pick('b', 'Bob'), pick('c', 'Cal'), pick('d', 'Dee'), pick('e', 'Eve', 'event-2')],
      new Map([
        ['event-1', values({ 'row-b': { price: 0.1, tierNumber: 1 }, 'row-c': { price: 0.2 } }, 50_000)],
        ['event-2', values({ 'row-a': { price: 7_500 } })],
      ]),
    );

    expect(lineup.participants.map((row) => [row.participantName, row.price, row.tierNumber])).toEqual([
      ['Cal', 0.2, null],
      ['Bob', 0.1, null],
      ['Dee', null, null],
      ['Amy', 7_500, null],
      ['Eve', null, null],
    ]);
    expect(lineup.lineupValue).toBe(LineupValue.PRICE);
    expect(lineup.spends).toEqual([
      { sportEventId: 'event-1', spent: 0.3, salaryCap: 50_000 },
      { sportEventId: 'event-2', spent: 7_500, salaryCap: null },
    ]);
  });

  it('shows nothing beside a random draw\'s picks, keeping them by name, with no spends', () => {
    const lineup = entryLineup(
      { typeDefinition: typeDefinitionOf(ContestType.RANDOM_DRAW), sportEventIds: ['event-1'] },
      [pick('b', 'Bob'), pick('a', 'Amy'), pick('c', 'Amy')],
      new Map([['event-1', values({ 'row-a': { tierNumber: 1, price: 5 } })]]),
    );

    expect(lineup.participants.map((row) => [row.pickId, row.tierNumber, row.price])).toEqual([['a', null, null], ['c', null, null], ['b', null, null]]);
    expect(lineup.lineupValue).toBeNull();
    expect(lineup.spends).toEqual([]);
  });

  it('puts a pick in an event the contest no longer lists after its listed events', () => {
    const lineup = entryLineup(
      { typeDefinition: typeDefinitionOf(ContestType.TIERED), sportEventIds: ['event-1'] },
      [pick('a', 'Amy', 'event-gone'), pick('b', 'Bob')],
      new Map(),
    );

    expect(lineup.participants.map((row) => row.participantName)).toEqual(['Bob', 'Amy']);
  });
});
