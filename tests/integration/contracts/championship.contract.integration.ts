/**
 * The league championship's contract: the same cases against PrismaChampionshipRepository and the
 * in-memory fake the championship and history service tests use (rules/testing-rules.md §2
 * *In-memory fakes*).
 */
import { randomUUID } from 'node:crypto';
import type { ChampionshipRepository, LeagueChampionshipYearRepository } from '@poolmaster/shared/db';
import { ContestStatus, ContestType, type ContestSquadFinish } from '@poolmaster/shared/domain';
import { PrismaChampionshipRepository } from '../../../packages/core-api/src/adapters/prisma-championship-repository';
import { PrismaLeagueChampionshipYearRepository } from '../../../packages/core-api/src/adapters/prisma-league-championship-year-repository';
import { anySeason, contestTemplateId } from '../../support/contest-rows';
import { buildTrophyContest, InMemoryChampionship } from '../../support/in-memory-championship';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { CLOSED_ON_DEFAULTS } from '../../support/points-profiles';
import { newScoringConfigurationId } from '../../support/scoring-configuration';
import { ensureChampionshipYears } from '../../support/championship-years';
import { asWriteRouteCalls, cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { describeRepositoryContract } from '../repository-contract';
import { seedLeague } from './postgres-rows';

interface ContestSeed {
  championshipYear: number;
  status?: ContestStatus;
  /** When it ended; null for a contest with no end. */
  endsAt?: Date | null;
  settledAt?: Date;
  /** Made from a template: it has a configuration. */
  fromTemplate?: boolean;
  inOtherLeague?: boolean;
}

interface ChampionshipWorld {
  championship: ChampionshipRepository;
  leagueId: string;
  otherLeagueId: string;
  closedYears: Pick<LeagueChampionshipYearRepository, 'findClosedYears'>;
  contest(seed: ContestSeed): Promise<string>;
  /** Closes the league's year (the other league's when asked), with each squad's place as [squadId, position, points]. */
  closeYear(championshipYear: number, standings: ReadonlyArray<readonly [string, number, number]>, inOtherLeague?: boolean): Promise<void>;
  squad(): Promise<string>;
  entry(contestId: string, squadId: string): Promise<void>;
}

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const at = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

function finish(world: ChampionshipWorld, contestId: string, squadId: string, place: number, championshipYear = 2026): ContestSquadFinish {
  return { leagueId: world.leagueId, championshipYear, squadId, contestId, place, tiedCount: 1, rankedEntryCount: 3 };
}

async function postgresWorld(): Promise<ChampionshipWorld> {
  const prisma = getPrisma();
  const { leagueId, commissionerId } = await seedLeague('Championship Contract');
  const { leagueId: otherLeagueId } = await seedLeague('Championship Contract Other');
  return {
    championship: asWriteRouteCalls(new PrismaChampionshipRepository(getAppPrisma())),
    closedYears: asWriteRouteCalls(new PrismaLeagueChampionshipYearRepository(getAppPrisma())),
    leagueId,
    otherLeagueId,
    closeYear: async (championshipYear, standings, inOtherLeague = false) => {
      await ensureChampionshipYears(prisma, [championshipYear]);
      await prisma.leagueChampionshipYear.create({
        data: {
          leagueId: inOtherLeague ? otherLeagueId : leagueId,
          championshipYear,
          closedAt: new Date(Date.UTC(championshipYear + 1, 0, 1)),
          ...CLOSED_ON_DEFAULTS,
          standings: { create: standings.map(([squadId, position, points]) => ({ squadId, position, displayPosition: String(position), points, placeCounts: Array.from({ length: 10 }, () => 0), played: 0 })) },
        },
      });
    },
    contest: async (seed) => {
      const contest = await prisma.contest.create({
        data: {
          leagueId: seed.inOtherLeague ? otherLeagueId : leagueId,
          ...(await anySeason(prisma, seed.championshipYear)),
          name: `Championship Contract ${randomUUID().slice(0, 8)}`,
          status: seed.status ?? ContestStatus.COMPLETED,
          contestType: ContestType.TIERED,
          endsAt: seed.endsAt === undefined ? at(`${String(seed.championshipYear)}-06-01`) : seed.endsAt,
          settledAt: seed.settledAt ?? null,
        },
        select: { id: true },
      });
      if (seed.fromTemplate) {
        await prisma.contestConfiguration.create({
          data: {
            contestId: contest.id,
            templateId: await contestTemplateId(prisma, contest.id),
            scoringConfigurationId: await newScoringConfigurationId(prisma, { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } }),
            rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: 'TIERED', picksPerTier: 1, countedScores: 2 }),
          },
        });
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
  championship.closedYearsLeagueId = leagueId;
  return {
    championship,
    closedYears: championship,
    leagueId,
    otherLeagueId,
    // The fake holds one league's closed years: another league's close is never read back.
    closeYear: async (championshipYear, standings, inOtherLeague = false) => {
      if (inOtherLeague) return;
      championship.closedYears.add(championshipYear);
      championship.closedYearStandings.set(championshipYear, standings.map(([squadId, position, points]) => ({ squadId, position, displayPosition: String(position), points })));
    },
    contest: async (seed) => {
      const id = randomUUID();
      const league = seed.inOtherLeague ? otherLeagueId : leagueId;
      const completedAt = seed.endsAt === undefined ? at(`${String(seed.championshipYear)}-06-01`) : seed.endsAt;
      championship.finalContests.push({
        leagueId: league,
        status: seed.status ?? ContestStatus.COMPLETED,
        contest: { id, name: id, contestType: ContestType.TIERED, sportLeagueName: 'Fixture Tour', completedAt, championshipYear: seed.championshipYear },
      });
      if (seed.fromTemplate) {
        championship.trophyContests.push({ leagueId: league, status: seed.status ?? ContestStatus.COMPLETED, contest: buildTrophyContest(id, seed.championshipYear, { completedAt }) });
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
  'ChampionshipRepository',
  { postgres: postgresWorld, inMemory: inMemoryWorld },
  (world) => {
    describe('ChampionshipRepository.replaceContestFinishes', () => {
      it('[leaves-others] replaces the contest\'s own finishes and leaves another contest\'s', async () => {
        const w = world();
        const masters = await w.contest({ championshipYear: 2026, settledAt: at('2026-04-15') });
        const open = await w.contest({ championshipYear: 2026, settledAt: at('2026-06-20') });
        const [eagles, birdies] = [await w.squad(), await w.squad()];
        await w.championship.replaceContestFinishes(open, [finish(w, open, eagles, 1)]);
        await w.championship.replaceContestFinishes(masters, [finish(w, masters, eagles, 1), finish(w, masters, birdies, 2)]);
        expect(await w.championship.replaceContestFinishes(masters, [finish(w, masters, birdies, 1)])).toBe(1);
        expect((await w.championship.findByLeague(w.leagueId)).map((row) => [row.contestId, row.squadId, row.place])).toEqual([
          [masters, birdies, 1],
          [open, eagles, 1],
        ]);
      });
    });

    describe('LeagueChampionshipYearRepository.findClosedYears', () => {
      it('answers the league\'s closed years latest first, each with its places best first, leaving out another league\'s', async () => {
        const w = world();
        const [eagles, birdies] = [await w.squad(), await w.squad()];
        await w.closeYear(2024, []);
        await w.closeYear(2026, [[eagles, 2, 40], [birdies, 1, 55]]);
        await w.closeYear(2025, [], true);
        expect((await w.closedYears.findClosedYears(w.leagueId)).map((row) => [row.championshipYear, row.closedAt, row.standings.map((place) => [place.squadId, place.position, place.points])])).toEqual([
          [2026, new Date(Date.UTC(2027, 0, 1)), [[birdies, 1, 55], [eagles, 2, 40]]],
          [2024, new Date(Date.UTC(2025, 0, 1)), []],
        ]);
      });
    });

    describe('ChampionshipRepository.findByLeague', () => {
      it('answers every year\'s finishes of the league in the order their contests settled, none of another league', async () => {
        const w = world();
        const late = await w.contest({ championshipYear: 2026, settledAt: at('2026-08-01') });
        const early = await w.contest({ championshipYear: 2025, settledAt: at('2025-04-01') });
        const squad = await w.squad();
        await w.championship.replaceContestFinishes(late, [finish(w, late, squad, 2)]);
        await w.championship.replaceContestFinishes(early, [finish(w, early, squad, 1, 2025)]);
        expect((await w.championship.findByLeague(w.leagueId)).map((row) => [row.contestId, row.settledAt])).toEqual([[early, at('2025-04-01')], [late, at('2026-08-01')]]);
        expect(await w.championship.findByLeague(w.otherLeagueId)).toEqual([]);
      });
    });

    describe('ChampionshipRepository.findByLeagueYear', () => {
      it('[whole-year] answers the year\'s finishes and not another year\'s', async () => {
        const w = world();
        const thisYear = await w.contest({ championshipYear: 2026, settledAt: at('2026-04-01') });
        const lastYear = await w.contest({ championshipYear: 2025, settledAt: at('2025-04-01') });
        const squad = await w.squad();
        await w.championship.replaceContestFinishes(thisYear, [finish(w, thisYear, squad, 1)]);
        await w.championship.replaceContestFinishes(lastYear, [finish(w, lastYear, squad, 1, 2025)]);
        expect((await w.championship.findByLeagueYear(w.leagueId, 2026)).map((row) => row.contestId)).toEqual([thisYear]);
      });

      it('[settled-since] answers only the finishes whose contest settled at or after the moment', async () => {
        const w = world();
        const before = await w.contest({ championshipYear: 2026, settledAt: at('2026-04-01') });
        const onTheMoment = await w.contest({ championshipYear: 2026, settledAt: at('2026-05-01') });
        const squad = await w.squad();
        await w.championship.replaceContestFinishes(before, [finish(w, before, squad, 1)]);
        await w.championship.replaceContestFinishes(onTheMoment, [finish(w, onTheMoment, squad, 2)]);
        expect((await w.championship.findByLeagueYear(w.leagueId, 2026, at('2026-05-01'))).map((row) => row.contestId)).toEqual([onTheMoment]);
      });
    });

    describe('ChampionshipRepository.findSquadPlaces', () => {
      it('answers the squad\'s places in the league, not another squad\'s', async () => {
        const w = world();
        const contest = await w.contest({ championshipYear: 2026, settledAt: at('2026-04-01') });
        const [eagles, birdies] = [await w.squad(), await w.squad()];
        await w.championship.replaceContestFinishes(contest, [finish(w, contest, eagles, 1), finish(w, contest, birdies, 2)]);
        expect(await w.championship.findSquadPlaces(w.leagueId, birdies)).toEqual([2]);
        expect(await w.championship.findSquadPlaces(w.otherLeagueId, birdies)).toEqual([]);
      });
    });

    describe('ChampionshipRepository.findFinalContests', () => {
      it('[one-year] answers the league\'s completed contests of the year, not a live one, another year\'s or another league\'s', async () => {
        const w = world();
        const done = await w.contest({ championshipYear: 2026 });
        await w.contest({ championshipYear: 2026, status: ContestStatus.ACTIVE, endsAt: null });
        await w.contest({ championshipYear: 2025 });
        await w.contest({ championshipYear: 2026, inOtherLeague: true });
        expect((await w.championship.findFinalContests(w.leagueId, { championshipYear: 2026 })).map((contest) => contest.id)).toEqual([done]);
      });

      it('[finished-since] answers the year\'s contests that ended at or after the moment, dating one with no end by its settlement', async () => {
        const w = world();
        const endedLate = await w.contest({ championshipYear: 2026, endsAt: at('2026-07-01') });
        await w.contest({ championshipYear: 2026, endsAt: at('2026-05-01') });
        const settledLate = await w.contest({ championshipYear: 2026, endsAt: null, settledAt: at('2026-07-02') });
        await w.contest({ championshipYear: 2026, endsAt: null, settledAt: at('2026-05-02') });
        const found = await w.championship.findFinalContests(w.leagueId, { championshipYear: 2026, finishedSince: at('2026-06-01') });
        expect(found.map((contest) => contest.id).sort()).toEqual([endedLate, settledLate].sort());
      });

      it('[named-contests] answers the named contests that are completed, not a named live one or one not named', async () => {
        const w = world();
        const named = await w.contest({ championshipYear: 2026 });
        const live = await w.contest({ championshipYear: 2026, status: ContestStatus.ACTIVE, endsAt: null });
        await w.contest({ championshipYear: 2026 });
        expect((await w.championship.findFinalContests(w.leagueId, { contestIds: [named, live] })).map((contest) => contest.id)).toEqual([named]);
      });
    });

    describe('ChampionshipRepository.findFinalContestsSince', () => {
      it('answers the league\'s contests of every year that went final at or after the moment, each with its own year, not a live one or another league\'s', async () => {
        const w = world();
        const lastYear = await w.contest({ championshipYear: 2025, endsAt: at('2026-07-01') });
        const thisYear = await w.contest({ championshipYear: 2026, endsAt: null, settledAt: at('2026-07-02') });
        await w.contest({ championshipYear: 2026, endsAt: at('2026-05-01') });
        await w.contest({ championshipYear: 2026, status: ContestStatus.ACTIVE, endsAt: null });
        await w.contest({ championshipYear: 2026, endsAt: at('2026-07-01'), inOtherLeague: true });
        const found = await w.championship.findFinalContestsSince(w.leagueId, at('2026-06-01'));
        expect(found.map((contest) => [contest.id, contest.championshipYear]).sort(([left], [right]) => String(left).localeCompare(String(right))))
          .toEqual([[lastYear, 2025], [thisYear, 2026]].sort(([left], [right]) => String(left).localeCompare(String(right))));
      });
    });

    describe('ChampionshipRepository.countContestEntries', () => {
      it('counts each named contest\'s entries, leaving out a contest with none and one not named', async () => {
        const w = world();
        const [busy, empty, unnamed] = [await w.contest({ championshipYear: 2026 }), await w.contest({ championshipYear: 2026 }), await w.contest({ championshipYear: 2026 })];
        const [eagles, birdies] = [await w.squad(), await w.squad()];
        await w.entry(busy, eagles);
        await w.entry(busy, eagles);
        await w.entry(busy, birdies);
        await w.entry(unnamed, eagles);
        expect(await w.championship.countContestEntries([busy, empty])).toEqual(new Map([[busy, 3]]));
      });
    });

    describe('ChampionshipRepository.findEnteredContestIds', () => {
      it('answers each named contest the squad entered once, not one only another squad entered', async () => {
        const w = world();
        const [twice, others, unnamed] = [await w.contest({ championshipYear: 2026 }), await w.contest({ championshipYear: 2026 }), await w.contest({ championshipYear: 2026 })];
        const [eagles, birdies] = [await w.squad(), await w.squad()];
        await w.entry(twice, eagles);
        await w.entry(twice, eagles);
        await w.entry(others, birdies);
        await w.entry(unnamed, eagles);
        expect(await w.championship.findEnteredContestIds(eagles, [twice, others])).toEqual([twice]);
      });
    });

    describe('ChampionshipRepository.findTrophyContests', () => {
      it('answers the league\'s completed contests made from a template, not a live one, one with no template or another league\'s', async () => {
        const w = world();
        const trophy = await w.contest({ championshipYear: 2026, fromTemplate: true });
        await w.contest({ championshipYear: 2026, fromTemplate: true, status: ContestStatus.ACTIVE, endsAt: null });
        await w.contest({ championshipYear: 2026 });
        await w.contest({ championshipYear: 2026, fromTemplate: true, inOtherLeague: true });
        expect((await w.championship.findTrophyContests(w.leagueId)).map((contest) => contest.id)).toEqual([trophy]);
      });
    });
  },
);
