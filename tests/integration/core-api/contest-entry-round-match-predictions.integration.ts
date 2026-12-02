import { expect } from '@jest/globals';
import type { LockedPredictionWeek } from '@poolmaster/shared/db';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ContestEntryStatus, ContestStatus, ContestType, HomeAway, PredictionVoidReason, Sport, contestEntrySlotStatus, contestEntrySlotTiebreaker, entrySlotIdsOf, firstCoveredSlotOfEvent, sideOf, sideParticipantId } from '@poolmaster/shared/domain';
import type { Contest, SportEventRoundMatch } from '@poolmaster/shared/domain';
import {
  PrismaContestEntryRoundMatchPredictionRepository,
  PrismaContestEntryRepository,
  PrismaContestRepository,
  PrismaSportEventRoundMatchRepository,
  PrismaSportEventParticipantRepository,
  PrismaSportEventRepository,
  PrismaSportEventRoundRepository,
} from '../../../packages/core-api/src/adapters';
import { expectDefined } from '../../support/expect-defined';
import { writePicks as writePicksOnSlot } from '../../support/prediction-writes';
import { contestRebuildJob, eventRebuildJob } from '../../support/recording-leaderboard-rebuilds';
import {
  cleanupTestData,
  createTestUser,
  getAppPrisma,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  withBackgroundJobsFailing,
} from '../helpers';
import { recordStatements, statementCounts, statementsOn, StatementVerb } from '../statement-log';
import { createRoundRows, createSportEventRow } from '../../support/sport-event-rows';
import { coverageOfEvents, createContestRow, entrySlotOfEventInFixture } from '../../support/contest-rows';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportRowKeys } from '../../support/sport-rows';
import { fixtureSeasonId } from '../../support/event-edition';
import { sportPlay } from '../../support/sport-play';
import { asBeforeContestTypeRename, GAME_PICKS_AS_BEFORE_FED_SEAT, GAME_PICKS_TABLE_AS_BEFORE_RENAME, migrationStatements, uncachedStatement } from '../../support/put-back-sql';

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
    contests: new PrismaContestRepository(getAppPrisma()),
    entries: new PrismaContestEntryRepository(getAppPrisma()),
    predictions: new PrismaContestEntryRoundMatchPredictionRepository(getAppPrisma()),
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
  const event = await createSportEventRow(new PrismaSportEventRepository(getAppPrisma()), {
    sportLeagueId: sportLeague.id,
    sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, 2026),
    name: label,
    startDate,
    status: 'SCHEDULED',
    autoLifecycleEnabled: true,
  });
  await createRoundRows(getPrisma(), new PrismaSportEventRoundRepository(getAppPrisma()), event, [{ roundNumber: 1, scheduledDate: startDate }]);
  const teams = await Promise.all(['Bills', 'Jets', 'Chiefs', 'Raiders', 'Eagles', 'Giants'].map((name) => prisma.participant.create({
    data: { sportLeagueId: sportLeague.id, name: `${name} ${randomUUID().slice(0, 6)}`, participantType: 'TEAM' },
  })));
  const field = new PrismaSportEventParticipantRepository(getAppPrisma());
  await field.createMany(event.id, teams.map((team) => ({ participantId: team.id })));
  const rows = await field.findBySportEvent(event.id);
  const rowOf = (index: number) => expectDefined(rows.find((row) => row.participantId === teams[index]?.id));
  const matchRepo = new PrismaSportEventRoundMatchRepository(getAppPrisma());
  // Written out of order so the read's match-number order is the repository's, not insertion's.
  await matchRepo.replaceBracket(event.id, [3, 1, 2].map((matchNumber) => ({
    id: randomUUID(),
    roundNumber: 1,
    matchNumber,
    // The away team on side 1 and the home team on side 2, as the sync writes them.
    sides: [
      { sideNumber: 1, sportEventParticipantId: rowOf((matchNumber - 1) * 2 + 1).id, homeAway: HomeAway.AWAY },
      { sideNumber: 2, sportEventParticipantId: rowOf((matchNumber - 1) * 2).id, homeAway: HomeAway.HOME },
    ],
    isNeutralSite: false,
    scheduledDate: new Date(startDate.getTime() + matchNumber * 60 * 60 * 1000),
    advancesToMatchId: null,
    advancesToSideNumber: null,
    loserAdvancesToMatchId: null,
    loserAdvancesToSideNumber: null,
    seedGroupId: null,
  })));
  const games = await matchRepo.findBySportEvent(event.id);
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
  const result = await repos().entries.create({ contestId: contest.id, squadId: squad.id, entryNumber: 1, name: 'Pickers', contestSeasonSlotIds: entrySlotIdsOf(contest) }, { entriesPerContest: () => null });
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
  predictions: Parameters<typeof writePicksOnSlot>[0],
  input: Omit<Parameters<typeof writePicksOnSlot>[1], 'contestSeasonSlotId'>,
): ReturnType<typeof writePicksOnSlot> {
  return writePicksOnSlot(predictions, { ...input, contestSeasonSlotId: entrySlotOfEntryEvent.get(`${input.contestEntryId}:${input.sportEventId}`) ?? slotOf(input.sportEventId) });
}

function weekStatus(entry: { slots: { contestSeasonSlotId: string; status: string; submittedAt?: Date }[] }, sportEventId: string) {
  const row = entry.slots.find((slot) => slot.contestSeasonSlotId === slotOf(sportEventId));
  return { status: row?.status, submittedAt: row?.submittedAt ?? null };
}

describe('PrismaContestEntryRoundMatchPredictionRepository', () => {
  it('saves picks and reads them back in game-number order, whatever order they were saved in', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);

    await writePicks(repos().predictions, {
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
    const save = (sideNumber: number, confidence: number | null, at: Date) => writePicks(repos().predictions, {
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
    const predictions = new PrismaContestEntryRoundMatchPredictionRepository(getAppPrisma());
    const saveOn = (contestEntryId: string, matchNumbers: readonly number[], at: Date) => writePicks(predictions, {
      contestEntryId,
      sportEventId: event.id,
      saves: matchNumbers.map((matchNumber) => ({
        sportEventRoundMatchId: game(matchNumber).id,
        sportEventParticipantId: expectDefined(sideParticipantId(game(matchNumber), 1)), fedSeasonSeatId: null, sideNumber: 1,
        confidence: matchNumber,
      })),
      clearedMatchIds: [],
      slotStatus: ContestEntryStatus.DRAFT,
      at,
    });
    // Both entries start with one earlier pick. The save's locked read of the week reads its picks'
    // game numbers in a statement of its own only when it has picks, so an entry with none would
    // cost one statement fewer for a reason that has nothing to do with the write being measured.
    for (const contestEntryId of [oneGameEntry.id, fullSlateEntry.id]) {
      await writePicks(repos().predictions, {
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
    ['that all move the entry\'s week to draft', [ContestEntryStatus.DRAFT, ContestEntryStatus.DRAFT, ContestEntryStatus.DRAFT, ContestEntryStatus.DRAFT, ContestEntryStatus.DRAFT]],
    ['that all leave the entry\'s week as it is', [null, null, null, null, null]],
    ['of both kinds', [ContestEntryStatus.DRAFT, null, ContestEntryStatus.DRAFT, null, ContestEntryStatus.DRAFT]],
  ] as const)('runs overlapping saves to one entry\'s same games %s one after the other, each succeeding and one save\'s picks standing (#1254)', async (_, slotStatuses) => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);
    const save = (slotStatus: ContestEntryStatus | null, index: number) => writePicks(repos().predictions, {
      contestEntryId: entry.id,
      sportEventId: event.id,
      saves: [1, 2, 3].map((matchNumber) => ({
        sportEventRoundMatchId: game(matchNumber).id,
        sportEventParticipantId: expectDefined(sideParticipantId(game(matchNumber), 2)), fedSeasonSeatId: null, sideNumber: 2,
        confidence: index + 1,
      })),
      clearedMatchIds: [],
      slotStatus,
      at: LATER,
    });

    await Promise.all(slotStatuses.map(save));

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
    await writePicks(repos().predictions, {
      contestEntryId: entry.id, sportEventId: event.id, saves: [homePick(3), homePick(1)], clearedMatchIds: [], slotStatus: null, tiebreakerValue: 41, at: AT,
    });
    const seen: LockedPredictionWeek[] = [];

    const { written, week: after } = await repos().predictions.save({
      contestEntryId: entry.id,
      sportEventId: event.id,
      contestSeasonSlotId: slotOf(event.id),
      at: LATER,
      decide: (week) => {
        seen.push(week);
        return { saves: [homePick(2)], clearedMatchIds: [game(3).id], slotStatus: ContestEntryStatus.SUBMITTED };
      },
    });

    expect(seen.map((week) => ({ games: week.predictions.map((pick) => pick.sportEventRoundMatchId), slot: week.slot }))).toEqual([
      { games: [game(1).id, game(3).id], slot: { contestSeasonSlotId: slotOf(event.id), status: ContestEntryStatus.DRAFT, submittedAt: undefined, tiebreakerValue: 41 } },
    ]);
    expect(written).toEqual({ saves: [homePick(2)], clearedMatchIds: [game(3).id], slotStatus: ContestEntryStatus.SUBMITTED });
    expect(after.predictions.map((pick) => pick.sportEventRoundMatchId)).toEqual([game(1).id, game(2).id]);
    expect(after.slot).toEqual({ contestSeasonSlotId: slotOf(event.id), status: ContestEntryStatus.SUBMITTED, submittedAt: LATER, tiebreakerValue: 41 });
    expect(after.predictions).toEqual(await repos().predictions.findByEntryAndEvent(entry.id, event.id));
  });

  it('writes no pick and no status when decide answers null, answering with no change and the week as it stood (#1268)', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);
    await writePicks(repos().predictions, {
      contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: null, at: AT,
      saves: [{ sportEventRoundMatchId: game(2).id, sportEventParticipantId: expectDefined(sideParticipantId(game(2), 2)), fedSeasonSeatId: null, sideNumber: 2, confidence: null }],
    });
    const stored = await repos().predictions.findByEntryAndEvent(entry.id, event.id);

    const { written, week: after } = await repos().predictions.save({ contestEntryId: entry.id, sportEventId: event.id, contestSeasonSlotId: slotOf(event.id), at: LATER, decide: () => null });

    expect(written).toBeNull();
    expect(after).toEqual({ predictions: stored, slot: { contestSeasonSlotId: slotOf(event.id), status: ContestEntryStatus.DRAFT, submittedAt: undefined, tiebreakerValue: undefined } });
    expect(await repos().predictions.findByEntryAndEvent(entry.id, event.id)).toEqual(stored);
  });

  it('writes none of a change when decide refuses it, the entry\'s update time included (#1268)', async () => {
    const { event } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);
    const before = await getPrisma().contestEntry.findUniqueOrThrow({ where: { id: entry.id } });

    await expect(repos().predictions.save({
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
    await writePicks(repos().predictions, {
      contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: null, at: AT,
      saves: [{ sportEventRoundMatchId: game(2).id, sportEventParticipantId: expectDefined(sideParticipantId(game(2), 2)), fedSeasonSeatId: null, sideNumber: 2, confidence: null }],
    });

    await expect(repos().predictions.hasAnyOnMatch(game(2).id)).resolves.toBe(true);
    await expect(repos().predictions.hasAnyOnMatch(game(1).id)).resolves.toBe(false);
  });

  it('clears only the games named, leaving the entry\'s other picks', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);
    await writePicks(repos().predictions, {
      contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: null, at: AT,
      saves: [1, 2, 3].map((matchNumber) => ({
        sportEventRoundMatchId: game(matchNumber).id,
        sportEventParticipantId: expectDefined(sideParticipantId(game(matchNumber), 1)), fedSeasonSeatId: null, sideNumber: 1,
        confidence: null,
      })),
    });

    await writePicks(repos().predictions, {
      contestEntryId: entry.id, sportEventId: event.id, saves: [], clearedMatchIds: [game(2).id], slotStatus: null, at: LATER,
    });

    expect((await repos().predictions.findByEntryAndEvent(entry.id, event.id)).map((pick) => pick.sportEventRoundMatchId))
      .toEqual([game(1).id, game(3).id]);
  });

  it('stamps submittedAt when the week is set SUBMITTED, clears it when set back to DRAFT, and leaves the status alone when none is given', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);
    const pick = { sportEventRoundMatchId: game(1).id, sportEventParticipantId: expectDefined(sideParticipantId(game(1), 2)), fedSeasonSeatId: null, sideNumber: 2, confidence: null };
    const reread = async () => weekStatus(expectDefined(await repos().entries.findByIdWithSquad(entry.id)), event.id);

    await writePicks(repos().predictions, { contestEntryId: entry.id, sportEventId: event.id, saves: [], clearedMatchIds: [], slotStatus: ContestEntryStatus.SUBMITTED, at: AT });
    expect(await reread()).toEqual({ status: ContestEntryStatus.SUBMITTED, submittedAt: AT });

    await writePicks(repos().predictions, { contestEntryId: entry.id, sportEventId: event.id, saves: [pick], clearedMatchIds: [], slotStatus: null, at: LATER });
    expect(await reread()).toEqual({ status: ContestEntryStatus.SUBMITTED, submittedAt: AT });

    await writePicks(repos().predictions, { contestEntryId: entry.id, sportEventId: event.id, saves: [], clearedMatchIds: [game(1).id], slotStatus: ContestEntryStatus.DRAFT, at: LATER });
    expect(await reread()).toEqual({ status: ContestEntryStatus.DRAFT, submittedAt: null });
  });

  it('reads only the asked-about event\'s picks of an entry playing two weeks', async () => {
    const week1 = await createWeek('Week 1', AT);
    const week2 = await createWeek('Week 2', LATER);
    const { entry } = await createPickEmEntry([week1.event.id, week2.event.id]);
    for (const week of [week1, week2]) {
      await writePicks(repos().predictions, {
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

    await expect(writePicks(repos().predictions, {
      contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: ContestEntryStatus.SUBMITTED, at: AT,
      saves: [
        { sportEventRoundMatchId: game(1).id, sportEventParticipantId: expectDefined(sideParticipantId(game(1), 2)), fedSeasonSeatId: null, sideNumber: 2, confidence: 1 },
        { sportEventRoundMatchId: game(2).id, sportEventParticipantId: expectDefined(sideParticipantId(game(2), 2)), fedSeasonSeatId: null, sideNumber: 2, confidence: 0 },
      ],
    })).rejects.toThrow();

    await expect(repos().predictions.findByEntryAndEvent(entry.id, event.id)).resolves.toEqual([]);
    expect(weekStatus(expectDefined(await repos().entries.findByIdWithSquad(entry.id)), event.id).status).toBe(ContestEntryStatus.DRAFT);
  });

  it('writes the contest\'s leaderboard rebuild job in the same change as the submitted week (#1466)', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { contest, entry } = await createPickEmEntry([event.id]);
    const job = contestRebuildJob(contest.id);

    await writePicks(repos().predictions, {
      contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: ContestEntryStatus.SUBMITTED, at: AT, jobs: [job],
      saves: [{ sportEventRoundMatchId: game(1).id, sportEventParticipantId: expectDefined(sideParticipantId(game(1), 2)), fedSeasonSeatId: null, sideNumber: 2, confidence: null }],
    });

    await expect(getPrisma().backgroundJob.findMany({ where: { dedupeKey: job.dedupeKey }, select: { type: true, payload: true, status: true } }))
      .resolves.toEqual([{ type: job.type, payload: job.payload, status: 'QUEUED' }]);
    expect(weekStatus(expectDefined(await repos().entries.findByIdWithSquad(entry.id)), event.id).status).toBe(ContestEntryStatus.SUBMITTED);
  });

  it('writes none of a submit, picks and status included, when its rebuild job cannot be written (#1466)', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { contest, entry } = await createPickEmEntry([event.id]);

    await expect(withBackgroundJobsFailing('REBUILD_LEADERBOARDS', () => writePicks(repos().predictions, {
      contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: ContestEntryStatus.SUBMITTED, at: AT, jobs: [contestRebuildJob(contest.id)],
      saves: [{ sportEventRoundMatchId: game(1).id, sportEventParticipantId: expectDefined(sideParticipantId(game(1), 2)), fedSeasonSeatId: null, sideNumber: 2, confidence: null }],
    }))).rejects.toThrow();

    await expect(repos().predictions.findByEntryAndEvent(entry.id, event.id)).resolves.toEqual([]);
    expect(weekStatus(expectDefined(await repos().entries.findByIdWithSquad(entry.id)), event.id).status).toBe(ContestEntryStatus.DRAFT);
    await expect(getPrisma().backgroundJob.count({ where: { dedupeKey: contestRebuildJob(contest.id).dedupeKey } })).resolves.toBe(0);
  });
});

describe('PrismaContestEntryRoundMatchPredictionRepository.voidOnMatches — picks on games that will not be played in their week (#2016)', () => {
  /** An entry's standing pick on each of the week's games, the home side. */
  async function pickAll(contestEntryId: string, sportEventId: string, game: (matchNumber: number) => SportEventRoundMatch) {
    await writePicks(repos().predictions, {
      contestEntryId, sportEventId, clearedMatchIds: [], slotStatus: null, at: AT,
      saves: [1, 2, 3].map((matchNumber) => ({
        sportEventRoundMatchId: game(matchNumber).id,
        sportEventParticipantId: expectDefined(sideParticipantId(game(matchNumber), 2)), fedSeasonSeatId: null, sideNumber: 2, confidence: null,
      })),
    });
  }

  it('voids the standing picks on the named games, each with its reason, of entries in the named contest types only, and answers each one voided', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry: pickEm } = await createPickEmEntry([event.id]);
    const { entry: tiered } = await createPickEmEntry([event.id], 'TIERED');
    await pickAll(pickEm.id, event.id, game);
    await pickAll(tiered.id, event.id, game);

    const voided = await repos().predictions.voidOnMatches(
      [{ sportEventRoundMatchId: game(1).id, reason: PredictionVoidReason.GAME_POSTPONED }, { sportEventRoundMatchId: game(3).id, reason: PredictionVoidReason.GAME_MOVED }],
      [ContestType.PICK_EM, ContestType.SURVIVOR],
      LATER,
      [],
    );

    expect(voided).toEqual(expect.arrayContaining([
      { contestEntryId: pickEm.id, sportEventRoundMatchId: game(1).id },
      { contestEntryId: pickEm.id, sportEventRoundMatchId: game(3).id },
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
    const { entry } = await createPickEmEntry([event.id]);
    await pickAll(entry.id, event.id, game);
    const voids = [{ sportEventRoundMatchId: game(2).id, reason: PredictionVoidReason.GAME_POSTPONED }];
    const job = eventRebuildJob(event.id);
    await repos().predictions.voidOnMatches(voids, [ContestType.PICK_EM], AT, []);

    await expect(repos().predictions.voidOnMatches(voids, [ContestType.PICK_EM], LATER, [job])).resolves.toEqual([]);
    await expect(getPrisma().backgroundJob.count({ where: { dedupeKey: job.dedupeKey } })).resolves.toBe(0);
    expect((await repos().predictions.findByEntryAndEvent(entry.id, event.id))[1]?.void).toEqual({ at: AT, reason: PredictionVoidReason.GAME_POSTPONED });

    await pickAll(entry.id, event.id, game);
    expect((await repos().predictions.findByEntryAndEvent(entry.id, event.id)).map((pick) => pick.void)).toEqual([null, null, null]);
  });

  it('writes the boards\' rebuild job in the same change as a void, and none of the void when the job cannot be written', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);
    await pickAll(entry.id, event.id, game);
    const voids = [{ sportEventRoundMatchId: game(1).id, reason: PredictionVoidReason.GAME_MOVED }];
    const job = eventRebuildJob(event.id);

    await expect(withBackgroundJobsFailing('REBUILD_LEADERBOARDS', () => repos().predictions.voidOnMatches(voids, [ContestType.PICK_EM], AT, [job]))).rejects.toThrow();
    expect((await repos().predictions.findByEntryAndEvent(entry.id, event.id)).map((pick) => pick.void)).toEqual([null, null, null]);

    await repos().predictions.voidOnMatches(voids, [ContestType.PICK_EM], AT, [job]);
    await expect(getPrisma().backgroundJob.findMany({ where: { dedupeKey: job.dedupeKey }, select: { type: true, status: true } }))
      .resolves.toEqual([{ type: job.type, status: 'QUEUED' }]);
  });
});

describe('PrismaContestEntryRoundMatchPredictionRepository — several entries and the tiebreaker (#721, #717)', () => {
  /** A second entry in the same contest, on a new squad of its league. */
  async function secondEntry(contest: Contest, name: string) {
    const prisma = getPrisma();
    const creator = await prisma.leagueMembership.findFirstOrThrow({ where: { leagueId: contest.leagueId } });
    const squad = await prisma.squad.create({ data: { leagueId: contest.leagueId, createdBy: creator.userId, name: `${name} ${randomUUID().slice(0, 6)}` } });
    const result = await repos().entries.create({ contestId: contest.id, squadId: squad.id, entryNumber: 1, name, contestSeasonSlotIds: entrySlotIdsOf(contest) }, { entriesPerContest: () => null });
    if (result.status !== 'created') throw new Error(`seed: entry refused (${result.status})`);
    return result.entry;
  }

  const homePick = (game: SportEventRoundMatch) =>
    ({ sportEventRoundMatchId: game.id, sportEventParticipantId: expectDefined(sideParticipantId(game, 2)), fedSeasonSeatId: null, sideNumber: 2, confidence: null });

  it('reads several entries\' picks on one event by entry, each in game order, leaving out other entries and other events (#1315)', async () => {
    const week1 = await createWeek('Week 1', AT);
    const week2 = await createWeek('Week 2', LATER);
    const { contest, entry: first } = await createPickEmEntry([week1.event.id, week2.event.id]);
    const second = await secondEntry(contest, 'Second');
    const third = await secondEntry(contest, 'Third');
    for (const entry of [first, second, third]) {
      await writePicks(repos().predictions, {
        contestEntryId: entry.id, sportEventId: week1.event.id, clearedMatchIds: [], slotStatus: null, at: AT,
        saves: [homePick(week1.game(2)), homePick(week1.game(1))],
      });
    }
    await writePicks(repos().predictions, {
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

  it('reads several entries\' picks across the asked-about events, each with its event and its team, leaving out other entries and events (#719)', async () => {
    const week1 = await createWeek('Week 1', AT);
    const week2 = await createWeek('Week 2', LATER);
    const week3 = await createWeek('Week 3', LATER);
    const { contest, entry: first } = await createPickEmEntry([week1.event.id, week2.event.id, week3.event.id]);
    const second = await secondEntry(contest, 'Second');
    const third = await secondEntry(contest, 'Third');
    const save = (entryId: string, week: { event: { id: string } }, game: SportEventRoundMatch) =>
      writePicks(repos().predictions, { contestEntryId: entryId, sportEventId: week.event.id, clearedMatchIds: [], slotStatus: null, at: AT, saves: [homePick(game)] });
    await save(first.id, week1, week1.game(1));
    await save(first.id, week2, week2.game(2));
    await save(first.id, week3, week3.game(3));
    await save(second.id, week1, week1.game(3));
    await save(third.id, week1, week1.game(2));

    const picks = await repos().predictions.findByEntriesAndEvents([first.id, second.id], [week1.event.id, week2.event.id]);

    const field = await new PrismaSportEventParticipantRepository(getAppPrisma()).findBySportEvent(week1.event.id);
    const participantOf = (fieldRowId: string | null) => expectDefined(field.find((row) => row.id === fieldRowId)).participantId;
    const key = (row: readonly string[]) => row.join(':');
    expect(picks.map((pick) => key([pick.contestEntryId, pick.sportEventId, pick.sportEventRoundMatchId])).sort((left, right) => left.localeCompare(right))).toEqual([
      key([first.id, week1.event.id, week1.game(1).id]),
      key([first.id, week2.event.id, week2.game(2).id]),
      key([second.id, week1.event.id, week1.game(3).id]),
    ].sort((left, right) => left.localeCompare(right)));
    expect(picks.find((pick) => pick.contestEntryId === second.id)?.participantId).toBe(participantOf(sideParticipantId(week1.game(3), 2)));
    await expect(repos().predictions.findByEntriesAndEvents([], [week1.event.id])).resolves.toEqual([]);
  });

  it('reads no picks for no entries', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);
    await writePicks(repos().predictions, { contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: null, at: AT, saves: [homePick(game(1))] });

    await expect(repos().predictions.findByEntriesAndEvent([], event.id)).resolves.toEqual([]);
  });

  it('writes the tiebreaker onto the entry\'s row for the event with the picks, leaves it alone when a save gives none, and clears it with null', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);
    const tiebreaker = async () => contestEntrySlotTiebreaker(expectDefined(await repos().entries.findByIdWithSquad(entry.id)), slotOf(event.id));

    await writePicks(repos().predictions, {
      contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: null, at: AT, saves: [homePick(game(1))], tiebreakerValue: 141,
    });
    expect(await tiebreaker()).toBe(141);

    await writePicks(repos().predictions, { contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: null, at: LATER, saves: [homePick(game(2))] });
    expect(await tiebreaker()).toBe(141);

    await writePicks(repos().predictions, { contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: null, at: LATER, saves: [], tiebreakerValue: null });
    expect(await tiebreaker()).toBeNull();
  });

  it('keeps each week\'s tiebreaker apart, and keeps it when the week\'s status changes', async () => {
    const week1 = await createWeek('Week 1', AT);
    const week2 = await createWeek('Week 2', LATER);
    const { entry } = await createPickEmEntry([week1.event.id, week2.event.id]);
    await writePicks(repos().predictions, { contestEntryId: entry.id, sportEventId: week1.event.id, clearedMatchIds: [], slotStatus: null, at: AT, saves: [], tiebreakerValue: 41 });
    await writePicks(repos().predictions, { contestEntryId: entry.id, sportEventId: week2.event.id, clearedMatchIds: [], slotStatus: null, at: AT, saves: [], tiebreakerValue: 38 });
    await writePicks(repos().predictions, {
      contestEntryId: entry.id, sportEventId: week1.event.id, clearedMatchIds: [], slotStatus: ContestEntryStatus.SUBMITTED, at: LATER, saves: [],
    });

    const stored = expectDefined(await repos().entries.findByIdWithSquad(entry.id));
    expect(contestEntrySlotTiebreaker(stored, slotOf(week1.event.id))).toBe(41);
    expect(contestEntrySlotTiebreaker(stored, slotOf(week2.event.id))).toBe(38);
    expect(contestEntrySlotStatus(stored, slotOf(week1.event.id))).toBe(ContestEntryStatus.SUBMITTED);
  });

  it('writes no tiebreaker when a pick of the same save breaks a database check', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);

    await expect(writePicks(repos().predictions, {
      contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: null, at: AT, tiebreakerValue: 141,
      saves: [{ ...homePick(game(1)), confidence: 0 }],
    })).rejects.toThrow();

    expect(contestEntrySlotTiebreaker(expectDefined(await repos().entries.findByIdWithSquad(entry.id)), slotOf(event.id))).toBeNull();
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
  it('removes an event from a pick\'em contest with the entry\'s picks on its games, keeping the other week\'s picks', async () => {
    const week1 = await createWeek('Week 1', AT);
    const week2 = await createWeek('Week 2', LATER);
    const { contest, entry } = await createPickEmEntry([week1.event.id, week2.event.id]);
    for (const week of [week1, week2]) {
      await writePicks(repos().predictions, {
        contestEntryId: entry.id, sportEventId: week.event.id, clearedMatchIds: [], slotStatus: null, at: AT,
        saves: [1, 2].map((matchNumber) => ({
          sportEventRoundMatchId: week.game(matchNumber).id,
          sportEventParticipantId: expectDefined(sideParticipantId(week.game(matchNumber), 2)), fedSeasonSeatId: null, sideNumber: 2,
          confidence: matchNumber,
        })),
      });
    }

    await expect(repos().contests.replaceCoveredSlots(contest.id, (await coverageOfEvents(getPrisma(), [week2.event.id])).seasonSlotIds, [contest.status])).resolves.toBe(true);

    await expect(repos().predictions.findByEntryAndEvent(entry.id, week1.event.id)).resolves.toEqual([]);
    expect((await repos().predictions.findByEntryAndEvent(entry.id, week2.event.id)).map((pick) => pick.sportEventRoundMatchId))
      .toEqual([week2.game(1).id, week2.game(2).id]);
    // With its picks gone, the removed week's games can be deleted.
    await expect(getPrisma().sportEventRoundMatch.deleteMany({ where: { sportEventId: week1.event.id } })).resolves.toMatchObject({ count: 3 });
  });
});

describe('the no tie picks migration (#2016)', () => {
  const MIGRATION = join(__dirname, '../../../packages/core-api/prisma/migrations/20271218034100_no_tie_picks/migration.sql');
  /** The table as it was before the migration: a pick said TEAM or TIE, and a tie named no team or side. */
  const PUT_BACK = [
    ...GAME_PICKS_AS_BEFORE_FED_SEAT,
    ...GAME_PICKS_TABLE_AS_BEFORE_RENAME,
    'CREATE TYPE "PrismaPredictedResult" AS ENUM (\'TEAM\', \'TIE\')',
    'ALTER TABLE "contest_entry_match_predictions" ADD COLUMN "predicted_result" "PrismaPredictedResult" NOT NULL DEFAULT \'TEAM\', ALTER COLUMN "sport_event_participant_id" DROP NOT NULL, ALTER COLUMN "sport_event_round_match_side_id" DROP NOT NULL',
    'ALTER TABLE "contest_entry_match_predictions" ADD CONSTRAINT "contest_entry_match_predictions_team_with_team_result" CHECK (("predicted_result" = \'TEAM\') = ("sport_event_participant_id" IS NOT NULL))',
    'ALTER TABLE "contest_entry_match_predictions" ADD CONSTRAINT "contest_entry_match_predictions_side_with_team_result" CHECK (("predicted_result" = \'TEAM\') = ("sport_event_round_match_side_id" IS NOT NULL))',
  ];
  class Rollback extends Error {}

  it('deletes a stored tie pick and keeps every team pick with its team and side, which are then required', async () => {
    const { event, game } = await createWeek('Week 1', AT);
    const { entry } = await createPickEmEntry([event.id]);
    await writePicks(repos().predictions, {
      contestEntryId: entry.id, sportEventId: event.id, clearedMatchIds: [], slotStatus: null, at: AT,
      saves: [{ sportEventRoundMatchId: game(1).id, sportEventParticipantId: expectDefined(sideParticipantId(game(1), 2)), fedSeasonSeatId: null, sideNumber: 2, confidence: null }],
    });
    const statements = readFileSync(MIGRATION, 'utf8')
      .split(/;\s*\n/)
      .map((statement) => statement.replace(/^\s*--.*$/gm, '').trim())
      .filter((statement) => statement.length > 0);

    const migrated = await getPrisma().$transaction(async (tx) => {
      for (const statement of PUT_BACK) {
        // poolmaster-allow-query-in-loop: the statements putting the old table back, in order
        await tx.$executeRawUnsafe(statement);
      }
      await tx.$executeRaw`${uncachedStatement()} INSERT INTO "contest_entry_match_predictions" ("contest_entry_id", "sport_event_round_match_id", "predicted_result", "picked_at", "updated_at")
        VALUES (${entry.id}::uuid, ${game(2).id}::uuid, 'TIE'::"PrismaPredictedResult", now(), now())`;
      for (const statement of statements) {
        // poolmaster-allow-query-in-loop: the migration's own statements, in order
        await tx.$executeRawUnsafe(statement);
      }
      const rows = await tx.$queryRaw<{ match: string; team: string; side: string }[]>`${uncachedStatement()} SELECT "sport_event_round_match_id"::text AS "match", "sport_event_participant_id"::text AS "team", "sport_event_round_match_side_id"::text AS "side"
        FROM "contest_entry_match_predictions" WHERE "contest_entry_id" = ${entry.id}::uuid`;
      const columns = await tx.$queryRaw<{ column_name: string; is_nullable: string }[]>`${uncachedStatement()} SELECT "column_name", "is_nullable" FROM information_schema.columns
        WHERE "table_name" = 'contest_entry_match_predictions' AND "column_name" IN ('predicted_result', 'sport_event_participant_id', 'sport_event_round_match_side_id') ORDER BY "column_name"`;
      throw new Rollback(JSON.stringify({ rows, columns }));
    }, { timeout: 30_000 }).catch((error: unknown) => {
      if (error instanceof Rollback) return JSON.parse(error.message) as { rows: unknown[]; columns: unknown[] };
      throw error;
    });

    expect(migrated.rows).toEqual([{ match: game(1).id, team: sideParticipantId(game(1), 2), side: sideOf(game(1), 2).id }]);
    expect(migrated.columns).toEqual([
      { column_name: 'sport_event_participant_id', is_nullable: 'NO' },
      { column_name: 'sport_event_round_match_side_id', is_nullable: 'NO' },
    ]);
  });
});

describe('the contest entry slots migration (#2016)', () => {
  const MIGRATION = join(__dirname, '../../../packages/core-api/prisma/migrations/20271218034800_contest_entry_slots/migration.sql');
  /** The tables as they were before the migration: an entry's state per event, and a roster entry's own guess. */
  const PUT_BACK = [
    'DROP TABLE "contest_entry_slots"',
    // The later slot standings and boards (034900) key by the same (contest, slot) index.
    'ALTER TABLE "contest_entry_slot_standings" DROP CONSTRAINT "contest_entry_slot_standings_slot_fkey"',
    'ALTER TABLE "contest_leaderboard_snapshots" DROP CONSTRAINT "contest_leaderboard_snapshots_slot_fkey"',
    'DROP INDEX "contest_season_slots_contest_id_id_key"',
    'ALTER TABLE "contest_entries" ADD COLUMN "tiebreaker_value" INTEGER',
    `CREATE TABLE "contest_entry_events" (
      "id" UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
      "contest_entry_id" UUID NOT NULL REFERENCES "contest_entries"("id") ON DELETE CASCADE,
      "sport_event_id" UUID NOT NULL REFERENCES "sport_events"("id"),
      "status" "PrismaContestEntryStatus" NOT NULL DEFAULT 'DRAFT',
      "submitted_at" TIMESTAMPTZ,
      "tiebreaker_value" INTEGER,
      "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
  ];
  class Rollback extends Error {}
  type OldEventRow = { entryId: string; sportEventId: string; status: ContestEntryStatus; submittedAt: Date | null; tiebreakerValue: number | null };
  type SlotRow = { entry: string; slot: string; status: string; submittedAt: Date | null; tiebreakerValue: number | null };

  /** Puts the old tables back, writes the old rows, runs the migration and reads the new rows, then rolls it all back. */
  async function migrate(options: { oldRows: OldEventRow[]; entryGuesses?: { entryId: string; tiebreakerValue: number }[]; uncover?: string[] }): Promise<SlotRow[]> {
    return getPrisma().$transaction(async (tx) => {
      for (const statement of PUT_BACK) {
        // poolmaster-allow-query-in-loop: the statements putting the old tables back, in order
        await tx.$executeRawUnsafe(statement);
      }
      for (const contestId of options.uncover ?? []) {
        // poolmaster-allow-query-in-loop: a contest from before coverage, one at a time
        await tx.$executeRaw`${uncachedStatement()} DELETE FROM "contest_season_slots" WHERE "contest_id" = ${contestId}::uuid`;
      }
      for (const guess of options.entryGuesses ?? []) {
        // poolmaster-allow-query-in-loop: the old rows, one at a time
        await tx.$executeRaw`${uncachedStatement()} UPDATE "contest_entries" SET "tiebreaker_value" = ${guess.tiebreakerValue} WHERE "id" = ${guess.entryId}::uuid`;
      }
      for (const row of options.oldRows) {
        // poolmaster-allow-query-in-loop: the old rows, one at a time
        await tx.$executeRaw`${uncachedStatement()} INSERT INTO "contest_entry_events" ("contest_entry_id", "sport_event_id", "status", "submitted_at", "tiebreaker_value")
          VALUES (${row.entryId}::uuid, ${row.sportEventId}::uuid, ${row.status}::"PrismaContestEntryStatus", ${row.submittedAt}, ${row.tiebreakerValue})`;
      }
      for (const statement of asBeforeContestTypeRename(migrationStatements(MIGRATION))) {
        // poolmaster-allow-query-in-loop: the migration's own statements, in order
        await tx.$executeRawUnsafe(statement);
      }
      const rows = await tx.$queryRaw<SlotRow[]>`${uncachedStatement()} SELECT "contest_entry_id"::text AS "entry", "contest_season_slot_id"::text AS "slot", "status"::text AS "status", "submitted_at" AS "submittedAt", "tiebreaker_value" AS "tiebreakerValue"
        FROM "contest_entry_slots" ORDER BY "contest_entry_id", "contest_season_slot_id"`;
      throw new Rollback(JSON.stringify(rows));
    }, { timeout: 30_000 }).catch((error: unknown) => {
      if (error instanceof Rollback) {
        return (JSON.parse(error.message) as SlotRow[]).map((row) => ({ ...row, submittedAt: row.submittedAt === null ? null : new Date(row.submittedAt) }));
      }
      throw error;
    });
  }

  const SUBMITTED_AT = new Date('2026-09-07T12:00:00.000Z');
  const LATER_SUBMIT = new Date('2026-09-14T12:00:00.000Z');

  it('gives a pick\'em and a survivor entry a row per covered week with that week\'s status, submit time and guess, and a draft row for a week with none', async () => {
    const week1 = await createWeek('Week 1', AT);
    const week2 = await createWeek('Week 2', new Date(AT.getTime() + 7 * 24 * 60 * 60 * 1000));
    const pickEm = await createPickEmEntry([week1.event.id, week2.event.id]);
    const survivor = await createPickEmEntry([week1.event.id, week2.event.id], 'SURVIVOR');
    const pickEmSlots = entrySlotIdsOf(pickEm.contest);
    const survivorSlots = entrySlotIdsOf(survivor.contest);

    const rows = await migrate({
      oldRows: [
        { entryId: pickEm.entry.id, sportEventId: week1.event.id, status: ContestEntryStatus.SUBMITTED, submittedAt: SUBMITTED_AT, tiebreakerValue: 41 },
        { entryId: pickEm.entry.id, sportEventId: week2.event.id, status: ContestEntryStatus.DRAFT, submittedAt: null, tiebreakerValue: 38 },
        { entryId: survivor.entry.id, sportEventId: week1.event.id, status: ContestEntryStatus.SUBMITTED, submittedAt: SUBMITTED_AT, tiebreakerValue: null },
      ],
    });

    const of = (entryId: string, slot: string | undefined) => rows.find((row) => row.entry === entryId && row.slot === slot);
    expect(rows.filter((row) => row.entry === pickEm.entry.id)).toHaveLength(2);
    expect(of(pickEm.entry.id, pickEmSlots[0])).toMatchObject({ status: 'SUBMITTED', submittedAt: SUBMITTED_AT, tiebreakerValue: 41 });
    expect(of(pickEm.entry.id, pickEmSlots[1])).toMatchObject({ status: 'DRAFT', submittedAt: null, tiebreakerValue: 38 });
    expect(of(survivor.entry.id, survivorSlots[0])).toMatchObject({ status: 'SUBMITTED', submittedAt: SUBMITTED_AT, tiebreakerValue: null });
    expect(of(survivor.entry.id, survivorSlots[1])).toMatchObject({ status: 'DRAFT', submittedAt: null, tiebreakerValue: null });
  });

  it('gives a roster entry one row on its first covered slot: SUBMITTED at its earliest submit if it submitted any event, with its own guess when no event has one', async () => {
    const week1 = await createWeek('Major 1', AT);
    const week2 = await createWeek('Major 2', new Date(AT.getTime() + 7 * 24 * 60 * 60 * 1000));
    const laterOnly = await createPickEmEntry([week1.event.id, week2.event.id], 'TIERED');
    const ownGuess = await createPickEmEntry([week1.event.id], 'TIERED');

    const rows = await migrate({
      oldRows: [
        { entryId: laterOnly.entry.id, sportEventId: week1.event.id, status: ContestEntryStatus.DRAFT, submittedAt: null, tiebreakerValue: null },
        { entryId: laterOnly.entry.id, sportEventId: week2.event.id, status: ContestEntryStatus.SUBMITTED, submittedAt: LATER_SUBMIT, tiebreakerValue: null },
        { entryId: ownGuess.entry.id, sportEventId: week1.event.id, status: ContestEntryStatus.DRAFT, submittedAt: null, tiebreakerValue: null },
      ],
      entryGuesses: [{ entryId: ownGuess.entry.id, tiebreakerValue: -12 }],
    });

    expect(rows.filter((row) => row.entry === laterOnly.entry.id)).toEqual([
      { entry: laterOnly.entry.id, slot: entrySlotIdsOf(laterOnly.contest)[0], status: 'SUBMITTED', submittedAt: LATER_SUBMIT, tiebreakerValue: null },
    ]);
    expect(rows.filter((row) => row.entry === ownGuess.entry.id)).toEqual([
      { entry: ownGuess.entry.id, slot: entrySlotIdsOf(ownGuess.contest)[0], status: 'DRAFT', submittedAt: null, tiebreakerValue: -12 },
    ]);
  });

  it('stops, dropping nothing, when an entry of a contest covering no slot has state the migration would drop, and passes one with none', async () => {
    const week1 = await createWeek('Week 1', AT);
    const stateful = await createPickEmEntry([week1.event.id], 'TIERED');
    const empty = await createPickEmEntry([week1.event.id], 'TIERED');

    await expect(migrate({ oldRows: [], entryGuesses: [{ entryId: stateful.entry.id, tiebreakerValue: 5 }], uncover: [stateful.contest.id] }))
      .rejects.toThrow(/would be dropped/);
    await expect(migrate({ oldRows: [], uncover: [empty.contest.id] })).resolves.toEqual(expect.not.arrayContaining([expect.objectContaining({ entry: empty.entry.id })]));
  });

  it('passes an empty draft pick\'em week outside the contest\'s coverage, dropping it, and stops on one that was submitted', async () => {
    const week1 = await createWeek('Week 1', AT);
    const week2 = await createWeek('Week 2', new Date(AT.getTime() + 7 * 24 * 60 * 60 * 1000));
    const pickEm = await createPickEmEntry([week1.event.id]);
    const uncoveredWeek = (status: ContestEntryStatus, submittedAt: Date | null): OldEventRow => ({ entryId: pickEm.entry.id, sportEventId: week2.event.id, status, submittedAt, tiebreakerValue: null });

    await expect(migrate({ oldRows: [uncoveredWeek(ContestEntryStatus.DRAFT, null)] })).resolves.toEqual([
      { entry: pickEm.entry.id, slot: entrySlotIdsOf(pickEm.contest)[0], status: 'DRAFT', submittedAt: null, tiebreakerValue: null },
    ]);
    await expect(migrate({ oldRows: [uncoveredWeek(ContestEntryStatus.SUBMITTED, SUBMITTED_AT)] })).rejects.toThrow(/would be dropped/);
  });
});

describe('the contest entry slot standings migration (#2016)', () => {
  const MIGRATION = join(__dirname, '../../../packages/core-api/prisma/migrations/20271218034900_contest_entry_slot_standings/migration.sql');
  /** The tables as they were before the migration: standings per event, a frozen N, and boards keyed by shown event. */
  const PUT_BACK = [
    'DROP TABLE "contest_entry_slot_standings"',
    'ALTER TABLE "contest_entry_standings" ADD COLUMN "counting_pick_limit" INTEGER NOT NULL DEFAULT 0',
    `CREATE TABLE "contest_entry_event_standings" (
      "id" UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
      "contest_id" UUID NOT NULL REFERENCES "contests"("id") ON DELETE CASCADE,
      "contest_entry_id" UUID NOT NULL REFERENCES "contest_entries"("id") ON DELETE CASCADE,
      "sport_event_id" UUID NOT NULL REFERENCES "sport_events"("id"),
      "position" INTEGER,
      "display_position" VARCHAR(20),
      "counting_pick_limit" INTEGER NOT NULL,
      "scored_pick_count" INTEGER NOT NULL,
      "total_score" INTEGER,
      "as_of" TIMESTAMPTZ,
      "settled_at" TIMESTAMPTZ NOT NULL,
      "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    'DELETE FROM "contest_leaderboard_snapshots"',
    'ALTER TABLE "contest_leaderboard_snapshots" DROP CONSTRAINT "contest_leaderboard_snapshots_slot_fkey"',
    'DROP INDEX "contest_leaderboard_snapshots_contest_id_contest_season_slo_key"',
    'ALTER TABLE "contest_leaderboard_snapshots" DROP CONSTRAINT "contest_leaderboard_snapshots_pkey", DROP COLUMN "contest_season_slot_id", DROP COLUMN "id"',
    `ALTER TABLE "contest_leaderboard_snapshots" ADD COLUMN "shown_event" VARCHAR(36) NOT NULL DEFAULT '', ADD CONSTRAINT "contest_leaderboard_snapshots_pkey" PRIMARY KEY ("contest_id", "shown_event")`,
  ];
  class Rollback extends Error {}
  type OldStanding = { contestId: string; entryId: string; sportEventId: string; position: number; totalScore: number };
  type SlotStandingRow = { entry: string; slot: string; position: number; totalScore: number };
  type Migrated = { standings: SlotStandingRow[]; snapshots: number; secondDefaultBoard: string | null };

  /**
   * Puts the old tables back, writes the old standings and a board, runs the migration, reads what
   * it left and tries a second default board for one contest, then rolls it all back.
   */
  async function migrate(options: { oldStandings: OldStanding[]; boardOf: string }): Promise<Migrated> {
    let migrated: Migrated | null = null;
    await getPrisma().$transaction(async (tx) => {
      for (const statement of PUT_BACK) {
        // poolmaster-allow-query-in-loop: the statements putting the old tables back, in order
        await tx.$executeRawUnsafe(statement);
      }
      for (const row of options.oldStandings) {
        // poolmaster-allow-query-in-loop: the old rows, one at a time
        await tx.$executeRaw`${uncachedStatement()} INSERT INTO "contest_entry_event_standings" ("contest_id", "contest_entry_id", "sport_event_id", "position", "display_position", "counting_pick_limit", "scored_pick_count", "total_score", "settled_at")
          VALUES (${row.contestId}::uuid, ${row.entryId}::uuid, ${row.sportEventId}::uuid, ${row.position}, ${String(row.position)}, 3, 3, ${row.totalScore}, ${AT})`;
      }
      await tx.$executeRaw`${uncachedStatement()} INSERT INTO "contest_leaderboard_snapshots" ("contest_id", "shown_event", "computed_from", "contest_updated_at", "board", "updated_at")
        VALUES (${options.boardOf}::uuid, '', ${AT}, ${AT}, '{}'::jsonb, ${AT})`;
      for (const statement of migrationStatements(MIGRATION)) {
        // poolmaster-allow-query-in-loop: the migration's own statements, in order
        await tx.$executeRawUnsafe(statement);
      }
      const standings = await tx.$queryRaw<SlotStandingRow[]>`${uncachedStatement()} SELECT "contest_entry_id"::text AS "entry", "contest_season_slot_id"::text AS "slot", "position", "total_score" AS "totalScore"
        FROM "contest_entry_slot_standings" ORDER BY "contest_entry_id", "position"`;
      const [{ count }] = await tx.$queryRaw<[{ count: number }]>`${uncachedStatement()} SELECT COUNT(*)::int AS "count" FROM "contest_leaderboard_snapshots"`;
      const insertDefault = () => tx.$executeRaw`${uncachedStatement()} INSERT INTO "contest_leaderboard_snapshots" ("contest_id", "computed_from", "contest_updated_at", "board", "updated_at")
        VALUES (${options.boardOf}::uuid, ${AT}, ${AT}, '{}'::jsonb, ${AT})`;
      await insertDefault();
      // The second default board's refusal ends the transaction, so it is the last statement run.
      const secondDefaultBoard = await insertDefault().then(() => null, (error: unknown) => (error instanceof Error ? error.message : String(error)));
      migrated = { standings, snapshots: count, secondDefaultBoard };
      throw new Rollback();
    }, { timeout: 30_000 }).catch((error: unknown) => {
      if (!(error instanceof Rollback)) throw error;
    });
    return expectDefined(migrated);
  }

  it('moves each event standing onto its event\'s covered slot in its contest, keeps each week apart, and drops one of an event the contest does not cover', async () => {
    const week1 = await createWeek('Week 1', AT);
    const week2 = await createWeek('Week 2', new Date(AT.getTime() + 7 * 24 * 60 * 60 * 1000));
    const notCovered = await createWeek('Week 3', new Date(AT.getTime() + 14 * 24 * 60 * 60 * 1000));
    const pickEm = await createPickEmEntry([week1.event.id, week2.event.id]);
    const [week1Slot, week2Slot] = [firstCoveredSlotOfEvent(pickEm.contest, week1.event.id), firstCoveredSlotOfEvent(pickEm.contest, week2.event.id)];

    const { standings } = await migrate({
      oldStandings: [
        { contestId: pickEm.contest.id, entryId: pickEm.entry.id, sportEventId: week1.event.id, position: 1, totalScore: 3 },
        { contestId: pickEm.contest.id, entryId: pickEm.entry.id, sportEventId: week2.event.id, position: 2, totalScore: 1 },
        { contestId: pickEm.contest.id, entryId: pickEm.entry.id, sportEventId: notCovered.event.id, position: 1, totalScore: 9 },
      ],
      boardOf: pickEm.contest.id,
    });

    expect(standings).toEqual([
      { entry: pickEm.entry.id, slot: week1Slot, position: 1, totalScore: 3 },
      { entry: pickEm.entry.id, slot: week2Slot, position: 2, totalScore: 1 },
    ]);
  });

  it('drops the stored boards, which are computed again on their next read, and keeps one default board per contest', async () => {
    const week1 = await createWeek('Week 1', AT);
    const pickEm = await createPickEmEntry([week1.event.id]);

    const { snapshots, secondDefaultBoard } = await migrate({ oldStandings: [], boardOf: pickEm.contest.id });

    expect(snapshots).toBe(0);
    expect(secondDefaultBoard).toMatch(/23505.*\(contest_id, contest_season_slot_id\)=\([^,]+, null\) already exists/s);
  });
});
