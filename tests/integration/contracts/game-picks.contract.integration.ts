/**
 * The game picks' contract: an event's games and field and the entries' game picks, the same cases
 * against their Prisma adapters and the in-memory game picks the pick'em, bracket and survivor
 * service tests use (rules/testing-rules.md §2 *In-memory fakes*). Each week is three games
 * (match numbers 1 to 3, written out of order) between six teams.
 */
import { randomUUID } from 'node:crypto';
import type {
  ContestEntryRoundMatchPredictionRepository,
  ContestEntryStandingRepository,
  SportEventParticipantRepository,
  SportEventRoundMatchRepository,
} from '@poolmaster/shared/db';
import {
  ContestEntryStatus,
  ContestStatus,
  ContestType,
  HomeAway,
  PickOutcome,
  PredictionVoidReason,
  SeasonSlotStatus,
  Sport,
  entrySlotIdsOf,
  sideParticipantId,
  type ContestEntryRoundMatchPrediction,
  type ContestWithDraw,
  type SportEventRoundMatchResults,
  StartPrecision,
  contestEntryStatusMoveTo,
} from '@poolmaster/shared/domain';
import {
  PrismaContestRepository,
  PrismaSportEventParticipantRepository,
  PrismaSportEventRepository,
  PrismaSportEventRoundMatchRepository,
  PrismaSportEventRoundRepository,
} from '../../../packages/core-api/src/adapters';
import { createContestRow, entrySlotOfEventInFixture } from '../../support/contest-rows';
import { fixtureSeasonId } from '../../support/event-edition';
import { expectDefined } from '../../support/expect-defined';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { InMemoryGamePicks } from '../../support/in-memory-game-picks';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import type { GamePicks } from '../../../packages/core-api/src/modules/contest-entry-picks';
import { writePicks } from '../../support/prediction-writes';
import { createRoundRows, createSportEventRow } from '../../support/sport-event-rows';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { asWriteRouteCalls, cleanupTestData, createTestUser, getAppPrisma, getPrisma, integrationAdapters, integrationOwners, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { describeRepositoryContract } from '../repository-contract';
import { rowLocksOver } from '../../support/lock-code';
import { feedWrite } from '../../support/feed-bracket-load';

interface Week {
  sportEventId: string;
  game(matchNumber: number): SportEventRoundMatchResults;
}

interface Entry {
  contestId: string;
  entryId: string;
  /** The entry's slot for the event: where its week's status and tiebreaker are kept. */
  slotOf(sportEventId: string): string;
}

interface PicksWorld {
  matches: Pick<SportEventRoundMatchRepository, 'findResultsByGameIds' | 'findResultsBySportEvent'>;
  field: Pick<SportEventParticipantRepository, 'findBySportEvent' | 'countDistinctParticipants'>;
  predictions: ContestEntryRoundMatchPredictionRepository;
  gamePicks: Pick<GamePicks, keyof GamePicks>;
  standings: Pick<ContestEntryStandingRepository, 'findSettledChampions' | 'upsertMany'>;
  week(startDate: Date): Promise<Week>;
  /** A contest of the type on the events, in a league of its own, and one entry in it. */
  entry(sportEventIds: readonly string[], contestType?: ContestType): Promise<Entry>;
  /** A second entry in the same contest, by another team. */
  anotherEntry(of: Entry): Promise<Entry>;
}

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const AT = new Date('2026-09-08T18:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const WEEK = 7 * 24 * HOUR;
const NO_LIMITS = { entriesPerContest: () => null, entriesPerSquad: null };

function entryOf(contest: ContestWithDraw, entryId: string): Entry {
  return {
    contestId: contest.id,
    entryId,
    slotOf: (sportEventId) => expectDefined(entrySlotOfEventInFixture(contest, sportEventId) ?? undefined),
  };
}

async function postgresWorld(): Promise<PicksWorld> {
  const prisma = getPrisma();
  const app = getAppPrisma();
  const contests = asWriteRouteCalls(new PrismaContestRepository(app, rowLocksOver(app)));
  const entries = asWriteRouteCalls(integrationAdapters(app).contestEntries);
  const matchRepo = asWriteRouteCalls(new PrismaSportEventRoundMatchRepository(app));
  const field = asWriteRouteCalls(new PrismaSportEventParticipantRepository(app));
  // The integration cleanup empties sport leagues no template names, so the football rows are set up here.
  const sport = await prisma.sport.upsert({ where: { sport: Sport.FOOTBALL }, create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) }, update: {} });
  const sportLeague = await prisma.sportLeague.upsert({
    where: { sportId_name: { sportId: sport.id, name: 'NFL' } },
    create: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: 'NFL' },
    update: {},
  });
  const squadOf = new Map<string, string>();
  const newSquad = async (leagueId: string, ownerId: string) => (await prisma.squad.create({ data: { leagueId, createdBy: ownerId, name: `Pickers ${randomUUID().slice(0, 8)}` } })).id;
  return {
    matches: matchRepo,
    field,
    predictions: asWriteRouteCalls(integrationAdapters(app).contestEntryRoundMatchPredictions),
    gamePicks: asWriteRouteCalls(integrationAdapters(app).gamePicks),
    standings: asWriteRouteCalls(integrationOwners(app).contests.contestEntryStandings),
    week: async (startDate) => {
      const event = await createSportEventRow(asWriteRouteCalls(new PrismaSportEventRepository(app)), {
        sportLeagueId: sportLeague.id,
        sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, 2026),
        name: `Contract Week ${randomUUID().slice(0, 6)}`,
        startDate,
        status: 'SCHEDULED',
        autoLifecycleEnabled: true,
      });
      await createRoundRows(prisma, asWriteRouteCalls(new PrismaSportEventRoundRepository(app)), event, [{ roundNumber: 1, scheduledDate: startDate }]);
      const teams = await Promise.all([1, 2, 3, 4, 5, 6].map((index) => prisma.sportLeagueParticipant.create({
        data: { sportLeagueId: sportLeague.id, name: `Contract Team ${String(index)} ${randomUUID().slice(0, 6)}`, participantType: 'TEAM' },
      })));
      await field.createMany(event.id, teams.map((team) => ({ participantId: team.id })));
      const rows = await field.findBySportEvent(event.id);
      const rowOf = (index: number) => expectDefined(rows.find((row) => row.participantId === teams[index]?.id));
      await matchRepo.replaceBracket(event.id, feedWrite([3, 1, 2].map((matchNumber) => ({
        id: randomUUID(),
        roundNumber: 1,
        matchNumber,
        sides: [
          { sideNumber: 1, sportEventParticipantId: rowOf((matchNumber - 1) * 2 + 1).id, homeAway: HomeAway.AWAY },
          { sideNumber: 2, sportEventParticipantId: rowOf((matchNumber - 1) * 2).id, homeAway: HomeAway.HOME },
        ],
        isNeutralSite: false,
        scheduledDate: new Date(startDate.getTime() + matchNumber * HOUR), scheduledDatePrecision: StartPrecision.DATE_TIME,
        advancesToMatchId: null,
        advancesToSideNumber: null,
        loserAdvancesToMatchId: null,
        loserAdvancesToSideNumber: null,
        seedGroupId: null, gameOneLock: null,
      }))));
      const games = await matchRepo.findResultsBySportEvent(event.id);
      return { sportEventId: event.id, game: (matchNumber) => expectDefined(games.find((match) => match.matchNumber === matchNumber)) };
    },
    entry: async (sportEventIds, contestType = ContestType.PICK_EM) => {
      const suffix = randomUUID().slice(0, 8);
      const owner = await createTestUser({ displayName: `Contract Picker ${suffix}` });
      const league = await prisma.league.create({ data: { cupName: 'Contract Cup', leagueCode: `CGP${suffix.toUpperCase()}`, name: `Contract Picks ${suffix}` } });
      await prisma.leagueMembership.create({ data: { leagueId: league.id, userId: owner.user.id, role: 'COMMISSIONER', status: 'ACTIVE', joinedAt: new Date() } });
      const contest = await createContestRow(prisma, contests, { leagueId: league.id, sportEventIds: [...sportEventIds], name: `Contract ${suffix}`, status: ContestStatus.OPEN, contestType });
      squadOf.set(contest.id, owner.user.id);
      const result = await entries.create({ contestId: contest.id, squadId: await newSquad(league.id, owner.user.id), nameOf: () => 'Pickers', contestSeasonSlotIds: entrySlotIdsOf(contest) }, NO_LIMITS);
      if (result.status !== 'created') throw new Error(`seed: entry refused (${result.status})`);
      return entryOf(contest, result.entry.id);
    },
    anotherEntry: async (of) => {
      const contest = expectDefined(await contests.findWithDrawById(of.contestId) ?? undefined);
      const result = await entries.create({ contestId: contest.id, squadId: await newSquad(contest.leagueId, expectDefined(squadOf.get(contest.id))), nameOf: () => 'Others', contestSeasonSlotIds: entrySlotIdsOf(contest) }, NO_LIMITS);
      if (result.status !== 'created') throw new Error(`seed: entry refused (${result.status})`);
      return entryOf(contest, result.entry.id);
    },
  };
}

function inMemoryWorld(): PicksWorld {
  const world = new InMemoryContestWorld();
  const games = new InMemoryGamePicks(world);
  const entries = world.entryRepo();
  return {
    matches: games.matchRepo(),
    field: games.fieldRepo(),
    predictions: games.predictionRepo(),
    gamePicks: games.gamePicks(),
    standings: world.standingRepo(),
    week: async (startDate) => {
      const event = world.addSportEvent({ name: `Contract Week ${randomUUID().slice(0, 6)}`, startDate, sport: Sport.FOOTBALL });
      world.addSeasonSlot(event.id, { startsAt: startDate, status: SeasonSlotStatus.SCHEDULED });
      const made = [3, 1, 2].map((matchNumber) => {
        const added = games.addGame(event.id, matchNumber, new Date(startDate.getTime() + matchNumber * HOUR));
        // Every week's games numbered 1 to 3 would share ids here; the database gives each its own.
        games.matches.delete(added.id);
        const id = randomUUID();
        const match = { ...added, id, games: added.games.map((game) => ({ ...game, id: randomUUID(), sportEventRoundMatchId: id })) };
        games.matches.set(id, match);
        return match;
      });
      return { sportEventId: event.id, game: (matchNumber) => expectDefined(made.find((match) => match.matchNumber === matchNumber)) };
    },
    entry: async (sportEventIds, contestType = ContestType.PICK_EM) => {
      const league = world.addLeague();
      const contest = world.addContest(league.id, { contestType, sportEventIds: [...sportEventIds], status: ContestStatus.OPEN });
      const squad = world.addSquad(league.id, 'Pickers');
      const result = await entries.create({ contestId: contest.id, squadId: squad.id, nameOf: () => 'Pickers', contestSeasonSlotIds: entrySlotIdsOf(contest) }, NO_LIMITS);
      if (result.status !== 'created') throw new Error(`seed: entry refused (${result.status})`);
      return entryOf(contest, result.entry.id);
    },
    anotherEntry: async (of) => {
      const contest = expectDefined(world.contests.get(of.contestId));
      const squad = world.addSquad(contest.leagueId, 'Others');
      const result = await entries.create({ contestId: contest.id, squadId: squad.id, nameOf: () => 'Others', contestSeasonSlotIds: entrySlotIdsOf(contest) }, NO_LIMITS);
      if (result.status !== 'created') throw new Error(`seed: entry refused (${result.status})`);
      return entryOf(contest, result.entry.id);
    },
  };
}

/** Settles the entries' picks on the week's games: each pick on a game named in `wrong` as wrong, every other as right. */
async function settlePicks(w: PicksWorld, contestId: string, week: Week, picks: readonly ContestEntryRoundMatchPrediction[], wrong: readonly number[]) {
  const wrongIds = wrong.map((matchNumber) => week.game(matchNumber).id);
  await w.predictions.saveSettled({
    contestId,
    sportEventRoundMatchIds: [1, 2, 3].map((matchNumber) => week.game(matchNumber).id),
    picks: picks.map((pick) => ({
      predictionId: pick.id,
      settled: { result: wrongIds.includes(pick.sportEventRoundMatchId) ? PickOutcome.BUSTED : PickOutcome.CORRECT, points: wrongIds.includes(pick.sportEventRoundMatchId) ? 0 : 1, sportEventParticipantId: expectDefined(pick.sportEventParticipantId ?? undefined) },
    })),
  });
}

/** The entry's home-team picks on the week's games, given in the order named. */
function pickHome(w: PicksWorld, entry: Entry, week: Week, matchNumbers: readonly number[], at = AT) {
  return writePicks(w.gamePicks, {
    contestEntryId: entry.entryId,
    sportEventId: week.sportEventId,
    contestSeasonSlotId: entry.slotOf(week.sportEventId),
    at,
    saves: matchNumbers.map((matchNumber) => ({
      sportEventRoundMatchId: week.game(matchNumber).id,
      sportEventParticipantId: expectDefined(sideParticipantId(week.game(matchNumber), 2)),
      fedSeasonSeatId: null,
      sideNumber: 2,
      confidence: matchNumber,
    })),
    clearedMatchIds: [],
    slotStatus: null,
  });
}

const gameIds = (rows: ReadonlyArray<{ sportEventRoundMatchId: string }>) => rows.map((row) => row.sportEventRoundMatchId);
const byText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

describeRepositoryContract<PicksWorld>(
  'Game picks',
  { postgres: postgresWorld, inMemory: inMemoryWorld },
  (world) => {
    describe('SportEventRoundMatchRepository.findResultsBySportEvent', () => {
      it('answers the one event\'s games in game order with their results, and no other event\'s', async () => {
        const w = world();
        const week = await w.week(AT);
        await w.week(new Date(AT.getTime() + WEEK));

        const results = await w.matches.findResultsBySportEvent(week.sportEventId);

        expect(results.map((match) => match.id)).toEqual([1, 2, 3].map((n) => week.game(n).id));
        expect(results.map((match) => match.matchNumber)).toEqual([1, 2, 3]);
        expect(results.every((match) => match.games.every((game) => game.sideResults.length === 2))).toBe(true);
      });
    });

    describe('SportEventRoundMatchRepository.findResultsByGameIds', () => {
      it('answers each named game once with the match it is played in, in id order, and no game that was not named or that no match has', async () => {
        const w = world();
        const week = await w.week(AT);
        const named = [expectDefined(week.game(3).games[0]).id, expectDefined(week.game(1).games[0]).id];

        const results = await w.matches.findResultsByGameIds([...named, randomUUID(), expectDefined(named[0])]);

        expect(results.map(({ game }) => game.id)).toEqual([...named].sort(byText));
        expect(results.map(({ match, game }) => [match.id, game.sportEventRoundMatchId])).toEqual(results.map(({ game }) => [game.sportEventRoundMatchId, game.sportEventRoundMatchId]));
        expect(results.map(({ match }) => match.id)).not.toContain(week.game(2).id);
        expect(await w.matches.findResultsByGameIds([])).toEqual([]);
      });
    });

    describe('SportEventParticipantRepository.findBySportEvent', () => {
      it('answers the event\'s field rows, not another event\'s', async () => {
        const w = world();
        const week = await w.week(AT);
        const other = await w.week(new Date(AT.getTime() + WEEK));
        const playing = [1, 2, 3].flatMap((n) => [1, 2].map((side) => expectDefined(sideParticipantId(week.game(n), side))));
        const rows = await w.field.findBySportEvent(week.sportEventId);
        expect(rows.map((row) => row.id).sort(byText)).toEqual([...playing].sort(byText));
        expect(rows.map((row) => row.id)).not.toContain(sideParticipantId(other.game(1), 1));
      });
    });

    describe('SportEventParticipantRepository.countDistinctParticipants', () => {
      it('counts the teams in the events\' fields, each team once however many of the events it plays in', async () => {
        const w = world();
        const one = await w.week(AT);
        await w.week(new Date(AT.getTime() + WEEK));
        expect(await w.field.countDistinctParticipants([one.sportEventId])).toBe(6);
        expect(await w.field.countDistinctParticipants([])).toBe(0);
      });
    });

    describe('ContestEntryRoundMatchPredictionRepository.findByEntryAndEvent', () => {
      it('answers the entry\'s picks on the event in game order, not another entry\'s or another event\'s', async () => {
        const w = world();
        const week = await w.week(AT);
        const later = await w.week(new Date(AT.getTime() + WEEK));
        const entry = await w.entry([week.sportEventId, later.sportEventId]);
        const other = await w.anotherEntry(entry);
        await pickHome(w, entry, week, [3, 1, 2]);
        await pickHome(w, entry, later, [1]);
        await pickHome(w, other, week, [2]);
        expect(gameIds(await w.predictions.findByEntryAndEvent(entry.entryId, week.sportEventId))).toEqual([1, 2, 3].map((n) => week.game(n).id));
      });
    });

    describe('ContestEntryRoundMatchPredictionRepository.findPicksInSeasonSlots, joined by GamePicks.findInSeasonSlots', () => {
      it('answers the entries\' picks on the named weeks\' games alone, by entry then in game order, each with its event, week, team and what settlement saved on it', async () => {
        const w = world();
        const week = await w.week(AT);
        const later = await w.week(new Date(AT.getTime() + WEEK));
        const entry = await w.entry([week.sportEventId, later.sportEventId]);
        const other = await w.anotherEntry(entry);
        const left = await w.anotherEntry(entry);
        await pickHome(w, entry, week, [3, 1]);
        await pickHome(w, entry, later, [2]);
        await pickHome(w, other, week, [2]);
        await pickHome(w, left, week, [1]);
        const seasonSlotId = week.game(1).slot.seasonSlotId;
        const picks = await w.predictions.findByEntriesAndEvent([entry.entryId], week.sportEventId);
        await settlePicks(w, entry.contestId, week, picks, [3]);

        const answered = await w.gamePicks.findInSeasonSlots([other.entryId, entry.entryId], [seasonSlotId]);

        const wanted = new Map([[entry.entryId, [week.game(1).id, week.game(3).id]], [other.entryId, [week.game(2).id]]]);
        expect(gameIds(answered)).toEqual([entry.entryId, other.entryId].sort(byText).flatMap((id) => wanted.get(id) ?? []));
        expect(answered.every((pick) => pick.seasonSlotId === seasonSlotId && pick.sportEventId === week.sportEventId && pick.participantId !== null)).toBe(true);
        expect(answered.filter((pick) => pick.contestEntryId === entry.entryId).map((pick) => pick.settled?.result)).toEqual([PickOutcome.CORRECT, PickOutcome.BUSTED]);
        expect(await w.gamePicks.findInSeasonSlots([entry.entryId], [])).toEqual([]);
        expect(await w.gamePicks.findInSeasonSlots([], [seasonSlotId])).toEqual([]);
      });
    });

    describe('ContestEntryRoundMatchPredictionRepository.findSettledWrong, joined by GamePicks.findMissedInSettledSlots', () => {
      it('answers the picks the named contests\' settlement saved as wrong, with whose, which week and which team, and none that was right, not settled, or another contest\'s', async () => {
        const w = world();
        const week = await w.week(AT);
        const later = await w.week(new Date(AT.getTime() + WEEK));
        const entry = await w.entry([week.sportEventId, later.sportEventId]);
        const elsewhere = await w.entry([week.sportEventId]);
        await pickHome(w, entry, week, [3, 1, 2]);
        await pickHome(w, entry, later, [1]);
        await pickHome(w, elsewhere, week, [1]);
        const picks = await w.predictions.findByEntriesAndEvent([entry.entryId], week.sportEventId);
        await settlePicks(w, entry.contestId, week, picks, [3, 1]);
        await settlePicks(w, elsewhere.contestId, week, await w.predictions.findByEntriesAndEvent([elsewhere.entryId], week.sportEventId), [1]);

        const missed = await w.gamePicks.findMissedInSettledSlots([entry.contestId]);

        const rows = await w.field.findBySportEvent(week.sportEventId);
        const teamOf = (matchNumber: number) => expectDefined(rows.find((row) => row.id === sideParticipantId(week.game(matchNumber), 2))).participantId;
        const inWeek = { contestId: entry.contestId, contestEntryId: entry.entryId, seasonSlotId: week.game(1).slot.seasonSlotId };
        expect(missed).toEqual([{ ...inWeek, participantId: teamOf(1) }, { ...inWeek, participantId: teamOf(3) }]);
        expect(await w.gamePicks.findMissedInSettledSlots([])).toEqual([]);
      });
    });

    describe('ContestEntryStandingRepository.findSettledChampions', () => {
      it('answers the team and result saved on each entry\'s champion pick, by entry, leaving out an entry with none, one never decided, and another contest\'s', async () => {
        const w = world();
        const week = await w.week(AT);
        const first = await w.entry([week.sportEventId], ContestType.BRACKET);
        const [second, without, undecided] = [await w.anotherEntry(first), await w.anotherEntry(first), await w.anotherEntry(first)];
        const elsewhere = await w.entry([week.sportEventId], ContestType.BRACKET);
        for (const each of [first, second, without, undecided, elsewhere]) await pickHome(w, each, week, [3]);
        const pickOf = async (each: Entry) => expectDefined((await w.predictions.findByEntriesAndEvent([each.entryId], week.sportEventId)).at(0));
        await settlePicks(w, first.contestId, week, [await pickOf(first), await pickOf(second)], [3]);
        await settlePicks(w, elsewhere.contestId, week, [await pickOf(elsewhere)], []);
        const standing = (each: Entry, championPredictionId: string | null) => ({
          contestId: each.contestId, contestEntryId: each.entryId, position: 1, displayPosition: '1', scoredPickCount: 1, correctPickCount: 0, asOf: AT, settledAt: AT, totalScore: 0,
          survivor: null, bracket: championPredictionId === null ? null : { championPredictionId },
        });
        await w.standings.upsertMany(first.contestId, [standing(first, (await pickOf(first)).id), standing(second, (await pickOf(second)).id), standing(without, null), standing(undecided, (await pickOf(undecided)).id)]);
        await w.standings.upsertMany(elsewhere.contestId, [standing(elsewhere, (await pickOf(elsewhere)).id)]);

        const team = expectDefined(sideParticipantId(week.game(3), 2));
        expect(await w.standings.findSettledChampions(first.contestId))
          .toEqual([first.entryId, second.entryId].sort(byText).map((contestEntryId) => ({ contestEntryId, sportEventParticipantId: team, result: PickOutcome.BUSTED })));
      });
    });

    describe('ContestEntryRoundMatchPredictionRepository.findByEntriesAndEvent', () => {
      it('answers the entries\' picks on the event, entry by entry in id order, each in game order', async () => {
        const w = world();
        const week = await w.week(AT);
        const entry = await w.entry([week.sportEventId]);
        const other = await w.anotherEntry(entry);
        const left = await w.anotherEntry(entry);
        await pickHome(w, entry, week, [2, 1]);
        await pickHome(w, other, week, [3, 1]);
        await pickHome(w, left, week, [1]);
        const rows = await w.predictions.findByEntriesAndEvent([entry.entryId, other.entryId], week.sportEventId);
        const [first, second] = [entry, other].sort((a, b) => byText(a.entryId, b.entryId));
        const expected = (of: Entry, numbers: number[]) => numbers.map((n) => [of.entryId, week.game(n).id]);
        expect(rows.map((row) => [row.contestEntryId, row.sportEventRoundMatchId])).toEqual([
          ...expected(first, first === entry ? [1, 2] : [1, 3]),
          ...expected(second, second === entry ? [1, 2] : [1, 3]),
        ]);
      });
    });

    describe('ContestEntryRoundMatchPredictionRepository.findPicksInEvents, joined by GamePicks.findByEntriesAndEvents', () => {
      it('answers the entries\' picks on the events with each pick\'s event and team, entry by entry, then by round and game number across the events', async () => {
        const w = world();
        const week = await w.week(AT);
        const later = await w.week(new Date(AT.getTime() + WEEK));
        const skipped = await w.week(new Date(AT.getTime() + 2 * WEEK));
        const entry = await w.entry([week.sportEventId, later.sportEventId, skipped.sportEventId], ContestType.SURVIVOR);
        await pickHome(w, entry, later, [2]);
        await pickHome(w, entry, week, [3]);
        await pickHome(w, entry, skipped, [1]);
        const rows = await w.gamePicks.findByEntriesAndEvents([entry.entryId], [week.sportEventId, later.sportEventId]);
        expect(rows.map((row) => [row.sportEventId, row.sportEventRoundMatchId])).toEqual(
          [[later.sportEventId, later.game(2).id], [week.sportEventId, week.game(3).id]],
        );
        expect(rows.every((row) => typeof row.participantId === 'string')).toBe(true);
      });
    });

    describe('ContestEntryRoundMatchPredictionRepository.findContestsToVoid', () => {
      it('answers, in id order, the contests of the named types with a standing pick on the games', async () => {
        const w = world();
        const week = await w.week(AT);
        const pickEm = await w.entry([week.sportEventId]);
        const survivor = await w.entry([week.sportEventId], ContestType.SURVIVOR);
        const otherGame = await w.entry([week.sportEventId]);
        const voidedAlready = await w.entry([week.sportEventId]);
        for (const entry of [pickEm, survivor, voidedAlready]) await pickHome(w, entry, week, [1]);
        await pickHome(w, otherGame, week, [2]);
        await w.predictions.voidOnMatches([{ sportEventRoundMatchId: week.game(1).id, reason: PredictionVoidReason.GAME_MOVED }], [voidedAlready.contestId], AT, () => []);
        expect(await w.predictions.findContestsToVoid([week.game(1).id], [ContestType.PICK_EM, ContestType.SURVIVOR]))
          .toEqual([pickEm.contestId, survivor.contestId].sort(byText));
        expect(await w.predictions.findContestsToVoid([week.game(1).id], [ContestType.SURVIVOR])).toEqual([survivor.contestId]);
      });
    });

    describe('ContestEntryRoundMatchPredictionRepository.voidOnMatches', () => {
      it('[leaves-others] voids the standing picks on the games of the named contests only, keeping a first void, and answers each pick voided now', async () => {
        const w = world();
        const week = await w.week(AT);
        const named = await w.entry([week.sportEventId]);
        const notNamed = await w.entry([week.sportEventId]);
        await pickHome(w, named, week, [1, 2, 3]);
        await pickHome(w, notNamed, week, [1]);
        const jobsAsked: string[][] = [];
        const voided = await w.predictions.voidOnMatches(
          [{ sportEventRoundMatchId: week.game(1).id, reason: PredictionVoidReason.GAME_MOVED }, { sportEventRoundMatchId: week.game(2).id, reason: PredictionVoidReason.GAME_POSTPONED }],
          [named.contestId],
          AT,
          (contestIds) => { jobsAsked.push([...contestIds]); return []; },
        );
        expect(voided.map((pick) => [pick.contestId, pick.contestEntryId, pick.sportEventRoundMatchId]).sort((a, b) => byText(a[2] ?? '', b[2] ?? '')))
          .toEqual([1, 2].map((n) => [named.contestId, named.entryId, week.game(n).id]).sort((a, b) => byText(a[2] ?? '', b[2] ?? '')));
        expect(jobsAsked).toEqual([[named.contestId]]);
        const picks = await w.predictions.findByEntryAndEvent(named.entryId, week.sportEventId);
        expect(picks.map((pick) => pick.void?.reason ?? null)).toEqual([PredictionVoidReason.GAME_MOVED, PredictionVoidReason.GAME_POSTPONED, null]);
        expect((await w.predictions.findByEntryAndEvent(notNamed.entryId, week.sportEventId))[0]?.void).toBeNull();
        expect(await w.predictions.voidOnMatches([{ sportEventRoundMatchId: week.game(1).id, reason: PredictionVoidReason.GAME_POSTPONED }], [named.contestId], AT, () => [])).toEqual([]);
      });
    });

    describe('ContestEntryRoundMatchPredictionRepository.lockForChange and writeChange, by GamePicks.save', () => {
      it('[leaves-others] ContestEntryRoundMatchPredictionRepository.writeChange replaces the entry\'s pick on a game saved again, clears the games named and sets the week\'s status, leaving another entry\'s picks', async () => {
        const w = world();
        const week = await w.week(AT);
        const entry = await w.entry([week.sportEventId]);
        const other = await w.anotherEntry(entry);
        await pickHome(w, entry, week, [1, 2]);
        await pickHome(w, other, week, [2]);
        const later = new Date(AT.getTime() + HOUR);
        const result = await w.gamePicks.save({
          contestEntryId: entry.entryId,
          sportEventId: week.sportEventId,
          contestSeasonSlotId: entry.slotOf(week.sportEventId),
          at: later,
          decide: (locked) => {
            expect(gameIds(locked.predictions)).toEqual([week.game(1).id, week.game(2).id]);
            return {
              saves: [{ sportEventRoundMatchId: week.game(1).id, sportEventParticipantId: expectDefined(sideParticipantId(week.game(1), 1)), fedSeasonSeatId: null, sideNumber: 1, confidence: 5 }],
              clearedMatchIds: [week.game(2).id],
              slotStatus: contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED),
            };
          },
        });
        expect(result.week.predictions.map((pick) => [pick.sportEventRoundMatchId, pick.confidence, pick.pickedAt])).toEqual([[week.game(1).id, 5, later]]);
        expect(result.week.slot?.status).toBe(ContestEntryStatus.SUBMITTED);
        expect(gameIds(await w.predictions.findByEntryAndEvent(other.entryId, week.sportEventId))).toEqual([week.game(2).id]);
      });

      it('writes nothing when the decision is no change, answering the week as it stands', async () => {
        const w = world();
        const week = await w.week(AT);
        const entry = await w.entry([week.sportEventId]);
        await pickHome(w, entry, week, [3]);
        const result = await w.gamePicks.save({ contestEntryId: entry.entryId, sportEventId: week.sportEventId, contestSeasonSlotId: entry.slotOf(week.sportEventId), at: AT, decide: () => null });
        expect([result.written, gameIds(result.week.predictions), result.week.slot?.status]).toEqual([null, [week.game(3).id], ContestEntryStatus.DRAFT]);
      });
    });
  },
);

// Against Postgres only: the in-memory world plays no opened leaderboard row (#4096).
it('ContestEntryStandingRepository.findSettledChampionOfEntry answers the team and result saved on the entry\'s champion pick, not another entry\'s, and none for an entry whose pick was never decided', async () => {
  const w = await postgresWorld();
  const week = await w.week(AT);
  const mine = await w.entry([week.sportEventId], ContestType.BRACKET);
  const [other, undecided] = [await w.anotherEntry(mine), await w.anotherEntry(mine)];
  for (const each of [mine, other, undecided]) await pickHome(w, each, week, [3]);
  const pickOf = async (each: Entry) => expectDefined((await w.predictions.findByEntriesAndEvent([each.entryId], week.sportEventId)).at(0));
  await settlePicks(w, mine.contestId, week, [await pickOf(mine), await pickOf(other)], [3]);
  await w.standings.upsertMany(mine.contestId, await Promise.all([mine, other, undecided].map(async (each) => ({
    contestId: each.contestId, contestEntryId: each.entryId, position: 1, displayPosition: '1', scoredPickCount: 1, correctPickCount: 0, asOf: AT, settledAt: AT, totalScore: 0,
    survivor: null, bracket: { championPredictionId: (await pickOf(each)).id },
  }))));
  const standings = integrationOwners().contests.contestEntryStandings;

  expect(await standings.findSettledChampionOfEntry(mine.entryId))
    .toEqual({ contestEntryId: mine.entryId, sportEventParticipantId: expectDefined(sideParticipantId(week.game(3), 2)), result: PickOutcome.BUSTED });
  expect(await standings.findSettledChampionOfEntry(undecided.entryId)).toBeNull();
});
