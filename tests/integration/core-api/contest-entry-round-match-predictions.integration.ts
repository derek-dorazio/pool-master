import { asOwnerTransaction } from '../../support/prisma-double';
import { TEST_JOB_START } from '../../support/in-memory-background-jobs';
import { expect } from '@jest/globals';
import type { ContestEntrySeasonPrediction, LockedPredictionWeek } from '@poolmaster/shared/db';
import { randomUUID } from 'node:crypto';
import { ContestEntryStatus, ContestStatus, ContestType, HomeAway, PickOutcome, PredictionVoidReason, Sport, contestEntrySlotStatus, contestEntrySlotTiebreaker, entrySlotIdsOf, sideOf, sideParticipantId, StartPrecision, contestEntryStatusMoveTo } from '@poolmaster/shared/domain';
import type { Contest, SettledPickResult, SportEventRoundMatchResults } from '@poolmaster/shared/domain';
import {
  PrismaSportEventRoundMatchRepository,
  PrismaSportEventParticipantRepository,
  PrismaSportEventRepository,
  PrismaSportEventRoundRepository,
  moveEntrySlotStatus,
  moveEntrySlotStatusOf,
} from '../../../packages/core-api/src/adapters';
import { expectDefined } from '../../support/expect-defined';
import { writePicks as writePicksOnSlot } from '../../support/prediction-writes';
import { contestLiveStandingsJob, eventLiveStandingsJob } from '../../support/live-standings-jobs';
import { asWriteRouteCalls, cleanupTestData, createTestUser, getAppPrisma, getPrisma, integrationAdapters, setupIntegrationTests, teardownIntegrationTests, withBackgroundJobsFailing } from '../helpers';
import { recordStatements, statementCounts, statementsOn, StatementVerb } from '../statement-log';
import { createRoundRows, createSportEventRow } from '../../support/sport-event-rows';
import { coverageOfEvents, createContestRow, entrySlotOfEventInFixture, withFixtureConfiguration } from '../../support/contest-rows';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportRowKeys } from '../../support/sport-rows';
import { fixtureSeasonId } from '../../support/event-edition';
import { sportPlay } from '../../support/sport-play';
import { seedSquaresContest } from '../squares-fixture';
import { feedWrite } from '../../support/feed-bracket-load';

// A pick'em entry's game picks against real Postgres (#716): the prediction port's read and its
// one write (upsert, clear and the week's status, all or none), the database checks the migration
// adds to contest_entry_round_match_predictions, and what removing an event from a contest does to the
// picks on its games. No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

function repos() {
  return {
    contests: integrationAdapters().contests,
    entries: integrationAdapters().contestEntries,
    entriesWithSquads: integrationAdapters().entriesWithSquads,
    predictions: asWriteRouteCalls(integrationAdapters().contestEntryRoundMatchPredictions),
    gamePicks: asWriteRouteCalls(integrationAdapters().gamePicks),
  };
}

const AT = new Date('2026-09-08T18:00:00.000Z');
const LATER = new Date('2026-09-09T18:00:00.000Z');

/** An NFL week of three games (match numbers 1 to 3), its six teams on the field. */
async function createWeek(label: string, startDate: Date) {
  const prisma = getPrisma();
  // The integration cleanup empties sport leagues no template names, so the football rows are set up here.
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.FOOTBALL },
    create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) },
    update: {},
  });
  const sportLeague = await prisma.sportLeague.upsert({
    where: { sportId_name: { sportId: sport.id, name: 'NFL' } },
    create: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: 'NFL' },
    update: {},
  });
  const event = await createSportEventRow(asWriteRouteCalls(new PrismaSportEventRepository(getAppPrisma())), {
    sportLeagueId: sportLeague.id,
    sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, 2026),
    name: label,
    startDate,
    status: 'SCHEDULED',
    autoLifecycleEnabled: true,
  });
  await createRoundRows(getPrisma(), asWriteRouteCalls(new PrismaSportEventRoundRepository(getAppPrisma())), event, [{ roundNumber: 1, scheduledDate: startDate }]);
  const teams = await Promise.all(['Bills', 'Jets', 'Chiefs', 'Raiders', 'Eagles', 'Giants'].map((name) => prisma.sportLeagueParticipant.create({
    data: { sportLeagueId: sportLeague.id, name: `${name} ${randomUUID().slice(0, 6)}`, participantType: 'TEAM' },
  })));
  const field = asWriteRouteCalls(new PrismaSportEventParticipantRepository(getAppPrisma()));
  await field.createMany(event.id, teams.map((team) => ({ participantId: team.id })));
  const rows = await field.findBySportEvent(event.id);
  const rowOf = (index: number) => expectDefined(rows.find((row) => row.participantId === teams[index]?.id));
  const matchRepo = asWriteRouteCalls(new PrismaSportEventRoundMatchRepository(getAppPrisma()));
  // Written out of order so the read's match-number order is the repository's, not insertion's.
  await matchRepo.replaceBracket(event.id, feedWrite([3, 1, 2].map((matchNumber) => ({
    id: randomUUID(),
    roundNumber: 1,
    matchNumber,
    // The away team on side 1 and the home team on side 2, as the sync writes them.
    sides: [
      { sideNumber: 1, sportEventParticipantId: rowOf((matchNumber - 1) * 2 + 1).id, homeAway: HomeAway.AWAY },
      { sideNumber: 2, sportEventParticipantId: rowOf((matchNumber - 1) * 2).id, homeAway: HomeAway.HOME },
    ],
    isNeutralSite: false,
    scheduledDate: new Date(startDate.getTime() + matchNumber * 60 * 60 * 1000), scheduledDatePrecision: StartPrecision.DATE_TIME,
    advancesToMatchId: null,
    advancesToSideNumber: null,
    loserAdvancesToMatchId: null,
    loserAdvancesToSideNumber: null,
    seedGroupId: null, gameOneLock: null,
  }))));
  const games = await matchRepo.findResultsBySportEvent(event.id);
  const game = (matchNumber: number) => expectDefined(games.find((match) => match.matchNumber === matchNumber));
  return { event, game };
}

/** A league with a squad, a contest over `sportEventIds` (pick'em unless named), and one entry in it. */
async function createPickEmEntry(sportEventIds: string[], contestType: 'PICK_EM' | 'SURVIVOR' | 'TIERED' = 'PICK_EM') {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const owner = await createTestUser({ displayName: `Pickem Repo ${suffix}` });
  const league = await prisma.league.create({
    data: { cupName: 'Test Cup', leagueCode: `CREPO${suffix.toUpperCase()}`, name: `Pickem Repo League ${suffix}` },
  });
  await prisma.leagueMembership.create({
    data: { leagueId: league.id, userId: owner.user.id, role: 'COMMISSIONER', status: 'ACTIVE', joinedAt: new Date() },
  });
  const squad = await prisma.squad.create({ data: { leagueId: league.id, createdBy: owner.user.id, name: `Pickers ${suffix}` } });
  const contest = await createContestRow(getPrisma(), repos().contests, {
    leagueId: league.id,
    sportEventIds,
    name: `Confidence ${suffix}`,
    status: ContestStatus.OPEN,
    contestType,
  });
  for (const sportEventId of sportEventIds) slotOfEvent.set(sportEventId, expectDefined(entrySlotOfEventInFixture(contest, sportEventId) ?? undefined));
  const result = await repos().entries.create({ contestId: contest.id, squadId: squad.id, nameOf: () => 'Pickers', contestSeasonSlotIds: entrySlotIdsOf(contest) }, { entriesPerContest: () => null, entriesPerSquad: null });
  if (result.status !== 'created') throw new Error(`seed: entry refused (${result.status})`);
  for (const sportEventId of sportEventIds) entrySlotOfEntryEvent.set(`${result.entry.id}:${sportEventId}`, slotOf(sportEventId));
  return { contest, entry: result.entry };
}

/** Each event's entry slot (#2016), as its pick'em contest covers it: where a week's status and tiebreaker are kept. */
const slotOfEvent = new Map<string, string>();
const slotOf = (sportEventId: string) => expectDefined(slotOfEvent.get(sportEventId));
/** The same, by entry: two contests on one event each have their own slot for it. */
const entrySlotOfEntryEvent = new Map<string, string>();

/** Writes a change to an entry's picks for one event, on the event's entry slot. */
function writePicks(
  gamePicks: Parameters<typeof writePicksOnSlot>[0],
  input: Omit<Parameters<typeof writePicksOnSlot>[1], 'contestSeasonSlotId'>,
): ReturnType<typeof writePicksOnSlot> {
  return writePicksOnSlot(gamePicks, { ...input, contestSeasonSlotId: entrySlotOfEntryEvent.get(`${input.contestEntryId}:${input.sportEventId}`) ?? slotOf(input.sportEventId) });
}

function weekStatus(entry: { slots: { contestSeasonSlotId: string; status: string; submittedAt?: Date }[] }, sportEventId: string) {
  const row = entry.slots.find((slot) => slot.contestSeasonSlotId === slotOf(sportEventId));
  return { status: row?.status, submittedAt: row?.submittedAt ?? null };
}

describe('PrismaContestEntryRoundMatchPredictionRepository', () => {
  it('saves picks and reads them back in game-number order, whatever order they were saved in', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);

    await writePicks(repos().gamePicks, {
      contestEntryId: entry.id,
      sportEventId: event.id,
      saves: [3, 1, 2].map((matchNumber) => ({
        sportEventRoundMatchId: game(matchNumber).id,
        sportEventParticipantId: expectDefined(sideParticipantId(game(matchNumber), 2)), fedSeasonSeatId: null, sideNumber: 2,
        confidence: matchNumber,
      })),
      clearedMatchIds: [],
      slotStatus: null,
      at: AT,
    });

    const picks = await repos().predictions.findByEntryAndEvent(entry.id, event.id);
    expect(picks.map((pick) => [pick.sportEventRoundMatchId, pick.confidence, pick.pickedAt])).toEqual([
      [game(1).id, 1, AT],
      [game(2).id, 2, AT],
      [game(3).id, 3, AT],
    ]);
  });

  it('replaces the entry\'s pick on a game it saves again with the new pick alone, stamping the new pickedAt', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);
    const first = game(1);
    const save = (sideNumber: number, confidence: number | null, at: Date) => writePicks(repos().gamePicks, {
      contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: null, at,
      saves: [{ sportEventRoundMatchId: first.id, sportEventParticipantId: expectDefined(sideParticipantId(first, sideNumber)), fedSeasonSeatId: null, sideNumber, confidence }],
    });

    await save(2, 2, AT);
    await save(1, null, LATER);
    const after = await repos().predictions.findByEntryAndEvent(entry.id, event.id);

    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({
      sportEventParticipantId: sideParticipantId(first, 1),
      confidence: null,
      pickedAt: LATER,
    });
  });

  it('saves a full slate of picks, replacing earlier ones, in the same number of queries as one pick (#1254)', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry: oneGameEntry } = await createPickEmEntry([event.id]);
    const { entry: fullSlateEntry } = await createPickEmEntry([event.id]);
    const gamePicks = asWriteRouteCalls(integrationAdapters().gamePicks);
    const saveOn = (contestEntryId: string, matchNumbers: readonly number[], at: Date) => writePicks(gamePicks, {
      contestEntryId,
      sportEventId: event.id,
      saves: matchNumbers.map((matchNumber) => ({
        sportEventRoundMatchId: game(matchNumber).id,
        sportEventParticipantId: expectDefined(sideParticipantId(game(matchNumber), 1)), fedSeasonSeatId: null, sideNumber: 1,
        confidence: matchNumber,
      })),
      clearedMatchIds: [],
      // The save submits the week, so the status's guarded write is part of what is counted.
      slotStatus: contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED),
      at,
    });
    // Both entries start with one earlier pick. The save's locked read of the week reads its picks'
    // game numbers in a statement of its own only when it has picks, so an entry with none would
    // cost one statement fewer for a reason that has nothing to do with the write being measured.
    for (const contestEntryId of [oneGameEntry.id, fullSlateEntry.id]) {
      await writePicks(repos().gamePicks, {
        contestEntryId, sportEventId: event.id, clearedMatchIds: [], slotStatus: null, at: AT,
        saves: [{ sportEventRoundMatchId: game(1).id, sportEventParticipantId: expectDefined(sideParticipantId(game(1), 2)), fedSeasonSeatId: null, sideNumber: 2, confidence: 1 }],
      });
    }

    const oneGame = await recordStatements(() => saveOn(oneGameEntry.id, [1], LATER));
    const fullSlate = await recordStatements(() => saveOn(fullSlateEntry.id, [1, 2, 3], LATER));

    expect(fullSlate.statements).toHaveLength(oneGame.statements.length);
    // The picks are replaced by one delete and one insert, never written one at a time.
    expect(statementCounts(fullSlate.statements).filter(([target]) => !target.startsWith('SELECT ') && target.endsWith(' contest_entry_round_match_predictions')))
      .toEqual([['DELETE contest_entry_round_match_predictions', 1], ['INSERT contest_entry_round_match_predictions', 1]]);
    expect(statementsOn(fullSlate.statements, StatementVerb.INSERT, 'contest_entry_round_match_predictions').some(({ sql }) => sql.includes('ON CONFLICT'))).toBe(false);
    const picks = await repos().predictions.findByEntryAndEvent(fullSlateEntry.id, event.id);
    expect(picks.map((pick) => [pick.sportEventRoundMatchId, pick.sportEventParticipantId, pick.confidence, pick.pickedAt])).toEqual(
      [1, 2, 3].map((matchNumber) => [game(matchNumber).id, sideParticipantId(game(matchNumber), 1), matchNumber, LATER]),
    );
  });

  it.each([
    ['that all write the entry\'s row for the week', [true, true, true, true, true]],
    ['that all leave the entry\'s row for the week as it is', [false, false, false, false, false]],
    ['of both kinds', [true, false, true, false, true]],
  ] as const)('runs overlapping saves to one entry\'s same games %s one after the other, each succeeding and one save\'s picks standing (#1254)', async (_, writesRow) => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);
    const save = (writesItsRow: boolean, index: number) => writePicks(repos().gamePicks, {
      contestEntryId: entry.id,
      sportEventId: event.id,
      saves: [1, 2, 3].map((matchNumber) => ({
        sportEventRoundMatchId: game(matchNumber).id,
        sportEventParticipantId: expectDefined(sideParticipantId(game(matchNumber), 2)), fedSeasonSeatId: null, sideNumber: 2,
        confidence: index + 1,
      })),
      clearedMatchIds: [],
      slotStatus: null,
      // The row is written with the tiebreaker, on a row the entry does not have yet.
      ...(writesItsRow && { tiebreakerValue: 40 }),
      at: LATER,
    });

    await Promise.all(writesRow.map(save));

    const picks = await repos().predictions.findByEntryAndEvent(entry.id, event.id);
    expect(picks.map((pick) => pick.sportEventRoundMatchId)).toEqual([1, 2, 3].map((matchNumber) => game(matchNumber).id));
    expect(new Set(picks.map((pick) => pick.confidence)).size).toBe(1);
  });

  it('hands decide the week as it stands under the lock, in game order with the entry\'s row for the event, and answers with the change written and the week it left (#1268)', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);
    const homePick = (matchNumber: number) => ({
      sportEventRoundMatchId: game(matchNumber).id,
      sportEventParticipantId: expectDefined(sideParticipantId(game(matchNumber), 2)), fedSeasonSeatId: null, sideNumber: 2,
      confidence: null,
    });
    await writePicks(repos().gamePicks, {
      contestEntryId: entry.id, sportEventId: event.id, saves: [homePick(3), homePick(1)], clearedMatchIds: [], slotStatus: null, tiebreakerValue: 41, at: AT,
    });
    const seen: LockedPredictionWeek[] = [];

    const { written, week: after } = await repos().gamePicks.save({
      contestEntryId: entry.id,
      sportEventId: event.id,
      contestSeasonSlotId: slotOf(event.id),
      at: LATER,
      decide: (week) => {
        seen.push(week);
        return { saves: [homePick(2)], clearedMatchIds: [game(3).id], slotStatus: contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED) };
      },
    });

    expect(seen.map((week) => ({ games: week.predictions.map((pick) => pick.sportEventRoundMatchId), slot: week.slot }))).toEqual([
      { games: [game(1).id, game(3).id], slot: { contestSeasonSlotId: slotOf(event.id), status: ContestEntryStatus.DRAFT, submittedAt: undefined, tiebreakerValue: 41 } },
    ]);
    expect(written).toEqual({ saves: [homePick(2)], clearedMatchIds: [game(3).id], slotStatus: contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED) });
    expect(after.predictions.map((pick) => pick.sportEventRoundMatchId)).toEqual([game(1).id, game(2).id]);
    expect(after.slot).toEqual({ contestSeasonSlotId: slotOf(event.id), status: ContestEntryStatus.SUBMITTED, submittedAt: LATER, tiebreakerValue: 41 });
    expect(after.predictions).toEqual(await repos().predictions.findByEntryAndEvent(entry.id, event.id));
  });

  it('writes no pick and no status when decide answers null, answering with no change and the week as it stood (#1268)', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);
    await writePicks(repos().gamePicks, {
      contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: null, at: AT,
      saves: [{ sportEventRoundMatchId: game(2).id, sportEventParticipantId: expectDefined(sideParticipantId(game(2), 2)), fedSeasonSeatId: null, sideNumber: 2, confidence: null }],
    });
    const stored = await repos().predictions.findByEntryAndEvent(entry.id, event.id);

    const { written, week: after } = await repos().gamePicks.save({ contestEntryId: entry.id, sportEventId: event.id, contestSeasonSlotId: slotOf(event.id), at: LATER, decide: () => null });

    expect(written).toBeNull();
    expect(after).toEqual({ predictions: stored, slot: { contestSeasonSlotId: slotOf(event.id), status: ContestEntryStatus.DRAFT, submittedAt: undefined, tiebreakerValue: undefined }, season: null });
    expect(await repos().predictions.findByEntryAndEvent(entry.id, event.id)).toEqual(stored);
  });

  it('reads the entry\'s season under its lock when asked: every slot of the entry and its picks on the season\'s events, as the season read gives them (#1326)', async () => {
    const week1 = await createWeek('Week 1', AT);
    const week2 = await createWeek('Week 2', new Date(AT.getTime() + 7 * 24 * 60 * 60 * 1000));
    const { entry } = await createPickEmEntry([week1.event.id, week2.event.id], 'SURVIVOR');
    const pickOn = (week: typeof week1) => ({ sportEventRoundMatchId: week.game(1).id, sportEventParticipantId: expectDefined(sideParticipantId(week.game(1), 2)), fedSeasonSeatId: null, sideNumber: 2, confidence: null });
    for (const week of [week1, week2]) {
      await writePicks(repos().gamePicks, { contestEntryId: entry.id, sportEventId: week.event.id, clearedMatchIds: [], slotStatus: null, at: AT, saves: [pickOn(week)] });
    }
    const seen: LockedPredictionWeek[] = [];

    const { week: after } = await repos().gamePicks.save({
      contestEntryId: entry.id, sportEventId: week1.event.id, contestSeasonSlotId: slotOf(week1.event.id), season: { sportEventIds: [week1.event.id, week2.event.id], picksRead: [] }, at: LATER,
      decide: (week) => {
        seen.push(week);
        return null;
      },
    });

    const seasonRead = await repos().gamePicks.findByEntriesAndEvents([entry.id], [week1.event.id, week2.event.id]);
    const byId = (picks: readonly { id: string }[] = []) => [...picks].sort((left, right) => left.id.localeCompare(right.id));
    expect(seen.map((week) => byId(week.season?.predictions))).toEqual([byId(seasonRead)]);
    expect(after.season?.slots.map((slot) => slot.contestSeasonSlotId).sort()).toEqual([slotOf(week1.event.id), slotOf(week2.event.id)].sort());
    expect(after.predictions.map((pick) => pick.sportEventRoundMatchId)).toEqual([week1.game(1).id]);
  });

  it('joins the season under the lock from the picks the caller read before it, and asks only for the game and team of a pick saved since', async () => {
    const week1 = await createWeek('Week 1', AT);
    const week2 = await createWeek('Week 2', new Date(AT.getTime() + 7 * 24 * 60 * 60 * 1000));
    const { entry } = await createPickEmEntry([week1.event.id, week2.event.id], 'SURVIVOR');
    const sportEventIds = [week1.event.id, week2.event.id];
    const pickOn = (week: typeof week1) => writePicks(repos().gamePicks, {
      contestEntryId: entry.id, sportEventId: week.event.id, clearedMatchIds: [], slotStatus: null, at: AT,
      saves: [{ sportEventRoundMatchId: week.game(1).id, sportEventParticipantId: expectDefined(sideParticipantId(week.game(1), 2)), fedSeasonSeatId: null, sideNumber: 2, confidence: null }],
    });
    const lockedSeason = (picksRead: readonly ContestEntrySeasonPrediction[]) => recordStatements(() => repos().gamePicks.save({
      contestEntryId: entry.id, sportEventId: week1.event.id, contestSeasonSlotId: slotOf(week1.event.id),
      season: { sportEventIds, picksRead }, at: LATER, decide: () => null,
    }));
    await pickOn(week1);
    const read = await repos().gamePicks.findByEntriesAndEvents([entry.id], sportEventIds);

    const known = await lockedSeason(read);
    await pickOn(week2);
    const since = await lockedSeason(read);

    expect(known.result.week.season?.predictions).toEqual(read);
    expect(since.result.week.season?.predictions).toEqual(await repos().gamePicks.findByEntriesAndEvents([entry.id], sportEventIds));
    expect(since.result.week.season?.predictions).toHaveLength(2);
    expect(since.statements.length - known.statements.length).toBe(1);
  });

  it('writes none of a change when decide refuses it, the entry\'s update time included (#1268)', async () => {
    const { event } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);
    const before = await getPrisma().contestEntry.findUniqueOrThrow({ where: { id: entry.id } });

    await expect(repos().gamePicks.save({
      contestEntryId: entry.id,
      sportEventId: event.id,
      contestSeasonSlotId: slotOf(event.id),
      at: LATER,
      decide: () => {
        throw new Error('refused');
      },
    })).rejects.toThrow('refused');

    expect(await repos().predictions.findByEntryAndEvent(entry.id, event.id)).toEqual([]);
    expect((await getPrisma().contestEntry.findUniqueOrThrow({ where: { id: entry.id } })).updatedAt).toEqual(before.updatedAt);
  });

  it('says whether any entry has picked a game, so a picked game\'s spread stays fixed (#720)', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);
    await writePicks(repos().gamePicks, {
      contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: null, at: AT,
      saves: [{ sportEventRoundMatchId: game(2).id, sportEventParticipantId: expectDefined(sideParticipantId(game(2), 2)), fedSeasonSeatId: null, sideNumber: 2, confidence: null }],
    });

    await expect(repos().predictions.hasAnyOnMatch(game(2).id)).resolves.toBe(true);
    await expect(repos().predictions.hasAnyOnMatch(game(1).id)).resolves.toBe(false);
  });

  it('deletes a withdrawn entry\'s predictions with it', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);
    await writePicks(repos().gamePicks, {
      contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: null, at: AT,
      saves: [1, 2].map((matchNumber) => ({
        sportEventRoundMatchId: game(matchNumber).id,
        sportEventParticipantId: expectDefined(sideParticipantId(game(matchNumber), 1)), fedSeasonSeatId: null, sideNumber: 1,
        confidence: null,
      })),
    });

    expect(await repos().entries.delete(entry.id)).toEqual({ status: 'deleted' });

    expect(await getPrisma().contestEntryRoundMatchPrediction.count({ where: { contestEntryId: entry.id } })).toBe(0);
  });

  it('clears only the games named, leaving the entry\'s other picks', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);
    await writePicks(repos().gamePicks, {
      contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: null, at: AT,
      saves: [1, 2, 3].map((matchNumber) => ({
        sportEventRoundMatchId: game(matchNumber).id,
        sportEventParticipantId: expectDefined(sideParticipantId(game(matchNumber), 1)), fedSeasonSeatId: null, sideNumber: 1,
        confidence: null,
      })),
    });

    await writePicks(repos().gamePicks, {
      contestEntryId: entry.id, sportEventId: event.id, saves: [], clearedMatchIds: [game(2).id], slotStatus: null, at: LATER,
    });

    expect((await repos().predictions.findByEntryAndEvent(entry.id, event.id)).map((pick) => pick.sportEventRoundMatchId))
      .toEqual([game(1).id, game(3).id]);
  });

  it('stamps submittedAt when the week is set SUBMITTED, clears it when set back to DRAFT, and leaves the status alone when none is given', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);
    const pick = { sportEventRoundMatchId: game(1).id, sportEventParticipantId: expectDefined(sideParticipantId(game(1), 2)), fedSeasonSeatId: null, sideNumber: 2, confidence: null };
    const reread = async () => weekStatus(expectDefined(await repos().entriesWithSquads.findByIdWithSquad(entry.id)), event.id);

    await writePicks(repos().gamePicks, { contestEntryId: entry.id, sportEventId: event.id, saves: [], clearedMatchIds: [], slotStatus: contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED), at: AT });
    expect(await reread()).toEqual({ status: ContestEntryStatus.SUBMITTED, submittedAt: AT });

    await writePicks(repos().gamePicks, { contestEntryId: entry.id, sportEventId: event.id, saves: [pick], clearedMatchIds: [], slotStatus: null, at: LATER });
    expect(await reread()).toEqual({ status: ContestEntryStatus.SUBMITTED, submittedAt: AT });

    await writePicks(repos().gamePicks, { contestEntryId: entry.id, sportEventId: event.id, saves: [], clearedMatchIds: [game(1).id], slotStatus: contestEntryStatusMoveTo(ContestEntryStatus.DRAFT), at: LATER });
    expect(await reread()).toEqual({ status: ContestEntryStatus.DRAFT, submittedAt: null });
  });

  it('reads only the asked-about event\'s picks of an entry playing two weeks', async () => {
    const week1 = await createWeek('Week 1', AT);
    const week2 = await createWeek('Week 2', LATER);
    const { entry } = await createPickEmEntry([week1.event.id, week2.event.id]);
    for (const week of [week1, week2]) {
      await writePicks(repos().gamePicks, {
        contestEntryId: entry.id, sportEventId: week.event.id, clearedMatchIds: [], slotStatus: null, at: AT,
        saves: [{ sportEventRoundMatchId: week.game(1).id, sportEventParticipantId: expectDefined(sideParticipantId(week.game(1), 2)), fedSeasonSeatId: null, sideNumber: 2, confidence: null }],
      });
    }

    expect((await repos().predictions.findByEntryAndEvent(entry.id, week2.event.id)).map((pick) => pick.sportEventRoundMatchId))
      .toEqual([week2.game(1).id]);
  });

  it('writes none of a save when one pick breaks a database check, status included', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);

    await expect(writePicks(repos().gamePicks, {
      contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED), at: AT,
      saves: [
        { sportEventRoundMatchId: game(1).id, sportEventParticipantId: expectDefined(sideParticipantId(game(1), 2)), fedSeasonSeatId: null, sideNumber: 2, confidence: 1 },
        { sportEventRoundMatchId: game(2).id, sportEventParticipantId: expectDefined(sideParticipantId(game(2), 2)), fedSeasonSeatId: null, sideNumber: 2, confidence: 0 },
      ],
    })).rejects.toThrow();

    await expect(repos().predictions.findByEntryAndEvent(entry.id, event.id)).resolves.toEqual([]);
    expect(weekStatus(expectDefined(await repos().entriesWithSquads.findByIdWithSquad(entry.id)), event.id).status).toBe(ContestEntryStatus.DRAFT);
  });

  it('writes the contest\'s standings job in the same change as the submitted week (#1466)', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { contest, entry } = await createPickEmEntry([event.id]);
    const job = contestLiveStandingsJob(contest.id, TEST_JOB_START);

    await writePicks(repos().gamePicks, {
      contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED), at: AT, jobs: [job],
      saves: [{ sportEventRoundMatchId: game(1).id, sportEventParticipantId: expectDefined(sideParticipantId(game(1), 2)), fedSeasonSeatId: null, sideNumber: 2, confidence: null }],
    });

    await expect(getPrisma().backgroundJob.findMany({ where: { dedupeKey: job.dedupeKey }, select: { type: true, payload: true, status: true } }))
      .resolves.toEqual([{ type: job.type, payload: job.payload, status: 'QUEUED' }]);
    expect(weekStatus(expectDefined(await repos().entriesWithSquads.findByIdWithSquad(entry.id)), event.id).status).toBe(ContestEntryStatus.SUBMITTED);
  });

  it('writes none of a submit, picks and status included, when its standings job cannot be written (#1466)', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { contest, entry } = await createPickEmEntry([event.id]);

    await expect(withBackgroundJobsFailing('CONTEST_LIVE_STANDINGS', () => writePicks(repos().gamePicks, {
      contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED), at: AT, jobs: [contestLiveStandingsJob(contest.id, TEST_JOB_START)],
      saves: [{ sportEventRoundMatchId: game(1).id, sportEventParticipantId: expectDefined(sideParticipantId(game(1), 2)), fedSeasonSeatId: null, sideNumber: 2, confidence: null }],
    }))).rejects.toThrow();

    await expect(repos().predictions.findByEntryAndEvent(entry.id, event.id)).resolves.toEqual([]);
    expect(weekStatus(expectDefined(await repos().entriesWithSquads.findByIdWithSquad(entry.id)), event.id).status).toBe(ContestEntryStatus.DRAFT);
    await expect(getPrisma().backgroundJob.count({ where: { dedupeKey: contestLiveStandingsJob(contest.id, TEST_JOB_START).dedupeKey } })).resolves.toBe(0);
  });
});

/** An entry's standing pick on each of the week's games, the home side. */
async function pickAll(contestEntryId: string, sportEventId: string, game: (matchNumber: number) => SportEventRoundMatchResults) {
  await writePicks(repos().gamePicks, {
    contestEntryId, sportEventId, clearedMatchIds: [], slotStatus: null, at: AT,
    saves: [1, 2, 3].map((matchNumber) => ({
      sportEventRoundMatchId: game(matchNumber).id,
      sportEventParticipantId: expectDefined(sideParticipantId(game(matchNumber), 2)), fedSeasonSeatId: null, sideNumber: 2, confidence: null,
    })),
  });
}

describe('PrismaContestEntryRoundMatchPredictionRepository.voidOnMatches — picks on games that will not be played in their week (#2016)', () => {

  it('voids the standing picks on the named games, each with its reason, of entries in the named contests only, and answers each one voided', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { contest: pickEmContest, entry: pickEm } = await createPickEmEntry([event.id]);
    const { entry: tiered } = await createPickEmEntry([event.id], 'TIERED');
    await pickAll(pickEm.id, event.id, game);
    await pickAll(tiered.id, event.id, game);

    const voided = await repos().predictions.voidOnMatches(
      [{ sportEventRoundMatchId: game(1).id, reason: PredictionVoidReason.GAME_POSTPONED }, { sportEventRoundMatchId: game(3).id, reason: PredictionVoidReason.GAME_MOVED }],
      [pickEmContest.id],
      LATER,
      () => [],
    );

    expect(voided).toEqual(expect.arrayContaining([
      { contestId: pickEmContest.id, contestEntryId: pickEm.id, sportEventRoundMatchId: game(1).id },
      { contestId: pickEmContest.id, contestEntryId: pickEm.id, sportEventRoundMatchId: game(3).id },
    ]));
    expect(voided).toHaveLength(2);
    expect((await repos().predictions.findByEntryAndEvent(pickEm.id, event.id)).map((pick) => pick.void)).toEqual([
      { at: LATER, reason: PredictionVoidReason.GAME_POSTPONED },
      null,
      { at: LATER, reason: PredictionVoidReason.GAME_MOVED },
    ]);
    expect((await repos().predictions.findByEntryAndEvent(tiered.id, event.id)).map((pick) => pick.void)).toEqual([null, null, null]);
  });

  it('keeps a pick\'s first void, voiding nothing again and writing no job, and a pick saved again on the game stands', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { contest, entry } = await createPickEmEntry([event.id]);
    await pickAll(entry.id, event.id, game);
    const voids = [{ sportEventRoundMatchId: game(2).id, reason: PredictionVoidReason.GAME_POSTPONED }];
    const job = eventLiveStandingsJob(event.id, TEST_JOB_START);
    await repos().predictions.voidOnMatches(voids, [contest.id], AT, () => []);

    await expect(repos().predictions.voidOnMatches(voids, [contest.id], LATER, () => [job])).resolves.toEqual([]);
    await expect(getPrisma().backgroundJob.count({ where: { dedupeKey: job.dedupeKey } })).resolves.toBe(0);
    expect((await repos().predictions.findByEntryAndEvent(entry.id, event.id))[1]?.void).toEqual({ at: AT, reason: PredictionVoidReason.GAME_POSTPONED });

    await pickAll(entry.id, event.id, game);
    expect((await repos().predictions.findByEntryAndEvent(entry.id, event.id)).map((pick) => pick.void)).toEqual([null, null, null]);
  });

  it('writes the event\'s live standings job in the same change as a void, and none of the void when the job cannot be written', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { contest, entry } = await createPickEmEntry([event.id]);
    await pickAll(entry.id, event.id, game);
    const voids = [{ sportEventRoundMatchId: game(1).id, reason: PredictionVoidReason.GAME_MOVED }];
    const job = eventLiveStandingsJob(event.id, TEST_JOB_START);

    await expect(withBackgroundJobsFailing('SPORT_EVENT_LIVE_STANDINGS', () => repos().predictions.voidOnMatches(voids, [contest.id], AT, () => [job]))).rejects.toThrow();
    expect((await repos().predictions.findByEntryAndEvent(entry.id, event.id)).map((pick) => pick.void)).toEqual([null, null, null]);

    await repos().predictions.voidOnMatches(voids, [contest.id], AT, () => [job]);
    await expect(getPrisma().backgroundJob.findMany({ where: { dedupeKey: job.dedupeKey }, select: { type: true, status: true } }))
      .resolves.toEqual([{ type: job.type, status: 'QUEUED' }]);
  });
});

describe('PrismaContestEntryRoundMatchPredictionRepository.saveSettled — a settle\'s saved pick results (#3969)', () => {
  /** A pick's saved values with the team it stood for: here the team the member picked. */
  const settledAs = (pick: { sportEventParticipantId: string | null }, result: SettledPickResult, points: number | null) =>
    ({ result, points, sportEventParticipantId: expectDefined(pick.sportEventParticipantId ?? undefined) });

  it('[leaves-others] saveSettled (settledGroupUpdate) saves each named pick\'s result, points and team, clears the contest\'s other picks on the settled games, and leaves other games\' and other contests\' picks alone', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { contest, entry } = await createPickEmEntry([event.id]);
    const { contest: other, entry: otherEntry } = await createPickEmEntry([event.id]);
    await pickAll(entry.id, event.id, game);
    await pickAll(otherEntry.id, event.id, game);
    const pickOn = async (entryId: string, matchNumber: number) =>
      expectDefined((await repos().predictions.findByEntryAndEvent(entryId, event.id)).find((pick) => pick.sportEventRoundMatchId === game(matchNumber).id));
    const otherPick = await pickOn(otherEntry.id, 1);
    await asWriteRouteCalls(repos().predictions).saveSettled({ contestId: other.id, sportEventRoundMatchIds: [game(1).id], picks: [{ predictionId: otherPick.id, settled: settledAs(otherPick, PickOutcome.CORRECT, 3) }] });
    // An earlier settle saved game 2's pick; this one names it no result, so it is cleared.
    const secondPick = await pickOn(entry.id, 2);
    await asWriteRouteCalls(repos().predictions).saveSettled({ contestId: contest.id, sportEventRoundMatchIds: [game(2).id], picks: [{ predictionId: secondPick.id, settled: settledAs(secondPick, PickOutcome.CORRECT, 1) }] });
    const firstPick = await pickOn(entry.id, 1);

    await asWriteRouteCalls(repos().predictions).saveSettled({
      contestId: contest.id,
      sportEventRoundMatchIds: [game(1).id, game(2).id],
      picks: [
        { predictionId: firstPick.id, settled: settledAs(firstPick, PickOutcome.BUSTED, 0) },
        // Another contest's pick named here is held to this contest's, so it is not written.
        { predictionId: otherPick.id, settled: settledAs(otherPick, PickOutcome.PUSH, 0) },
      ],
    });

    expect((await repos().predictions.findByEntryAndEvent(entry.id, event.id)).map((pick) => pick.settled)).toEqual([
      settledAs(firstPick, PickOutcome.BUSTED, 0),
      null,
      null,
    ]);
    expect((await repos().predictions.findByEntryAndEvent(otherEntry.id, event.id)).map((pick) => pick.settled)).toEqual([
      settledAs(otherPick, PickOutcome.CORRECT, 3),
      null,
      null,
    ]);
  });

  it('saves a whole week in one statement per distinct saved value and one to clear, however many picks', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { contest, entry } = await createPickEmEntry([event.id]);
    await pickAll(entry.id, event.id, game);
    const picks = await repos().predictions.findByEntryAndEvent(entry.id, event.id);
    // One team for every pick, so the values differ only by result and points.
    const team = expectDefined(picks[0]);

    const { statements } = await recordStatements(() => asWriteRouteCalls(repos().predictions).saveSettled({
      contestId: contest.id,
      sportEventRoundMatchIds: picks.map((pick) => pick.sportEventRoundMatchId),
      picks: picks.map((pick, index) => ({ predictionId: pick.id, settled: index === 0 ? settledAs(team, PickOutcome.BUSTED, 0) : settledAs(team, PickOutcome.CORRECT, 1) })),
    }));

    expect(statementsOn(statements, StatementVerb.UPDATE, 'contest_entry_round_match_predictions')).toHaveLength(3);
  });

  it('saves the largest contest sold, 2,000 entries on a 63-game bracket (126,000 picks, past PostgreSQL\'s 32,767 bind variables), in batches of 10,000 ids, writing every real pick', async () => {
    const prisma = getPrisma();
    const { event, game } = await createWeek('Week 1', AT);
    const { contest, entry } = await createPickEmEntry([event.id]);
    const squadOwner = await prisma.squad.findUniqueOrThrow({ where: { id: entry.squadId }, select: { leagueId: true, createdBy: true } });
    const suffix = randomUUID().slice(0, 8);
    const entries = 2_000;
    await prisma.squad.createMany({ data: Array.from({ length: entries - 1 }, (_, index) => ({ leagueId: squadOwner.leagueId, createdBy: squadOwner.createdBy, name: `Big ${suffix} ${String(index)}` })) });
    const squads = await prisma.squad.findMany({ where: { leagueId: squadOwner.leagueId, name: { startsWith: `Big ${suffix}` } }, select: { id: true } });
    await prisma.contestEntry.createMany({ data: squads.map((squad, index) => ({ contestId: contest.id, squadId: squad.id, entryNumber: 1, name: `Big ${String(index)}` })) });
    const entryIds = (await prisma.contestEntry.findMany({ where: { contestId: contest.id }, select: { id: true } })).map((row) => row.id);
    const games = [game(1), game(2), game(3)];
    await prisma.contestEntryRoundMatchPrediction.createMany({
      data: entryIds.flatMap((contestEntryId) => games.map((each) => ({
        contestEntryId, sportEventRoundMatchId: each.id, sportEventRoundMatchSideId: expectDefined(each.sides.find((side) => side.sideNumber === 2)).id,
        sportEventParticipantId: sideParticipantId(each, 2), pickedAt: AT,
      }))),
    });
    const real = await prisma.contestEntryRoundMatchPrediction.findMany({ where: { contestEntry: { contestId: contest.id } }, select: { id: true, sportEventParticipantId: true } });
    expect(real).toHaveLength(entries * games.length);
    // The picks this week has, and as many again as the 60 other games of a 63-game bracket would hold.
    const others = Array.from({ length: entries * 63 - real.length }, () => randomUUID());
    const team = expectDefined(real[0]);

    const { statements } = await recordStatements(() => asWriteRouteCalls(repos().predictions).saveSettled({
      contestId: contest.id,
      sportEventRoundMatchIds: games.map((each) => each.id),
      picks: [...real.map((pick) => pick.id), ...others].map((predictionId) => ({ predictionId, settled: settledAs(team, PickOutcome.CORRECT, 1) })),
    }));

    // One to clear, and 126,000 ids in batches of 10,000.
    expect(statementsOn(statements, StatementVerb.UPDATE, 'contest_entry_round_match_predictions')).toHaveLength(1 + 13);
    await expect(prisma.contestEntryRoundMatchPrediction.count({ where: { contestEntry: { contestId: contest.id }, settledResult: PickOutcome.CORRECT, settledPoints: 1 } })).resolves.toBe(real.length);
  }, 120_000);

  it('refuses a saved result with no settled team, and saved points with no result', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);
    await pickAll(entry.id, event.id, game);
    const [pick] = await repos().predictions.findByEntryAndEvent(entry.id, event.id);
    const id = expectDefined(pick).id;

    await expect(getPrisma().contestEntryRoundMatchPrediction.update({ where: { id }, data: { settledResult: PickOutcome.CORRECT } })).rejects.toThrow(/settled_team_check/);
    await expect(getPrisma().contestEntryRoundMatchPrediction.update({ where: { id }, data: { settledPoints: 1 } })).rejects.toThrow(/settled_points_check/);
  });

  it('writes nothing for no settled games', async () => {
    const { statements } = await recordStatements(() => asWriteRouteCalls(repos().predictions).saveSettled({ contestId: randomUUID(), sportEventRoundMatchIds: [], picks: [] }));
    expect(statements.filter((statement) => statement.sql.includes('contest_entry_round_match_predictions'))).toEqual([]);
  });
});

describe('PrismaContestEntryRoundMatchPredictionRepository — the contests a void reaches (#2916)', () => {
  it('reads the contests of the given types with a standing pick on the games, leaving out another type\'s, one whose picks there are voided, and one with picks only on other games', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { contest: standing, entry: standingEntry } = await createPickEmEntry([event.id]);
    const { entry: tiered } = await createPickEmEntry([event.id], 'TIERED');
    const { contest: voidedAlready, entry: voidedEntry } = await createPickEmEntry([event.id]);
    await Promise.all([standingEntry, tiered, voidedEntry].map((entry) => pickAll(entry.id, event.id, game)));
    await repos().predictions.voidOnMatches([{ sportEventRoundMatchId: game(1).id, reason: PredictionVoidReason.GAME_POSTPONED }], [standing.id, voidedAlready.id], AT, () => []);
    // Only the first contest's pick on game 1 stands again, saved after the void.
    await pickAll(standingEntry.id, event.id, game);

    await expect(repos().predictions.findContestsToVoid([game(1).id], [ContestType.PICK_EM, ContestType.SURVIVOR])).resolves.toEqual([standing.id]);
    expect(voidedAlready.id).not.toBe(standing.id);
    await expect(repos().predictions.findContestsToVoid([], [ContestType.PICK_EM])).resolves.toEqual([]);
  });

  describe('ContestRepository.countCancellationReach (#3284, #3830)', () => {
    const UNENDED = [ContestStatus.DRAFT, ContestStatus.OPEN, ContestStatus.ACTIVE] as const;
    const reachOf = (sportEventRoundMatchId: string, gameOneId: string | null, squaresStatuses: readonly ContestStatus[] = UNENDED) =>
      repos().contests.countCancellationReach({ sportEventRoundMatchId, gameOneId, squaresStatuses });

    it('[no-game-one] counts the standing picks on a match and the contests they are in, leaving out voided picks and picks on other games', async () => {
      const { event, game } = await createWeek('Week 1', AT);
      const { entry: firstEntry } = await createPickEmEntry([event.id]);
      const { entry: secondEntry } = await createPickEmEntry([event.id]);
      const { contest: voided, entry: voidedEntry } = await createPickEmEntry([event.id]);
      await Promise.all([firstEntry, secondEntry, voidedEntry].map((entry) => pickAll(entry.id, event.id, game)));
      await repos().predictions.voidOnMatches([{ sportEventRoundMatchId: game(1).id, reason: PredictionVoidReason.GAME_POSTPONED }], [voided.id], AT, () => []);

      await expect(reachOf(game(1).id, null)).resolves.toEqual({ pickContestCount: 2, pickCount: 2, squaresContestCount: 0 });
    });

    it('[with-game-one] counts the squares contests on the match\'s Game 1 in the statuses asked, and none in a status not asked', async () => {
      const squares = await seedSquaresContest();
      const { sportEventRoundMatchId } = await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: squares.gameOneId }, select: { sportEventRoundMatchId: true } });

      await expect(reachOf(sportEventRoundMatchId, squares.gameOneId)).resolves.toEqual({ pickContestCount: 0, pickCount: 0, squaresContestCount: 1 });
      await expect(reachOf(sportEventRoundMatchId, squares.gameOneId, [ContestStatus.COMPLETED])).resolves.toEqual({ pickContestCount: 0, pickCount: 0, squaresContestCount: 0 });
    });
  });

  it('hands the jobs the contests a void voided in, once each, and writes what it answers with the void', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { contest: first, entry: firstEntry } = await createPickEmEntry([event.id]);
    const { contest: second, entry: secondEntry } = await createPickEmEntry([event.id]);
    await Promise.all([firstEntry, secondEntry].map((entry) => pickAll(entry.id, event.id, game)));
    const asked: string[][] = [];
    const job = eventLiveStandingsJob(event.id, TEST_JOB_START);

    await repos().predictions.voidOnMatches(
      [{ sportEventRoundMatchId: game(1).id, reason: PredictionVoidReason.GAME_POSTPONED }, { sportEventRoundMatchId: game(2).id, reason: PredictionVoidReason.GAME_MOVED }],
      [first.id, second.id],
      AT,
      (contestIds) => { asked.push([...contestIds].sort()); return [job]; },
    );

    expect(asked).toEqual([[first.id, second.id].sort()]);
    await expect(getPrisma().backgroundJob.count({ where: { dedupeKey: job.dedupeKey } })).resolves.toBe(1);
  });

  it('leaves standing a pick of a contest it was not given, though of the same type, so it voids only in contests whose reopen was queued, and hands the jobs only those', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { contest: read, entry: readEntry } = await createPickEmEntry([event.id]);
    const { contest: late, entry: lateEntry } = await createPickEmEntry([event.id]);
    await pickAll(readEntry.id, event.id, game);
    const contestIds = await repos().predictions.findContestsToVoid([game(1).id], [ContestType.PICK_EM]);
    // A pick saved after the contests were read, before the void's write.
    await pickAll(lateEntry.id, event.id, game);
    const asked: string[][] = [];

    const voided = await repos().predictions.voidOnMatches(
      [{ sportEventRoundMatchId: game(1).id, reason: PredictionVoidReason.GAME_POSTPONED }],
      contestIds,
      AT,
      (voidedContestIds) => { asked.push([...voidedContestIds]); return []; },
    );

    expect(contestIds).toEqual([read.id]);
    expect(voided).toEqual([{ contestId: read.id, contestEntryId: readEntry.id, sportEventRoundMatchId: game(1).id }]);
    expect(asked).toEqual([[read.id]]);
    expect((await repos().predictions.findByEntryAndEvent(lateEntry.id, event.id)).map((pick) => pick.void)).toEqual([null, null, null]);
    await expect(repos().predictions.findContestsToVoid([game(1).id], [ContestType.PICK_EM])).resolves.toEqual([late.id]);
  });

  it('reads the contest\'s voided picks on the games, whenever voided, leaving out its standing picks, another contest\'s voided picks and other games\'', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { contest, entry } = await createPickEmEntry([event.id]);
    const { contest: otherContest, entry: other } = await createPickEmEntry([event.id]);
    await Promise.all([entry, other].map((each) => pickAll(each.id, event.id, game)));
    await repos().predictions.voidOnMatches([{ sportEventRoundMatchId: game(1).id, reason: PredictionVoidReason.GAME_POSTPONED }, { sportEventRoundMatchId: game(3).id, reason: PredictionVoidReason.GAME_MOVED }], [contest.id, otherContest.id], AT, () => []);

    await expect(repos().predictions.findVoidedOnMatches([game(1).id, game(2).id], contest.id)).resolves.toEqual([
      { contestId: contest.id, contestEntryId: entry.id, sportEventRoundMatchId: game(1).id },
    ]);
    await expect(repos().predictions.findVoidedOnMatches([], contest.id)).resolves.toEqual([]);
  });
});

describe('PrismaContestEntryRoundMatchPredictionRepository — several entries and the tiebreaker (#721, #717)', () => {
  /** A second entry in the same contest, on a new squad of its league. */
  async function secondEntry(contest: Contest, name: string) {
    const prisma = getPrisma();
    const creator = await prisma.leagueMembership.findFirstOrThrow({ where: { leagueId: contest.leagueId } });
    const squad = await prisma.squad.create({ data: { leagueId: contest.leagueId, createdBy: creator.userId, name: `${name} ${randomUUID().slice(0, 6)}` } });
    const result = await repos().entries.create({ contestId: contest.id, squadId: squad.id, nameOf: () => name, contestSeasonSlotIds: entrySlotIdsOf(contest) }, { entriesPerContest: () => null, entriesPerSquad: null });
    if (result.status !== 'created') throw new Error(`seed: entry refused (${result.status})`);
    return result.entry;
  }

  const homePick = (game: SportEventRoundMatchResults) =>
    ({ sportEventRoundMatchId: game.id, sportEventParticipantId: expectDefined(sideParticipantId(game, 2)), fedSeasonSeatId: null, sideNumber: 2, confidence: null });

  it('reads several entries\' picks on one event by entry, each in game order, leaving out other entries and other events (#1315)', async () => {
    const week1 = await createWeek('Week 1', AT);
    const week2 = await createWeek('Week 2', LATER);
    const { contest, entry: first } = await createPickEmEntry([week1.event.id, week2.event.id]);
    const second = await secondEntry(contest, 'Second');
    const third = await secondEntry(contest, 'Third');
    // Saved highest id first, so only the read's own order puts them in id order.
    for (const entry of [first, second, third].sort((a, b) => (a.id < b.id ? 1 : -1))) {
      await writePicks(repos().gamePicks, {
        contestEntryId: entry.id, sportEventId: week1.event.id, clearedMatchIds: [], slotStatus: null, at: AT,
        saves: [homePick(week1.game(2)), homePick(week1.game(1))],
      });
    }
    await writePicks(repos().gamePicks, {
      contestEntryId: first.id, sportEventId: week2.event.id, clearedMatchIds: [], slotStatus: null, at: AT, saves: [homePick(week2.game(1))],
    });

    const picks = await repos().predictions.findByEntriesAndEvent([second.id, first.id], week1.event.id);

    const [lower, higher] = [first.id, second.id].sort();
    expect(picks.map((pick) => [pick.sportEventRoundMatchId, pick.contestEntryId])).toEqual([
      [week1.game(1).id, lower],
      [week1.game(2).id, lower],
      [week1.game(1).id, higher],
      [week1.game(2).id, higher],
    ]);
  });

  it('reads a contest\'s voided picks entry by entry in id order, each by game id, whatever order they were saved and voided in', async () => {
    const week1 = await createWeek('Week 1', AT);
    const { contest, entry: first } = await createPickEmEntry([week1.event.id]);
    const second = await secondEntry(contest, 'Second');
    const games = [week1.game(1), week1.game(2)];
    // Saved highest id first, games last id first, so only the read's own order sorts them.
    for (const entry of [first, second].sort((a, b) => (a.id < b.id ? 1 : -1))) {
      await writePicks(repos().gamePicks, {
        contestEntryId: entry.id, sportEventId: week1.event.id, clearedMatchIds: [], slotStatus: null, at: AT,
        saves: [...games].sort((a, b) => (a.id < b.id ? 1 : -1)).map(homePick),
      });
    }
    await repos().predictions.voidOnMatches(games.map((game) => ({ sportEventRoundMatchId: game.id, reason: PredictionVoidReason.GAME_POSTPONED })), [contest.id], AT, () => []);

    const voided = await repos().predictions.findVoidedOnMatches(games.map((game) => game.id), contest.id);

    const expected = [first.id, second.id].sort().flatMap((contestEntryId) => games.map((game) => game.id).sort().map((sportEventRoundMatchId) => ({ contestId: contest.id, contestEntryId, sportEventRoundMatchId })));
    expect(voided).toEqual(expected);
  });

  it('reads several entries\' picks across the asked-about events, each with its event and its team, leaving out other entries and events (#719)', async () => {
    const week1 = await createWeek('Week 1', AT);
    const week2 = await createWeek('Week 2', LATER);
    const week3 = await createWeek('Week 3', LATER);
    const { contest, entry: first } = await createPickEmEntry([week1.event.id, week2.event.id, week3.event.id]);
    const second = await secondEntry(contest, 'Second');
    const third = await secondEntry(contest, 'Third');
    const save = (entryId: string, week: { event: { id: string } }, game: SportEventRoundMatchResults) =>
      writePicks(repos().gamePicks, { contestEntryId: entryId, sportEventId: week.event.id, clearedMatchIds: [], slotStatus: null, at: AT, saves: [homePick(game)] });
    await save(first.id, week1, week1.game(1));
    await save(first.id, week2, week2.game(2));
    await save(first.id, week3, week3.game(3));
    await save(second.id, week1, week1.game(3));
    await save(third.id, week1, week1.game(2));

    const picks = await repos().gamePicks.findByEntriesAndEvents([first.id, second.id], [week1.event.id, week2.event.id]);

    const field = await new PrismaSportEventParticipantRepository(getAppPrisma()).findBySportEvent(week1.event.id);
    const participantOf = (fieldRowId: string | null) => expectDefined(field.find((row) => row.id === fieldRowId)).participantId;
    const key = (row: readonly string[]) => row.join(':');
    expect(picks.map((pick) => key([pick.contestEntryId, pick.sportEventId, pick.sportEventRoundMatchId])).sort((left, right) => left.localeCompare(right))).toEqual([
      key([first.id, week1.event.id, week1.game(1).id]),
      key([first.id, week2.event.id, week2.game(2).id]),
      key([second.id, week1.event.id, week1.game(3).id]),
    ].sort((left, right) => left.localeCompare(right)));
    expect(picks.find((pick) => pick.contestEntryId === second.id)?.participantId).toBe(participantOf(sideParticipantId(week1.game(3), 2)));
    await expect(repos().gamePicks.findByEntriesAndEvents([], [week1.event.id])).resolves.toEqual([]);
  });

  it('reads no picks for no entries', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);
    await writePicks(repos().gamePicks, { contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: null, at: AT, saves: [homePick(game(1))] });

    await expect(repos().predictions.findByEntriesAndEvent([], event.id)).resolves.toEqual([]);
  });

  it('writes the tiebreaker onto the entry\'s row for the event with the picks, leaves it alone when a save gives none, and clears it with null', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);
    const tiebreaker = async () => contestEntrySlotTiebreaker(expectDefined(await repos().entriesWithSquads.findByIdWithSquad(entry.id)), slotOf(event.id));

    await writePicks(repos().gamePicks, {
      contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: null, at: AT, saves: [homePick(game(1))], tiebreakerValue: 141,
    });
    expect(await tiebreaker()).toBe(141);

    await writePicks(repos().gamePicks, { contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: null, at: LATER, saves: [homePick(game(2))] });
    expect(await tiebreaker()).toBe(141);

    await writePicks(repos().gamePicks, { contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: null, at: LATER, saves: [], tiebreakerValue: null });
    expect(await tiebreaker()).toBeNull();
  });

  it('keeps each week\'s tiebreaker apart, and keeps it when the week\'s status changes', async () => {
    const week1 = await createWeek('Week 1', AT);
    const week2 = await createWeek('Week 2', LATER);
    const { entry } = await createPickEmEntry([week1.event.id, week2.event.id]);
    await writePicks(repos().gamePicks, { contestEntryId: entry.id, sportEventId: week1.event.id, clearedMatchIds: [], slotStatus: null, at: AT, saves: [], tiebreakerValue: 41 });
    await writePicks(repos().gamePicks, { contestEntryId: entry.id, sportEventId: week2.event.id, clearedMatchIds: [], slotStatus: null, at: AT, saves: [], tiebreakerValue: 38 });
    await writePicks(repos().gamePicks, {
      contestEntryId: entry.id, sportEventId: week1.event.id, clearedMatchIds: [], slotStatus: contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED), at: LATER, saves: [],
    });

    const stored = expectDefined(await repos().entriesWithSquads.findByIdWithSquad(entry.id));
    expect(contestEntrySlotTiebreaker(stored, slotOf(week1.event.id))).toBe(41);
    expect(contestEntrySlotTiebreaker(stored, slotOf(week2.event.id))).toBe(38);
    expect(contestEntrySlotStatus(stored, slotOf(week1.event.id))).toBe(ContestEntryStatus.SUBMITTED);
  });

  it('writes no tiebreaker when a pick of the same save breaks a database check', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);

    await expect(writePicks(repos().gamePicks, {
      contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: null, at: AT, tiebreakerValue: 141,
      saves: [{ ...homePick(game(1)), confidence: 0 }],
    })).rejects.toThrow();

    expect(contestEntrySlotTiebreaker(expectDefined(await repos().entriesWithSquads.findByIdWithSquad(entry.id)), slotOf(event.id))).toBeNull();
  });
});

describe('contest_entry_round_match_predictions constraints', () => {
  async function seeded() {
    const week = await createWeek('Week 1', AT);
    const { contest, entry } = await createPickEmEntry([week.event.id]);
    const row = (confidence: number | null) => ({
      contestEntryId: entry.id,
      sportEventRoundMatchId: week.game(1).id,
      sportEventParticipantId: expectDefined(sideParticipantId(week.game(1), 2)),
      sportEventRoundMatchSideId: sideOf(week.game(1), 2).id,
      confidence,
      pickedAt: AT,
    });
    return { ...week, contest, entry, row };
  }

  it.each([0, -3])('refuses confidence %p with the confidence check', async (confidence) => {
    const { row } = await seeded();
    await expect(getPrisma().contestEntryRoundMatchPrediction.create({ data: row(confidence) }))
      .rejects.toThrow(/contest_entry_round_match_predictions_confidence_positive/);
  });

  // There are no tie picks (#2016): a pick always names its side and its team, so a bracket pick
  // keeps the team it picked.
  it('refuses a pick naming no side with the column\'s not-null check', async () => {
    const { row } = await seeded();
    const pick = row(null);
    await expect(getPrisma().$executeRawUnsafe(
      `INSERT INTO "contest_entry_round_match_predictions" ("contest_entry_id", "sport_event_round_match_id", "sport_event_participant_id", "sport_event_round_match_side_id", "picked_at", "updated_at")
        VALUES ($1::uuid, $2::uuid, $3::uuid, NULL, now(), now())`,
      pick.contestEntryId,
      pick.sportEventRoundMatchId,
      pick.sportEventParticipantId,
    // 23502 is Postgres's not-null violation.
    )).rejects.toThrow(/Code: `23502`/);
  });

  it('refuses a pick naming neither a team nor a fed seat with the table\'s one-holder check', async () => {
    const { row } = await seeded();
    const pick = row(null);
    await expect(getPrisma().$executeRawUnsafe(
      `INSERT INTO "contest_entry_round_match_predictions" ("contest_entry_id", "sport_event_round_match_id", "sport_event_participant_id", "sport_event_round_match_side_id", "picked_at", "updated_at")
        VALUES ($1::uuid, $2::uuid, NULL, $3::uuid, now(), now())`,
      pick.contestEntryId,
      pick.sportEventRoundMatchId,
      pick.sportEventRoundMatchSideId,
    // 23514 is Postgres's check violation.
    )).rejects.toThrow(/Code: `23514`/);
  });

  it('refuses a pick naming a side of another match, so a pick is always on one of its own game\'s sides (#2046)', async () => {
    const { row, game } = await seeded();
    await expect(getPrisma().contestEntryRoundMatchPrediction.create({ data: { ...row(null), sportEventRoundMatchSideId: sideOf(game(2), 2).id } }))
      .rejects.toThrow(/contest_entry_round_match_predictions_side_fkey/);
  });

  it.each([
    ['a void time with no reason', { voidedAt: AT }],
    ['a void reason with no time', { voidReason: PredictionVoidReason.GAME_MOVED }],
  ] as const)('refuses %s with the void check, so a void always has both', async (_label, half) => {
    const { row } = await seeded();
    await expect(getPrisma().contestEntryRoundMatchPrediction.create({ data: { ...row(null), ...half } }))
      .rejects.toThrow(/contest_entry_round_match_predictions_void_together/);
  });

  it('allows a pick with no confidence value', async () => {
    const { row } = await seeded();
    await expect(getPrisma().contestEntryRoundMatchPrediction.create({ data: row(null) })).resolves.toMatchObject({ confidence: null });
  });

  it('refuses a second pick by the same entry on the same game with a unique violation', async () => {
    const { row } = await seeded();
    await getPrisma().contestEntryRoundMatchPrediction.create({ data: row(1) });
    await expect(getPrisma().contestEntryRoundMatchPrediction.create({ data: row(2) })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('deletes an entry\'s picks with the entry', async () => {
    const { entry, row } = await seeded();
    await getPrisma().contestEntryRoundMatchPrediction.create({ data: row(1) });

    await getPrisma().contestEntry.delete({ where: { id: entry.id } });

    await expect(getPrisma().contestEntryRoundMatchPrediction.count({ where: { contestEntryId: entry.id } })).resolves.toBe(0);
  });

  it('refuses deleting a game an entry has picked, so a pick never loses its game', async () => {
    const { game, row } = await seeded();
    await getPrisma().contestEntryRoundMatchPrediction.create({ data: row(1) });

    await expect(getPrisma().sportEventRoundMatch.delete({ where: { id: game(1).id } })).rejects.toMatchObject({ code: 'P2003' });
  });
});

describe('PrismaContestRepository.replaceCoveredSlots with game picks', () => {
  it('[leaves-others] removes an event from a pick\'em contest with the entry\'s picks on its games, keeping the other week\'s picks and another contest\'s picks on the removed games', async () => {
    const week1 = await createWeek('Week 1', AT);
    const week2 = await createWeek('Week 2', LATER);
    const { contest, entry } = await createPickEmEntry([week1.event.id, week2.event.id]);
    // Change event reads the contest's preset (#3468), which production writes with every contest.
    await withFixtureConfiguration(getPrisma(), contest);
    for (const week of [week1, week2]) {
      await writePicks(repos().gamePicks, {
        contestEntryId: entry.id, sportEventId: week.event.id, clearedMatchIds: [], slotStatus: null, at: AT,
        saves: [1, 2].map((matchNumber) => ({
          sportEventRoundMatchId: week.game(matchNumber).id,
          sportEventParticipantId: expectDefined(sideParticipantId(week.game(matchNumber), 2)), fedSeasonSeatId: null, sideNumber: 2,
          confidence: matchNumber,
        })),
      });
    }

    // Another league's contest on the same weeks, its entry picking the removed week's first game.
    const neighbour = await createPickEmEntry([week1.event.id, week2.event.id]);
    await writePicks(repos().gamePicks, {
      contestEntryId: neighbour.entry.id, sportEventId: week1.event.id, clearedMatchIds: [], slotStatus: null, at: AT,
      saves: [{
        sportEventRoundMatchId: week1.game(1).id,
        sportEventParticipantId: expectDefined(sideParticipantId(week1.game(1), 2)), fedSeasonSeatId: null, sideNumber: 2,
        confidence: 1,
      }],
    });

    await expect(repos().contests.replaceCoveredSlots(contest.id, contest.leagueId, (await coverageOfEvents(getPrisma(), [week2.event.id])).seasonSlotIds, [contest.status], new Date(), [])).resolves.toEqual({ status: 'replaced' });

    await expect(repos().predictions.findByEntryAndEvent(entry.id, week1.event.id)).resolves.toEqual([]);
    expect((await repos().predictions.findByEntryAndEvent(neighbour.entry.id, week1.event.id)).map((pick) => pick.sportEventRoundMatchId)).toEqual([week1.game(1).id]);
    expect((await repos().predictions.findByEntryAndEvent(entry.id, week2.event.id)).map((pick) => pick.sportEventRoundMatchId))
      .toEqual([week2.game(1).id, week2.game(2).id]);
    // With the shrunk contest's picks gone, only the other contest's pick holds the removed week's games.
    await getPrisma().contestEntryRoundMatchPrediction.deleteMany({ where: { contestEntryId: neighbour.entry.id } });
    await expect(getPrisma().sportEventRoundMatch.deleteMany({ where: { sportEventId: week1.event.id } })).resolves.toMatchObject({ count: 3 });
  });
});

describe('moveEntrySlotStatus and moveEntrySlotStatusOf, whose one write (moveSlotRows) moves an entry\'s status for a slot (#3160)', () => {
  const SUBMIT = contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED);
  const TO_DRAFT = contestEntryStatusMoveTo(ContestEntryStatus.DRAFT);
  const rowsOf = async (contestEntryId: string) => (await getPrisma().contestEntrySlot.findMany({
    where: { contestEntryId },
    select: { contestSeasonSlotId: true, status: true, submittedAt: true },
  })).sort((left, right) => left.contestSeasonSlotId.localeCompare(right.contestSeasonSlotId));

  it('moves a row in a status the move starts from, stamps a submit with its time, and answers the row it moved', async () => {
    const { event } = await createWeek('Week 1', AT);
    const { contest, entry } = await createPickEmEntry([event.id]);
    const slotId = slotOf(event.id);

    const moved = await getPrisma().$transaction((tx) => moveEntrySlotStatus(asOwnerTransaction<'contests'>(tx), [entry.id], SUBMIT, AT));

    expect(moved).toEqual([{ contestEntryId: entry.id, contestSeasonSlotId: slotId, status: ContestEntryStatus.SUBMITTED, submittedAt: AT }]);
    expect(await rowsOf(entry.id)).toEqual([{ contestSeasonSlotId: slotId, status: ContestEntryStatus.SUBMITTED, submittedAt: AT }]);

    const back = await getPrisma().$transaction((tx) => moveEntrySlotStatusOf(asOwnerTransaction<'contests'>(tx), { contestEntryId: entry.id, contestId: contest.id, contestSeasonSlotId: slotId }, TO_DRAFT, LATER));
    expect(back).toEqual({ contestEntryId: entry.id, contestSeasonSlotId: slotId, status: ContestEntryStatus.DRAFT, submittedAt: null });
  });

  it('neither moves nor answers a row another caller already moved, so its first submit time stands', async () => {
    const { event } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);
    await getPrisma().$transaction((tx) => moveEntrySlotStatus(asOwnerTransaction<'contests'>(tx), [entry.id], SUBMIT, AT));

    const second = await getPrisma().$transaction((tx) => moveEntrySlotStatus(asOwnerTransaction<'contests'>(tx), [entry.id], SUBMIT, LATER));

    expect(second).toEqual([]);
    expect(await rowsOf(entry.id)).toEqual([{ contestSeasonSlotId: slotOf(event.id), status: ContestEntryStatus.SUBMITTED, submittedAt: AT }]);
  });

  it('[leaves-others] moveEntrySlotStatusOf moves only the entry\'s row for the slot asked of, leaving its row for another slot and another entry\'s row as they were', async () => {
    const week1 = await createWeek('Week 1', AT);
    const week2 = await createWeek('Week 2', LATER);
    const { contest, entry } = await createPickEmEntry([week1.event.id, week2.event.id]);
    const firstSlotId = slotOf(week1.event.id);
    const secondSlotId = slotOf(week2.event.id);
    const { entry: other } = await createPickEmEntry([week1.event.id]);
    const otherBefore = await rowsOf(other.id);

    const moved = await getPrisma().$transaction((tx) => moveEntrySlotStatusOf(asOwnerTransaction<'contests'>(tx), { contestEntryId: entry.id, contestId: contest.id, contestSeasonSlotId: firstSlotId }, SUBMIT, AT));

    expect(moved?.contestSeasonSlotId).toBe(firstSlotId);
    expect(await rowsOf(entry.id)).toEqual([
      { contestSeasonSlotId: firstSlotId, status: ContestEntryStatus.SUBMITTED, submittedAt: AT },
      { contestSeasonSlotId: secondSlotId, status: ContestEntryStatus.DRAFT, submittedAt: null },
    ].sort((left, right) => left.contestSeasonSlotId.localeCompare(right.contestSeasonSlotId)));
    expect(await rowsOf(other.id)).toEqual(otherBefore);
  });

  it('[leaves-others] moveEntrySlotStatus moves every row of the entries asked of, leaving another entry\'s row as it was', async () => {
    const week1 = await createWeek('Week 1', AT);
    const week2 = await createWeek('Week 2', LATER);
    const { entry } = await createPickEmEntry([week1.event.id, week2.event.id]);
    const { entry: other } = await createPickEmEntry([week1.event.id]);
    const otherBefore = await rowsOf(other.id);

    await getPrisma().$transaction((tx) => moveEntrySlotStatus(asOwnerTransaction<'contests'>(tx), [entry.id], SUBMIT, AT));

    expect((await rowsOf(entry.id)).map((row) => row.status)).toEqual([ContestEntryStatus.SUBMITTED, ContestEntryStatus.SUBMITTED]);
    expect(await rowsOf(other.id)).toEqual(otherBefore);
  });

  it('writes the row of an entry that has none for the slot before a move from the initial status, and moves it', async () => {
    const { event } = await createWeek('Week 1', AT);
    const { contest, entry } = await createPickEmEntry([event.id]);
    const slotId = slotOf(event.id);
    await getPrisma().contestEntrySlot.deleteMany({ where: { contestEntryId: entry.id } });

    const moved = await getPrisma().$transaction((tx) => moveEntrySlotStatusOf(asOwnerTransaction<'contests'>(tx), { contestEntryId: entry.id, contestId: contest.id, contestSeasonSlotId: slotId }, SUBMIT, AT));

    expect(moved).toEqual({ contestEntryId: entry.id, contestSeasonSlotId: slotId, status: ContestEntryStatus.SUBMITTED, submittedAt: AT });
    expect(await rowsOf(entry.id)).toEqual([{ contestSeasonSlotId: slotId, status: ContestEntryStatus.SUBMITTED, submittedAt: AT }]);
  });

  it('answers null and writes no row for a move that does not start from the initial status when the entry has no row for the slot', async () => {
    const { event } = await createWeek('Week 1', AT);
    const { contest, entry } = await createPickEmEntry([event.id]);
    await getPrisma().contestEntrySlot.deleteMany({ where: { contestEntryId: entry.id } });

    const moved = await getPrisma().$transaction((tx) => moveEntrySlotStatusOf(asOwnerTransaction<'contests'>(tx), { contestEntryId: entry.id, contestId: contest.id, contestSeasonSlotId: slotOf(event.id) }, TO_DRAFT, AT));

    expect(moved).toBeNull();
    expect(await rowsOf(entry.id)).toEqual([]);
  });

  it('refuses a save whose move does not start from the status the entry\'s week is in, writing none of the save', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);

    await expect(writePicks(repos().gamePicks, {
      contestEntryId: entry.id,
      sportEventId: event.id,
      saves: [{ sportEventRoundMatchId: game(1).id, sportEventParticipantId: expectDefined(sideParticipantId(game(1), 1)), fedSeasonSeatId: null, sideNumber: 1, confidence: null }],
      clearedMatchIds: [],
      slotStatus: TO_DRAFT,
      at: AT,
    })).rejects.toThrow('is not in a status its move to DRAFT starts from');

    expect(await repos().predictions.findByEntryAndEvent(entry.id, event.id)).toEqual([]);
    expect(await rowsOf(entry.id)).toEqual([{ contestSeasonSlotId: slotOf(event.id), status: ContestEntryStatus.DRAFT, submittedAt: null }]);
  });
});
