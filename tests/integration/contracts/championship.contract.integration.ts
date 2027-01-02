/**
 * What the league championship and the history read: the same cases against the owners' Postgres
 * readers (the championship's finishes, the contests' final contests and years, the sport catalog's
 * Seasons, and `TrophyContests`, which joins them) and the in-memory fake the championship and
 * history service tests use for all of them (rules/testing-rules.md §2 *In-memory fakes*).
 */
import { randomUUID } from 'node:crypto';
import type { ChampionshipSeasonReader, ContestFinishRepository, ContestYearReader } from '@poolmaster/shared/db';
import { ContestStatus, ContestType, TemplateCoverageMode, type ContestSquadFinish } from '@poolmaster/shared/domain';
import type { TrophyContests } from '../../../packages/core-api/src/modules/championship/trophy-contests';
import { anySeason } from '../../support/contest-rows';
import { writeSquadFinishes } from '../../support/settled-standings';
import { templateRulesConfigurationId } from '../../support/rules-configuration';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';
import { buildHistoryContest, InMemoryChampionship } from '../../support/in-memory-championship';
import { asWriteRouteCalls, cleanupTestData, getPrisma, integrationAdapters, integrationOwners, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { describeRepositoryContract } from '../repository-contract';
import { seedLeague } from './postgres-rows';
import { withTypeDefinition } from '../../support/contest-type-definitions';

interface ContestSeed {
  championshipYear: number;
  status?: ContestStatus;
  /** When it ended; null for a contest with no end. */
  endsAt?: Date | null;
  settledAt?: Date;
  /** A squares contest, which history works nothing out from; tiered when left out. */
  squares?: boolean;
  /** Its name, for a case that orders by it; one of its own when left out. */
  name?: string;
  inOtherLeague?: boolean;
  /** Each squad's place in it, for a contest that is a run of a perpetual trophy; one that earns none when left out. */
  trophyPlaces?: ReadonlyArray<readonly [squadId: string, place: number]>;
}

interface ChampionshipWorld {
  finishes: ContestFinishRepository;
  contests: InMemoryChampionship['contests'];
  contestYears: Pick<ContestYearReader, 'countToGo'>;
  seasons: Pick<ChampionshipSeasonReader, 'findIdentities'>;
  trophies: Pick<TrophyContests, 'readHistoryContests' | 'readSquadTrophyRuns' | 'readTrophyRuns'>;
  leagueId: string;
  otherLeagueId: string;
  contest(seed: ContestSeed): Promise<string>;
  squad(): Promise<string>;
  entry(contestId: string, squadId: string): Promise<void>;
}

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** By id: the reads answer in no order of their own. */
const byId = (left: string, right: string) => left.localeCompare(right);

const at = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

function finish(world: ChampionshipWorld, contestId: string, squadId: string, place: number, championshipYear = 2026): ContestSquadFinish {
  return { leagueId: world.leagueId, championshipYear, squadId, contestId, place, tiedCount: 1, rankedEntryCount: 3 };
}

async function postgresWorld(): Promise<ChampionshipWorld> {
  const prisma = getPrisma();
  const owners = integrationOwners();
  const { leagueId, commissionerId } = await seedLeague('Championship Contract');
  const { leagueId: otherLeagueId } = await seedLeague('Championship Contract Other');
  return {
    finishes: asWriteRouteCalls(owners.championship.contestFinishes),
    contests: owners.contests.finalContests,
    contestYears: owners.contests.contestYears,
    seasons: owners.sportCatalog.championshipSeasons,
    trophies: integrationAdapters().trophyContests,
    leagueId,
    otherLeagueId,
    contest: async (seed) => {
      const contest = await prisma.contest.create({
        data: {
          leagueId: seed.inOtherLeague ? otherLeagueId : leagueId,
          ...(await anySeason(prisma, seed.championshipYear)),
          name: seed.name ?? `Championship Contract ${randomUUID().slice(0, 8)}`,
          status: seed.status ?? ContestStatus.COMPLETED,
          contestType: seed.squares ? ContestType.SQUARES : ContestType.TIERED,
          endsAt: seed.endsAt === undefined ? at(`${String(seed.championshipYear)}-06-01`) : seed.endsAt,
          settledAt: seed.settledAt ?? null,
        },
        select: { id: true, leagueId: true },
      });
      if (seed.trophyPlaces) {
        // A contest over more than one slot is a run of its setup's trophy whatever slots it covers.
        const { id: templateId } = await prisma.contestConfigTemplate.findFirstOrThrow({ where: { contestType: ContestType.TIERED, coverageMode: { not: TemplateCoverageMode.ONE_SLOT } }, orderBy: { id: 'asc' }, select: { id: true } });
        await prisma.contestConfiguration.create({ data: { contestId: contest.id, templateId, scoringConfigurationId: await templateScoringConfigurationId(prisma, templateId), rulesConfigurationId: await templateRulesConfigurationId(prisma, templateId) } });
        await writeSquadFinishes(prisma, contest.id, seed.trophyPlaces.map(([squadId, place]) => ({ leagueId: contest.leagueId, championshipYear: seed.championshipYear, contestId: contest.id, squadId, place, tiedCount: 1, rankedEntryCount: 3 })));
      }
      return contest.id;
    },
    squad: async () => (await prisma.squad.create({ data: { leagueId, name: `Contract Squad ${randomUUID().slice(0, 8)}`, createdBy: commissionerId }, select: { id: true } })).id,
    entry: async (contestId, squadId) => {
      const count = await prisma.contestEntry.count({ where: { contestId, squadId } });
      await prisma.contestEntry.create({ data: { contestId, squadId, entryNumber: count + 1, name: `Entry ${String(count + 1)}` } });
    },
  };
}

function inMemoryWorld(): ChampionshipWorld {
  const championship = new InMemoryChampionship();
  const leagueId = randomUUID();
  const otherLeagueId = randomUUID();
  return {
    finishes: championship,
    contests: championship.contests,
    contestYears: championship.contestYears,
    seasons: championship.seasons,
    trophies: championship.trophies,
    leagueId,
    otherLeagueId,
    contest: async (seed) => {
      const id = randomUUID();
      const league = seed.inOtherLeague ? otherLeagueId : leagueId;
      const completedAt = seed.endsAt === undefined ? at(`${String(seed.championshipYear)}-06-01`) : seed.endsAt;
      championship.finalContests.push({
        leagueId: league,
        status: seed.status ?? ContestStatus.COMPLETED,
        contest: withTypeDefinition({ id, name: seed.name ?? id, contestType: seed.squares ? ContestType.SQUARES : ContestType.TIERED, sportLeagueName: 'Fixture Tour', completedAt, championshipYear: seed.championshipYear }),
      });
      if (seed.status === ContestStatus.OPEN || seed.status === ContestStatus.ACTIVE) {
        if (!seed.inOtherLeague) championship.unfinishedContests.set(seed.championshipYear, (championship.unfinishedContests.get(seed.championshipYear) ?? 0) + 1);
      }
      if (!seed.squares) {
        championship.historyContests.push({
          leagueId: league,
          status: seed.status ?? ContestStatus.COMPLETED,
          contest: buildHistoryContest(id, seed.championshipYear, seed.trophyPlaces ?? [], { completedAt, ...(seed.settledAt && { settledAt: seed.settledAt }), ...(!seed.trophyPlaces && { trophy: null }) }),
        });
      }
      if (seed.settledAt) championship.contestSettledAt.set(id, seed.settledAt);
      return id;
    },
    squad: async () => randomUUID(),
    entry: async (contestId, squadId) => {
      championship.entrySquads.push({ contestId, squadId });
    },
  };
}

describeRepositoryContract<ChampionshipWorld>(
  'ContestFinishRepository, FinalContestReader and the readers beside them',
  { postgres: postgresWorld, inMemory: inMemoryWorld },
  (world) => {
    describe('ContestFinishRepository.replaceContestFinishes', () => {
      it('[leaves-others] replaces the contest\'s own finishes and leaves another contest\'s', async () => {
        const w = world();
        const masters = await w.contest({ championshipYear: 2026, settledAt: at('2026-04-15') });
        const open = await w.contest({ championshipYear: 2026, settledAt: at('2026-06-20') });
        const [eagles, birdies] = [await w.squad(), await w.squad()];
        await w.finishes.replaceContestFinishes(open, [finish(w, open, eagles, 1)]);
        await w.finishes.replaceContestFinishes(masters, [finish(w, masters, eagles, 1), finish(w, masters, birdies, 2)]);
        expect(await w.finishes.replaceContestFinishes(masters, [finish(w, masters, birdies, 1)])).toBe(1);
        expect((await w.finishes.findByLeagueYear(w.leagueId, 2026)).map((row) => `${row.contestId} ${row.squadId} ${String(row.place)}`).sort(byId)).toEqual([`${masters} ${birdies} 1`, `${open} ${eagles} 1`].sort(byId));
      });
    });

    describe('ContestFinishRepository.findOfOpenYears', () => {
      it('answers the league\'s finishes of every year but the closed ones named, none of another league', async () => {
        const w = world();
        const squad = await w.squad();
        for (const [year, settledAt] of [[2026, '2026-08-01'], [2025, '2025-04-01'], [2024, '2024-04-01']] as const) {
          const contest = await w.contest({ championshipYear: year, settledAt: at(settledAt) });
          await w.finishes.replaceContestFinishes(contest, [finish(w, contest, squad, 1, year)]);
        }
        const yearsOf = async (closedYears: number[], leagueId = w.leagueId) => (await w.finishes.findOfOpenYears(leagueId, closedYears)).map((row) => row.championshipYear).sort((left, right) => left - right);
        expect(await yearsOf([2025])).toEqual([2024, 2026]);
        expect(await yearsOf([])).toEqual([2024, 2025, 2026]);
        expect(await yearsOf([], w.otherLeagueId)).toEqual([]);
      });
    });

    describe('ContestFinishRepository.findWinnersAndSquadFinishes', () => {
      /** Two contests of different years with a shared 1st in one, and a third a caller does not name. */
      async function threeContests(w: ChampionshipWorld) {
        const [shared, single, unnamed] = [
          await w.contest({ championshipYear: 2026, settledAt: at('2026-08-01') }), await w.contest({ championshipYear: 2025, settledAt: at('2025-04-01') }),
          await w.contest({ championshipYear: 2026, settledAt: at('2026-05-01') }),
        ];
        const [eagles, birdies, bogeys] = [await w.squad(), await w.squad(), await w.squad()];
        await w.finishes.replaceContestFinishes(shared, [finish(w, shared, eagles, 1), finish(w, shared, birdies, 1), finish(w, shared, bogeys, 3)]);
        await w.finishes.replaceContestFinishes(single, [finish(w, single, birdies, 1, 2025), finish(w, single, eagles, 2, 2025), finish(w, single, bogeys, 3, 2025)]);
        await w.finishes.replaceContestFinishes(unnamed, [finish(w, unnamed, bogeys, 1)]);
        return { shared, single, eagles, birdies, bogeys };
      }
      const rowsOf = (rows: ReadonlyArray<{ contestId: string; squadId: string; place: number }>) => rows.map((row) => `${row.contestId} ${row.squadId} ${String(row.place)}`).sort(byId);

      it('[winners-alone] answers every 1st place in the contests named, of any year, each with its field, no other place and none of a contest not named', async () => {
        const w = world();
        const { shared, single, eagles, birdies } = await threeContests(w);
        const rows = await w.finishes.findWinnersAndSquadFinishes([shared, single], null);
        expect(rowsOf(rows)).toEqual(rowsOf([{ contestId: shared, squadId: eagles, place: 1 }, { contestId: shared, squadId: birdies, place: 1 }, { contestId: single, squadId: birdies, place: 1 }]));
        expect(rows.find((row) => row.contestId === single)).toMatchObject({ rankedEntryCount: 3 });
        expect(await w.finishes.findWinnersAndSquadFinishes([], null)).toEqual([]);
      });

      it('[with-a-squad] answers the squad\'s own finish beside the 1st places, once where it won, and no other squad\'s', async () => {
        const w = world();
        const { shared, single, eagles, birdies } = await threeContests(w);
        expect(rowsOf(await w.finishes.findWinnersAndSquadFinishes([shared, single], eagles))).toEqual(rowsOf([
          { contestId: shared, squadId: eagles, place: 1 }, { contestId: shared, squadId: birdies, place: 1 },
          { contestId: single, squadId: birdies, place: 1 }, { contestId: single, squadId: eagles, place: 2 },
        ]));
      });
    });

    describe('ContestFinishRepository.findByLeagueYear', () => {
      it('answers the year\'s finishes and not another year\'s or another league\'s', async () => {
        const w = world();
        const thisYear = await w.contest({ championshipYear: 2026, settledAt: at('2026-04-01') });
        const lastYear = await w.contest({ championshipYear: 2025, settledAt: at('2025-04-01') });
        const squad = await w.squad();
        await w.finishes.replaceContestFinishes(thisYear, [finish(w, thisYear, squad, 1)]);
        await w.finishes.replaceContestFinishes(lastYear, [finish(w, lastYear, squad, 1, 2025)]);
        expect((await w.finishes.findByLeagueYear(w.leagueId, 2026)).map((row) => row.contestId)).toEqual([thisYear]);
        expect(await w.finishes.findByLeagueYear(w.otherLeagueId, 2026)).toEqual([]);
      });
    });

    describe('FinalContestReader.findOfYear', () => {
      it('answers the league\'s completed contests of the year, squares too, not a live one, another year\'s or another league\'s', async () => {
        const w = world();
        const done = await w.contest({ championshipYear: 2026 });
        const squares = await w.contest({ championshipYear: 2026, squares: true });
        await w.contest({ championshipYear: 2026, status: ContestStatus.ACTIVE, endsAt: null });
        await w.contest({ championshipYear: 2025 });
        await w.contest({ championshipYear: 2026, inOtherLeague: true });
        expect((await w.contests.findOfYear(w.leagueId, 2026)).map((contest) => contest.id).sort(byId)).toEqual([done, squares].sort(byId));
      });
    });

    describe('FinalContestReader.findWithEntryCountsOfYear', () => {
      it('answers the year\'s completed contests with how many entries each had, dated by their end or else when they settled, not a live one, another year\'s or another league\'s', async () => {
        const w = world();
        const [ann, bo] = [await w.squad(), await w.squad()];
        const placed = await w.contest({ championshipYear: 2026, name: 'Masters pool', settledAt: at('2026-06-02') });
        await w.finishes.replaceContestFinishes(placed, [{ ...finish(w, placed, ann, 1), tiedCount: 2 }, { ...finish(w, placed, bo, 1), tiedCount: 2 }]);
        await w.entry(placed, ann);
        await w.entry(placed, bo);
        const squares = await w.contest({ championshipYear: 2026, name: 'Squares', squares: true, endsAt: null, settledAt: at('2026-02-09') });
        await w.entry(squares, ann);
        await w.contest({ championshipYear: 2026, status: ContestStatus.ACTIVE, endsAt: null });
        await w.contest({ championshipYear: 2025 });
        await w.contest({ championshipYear: 2026, inOtherLeague: true });

        const contests = await w.contests.findWithEntryCountsOfYear(w.leagueId, 2026);

        expect([...contests].sort((left, right) => left.name.localeCompare(right.name)).map(({ sportLeagueSeasonId: _sportLeagueSeasonId, ...contest }) => contest)).toEqual([
          withTypeDefinition({ id: placed, name: 'Masters pool', contestType: ContestType.TIERED, completedAt: at('2026-06-01'), championshipYear: 2026, entryCount: 2 }),
          withTypeDefinition({ id: squares, name: 'Squares', contestType: ContestType.SQUARES, completedAt: at('2026-02-09'), championshipYear: 2026, entryCount: 1 }),
        ]);
        // How many a contest ranked is its finishes' to say, and what its Season is called the sport catalog's.
        expect(await w.finishes.findRankedEntryCounts([placed, squares])).toEqual(new Map([[placed, 3]]));
        const seasonIds = [...new Set(contests.map((contest) => contest.sportLeagueSeasonId))];
        expect([...(await w.seasons.findIdentities(seasonIds)).values()].map((season) => [season.championshipYear, season.sportLeagueName.length > 0])).toEqual(seasonIds.map(() => [2026, true]));
      });
    });

    /** Two contests of 2026 the first squad placed 1st and 3rd in and one of 2025 it won; the second squad won one of 2026. */
    async function placedContests(w: ChampionshipWorld) {
      const [eagles, birdies] = [await w.squad(), await w.squad()];
      const won = await w.contest({ championshipYear: 2026, settledAt: at('2026-04-01') });
      const third = await w.contest({ championshipYear: 2026, settledAt: at('2026-05-01') });
      const lastYear = await w.contest({ championshipYear: 2025, settledAt: at('2025-05-01') });
      await w.contest({ championshipYear: 2026 });
      await w.finishes.replaceContestFinishes(won, [finish(w, won, eagles, 1)]);
      await w.finishes.replaceContestFinishes(third, [finish(w, third, birdies, 1), finish(w, third, eagles, 3)]);
      await w.finishes.replaceContestFinishes(lastYear, [finish(w, lastYear, eagles, 1, 2025)]);
      return { eagles, won, third };
    }

    describe('FinalContestReader.findPlacedIn', () => {
      it('[every-place] answers the year\'s contests the squad placed in, not one it did not, another year\'s or another league\'s', async () => {
        const w = world();
        const { eagles, won, third } = await placedContests(w);
        expect((await w.contests.findPlacedIn(w.leagueId, 2026, eagles, null)).map((contest) => contest.id).sort(byId)).toEqual([won, third].sort(byId));
        expect(await w.contests.findPlacedIn(w.otherLeagueId, 2026, eagles, null)).toEqual([]);
      });

      it('[one-place] answers only the year\'s contests the squad finished in that place, not one another squad did', async () => {
        const w = world();
        const { eagles, won, third } = await placedContests(w);
        expect((await w.contests.findPlacedIn(w.leagueId, 2026, eagles, 1)).map((contest) => contest.id)).toEqual([won]);
        expect((await w.contests.findPlacedIn(w.leagueId, 2026, eagles, 3)).map((contest) => contest.id)).toEqual([third]);
        expect(await w.contests.findPlacedIn(w.leagueId, 2026, eagles, 2)).toEqual([]);
      });
    });

    describe('FinalContestReader.findEntered', () => {
      it('answers each completed contest of the year the squad entered once however many entries it has, not one only another squad entered, a live one, another year\'s or another league\'s', async () => {
        const w = world();
        const [twice, others, live, lastYear] = [
          await w.contest({ championshipYear: 2026 }), await w.contest({ championshipYear: 2026 }),
          await w.contest({ championshipYear: 2026, status: ContestStatus.ACTIVE, endsAt: null }), await w.contest({ championshipYear: 2025 }),
        ];
        const [eagles, birdies] = [await w.squad(), await w.squad()];
        for (const contest of [twice, twice, live, lastYear]) await w.entry(contest, eagles);
        await w.entry(others, birdies);
        expect((await w.contests.findEntered(w.leagueId, 2026, eagles)).map((contest) => contest.id)).toEqual([twice]);
        expect(await w.contests.findEntered(w.otherLeagueId, 2026, eagles)).toEqual([]);
      });
    });

    describe('FinalContestReader.findLatestEntered', () => {
      it('answers the newest contests of the year the squad entered up to the limit, the last settled first and level ones by name, one with no settled time last, none of another squad, a live one, another year or another league', async () => {
        const w = world();
        const [eagles, birdies] = [await w.squad(), await w.squad()];
        const contest = async (name: string, settledAt: string | undefined, overrides: Partial<ContestSeed> = {}, squadId = eagles) => {
          const id = await w.contest({ championshipYear: 2026, name, ...(settledAt !== undefined && { settledAt: at(settledAt) }), ...overrides });
          await w.entry(id, squadId);
          return id;
        };
        const oldest = await contest('Alpha', '2026-02-01');
        const levelB = await contest('Bravo', '2026-04-01');
        const newest = await contest('Zulu', '2026-06-01');
        const levelA = await contest('Able', '2026-04-01');
        const undated = await contest('Aardvark', undefined);
        await contest('Theirs', '2026-07-01', {}, birdies);
        await contest('Live', undefined, { status: ContestStatus.ACTIVE, endsAt: null });
        await contest('Last year', '2026-07-02', { championshipYear: 2025 });
        const latest = async (limit: number, leagueId = w.leagueId) => (await w.contests.findLatestEntered(leagueId, 2026, eagles, limit)).map((row) => row.id);
        expect(await latest(3)).toEqual([newest, levelA, levelB]);
        expect(await latest(10)).toEqual([newest, levelA, levelB, oldest, undated]);
        expect(await latest(10, w.otherLeagueId)).toEqual([]);
      });
    });

    describe('FinalContestReader.findFinalSince', () => {
      it('answers the league\'s contests of every year but the closed ones that went final at or after the moment, dating one with no end by its settlement, not a live one or another league\'s', async () => {
        const w = world();
        const lastYear = await w.contest({ championshipYear: 2025, endsAt: at('2026-07-01') });
        const thisYear = await w.contest({ championshipYear: 2026, endsAt: null, settledAt: at('2026-07-02') });
        await w.contest({ championshipYear: 2026, endsAt: at('2026-05-01') });
        await w.contest({ championshipYear: 2026, status: ContestStatus.ACTIVE, endsAt: null });
        await w.contest({ championshipYear: 2026, endsAt: at('2026-07-01'), inOtherLeague: true });
        const found = await w.contests.findFinalSince(w.leagueId, at('2026-06-01'), []);
        expect(found.map((contest) => [contest.id, contest.championshipYear]).sort(([left], [right]) => String(left).localeCompare(String(right))))
          .toEqual([[lastYear, 2025], [thisYear, 2026]].sort(([left], [right]) => String(left).localeCompare(String(right))));
        expect((await w.contests.findFinalSince(w.leagueId, at('2026-06-01'), [2025])).map((contest) => contest.id)).toEqual([thisYear]);
      });
    });

    describe('FinalContestReader.findFinalYears', () => {
      it('answers each year with a completed contest once, newest first, not a closed one named, one with only live contests or another league\'s', async () => {
        const w = world();
        for (const championshipYear of [2023, 2025, 2025, 2024]) await w.contest({ championshipYear });
        await w.contest({ championshipYear: 2026, status: ContestStatus.ACTIVE, endsAt: null });
        await w.contest({ championshipYear: 2022, inOtherLeague: true });
        expect(await w.contests.findFinalYears(w.leagueId, [2024])).toEqual([2025, 2023]);
        expect(await w.contests.findFinalYears(w.otherLeagueId, [])).toEqual([2022]);
      });
    });

    describe('FinalContestReader.countEntries', () => {
      it('counts each named contest\'s entries, leaving out a contest with none and one not named', async () => {
        const w = world();
        const [busy, empty, unnamed] = [await w.contest({ championshipYear: 2026 }), await w.contest({ championshipYear: 2026 }), await w.contest({ championshipYear: 2026 })];
        const [eagles, birdies] = [await w.squad(), await w.squad()];
        await w.entry(busy, eagles);
        await w.entry(busy, eagles);
        await w.entry(busy, birdies);
        await w.entry(unnamed, eagles);
        expect(await w.contests.countEntries([busy, empty])).toEqual(new Map([[busy, 3]]));
      });
    });

    describe('TrophyContests.readHistoryContests', () => {
      it('answers the league\'s completed contests of every year but the closed ones named in the order they settled, not squares, a live one or another league\'s', async () => {
        const w = world();
        const late = await w.contest({ championshipYear: 2026, settledAt: at('2026-08-01') });
        const early = await w.contest({ championshipYear: 2025, settledAt: at('2025-04-01') });
        const closed = await w.contest({ championshipYear: 2024, settledAt: at('2024-04-01') });
        await w.contest({ championshipYear: 2026, settledAt: at('2026-02-10'), squares: true });
        await w.contest({ championshipYear: 2026, status: ContestStatus.ACTIVE, endsAt: null });
        await w.contest({ championshipYear: 2026, settledAt: at('2026-05-01'), inOtherLeague: true });
        expect((await w.trophies.readHistoryContests(w.leagueId, [2024])).map((contest) => [contest.id, contest.contestId, contest.season.championshipYear])).toEqual([[early, early, 2025], [late, late, 2026]]);
        expect((await w.trophies.readHistoryContests(w.leagueId, [])).map((contest) => contest.id)).toEqual([closed, early, late]);
      });
    });

    describe('TrophyContests.readTrophyRuns', () => {
      it('answers each trophy\'s runs in the order they settled with its 1st places alone, one nobody placed in still there, and none of a closed year, a live contest, one that earns no trophy or another league', async () => {
        const w = world();
        const [ann, bo] = [await w.squad(), await w.squad()].sort() as [string, string];
        const shared = await w.contest({ championshipYear: 2026, settledAt: at('2026-08-01'), trophyPlaces: [[bo, 1], [ann, 1]] });
        const won = await w.contest({ championshipYear: 2025, settledAt: at('2025-04-01'), trophyPlaces: [[ann, 1], [bo, 2]] });
        const unplaced = await w.contest({ championshipYear: 2026, settledAt: at('2026-05-01'), trophyPlaces: [] });
        const closed = await w.contest({ championshipYear: 2024, settledAt: at('2024-04-01'), trophyPlaces: [[bo, 1]] });
        await w.contest({ championshipYear: 2026, settledAt: at('2026-03-01') });
        await w.contest({ championshipYear: 2026, status: ContestStatus.ACTIVE, endsAt: null, trophyPlaces: [] });
        await w.contest({ championshipYear: 2026, settledAt: at('2026-06-01'), inOtherLeague: true, trophyPlaces: [] });
        const runs = async (closedYears: number[]) => (await w.trophies.readTrophyRuns(w.leagueId, closedYears)).map((run) => [run.id, run.season.championshipYear, run.winnerSquadIds]);

        expect(await runs([2024])).toEqual([[won, 2025, [ann]], [unplaced, 2026, []], [shared, 2026, [ann, bo]]]);
        expect((await runs([])).at(0)).toEqual([closed, 2024, [bo]]);
      });
    });

    describe('TrophyContests.readSquadTrophyRuns', () => {
      it('answers each trophy\'s runs in the order they settled with who won it, the one squad\'s finish and the entries ranked, no finish in a run it missed or nobody placed in, and no run of a closed year, a live contest, one that earns no trophy or another league', async () => {
        const w = world();
        const [ann, bo, cy] = [await w.squad(), await w.squad(), await w.squad()];
        const second = await w.contest({ championshipYear: 2026, settledAt: at('2026-08-01'), trophyPlaces: [[bo, 1], [ann, 2], [cy, 3]] });
        const missed = await w.contest({ championshipYear: 2025, settledAt: at('2025-04-01'), trophyPlaces: [[bo, 1], [cy, 2], [await w.squad(), 3]] });
        const unplaced = await w.contest({ championshipYear: 2026, settledAt: at('2026-05-01'), trophyPlaces: [] });
        const closed = await w.contest({ championshipYear: 2024, settledAt: at('2024-04-01'), trophyPlaces: [[ann, 1], [bo, 2], [cy, 3]] });
        await w.contest({ championshipYear: 2026, settledAt: at('2026-03-01') });
        await w.contest({ championshipYear: 2026, status: ContestStatus.ACTIVE, endsAt: null, trophyPlaces: [] });
        await w.contest({ championshipYear: 2026, settledAt: at('2026-06-01'), inOtherLeague: true, trophyPlaces: [] });
        const runs = async (closedYears: number[]) => (await w.trophies.readSquadTrophyRuns(w.leagueId, ann, closedYears))
          .map((run) => [run.id, run.contestId, run.season.championshipYear, run.winnerSquadIds, run.rankedEntryCount, run.squadFinish]);

        expect(await runs([2024])).toEqual([[missed, missed, 2025, [bo], 3, null], [unplaced, unplaced, 2026, [], 0, null], [second, second, 2026, [bo], 3, { place: 2, tiedCount: 1 }]]);
        expect((await runs([])).at(0)).toEqual([closed, closed, 2024, [ann], 3, { place: 1, tiedCount: 1 }]);
      });
    });

    describe('ContestFinishRepository.findOfContests', () => {
      it('answers every finish of the contests named, best place first and level ones by squad, none of a contest not named, and none for no contest', async () => {
        const w = world();
        const [masters, open] = [await w.contest({ championshipYear: 2026, settledAt: at('2026-04-01') }), await w.contest({ championshipYear: 2026, settledAt: at('2026-05-01') })];
        const [ann, bo, cy] = [await w.squad(), await w.squad(), await w.squad()].sort() as [string, string, string];
        await w.finishes.replaceContestFinishes(masters, [finish(w, masters, cy, 1), finish(w, masters, bo, 2), finish(w, masters, ann, 2)]);
        await w.finishes.replaceContestFinishes(open, [finish(w, open, ann, 1)]);
        expect(await w.finishes.findOfContests([masters])).toEqual([finish(w, masters, cy, 1), finish(w, masters, ann, 2), finish(w, masters, bo, 2)]);
        expect(await w.finishes.findOfContests([])).toEqual([]);
      });
    });

    describe('ContestFinishRepository.findRankedEntryCounts', () => {
      it('answers how many entries each contest named ranked, leaving out one nobody placed in and one not named', async () => {
        const w = world();
        const [placed, empty, unnamed] = [await w.contest({ championshipYear: 2026, settledAt: at('2026-04-01') }), await w.contest({ championshipYear: 2026 }), await w.contest({ championshipYear: 2026, settledAt: at('2026-05-01') })];
        const [ann, bo] = [await w.squad(), await w.squad()];
        await w.finishes.replaceContestFinishes(placed, [finish(w, placed, ann, 1), finish(w, placed, bo, 2)]);
        await w.finishes.replaceContestFinishes(unnamed, [finish(w, unnamed, ann, 1)]);
        expect(await w.finishes.findRankedEntryCounts([placed, empty])).toEqual(new Map([[placed, 3]]));
        expect(await w.finishes.findRankedEntryCounts([])).toEqual(new Map());
      });
    });

    describe('FinalContestReader.findSettledTimes', () => {
      it('answers when each contest named settled, leaving out one deleted since and one not named, and throws for one with no settled time', async () => {
        const w = world();
        const settled = await w.contest({ championshipYear: 2026, settledAt: at('2026-04-01') });
        const live = await w.contest({ championshipYear: 2026, status: ContestStatus.ACTIVE, endsAt: null });
        await w.contest({ championshipYear: 2026, settledAt: at('2026-05-01') });
        expect(await w.contests.findSettledTimes([settled, randomUUID()])).toEqual(new Map([[settled, at('2026-04-01')]]));
        await expect(w.contests.findSettledTimes([settled, live])).rejects.toThrow(`Contest ${live} has squad finishes but no settled time.`);
      });
    });

    describe('ChampionshipSeasonReader.findIdentities', () => {
      it('answers each Season named by its id, with its year and sports league, leaving out an id with no Season', async () => {
        const w = world();
        await w.contest({ championshipYear: 2026 });
        await w.contest({ championshipYear: 2025 });
        const [season] = (await w.contests.findOfYear(w.leagueId, 2026)).map((contest) => contest.sportLeagueSeasonId) as [string];
        const identities = await w.seasons.findIdentities([season, randomUUID()]);
        expect([...identities.keys()]).toEqual([season]);
        expect(identities.get(season)).toMatchObject({ id: season, championshipYear: 2026 });
      });
    });

    describe('ContestYearReader.countToGo', () => {
      it('counts the league\'s open and live contests of the years named, by year, leaving out a final one, a draft, a year not named and another league\'s', async () => {
        const w = world();
        await w.contest({ championshipYear: 2026, status: ContestStatus.OPEN, endsAt: null });
        await w.contest({ championshipYear: 2026, status: ContestStatus.ACTIVE, endsAt: null });
        await w.contest({ championshipYear: 2026 });
        await w.contest({ championshipYear: 2026, status: ContestStatus.DRAFT, endsAt: null });
        await w.contest({ championshipYear: 2025, status: ContestStatus.ACTIVE, endsAt: null });
        await w.contest({ championshipYear: 2026, status: ContestStatus.ACTIVE, endsAt: null, inOtherLeague: true });
        expect(await w.contestYears.countToGo(w.leagueId, [2026, 2024])).toEqual(new Map([[2026, 2]]));
        expect(await w.contestYears.countToGo(w.leagueId, [])).toEqual(new Map());
      });
    });
  },
);
