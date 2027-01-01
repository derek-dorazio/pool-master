import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import {
  budgetRosterSizes,
  MatchEnding,
  MatchSideOutcome,
  MatchStatus,
  ParticipantStandingStatus,
  GameSideStatus,
  Sport,
  SportEventStatus,
  ValuationSource, SportEventParticipantStatus } from '@poolmaster/shared/domain';
import type { FieldSideWrite, FieldStandingWrite } from '@poolmaster/shared/db';
import { asWriteRoute, cleanupTestData, getPrisma, integrationAdapters, integrationOwners, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { expectCountsWithin, recordStatements, statementCounts, type RecordedStatement } from '../statement-log';
import { ADMIN_FIELD_FACTS } from '../../support/fed-facts';
import { expectDefined } from '../../support/expect-defined';
import { freshEventEdition } from '../../support/event-edition';
import { participantLeagueId } from '../../support/participant-league';
import { sportRowKeys } from '../../support/sport-rows';
import { oneEventSlotId } from '../../support/test-slots';
import { AWAY_SIDE, HOME_SIDE } from '../../support/match-sides';
import { createMatchRow } from '../../support/match-rows';
import { defineTiersByHand, tierSetSlot, valueByHand, type TierSetSlot } from '../../support/event-tier-sets';
import { samePriceForEverySize, STANDARD_PRICING } from '../../support/budget-pricing';
import { createSlottedEvent, createEventRounds } from '../../support/slotted-events';

// The root-admin event tools' batch writes against real Postgres (#1252): each writes a whole
// field in a fixed number of queries, however big the field, and leaves the rows as the
// one-row-at-a-time writes did, ids and untouched columns kept. No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const SMALL_FIELD = 2;
const BIG_FIELD = 6;
const AS_OF = new Date('2026-05-08T20:00:00.000Z');

/** A draft golf event with one round and no field, on a series of its own. */
async function golfEvent(rounds = 1) {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.GOLF },
    create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
    update: {},
  });
  const edition = await freshEventEdition(prisma);
  const { sportLeagueId } = edition;
  const event = await createSlottedEvent(prisma, { ...edition, name: `Batch Writes Open ${randomUUID().slice(0, 6)}`, status: SportEventStatus.DRAFT, slots: [{ startsAt: new Date('2026-05-07T12:00:00.000Z') }] });
  const [round] = await createEventRounds(prisma, event.id, rounds);
  return { sport, sportLeagueId, event, round };
}

/** `count` new participants of the sport league, not on any field. */
async function participants(sportLeagueId: string, count: number) {
  const prisma = getPrisma();
  return Promise.all(Array.from({ length: count }, (_, index) => prisma.sportLeagueParticipant.create({
    data: { sportLeagueId, name: `Golfer ${index + 1} ${randomUUID().slice(0, 6)}`, participantType: 'INDIVIDUAL', status: 'ACTIVE' },
  })));
}

/** A golf event with a field of `size`, in participant creation order. */
async function eventWithField(size: number, rounds = 1) {
  const prisma = getPrisma();
  const setup = await golfEvent(rounds);
  const golfers = await participants(setup.sportLeagueId, size);
  const field = [];
  for (const golfer of golfers) {
    field.push(await prisma.sportEventParticipant.create({ data: { sportEventId: setup.event.id, participantId: golfer.id } }));
  }
  return { ...setup, field, slot: await tierSetSlot(prisma, setup.event.id) };
}

/** A field row's valuation in the slot's set, or null when it has none. */
function valuationOf(slot: TierSetSlot, sportEventParticipantId: string) {
  return getPrisma().sportEventSlotParticipantValuation.findUnique({
    where: { sportEventSlotId_sportEventParticipantId: { sportEventSlotId: slot.id, sportEventParticipantId } },
  });
}

/** A field row's prices in the slot by the number of picks they are for. */
async function pricesOf(slot: TierSetSlot, sportEventParticipantId: string) {
  const prices = await getPrisma().sportEventSlotParticipantPrice.findMany({ where: { sportEventSlotId: slot.id, sportEventParticipantId }, orderBy: { rosterSize: 'asc' } });
  return new Map(prices.map((row) => [row.rosterSize, row.price]));
}

/**
 * Runs `test` on a small field and on a big one, answering for each how many statements the writes
 * it passes to `measure` sent to each table, as `statementCounts` gives them: its seeding and its
 * checks are not counted.
 */
async function queriesFor(test: (fieldSize: number, measure: <Result>(write: () => Promise<Result>) => Promise<Result>) => Promise<unknown>) {
  const counts = [];
  for (const fieldSize of [SMALL_FIELD, BIG_FIELD]) {
    const sent: RecordedStatement[] = [];
    await test(fieldSize, async (write) => {
      const { result, statements } = await recordStatements(write);
      sent.push(...statements);
      return result;
    });
    counts.push(statementCounts(sent));
  }
  return counts;
}

describe('Adding players to an event\'s field (#1252)', () => {
  it('adds any number of players in one insert', async () => {
    const counts = await queriesFor(async (size, measure) => {
      const { sportLeagueId, event } = await golfEvent();
      const golfers = await participants(sportLeagueId, size);
      await asWriteRoute(() => measure(() => integrationOwners().events.sportEventParticipants.createMany(event.id, golfers.map((golfer) => ({ participantId: golfer.id })))));
      const field = await getPrisma().sportEventParticipant.findMany({ where: { sportEventId: event.id }, select: { participantId: true, status: true, seedNumber: true } });
      expect(field.map((row) => [row.participantId, row.status, row.seedNumber])).toEqual(expect.arrayContaining(golfers.map((golfer) => [golfer.id, 'ACTIVE', null])));
      expect(field).toHaveLength(golfers.length);
    });

    const oneInsert = [['INSERT sport_event_participants', 1]];
    expect(counts).toEqual([oneInsert, oneInsert]);
  });
});

describe('Saving the field grid (#1252)', () => {
  it('refuses the whole save when one row it gives the same change does not exist, leaving the real row as it was', async () => {
    const { field, slot } = await eventWithField(1);
    const row = expectDefined(field[0]);
    const tierId = expectDefined((await defineTiersByHand(getPrisma(), slot, [{ tierKey: 'A', tierNumber: 1 }])).get('A'));
    const repository = integrationOwners().events.sportEventParticipants;

    await expect(repository.updateMany({ enterableFacts: ADMIN_FIELD_FACTS, entries: [
      { id: row.id, updates: { ranking: 3 }, valuation: { slot, tier: { sportEventSlotTierId: tierId, tierOrderIndex: 0 } } },
      { id: randomUUID(), updates: { ranking: 3 } },
    ] })).rejects.toThrow('A field row to update does not exist.');

    const after = await getPrisma().sportEventParticipant.findUniqueOrThrow({ where: { id: row.id } });
    expect([after.ranking, await valuationOf(slot, row.id)]).toEqual([row.ranking, null]);
  });

  it('gives rows the same change in one update, and writes every tier move in a fixed number of queries, each row keeping its prices', async () => {
    const counts = await queriesFor(async (size, measure) => {
      const { field, slot } = await eventWithField(size);
      const tierId = expectDefined((await defineTiersByHand(getPrisma(), slot, [{ tierKey: 'A', tierNumber: 1 }])).get('A'));
      await valueByHand(getPrisma(), slot, field.map((row, index) => ({ sportEventParticipantId: row.id, price: 1_000 + index })));
      await measure(() => integrationOwners().events.sportEventParticipants.updateMany({ enterableFacts: ADMIN_FIELD_FACTS, entries: field.map((row, index) => ({
        id: row.id,
        updates: { status: SportEventParticipantStatus.WITHDRAWN },
        valuation: { slot, tier: { sportEventSlotTierId: tierId, tierOrderIndex: index } },
      })) }));
      const rows = await getPrisma().sportEventParticipant.findMany({ where: { id: { in: field.map((row) => row.id) } }, include: { valuations: true } });
      expect(rows.every((row) => row.status === SportEventParticipantStatus.WITHDRAWN)).toBe(true);
      expect(rows.every((row) => row.valuations.length === 1 && row.valuations[0]?.sportEventSlotTierId === tierId)).toBe(true);
      for (const [index, row] of field.entries()) expect([...(await pricesOf(slot, row.id)).values()]).toEqual(budgetRosterSizes().map(() => 1_000 + index));
    });

    expect(counts[1]).toEqual(counts[0]);
  });

  it('writes each row its own seed, leaving a row\'s tier and prices as they were', async () => {
    const { event, field, slot } = await eventWithField(SMALL_FIELD);
    const prisma = getPrisma();
    const [first, second] = field;
    const tier = { id: expectDefined((await defineTiersByHand(prisma, slot, [{ tierKey: 'A', tierNumber: 1 }])).get('A')) };
    await valueByHand(prisma, slot, [{ sportEventParticipantId: expectDefined(first).id, tierKey: 'A', tierOrderIndex: 0, price: 500 }]);
    const before = expectDefined(await valuationOf(slot, expectDefined(first).id));

    await integrationOwners().events.sportEventParticipants.updateMany({ enterableFacts: ADMIN_FIELD_FACTS, entries: [
      { id: expectDefined(first).id, updates: { seedNumber: 2 } },
      { id: expectDefined(second).id, updates: { seedNumber: 1 } },
    ] });

    const rows = await prisma.sportEventParticipant.findMany({ where: { sportEventId: event.id }, orderBy: { seedNumber: 'asc' } });
    expect(rows.map((row) => row.id)).toEqual([expectDefined(second).id, expectDefined(first).id]);
    expect(await valuationOf(slot, expectDefined(first).id)).toMatchObject({ id: before.id, createdAt: before.createdAt, sportEventSlotTierId: tier.id, tierOrderIndex: 0 });
    expect((await pricesOf(slot, expectDefined(first).id)).get(3)).toBe(500);
    expect(await valuationOf(slot, expectDefined(second).id)).toBeNull();
  });

  it('moves a row into another tier keeping its prices, and writes nothing when another row of the save is missing', async () => {
    const { field, slot } = await eventWithField(SMALL_FIELD);
    const prisma = getPrisma();
    const row = expectDefined(field[0]);
    const tierIds = await defineTiersByHand(prisma, slot, [{ tierKey: 'A', tierNumber: 1 }, { tierKey: 'B', tierNumber: 2 }]);
    const [tierA, tierB] = [{ id: expectDefined(tierIds.get('A')) }, { id: expectDefined(tierIds.get('B')) }];
    // Tiered and priced by the odds, as the automatic valuation leaves a row.
    const valuations = integrationAdapters().sportEventSlotParticipantValuations;
    await valuations.assignTiers(slot, [{ sportEventParticipantId: row.id, sportEventSlotTierId: tierA.id, tierOrderIndex: 0 }]);
    await prisma.sportEventSlotParticipantValuation.updateMany({ where: { sportEventSlotId: slot.id, sportEventParticipantId: row.id }, data: { tierAssignedSource: ValuationSource.AUTO_ODDS } });
    await valuations.replaceSlotPrices({ slot, salaryCap: STANDARD_PRICING.budget, source: ValuationSource.AUTO_ODDS, prices: samePriceForEverySize([{ sportEventParticipantId: row.id, price: 500 }]) });
    const repository = integrationOwners().events.sportEventParticipants;
    const valuation = { slot, tier: { sportEventSlotTierId: tierB.id, tierOrderIndex: 4 } };

    await expect(repository.updateMany({ enterableFacts: ADMIN_FIELD_FACTS, entries: [
      { id: row.id, updates: { ranking: 3 }, valuation },
      { id: randomUUID(), updates: { ranking: 3 } },
    ] })).rejects.toThrow('A field row to update does not exist.');
    const untouched = expectDefined(await valuationOf(slot, row.id));
    expect(untouched.sportEventSlotTierId).toBe(tierA.id);

    await repository.updateMany({ enterableFacts: ADMIN_FIELD_FACTS, entries: [{ id: row.id, updates: {}, valuation }] });

    const after = expectDefined(await valuationOf(slot, row.id));
    // A hand value writes no source: the calculation's basis stays beside it (#3287).
    expect(after).toMatchObject({ sportEventSlotTierId: tierB.id, tierOrderIndex: 4, tierAssignedSource: ValuationSource.AUTO_ODDS, priceAssignedSource: ValuationSource.AUTO_ODDS });
    expect(await pricesOf(slot, row.id)).toEqual(new Map(budgetRosterSizes().map((rosterSize) => [rosterSize, 500])));
  });
});

describe('Assigning an event slot\'s tiers and prices (#1252, #2044)', () => {
  it('assigns every row a tier in a fixed number of queries, keeping a row\'s prices, id and creation time', async () => {
    const counts = await queriesFor(async (size, measure) => {
      const { field, slot } = await eventWithField(size);
      const tier = { id: expectDefined((await defineTiersByHand(getPrisma(), slot, [{ tierKey: 'A', tierNumber: 1 }])).get('A')) };
      // Priced by the odds before any tier, as the automatic pricing leaves a row.
      await integrationAdapters().sportEventSlotParticipantValuations.replaceSlotPrices({
        slot, salaryCap: STANDARD_PRICING.budget, source: ValuationSource.AUTO_ODDS, prices: samePriceForEverySize([{ sportEventParticipantId: expectDefined(field[0]).id, price: 700 }]),
      });
      const priced = expectDefined(await valuationOf(slot, expectDefined(field[0]).id));

      await measure(() => integrationAdapters().sportEventSlotParticipantValuations.assignTiers(slot, field.map((row, index) => ({
        sportEventParticipantId: row.id,
        sportEventSlotTierId: tier.id,
        tierOrderIndex: index,
        source: ValuationSource.AUTO_RANKING,
      }))));

      const valuations = await getPrisma().sportEventSlotParticipantValuation.findMany({ where: { sportEventSlotTierId: tier.id }, orderBy: { tierOrderIndex: 'asc' } });
      expect(valuations.map((row) => [row.sportEventParticipantId, row.tierOrderIndex])).toEqual(field.map((row, index) => [row.id, index]));
      expect(valuations[0]).toMatchObject({ id: priced.id, createdAt: priced.createdAt, priceAssignedSource: ValuationSource.AUTO_ODDS });
      expect((await pricesOf(slot, expectDefined(field[0]).id)).get(3)).toBe(700);
    });

    expect(counts[1]).toEqual(counts[0]);
  });

  it('prices every row and saves the slot\'s salary cap in a fixed number of queries, keeping a row\'s tier', async () => {
    const counts = await queriesFor(async (size, measure) => {
      const { field, slot } = await eventWithField(size);
      const tier = { id: expectDefined((await defineTiersByHand(getPrisma(), slot, [{ tierKey: 'A', tierNumber: 1 }])).get('A')) };
      await valueByHand(getPrisma(), slot, [{ sportEventParticipantId: expectDefined(field[0]).id, tierKey: 'A', tierOrderIndex: 3 }]);

      await measure(() => integrationAdapters().sportEventSlotParticipantValuations.replaceSlotPrices({
        slot,
        salaryCap: STANDARD_PRICING.budget,
        source: ValuationSource.AUTO_ODDS,
        prices: samePriceForEverySize(field.map((row, index) => ({ sportEventParticipantId: row.id, price: 10_000 - index * 100 }))),
      }));

      const valuations = await getPrisma().sportEventSlotParticipantValuation.findMany({ where: { sportEventSlotId: slot.id } });
      const byId = new Map(valuations.map((row) => [row.sportEventParticipantId, row]));
      for (const [index, row] of field.entries()) expect([...(await pricesOf(slot, row.id)).values()]).toEqual(budgetRosterSizes().map(() => 10_000 - index * 100));
      expect(byId.get(expectDefined(field[0]).id)).toMatchObject({ sportEventSlotTierId: tier.id, tierOrderIndex: 3, tierAssignedSource: null });
      const saved = await getPrisma().sportEventSlot.findUniqueOrThrow({ where: { id: slot.id } });
      expect(saved.salaryCap).toBe(STANDARD_PRICING.budget);
    });

    expect(counts[1]).toEqual(counts[0]);
  });
});

describe('Uploading a sport league\'s rankings (#1252)', () => {
  it('reads the rankings once and writes only the changed ones, one update per new ranking value, leaving unchanged rankings unwritten', async () => {
    const { sportLeagueId } = await golfEvent();
    const golfers = await participants(sportLeagueId, 5);
    const [kept, alsoKept, moved, newlyRanked, dropped] = golfers.map((golfer) => expectDefined(golfer));
    const prisma = getPrisma();
    await prisma.sportLeagueParticipant.update({ where: { id: kept.id }, data: { ranking: 1 } });
    await prisma.sportLeagueParticipant.update({ where: { id: alsoKept.id }, data: { ranking: 2 } });
    await prisma.sportLeagueParticipant.update({ where: { id: moved.id }, data: { ranking: 9 } });
    await prisma.sportLeagueParticipant.update({ where: { id: dropped.id }, data: { ranking: 4 } });
    const before = new Map((await prisma.sportLeagueParticipant.findMany({ where: { id: { in: [kept.id, alsoKept.id] } } })).map((row) => [row.id, row.updatedAt]));

    const { statements } = await recordStatements(() => integrationOwners().participants.participants.updateRankings(sportLeagueId, [
      { participantId: kept.id, ranking: 1 },
      { participantId: alsoKept.id, ranking: 2 },
      { participantId: moved.id, ranking: 3 },
      { participantId: newlyRanked.id, ranking: 3 },
      { participantId: dropped.id, ranking: null },
    ]));

    // The tied 3s share one update; the dropped ranking is the other.
    expectCountsWithin(statementCounts(statements), [['SELECT sport_league_participants', 1], ['UPDATE sport_league_participants', 2]]);
    const rows = new Map((await prisma.sportLeagueParticipant.findMany({ where: { id: { in: golfers.map((golfer) => golfer.id) } } })).map((row) => [row.id, row]));
    expect([kept, alsoKept, moved, newlyRanked, dropped].map((golfer) => rows.get(golfer.id)?.ranking)).toEqual([1, 2, 3, 3, null]);
    expect([kept, alsoKept].map((golfer) => rows.get(golfer.id)?.updatedAt)).toEqual([before.get(kept.id), before.get(alsoKept.id)]);
  });

  it('[leaves-others] PrismaSportLeagueParticipantRepository.updateRankings re-ranks only the named participants of the league, leaving other leagues\' participants and the league\'s unnamed ones as they were', async () => {
    const { sport, sportLeagueId } = await golfEvent();
    const [named, unnamed] = (await participants(sportLeagueId, 2)).map((golfer) => expectDefined(golfer));
    const [elsewhere] = (await participants(await participantLeagueId(getPrisma(), sport.id), 1)).map((golfer) => expectDefined(golfer));
    const prisma = getPrisma();
    await prisma.sportLeagueParticipant.updateMany({ where: { id: { in: [unnamed.id, elsewhere.id] } }, data: { ranking: 7 } });

    await integrationOwners().participants.participants.updateRankings(sportLeagueId, [{ participantId: named.id, ranking: 7 }]);

    const rows = new Map((await prisma.sportLeagueParticipant.findMany({ where: { id: { in: [named.id, unnamed.id, elsewhere.id] } } })).map((row) => [row.id, row.ranking]));
    expect([rows.get(named.id), rows.get(unnamed.id), rows.get(elsewhere.id)]).toEqual([7, 7, 7]);
  });

  it('writes nothing for an empty rankings save', async () => {
    const { statements } = await recordStatements(() => integrationOwners().participants.participants.updateRankings(randomUUID(), []));

    expect(statementCounts(statements)).toEqual([]);
  });

  it('refuses to rank a participant of another sport league, writing none of the rankings', async () => {
    const { sport, sportLeagueId } = await golfEvent();
    const [ranked] = await participants(sportLeagueId, 1);
    const [stranger] = await participants(await participantLeagueId(getPrisma(), sport.id), 1);
    await getPrisma().sportLeagueParticipant.update({ where: { id: expectDefined(ranked).id }, data: { ranking: 5 } });

    await expect(integrationOwners().participants.participants.updateRankings(sportLeagueId, [
      { participantId: expectDefined(ranked).id, ranking: 1 },
      { participantId: expectDefined(stranger).id, ranking: 2 },
    ])).rejects.toThrow(`Only 1 of the 2 participants to rank are in sport league ${sportLeagueId}.`);

    const rows = await getPrisma().sportLeagueParticipant.findMany({ where: { id: { in: [expectDefined(ranked).id, expectDefined(stranger).id] } }, orderBy: { name: 'asc' } });
    const rankingById = new Map(rows.map((row) => [row.id, row.ranking]));
    expect([rankingById.get(expectDefined(ranked).id), rankingById.get(expectDefined(stranger).id)]).toEqual([5, null]);
  });
});

describe('Entering a race\'s finishing order (#1252)', () => {
  it('writes every runner\'s result and standing in a fixed number of queries, keeping a runner\'s side already in the race', async () => {
    const counts = await queriesFor(async (size, measure) => {
      const { event, field } = await eventWithField(size);
      const repo = integrationOwners().events.fieldGames;
      const result = (row: { id: string }, index: number): FieldSideWrite => ({
        sportEventParticipantId: row.id, position: index + 1, startPosition: null, status: GameSideStatus.FINISHED, score: null, scoreToPar: null, periodsCompleted: null,
      });
      await repo.applyResults(event.id, { standingsBefore: await repo.findStandings(event.id), writtenAt: new Date(), games: [{ roundNumber: 1, status: MatchStatus.IN_PROGRESS, completedAt: null, sides: [result(expectDefined(field[0]), 8)] }], standings: [] });
      const earlier = await getPrisma().sportEventRoundMatchSide.findFirstOrThrow({ where: { sportEventParticipantId: expectDefined(field[0]).id } });

      const standingsBefore = await repo.findStandings(event.id);
      await measure(() => repo.applyResults(event.id, { standingsBefore,
        writtenAt: new Date(),
        games: [{ roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: AS_OF, sides: field.map(result) }],
        standings: field.map((row, index) => ({ sportEventParticipantId: row.id, position: index + 1, displayPosition: `${index + 1}`, status: ParticipantStandingStatus.COMPLETE, asOf: AS_OF, total: null, scoreToPar: null })),
      }));

      const results = new Map((await repo.findResults(event.id)).map((row) => [row.sportEventParticipantId, row]));
      const standings = new Map((await getPrisma().sportEventParticipantStanding.findMany({ where: { sportEventParticipant: { sportEventId: event.id } } })).map((row) => [row.sportEventParticipantId, row]));
      expect(field.map((row) => [results.get(row.id)?.position, results.get(row.id)?.gameStatus, standings.get(row.id)?.position]))
        .toEqual(field.map((_, index) => [index + 1, MatchStatus.COMPLETED, index + 1]));
      await expect(getPrisma().sportEventRoundMatchSide.findFirstOrThrow({ where: { sportEventParticipantId: expectDefined(field[0]).id } }))
        .resolves.toMatchObject({ id: earlier.id, sideNumber: 1 });
    });

    expect(counts[1]).toEqual(counts[0]);
  });
});

describe('Entering a bracket match\'s result (#1252)', () => {
  it('writes every team\'s standing in a fixed number of queries, keeping a standing\'s id and the columns the write leaves alone', async () => {
    const counts = await queriesFor(async (size, measure) => {
      const { event, round, field } = await eventWithField(size);
      const [home, away] = field;
      const match = await createMatchRow(getPrisma(), {
        sportEventId: event.id,
        sportEventRoundId: round.id,
        sportEventSlotId: round.sportEventSlotId,
        matchNumber: 1,
        teams: [expectDefined(away).id, expectDefined(home).id],
        isNeutralSite: false,
      });
      // An earlier match's result wrote the home team's standing: the row the write under test must keep.
      const earlierMatch = await createMatchRow(getPrisma(), {
        sportEventId: event.id,
        sportEventRoundId: round.id,
        sportEventSlotId: round.sportEventSlotId,
        matchNumber: 2,
        teams: [expectDefined(away).id, expectDefined(home).id],
        isNeutralSite: false,
      });
      const repo = integrationOwners().events.sportEventRoundMatches;
      await repo.applyResults({
        results: [{
          id: earlierMatch.id,
          status: MatchStatus.COMPLETED,
          ending: MatchEnding.PLAYED,
          completedAt: AS_OF,
          outcomes: [{ sideNumber: AWAY_SIDE, outcome: MatchSideOutcome.LOST }, { sideNumber: HOME_SIDE, outcome: MatchSideOutcome.WON }],
          gameOne: null,
        }],
        sideFills: [],
        standings: [{ sportEventParticipantId: expectDefined(home).id, position: 4, displayPosition: '4', status: ParticipantStandingStatus.ACTIVE, asOf: AS_OF }],
      });
      const earlier = await getPrisma().sportEventParticipantStanding.findUniqueOrThrow({ where: { sportEventParticipantId: expectDefined(home).id } });

      await measure(() => repo.applyResults({
        results: [{
          id: match.id,
          status: MatchStatus.COMPLETED,
          ending: MatchEnding.PLAYED,
          completedAt: AS_OF,
          outcomes: [{ sideNumber: AWAY_SIDE, outcome: MatchSideOutcome.LOST }, { sideNumber: HOME_SIDE, outcome: MatchSideOutcome.WON }],
          gameOne: null,
        }],
        sideFills: [],
        standings: field.map((row, index) => ({ sportEventParticipantId: row.id, position: index + 1, displayPosition: `${index + 1}`, status: ParticipantStandingStatus.ACTIVE, asOf: AS_OF })),
      }));

      const standings = await getPrisma().sportEventParticipantStanding.findMany({ where: { sportEventParticipantId: { in: field.map((row) => row.id) } } });
      const byId = new Map(standings.map((row) => [row.sportEventParticipantId, row]));
      expect(field.map((row) => byId.get(row.id)?.position)).toEqual(field.map((_, index) => index + 1));
      expect(byId.get(expectDefined(home).id)).toMatchObject({ id: earlier.id, createdAt: earlier.createdAt, asOf: AS_OF });
      const sides = await getPrisma().sportEventRoundMatchSide.findMany({ where: { sportEventRoundMatchId: match.id }, orderBy: { sideNumber: 'asc' } });
      expect(sides.map((side) => side.outcome)).toEqual([MatchSideOutcome.LOST, MatchSideOutcome.WON]);
    });

    expect(counts[1]).toEqual(counts[0]);
  });
});

describe('Entering a golf round\'s scores (#1252, #2008)', () => {
  /** A golfer's round as the stroke-play writer sends it. */
  const golferSide = (sportEventParticipantId: string, strokes: number): FieldSideWrite => ({
    sportEventParticipantId, score: strokes, scoreToPar: strokes - 72, periodsCompleted: 18, position: null, startPosition: null, status: GameSideStatus.FINISHED,
  });
  const golferStanding = (sportEventParticipantId: string, index: number): FieldStandingWrite => ({
    sportEventParticipantId, position: index + 1, displayPosition: `T${index + 1}`, status: ParticipantStandingStatus.ACTIVE, asOf: AS_OF, total: 70 + index, scoreToPar: index - 2,
  });

  it('writes every golfer\'s round and standing in a fixed number of queries, keeping a scored golfer\'s side, and the standing\'s id', async () => {
    const counts = await queriesFor(async (size, measure) => {
      const { event, field } = await eventWithField(size);
      const repo = integrationOwners().events.fieldGames;
      const first = expectDefined(field[0]);
      await repo.applyResults(event.id, { standingsBefore: await repo.findStandings(event.id),
        writtenAt: new Date(),
        games: [{ roundNumber: 1, status: MatchStatus.IN_PROGRESS, completedAt: null, sides: [{ ...golferSide(first.id, 30), periodsCompleted: 9, status: null }] }],
        standings: [golferStanding(first.id, 0)],
      });
      const earlierSide = await getPrisma().sportEventRoundMatchSide.findFirstOrThrow({ where: { sportEventParticipantId: first.id } });
      const [earlierStanding] = await repo.findStandings(event.id);

      const standingsBefore = await repo.findStandings(event.id);
      await measure(() => repo.applyResults(event.id, { standingsBefore,
        writtenAt: new Date(),
        games: [{ roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: AS_OF, sides: field.map((row, index) => golferSide(row.id, 70 + index)) }],
        standings: field.map((row, index) => golferStanding(row.id, index)),
      }));

      const results = new Map((await repo.findResults(event.id)).map((row) => [row.sportEventParticipantId, row]));
      expect(field.map((row) => [results.get(row.id)?.score, results.get(row.id)?.status])).toEqual(field.map((_, index) => [70 + index, GameSideStatus.FINISHED]));
      await expect(getPrisma().sportEventRoundMatchSide.findFirstOrThrow({ where: { sportEventParticipantId: first.id } })).resolves.toMatchObject({ id: earlierSide.id });
      const standings = new Map((await repo.findStandings(event.id)).map((row) => [row.sportEventParticipantId, row]));
      expect(standings.get(first.id)).toMatchObject({ id: expectDefined(earlierStanding).id, total: 70, displayPosition: 'T1' });
      expect(field.map((row) => standings.get(row.id)?.position)).toEqual(field.map((_, index) => index + 1));
    });

    expect(counts[1]).toEqual(counts[0]);
  });

  it('writes a 150-golfer, four-round event in as many queries as a two-golfer one: two status writes a round, the rest fixed', async () => {
    const counts = [];
    for (const fieldSize of [SMALL_FIELD, 150]) {
      const { event, field } = await eventWithField(fieldSize);
      const prisma = getPrisma();
      const sportEventSlotId = await oneEventSlotId(prisma, event.id);
      await prisma.sportEventRound.createMany({
        data: [2, 3, 4].map((roundNumber) => ({ sportEventId: event.id, sportEventSlotId, roundNumber, scheduledDate: new Date(Date.UTC(2026, 4, 6 + roundNumber)) })),
      });
      const standingsBefore = await integrationOwners().events.fieldGames.findStandings(event.id);
      const { statements } = await recordStatements(() => integrationOwners().events.fieldGames.applyResults(event.id, { standingsBefore,
        writtenAt: new Date(),
        games: [1, 2, 3, 4].map((roundNumber) => ({ roundNumber, status: MatchStatus.COMPLETED, completedAt: AS_OF, sides: field.map((row, index) => golferSide(row.id, 70 + index)) })),
        standings: field.map((row, index) => golferStanding(row.id, index)),
      }));
      await expect(getPrisma().sportEventRoundMatchGameSideResult.count({ where: { game: { sportEventId: event.id } } })).resolves.toBe(fieldSize * 4);
      counts.push(statementCounts(statements));
    }

    expect(counts[1]).toEqual(counts[0]);
    // Each round's FIELD match and Game status, the only statements that grow, and with the rounds.
    expect(counts[0]).toEqual(expect.arrayContaining([['UPDATE sport_event_round_match_games', 4], ['UPDATE sport_event_round_matches', 4]]));
  });

  it('leaves alone the scored rounds a write does not name, when it names different rounds for different golfers', async () => {
    const { event, field } = await eventWithField(2, 2);
    const [golferA, golferB] = [expectDefined(field[0]), expectDefined(field[1])];
    const repo = integrationOwners().events.fieldGames;
    await repo.applyResults(event.id, { standingsBefore: await repo.findStandings(event.id),
      writtenAt: new Date(),
      games: [1, 2].map((roundNumber) => ({ roundNumber, status: MatchStatus.COMPLETED, completedAt: AS_OF, sides: [golferA, golferB].map((golfer) => golferSide(golfer.id, 69 + roundNumber)) })),
      standings: [],
    });

    await repo.applyResults(event.id, { standingsBefore: await repo.findStandings(event.id),
      writtenAt: new Date(),
      games: [
        { roundNumber: 2, status: MatchStatus.COMPLETED, completedAt: AS_OF, sides: [golferSide(golferA.id, 68)] },
        { roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: AS_OF, sides: [golferSide(golferB.id, 69)] },
      ],
      standings: [],
    });

    const results = await repo.findResults(event.id);
    const strokesOf = (golferId: string, roundNumber: number) => results
      .find((row) => row.sportEventParticipantId === golferId && row.roundNumber === roundNumber)?.score ?? null;
    expect([strokesOf(golferA.id, 1), strokesOf(golferA.id, 2), strokesOf(golferB.id, 1), strokesOf(golferB.id, 2)]).toEqual([70, 68, 69, 71]);
  });
});
