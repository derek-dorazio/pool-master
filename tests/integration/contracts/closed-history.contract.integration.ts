/**
 * The closed years' and crowned cups' contracts (#3971): the same cases against the two Prisma
 * readers and the in-memory ones the championship, cup and history service tests use
 * (rules/testing-rules.md §2 *In-memory fakes*). On Postgres every closed year and crowned cup is
 * written by the real close and crowning, so a case reads what those wrote.
 */
import { randomUUID } from 'node:crypto';
import type { ClosedYearContestFinishRecord, ClosedYearReader, CrownedCupContestRecord, CrownedCupReader } from '@poolmaster/shared/db';
import { ClosedYearFinishOutcome, ContestResultCount, ContestStatus, ContestType, CupTrophy, type CupStanding } from '@poolmaster/shared/domain';
import { contestOnEvents } from '../../support/contest-rows';
import { FIXTURE_TOUR_NAME, freshEventEdition } from '../../support/event-edition';
import { InMemoryClosedYears } from '../../support/in-memory-closed-years';
import { InMemoryCrownedCups } from '../../support/in-memory-crowned-cups';
import { InMemoryCups, seasonCupDefinition } from '../../support/in-memory-cups';
import { CLOSED_ON_DEFAULTS, STANDARD_PROFILE } from '../../support/points-profiles';
import { createSlottedEvent } from '../../support/slotted-events';
import { asWriteRouteCalls, cleanupTestData, ensureSeasonCupDefinition, getPrisma, integrationOwners, integrationAdapters, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { describeRepositoryContract } from '../repository-contract';
import { seedLeague } from './postgres-rows';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const ENDED = new Date('2025-06-15T23:00:00.000Z');
const CROWNED_AT = new Date('2025-12-01T12:00:00.000Z');
const TOUR = FIXTURE_TOUR_NAME;

/** A league's rows both worlds seed. Squads come back in id order, which settles a shared place. */
interface HistoryWorld {
  leagueId: string;
  otherLeagueId: string;
  squads(count: number): Promise<string[]>;
}

interface ClosedYearSeed {
  /** Each squad's [id, position, points, contests played]. */
  standings: ReadonlyArray<readonly [squadId: string, position: number, points: number, played: number]>;
  /** Each contest: whether it counted, and who entered, with the place each took or null for none; its name and when it ended when a case orders by them. */
  contests?: ReadonlyArray<{ name?: string; ended?: Date; /** Whether its close keyed it to a perpetual trophy; not when left out. */ earnsTrophy?: boolean; counted: boolean; entered: ReadonlyArray<readonly [squadId: string, place: number | null]> }>;
}

interface ClosedYearsWorld extends HistoryWorld {
  closedYears: ClosedYearReader;
  /** Closes the league's year (the other league's when asked), its championship named "Test Cup". */
  close(championshipYear: number, seed: ClosedYearSeed, inOtherLeague?: boolean): Promise<void>;
}

/** A contest as a year's close writes it, on the Season and with the finishes given. */
function closedContest(contestId: string, season: { sportLeagueId: string; sportLeagueSeasonId: string }, seed: NonNullable<ClosedYearSeed['contests']>[number], templateId: string) {
  const placed = seed.entered.filter(([, place]) => place !== null).length;
  return {
    contestId, contestName: seed.name ?? `Contest ${contestId}`, contestType: ContestType.TIERED, setupName: seed.earnsTrophy ? 'Tiered' : null, trophyTemplateId: seed.earnsTrophy ? templateId : null, trophySlotDefinitionIds: [],
    ...season, sportLeagueName: TOUR, seasonName: 'Season', previousSeasonId: null, eventName: null, eventWeekNumber: null, soleSlotName: null,
    endedAt: seed.ended ?? ENDED, settledAt: seed.ended ?? ENDED, entryCount: seed.entered.length, rankedEntryCount: placed,
    championshipCount: seed.counted ? ContestResultCount.COUNTED : ContestResultCount.NOT_COUNTED,
    countedInCup: false,
    finishes: seed.entered.map(([squadId, place]): ClosedYearContestFinishRecord => (place === null
      ? { squadId, outcome: ClosedYearFinishOutcome.ENTERED_NOT_PLACED }
      : { squadId, outcome: ClosedYearFinishOutcome.PLACED, place, tiedCount: 1, points: 1000 - place })),
  };
}

function yearStandings(seed: ClosedYearSeed) {
  return seed.standings.map(([squadId, position, points, played]) => ({
    squadId, position, displayPosition: String(position), points, placeCounts: [played, 0, 0, 0, 0, 0, 0, 0, 0, 0], played,
  }));
}

/** A league and another one, whose squads and contests of any year are made on request. */
async function postgresLeague() {
  const prisma = getPrisma();
  const { leagueId, commissionerId } = await seedLeague('History Contract');
  const { leagueId: otherLeagueId } = await seedLeague('History Contract Other');
  return {
    leagueId,
    otherLeagueId,
    squads: async (count: number) => {
      const made = await prisma.squad.createManyAndReturn({ data: Array.from({ length: count }, () => ({ leagueId, name: `History Squad ${randomUUID().slice(0, 8)}`, createdBy: commissionerId })), select: { id: true } });
      return made.map((squad) => squad.id).sort();
    },
    /** A final contest of the league in the year, on an event of its own, with the Season it is in. */
    contest: async (inLeagueId: string, championshipYear: number) => {
      const edition = await freshEventEdition(prisma, { championshipYear });
      const event = await createSlottedEvent(prisma, { ...edition, name: `History Event ${randomUUID().slice(0, 8)}`, slots: [{ startsAt: new Date(Date.UTC(championshipYear, 3, 10)) }] });
      const contest = await prisma.contest.create({
        data: { leagueId: inLeagueId, ...(await contestOnEvents(prisma, [event.id])), name: 'History contest', status: ContestStatus.COMPLETED, contestType: ContestType.TIERED, endsAt: ENDED, settledAt: ENDED },
        select: { id: true },
      });
      return { contestId: contest.id, sportLeagueId: edition.sportLeagueId, sportLeagueSeasonId: edition.sportLeagueSeasonId };
    },
  };
}

function inMemoryLeague(): HistoryWorld {
  return { leagueId: randomUUID(), otherLeagueId: randomUUID(), squads: async (count) => Array.from({ length: count }, () => randomUUID()).sort() };
}

async function postgresClosedYears(): Promise<ClosedYearsWorld> {
  const league = await postgresLeague();
  const years = asWriteRouteCalls(integrationOwners().championship.leagueChampionshipYears);
  const { id: templateId } = await getPrisma().contestConfigTemplate.findFirstOrThrow({ where: { contestType: ContestType.TIERED }, orderBy: { id: 'asc' }, select: { id: true } });
  return {
    ...league,
    closedYears: integrationAdapters().closedYears,
    close: async (championshipYear, seed, inOtherLeague = false) => {
      const leagueId = inOtherLeague ? league.otherLeagueId : league.leagueId;
      const contests = [];
      for (const row of seed.contests ?? []) {
        const { contestId, ...season } = await league.contest(leagueId, championshipYear);
        contests.push(closedContest(contestId, season, row, templateId));
      }
      await expect(years.close({ leagueId, championshipYear }, CROWNED_AT, { ...CLOSED_ON_DEFAULTS, cupName: 'Test Cup', standings: yearStandings(seed), contests }, [])).resolves.toBe(true);
    },
  };
}

function inMemoryClosedYears(): ClosedYearsWorld {
  const league = inMemoryLeague();
  const closedYears = new InMemoryClosedYears();
  return {
    ...league,
    closedYears,
    close: async (championshipYear, seed, inOtherLeague = false) => {
      closedYears.years.push({
        leagueId: inOtherLeague ? league.otherLeagueId : league.leagueId,
        championshipYear,
        cupName: 'Test Cup',
        record: {
          ...CLOSED_ON_DEFAULTS,
          cupName: 'Test Cup',
          standings: yearStandings(seed),
          contests: (seed.contests ?? []).map((row) => closedContest(randomUUID(), { sportLeagueId: 'tour', sportLeagueSeasonId: `season-${String(championshipYear)}` }, row, 'tiered')),
        },
      });
    },
  };
}

describeRepositoryContract<ClosedYearsWorld>(
  'ClosedYearReader',
  { postgres: postgresClosedYears, inMemory: inMemoryClosedYears },
  (world) => {
    /**
     * 2025: the first two squads share 1st, the third is 3rd, over two counted contests and one
     * that did not count. 2024: closed with nothing played. 2023: the third squad won, the others
     * have no row. Another league closed 2022 and 2025.
     */
    async function closedLeague(w: ClosedYearsWorld): Promise<[string, string, string]> {
      const [ann, bo, cy] = await w.squads(3) as [string, string, string];
      await w.close(2023, { standings: [[cy, 1, 500, 1]], contests: [{ counted: true, entered: [[cy, 1]] }] });
      await w.close(2024, { standings: [[ann, 1, 0, 0], [bo, 1, 0, 0], [cy, 1, 0, 0]] });
      await w.close(2025, {
        standings: [[cy, 3, 700, 2], [bo, 1, 900, 1], [ann, 1, 900, 1]],
        contests: [
          { counted: true, entered: [[ann, 1], [bo, null], [cy, 4]] },
          { counted: true, entered: [[bo, 1], [cy, 5]] },
          { counted: false, entered: [[ann, 9]] },
        ],
      });
      await w.close(2022, { standings: [] }, true);
      await w.close(2025, { standings: [] }, true);
      return [ann, bo, cy];
    }

    describe('ClosedYearReader.findYearNumbers', () => {
      it('answers the league\'s closed years newest first, none of another league\'s', async () => {
        const w = world();
        await closedLeague(w);
        expect(await w.closedYears.findYearNumbers(w.leagueId)).toEqual([2025, 2024, 2023]);
        expect(await w.closedYears.findYearNumbers(w.otherLeagueId)).toEqual([2025, 2022]);
      });
    });

    describe('ClosedYearReader.findChampionship', () => {
      it('answers the year\'s saved places best first with the name and counted contests its close saved, and null for a year the league has not closed', async () => {
        const w = world();
        const [ann, bo, cy] = await closedLeague(w);
        const year = await w.closedYears.findChampionship({ leagueId: w.leagueId, championshipYear: 2025 });
        expect(year).toMatchObject({ championshipYear: 2025, cupName: 'Test Cup', contestsCounted: 2 });
        expect(year?.standings.map((row) => [row.squadId, row.position, row.points, row.played])).toEqual([[ann, 1, 900, 1], [bo, 1, 900, 1], [cy, 3, 700, 2]]);
        expect(await w.closedYears.findChampionship({ leagueId: w.leagueId, championshipYear: 2024 })).toMatchObject({ championshipYear: 2024, contestsCounted: 0 });
        expect(await w.closedYears.findChampionship({ leagueId: w.leagueId, championshipYear: 2022 })).toBeNull();
        expect(await w.closedYears.findChampionship({ leagueId: w.otherLeagueId, championshipYear: 2025 })).toMatchObject({ contestsCounted: 0, standings: [] });
      });
    });

    describe('ClosedYearReader.findChampions', () => {
      it('answers each closed year newest first with every squad tied for 1st, none where nobody scored, and whether anybody played it', async () => {
        const w = world();
        const [ann, bo, cy] = await closedLeague(w);
        expect(await w.closedYears.findChampions(w.leagueId)).toEqual([
          { championshipYear: 2025, wasPlayed: true, championSquadIds: [ann, bo] },
          { championshipYear: 2024, wasPlayed: false, championSquadIds: [] },
          { championshipYear: 2023, wasPlayed: true, championSquadIds: [cy] },
        ]);
      });
    });

    describe('ClosedYearReader.findSquadYear and ClosedYearReader.findSquadYears', () => {
      it('answers the squad\'s row of each closed year newest first, with the field, 1st place\'s points and whether its place is shared, no row where the close did not place it, and one year alone when asked', async () => {
        const w = world();
        const [ann, , cy] = await closedLeague(w);
        const years = await w.closedYears.findSquadYears(w.leagueId, ann);
        expect(years.map((year) => [year.championshipYear, year.contestsCounted, year.squadCount, year.leaderPoints, year.standing?.position ?? null, year.standing?.tied ?? null])).toEqual([
          [2025, 2, 3, 900, 1, true],
          [2024, 0, 3, 0, 1, true],
          [2023, 1, 1, 500, null, null],
        ]);
        expect((await w.closedYears.findSquadYears(w.leagueId, cy)).map((year) => [year.cupName, year.standing?.displayPosition, year.standing?.points, year.standing?.played, year.standing?.tied])).toEqual([
          ['Test Cup', '3', 700, 2, false], ['Test Cup', '1', 0, 0, true], ['Test Cup', '1', 500, 1, false],
        ]);
        for (const year of years) {
          expect(await w.closedYears.findSquadYear({ leagueId: w.leagueId, championshipYear: year.championshipYear }, ann)).toEqual(year);
        }
        expect(await w.closedYears.findSquadYear({ leagueId: w.leagueId, championshipYear: 2022 }, ann)).toBeNull();
      });
    });

    describe('ClosedYearReader.findSquadPlaces', () => {
      it('answers the squad\'s places in the contests of the closed years named, counted or not, leaving out one it entered and was not placed in, another year\'s and another league\'s', async () => {
        const w = world();
        const [ann, bo, cy] = await closedLeague(w);
        expect((await w.closedYears.findSquadPlaces(w.leagueId, ann, [2025])).sort((left, right) => left - right)).toEqual([1, 9]);
        expect(await w.closedYears.findSquadPlaces(w.leagueId, bo, [2025])).toEqual([1]);
        expect((await w.closedYears.findSquadPlaces(w.leagueId, cy, [2025, 2023])).sort((left, right) => left - right)).toEqual([1, 4, 5]);
        expect(await w.closedYears.findSquadPlaces(w.leagueId, cy, [2023])).toEqual([1]);
        expect(await w.closedYears.findSquadPlaces(w.leagueId, cy, [])).toEqual([]);
        expect(await w.closedYears.findSquadPlaces(w.otherLeagueId, cy, [2025])).toEqual([]);
      });
    });

    /** Each contest a list answers as its winners, and the asking squad's finish when the list has one, in winner order. */
    const listed = (contests: ReadonlyArray<{ winnerSquadIds: string[]; squadFinish?: { place: number; tied: boolean; points: number } | null }> | null) => (contests ?? [])
      .map((contest) => [contest.winnerSquadIds, contest.squadFinish?.place ?? null] as const)
      .sort((left, right) => String(left).localeCompare(String(right)));
    const inOrder = (rows: ReadonlyArray<readonly [string[], number | null]>) => [...rows].sort((left, right) => String(left).localeCompare(String(right)));

    describe('ClosedYearReader.findContests', () => {
      it('answers every contest the close saved, counted or not, with its winners and entries, none for a year with none and null for a year the league has not closed', async () => {
        const w = world();
        const [ann, bo] = await closedLeague(w);
        const contests = await w.closedYears.findContests({ leagueId: w.leagueId, championshipYear: 2025 });
        expect(listed(contests)).toEqual(inOrder([[[ann], null], [[bo], null], [[], null]]));
        expect(contests?.find((contest) => contest.winnerSquadIds.includes(ann))).toMatchObject({
          contestType: ContestType.TIERED, sportLeagueName: TOUR, completedAt: ENDED, entryCount: 3, rankedEntryCount: 2, championshipCount: ContestResultCount.COUNTED, winnerSquadIds: [ann],
        });
        for (const contest of contests ?? []) expect(contest.name).toBe(`Contest ${String(contest.contestId)}`);
        expect(contests?.filter((contest) => contest.championshipCount === ContestResultCount.NOT_COUNTED)).toHaveLength(1);
        expect(await w.closedYears.findContests({ leagueId: w.leagueId, championshipYear: 2024 })).toEqual([]);
        expect(await w.closedYears.findContests({ leagueId: w.leagueId, championshipYear: 2022 })).toBeNull();
        expect(await w.closedYears.findContests({ leagueId: w.otherLeagueId, championshipYear: 2025 })).toEqual([]);
      });
    });

    describe('ClosedYearReader.findFinishedContests', () => {
      it('answers every contest the close saved, counted or not, as the winners\' list names it but with no winners, none for a year with none and null for a year the league has not closed', async () => {
        const w = world();
        await closedLeague(w);
        const key = { leagueId: w.leagueId, championshipYear: 2025 };
        const byId = (left: { id: string }, right: { id: string }) => left.id.localeCompare(right.id);
        const contests = [...await w.closedYears.findFinishedContests(key) ?? []].sort(byId);
        expect(contests).toHaveLength(3);
        expect(contests).toEqual([...await w.closedYears.findContests(key) ?? []].sort(byId).map(({ championshipCount: _count, winnerSquadIds: _winners, ...contest }) => contest));
        expect(await w.closedYears.findFinishedContests({ leagueId: w.leagueId, championshipYear: 2024 })).toEqual([]);
        expect(await w.closedYears.findFinishedContests({ leagueId: w.leagueId, championshipYear: 2022 })).toBeNull();
        expect(await w.closedYears.findFinishedContests({ leagueId: w.otherLeagueId, championshipYear: 2025 })).toEqual([]);
      });
    });

    describe('ClosedYearReader.findSquadCountedContests', () => {
      it('[every-place] answers the counted contests the squad placed in with its saved finish, not one left uncounted, one it only entered or another year\'s', async () => {
        const w = world();
        const [ann, bo, cy] = await closedLeague(w);
        const key = { leagueId: w.leagueId, championshipYear: 2025 };
        expect(listed(await w.closedYears.findSquadCountedContests(key, cy, null))).toEqual(inOrder([[[ann], 4], [[bo], 5]]));
        expect((await w.closedYears.findSquadCountedContests(key, ann, null))?.map((contest) => contest.squadFinish)).toEqual([{ place: 1, tied: false, points: 999 }]);
        expect(listed(await w.closedYears.findSquadCountedContests(key, bo, null))).toEqual([[[bo], 1]]);
        expect(await w.closedYears.findSquadCountedContests({ leagueId: w.leagueId, championshipYear: 2022 }, cy, null)).toBeNull();
        expect(await w.closedYears.findSquadCountedContests({ leagueId: w.otherLeagueId, championshipYear: 2025 }, cy, null)).toEqual([]);
      });

      it('[one-place] answers only the counted contests the squad finished in that place', async () => {
        const w = world();
        const [ann, bo, cy] = await closedLeague(w);
        const key = { leagueId: w.leagueId, championshipYear: 2025 };
        expect(listed(await w.closedYears.findSquadCountedContests(key, cy, 5))).toEqual([[[bo], 5]]);
        expect(await w.closedYears.findSquadCountedContests(key, cy, 1)).toEqual([]);
        // The contest it was 9th in did not count.
        expect(await w.closedYears.findSquadCountedContests(key, ann, 9)).toEqual([]);
      });
    });

    describe('ClosedYearReader.findSquadEnteredContests', () => {
      it('answers every contest of the year the squad entered, counted or not, one it did not place in with no finish, and null for a year the league has not closed', async () => {
        const w = world();
        const [ann, bo] = await closedLeague(w);
        const key = { leagueId: w.leagueId, championshipYear: 2025 };
        expect(listed(await w.closedYears.findSquadEnteredContests(key, bo))).toEqual(inOrder([[[ann], null], [[bo], 1]]));
        expect(listed(await w.closedYears.findSquadEnteredContests(key, ann))).toEqual(inOrder([[[ann], 1], [[], 9]]));
        expect(await w.closedYears.findSquadEnteredContests({ leagueId: w.leagueId, championshipYear: 2022 }, ann)).toBeNull();
        expect(await w.closedYears.findSquadEnteredContests({ leagueId: w.otherLeagueId, championshipYear: 2025 }, ann)).toEqual([]);
      });
    });

    describe('ClosedYearReader.findSquadLatestContests', () => {
      it('answers the newest contests of the year the squad entered up to the limit, the last settled first and level ones by name, each with its finish or none, not one it did not enter, and null for a year the league has not closed', async () => {
        const w = world();
        const [ann, bo] = await w.squads(2) as [string, string];
        const day = (iso: string) => new Date(`${iso}T23:00:00.000Z`);
        await w.close(2025, { standings: [[ann, 1, 900, 1]], contests: [
          { name: 'Alpha', ended: day('2025-02-01'), counted: true, entered: [[ann, 1]] },
          { name: 'Bravo', ended: day('2025-04-01'), counted: true, entered: [[bo, 1], [ann, null]] },
          { name: 'Zulu', ended: day('2025-06-01'), counted: false, entered: [[bo, 1], [ann, 2]] },
          { name: 'Able', ended: day('2025-04-01'), counted: true, entered: [[ann, 3]] },
          { name: 'Theirs', ended: day('2025-07-01'), counted: true, entered: [[bo, 1]] },
        ] });
        await w.close(2024, { standings: [[ann, 1, 900, 1]], contests: [{ name: 'Year before', ended: day('2025-08-01'), counted: true, entered: [[ann, 1]] }] });
        const key = { leagueId: w.leagueId, championshipYear: 2025 };
        const latest = async (limit: number) => (await w.closedYears.findSquadLatestContests(key, ann, limit))?.map((contest) => [contest.name, contest.squadFinish?.place ?? null]);
        expect(await latest(3)).toEqual([['Zulu', 2], ['Able', 3], ['Bravo', null]]);
        expect(await latest(10)).toEqual([['Zulu', 2], ['Able', 3], ['Bravo', null], ['Alpha', 1]]);
        expect(await w.closedYears.findSquadLatestContests({ leagueId: w.leagueId, championshipYear: 2022 }, ann, 3)).toBeNull();
        expect(await w.closedYears.findSquadLatestContests({ leagueId: w.otherLeagueId, championshipYear: 2025 }, ann, 3)).toBeNull();
      });
    });

    describe('ClosedYearReader.findContestsFinalSince', () => {
      it('answers the contests of the closed years named that went final at or after the moment, with the squad\'s finish when one is named, none of another league', async () => {
        const w = world();
        const [ann, bo, cy] = await closedLeague(w);
        expect(listed(await w.closedYears.findContestsFinalSince(w.leagueId, [2025], ENDED, cy))).toEqual(inOrder([[[ann], 4], [[bo], 5], [[], null]]));
        expect(listed(await w.closedYears.findContestsFinalSince(w.leagueId, [2023], ENDED, null))).toEqual([[[cy], null]]);
        expect(await w.closedYears.findContestsFinalSince(w.leagueId, [2025, 2023], new Date(ENDED.getTime() + 1), cy)).toEqual([]);
        expect(await w.closedYears.findContestsFinalSince(w.leagueId, [], ENDED, cy)).toEqual([]);
        expect(await w.closedYears.findContestsFinalSince(w.otherLeagueId, [2025, 2023], ENDED, cy)).toEqual([]);
      });
    });

    describe('ClosedYearReader.findYearsWithContests', () => {
      it('answers the league\'s closed years that hold a contest newest first, not one nothing went final in or another league\'s', async () => {
        const w = world();
        await closedLeague(w);
        expect(await w.closedYears.findYearsWithContests(w.leagueId)).toEqual([2025, 2023]);
        expect(await w.closedYears.findYearsWithContests(w.otherLeagueId)).toEqual([]);
      });
    });

    describe('ClosedYearReader.findHistoryContests', () => {
      it('answers the contests of the closed years named with who placed, best first, leaving out who only entered, another year\'s and another league\'s', async () => {
        const w = world();
        const [ann, bo, cy] = await closedLeague(w);
        const contests = await w.closedYears.findHistoryContests(w.leagueId, [2025]);
        expect(contests.map((contest) => contest.finishes.map((finish) => [finish.squadId, finish.place, finish.tiedCount])).sort((left, right) => String(left).localeCompare(String(right))))
          .toEqual([[[ann, 1, 1], [cy, 4, 1]], [[bo, 1, 1], [cy, 5, 1]], [[ann, 9, 1]]].sort((left, right) => String(left).localeCompare(String(right))));
        for (const contest of contests) expect(contest).toMatchObject({ season: { championshipYear: 2025, name: 'Season' }, sportLeagueName: TOUR, trophy: null, completedAt: ENDED, settledAt: ENDED });
        expect(await w.closedYears.findHistoryContests(w.leagueId, [2025, 2023])).toHaveLength(4);
        expect(await w.closedYears.findHistoryContests(w.leagueId, [])).toEqual([]);
        expect(await w.closedYears.findHistoryContests(w.otherLeagueId, [2025])).toEqual([]);
      });
    });

    describe('ClosedYearReader.findTrophyRuns', () => {
      it('answers the runs of trophies in the closed years named in the order they settled with their 1st places alone, one nobody placed in still there, and no contest that earned none', async () => {
        const w = world();
        const [ann, bo] = await w.squads(2) as [string, string];
        const day = (year: number, month: number) => new Date(Date.UTC(year, month, 1));
        await w.close(2024, { standings: [], contests: [{ name: 'Earlier year', earnsTrophy: true, ended: day(2024, 5), counted: true, entered: [[bo, 1]] }] });
        await w.close(2025, {
          standings: [],
          contests: [
            { name: 'Shared', earnsTrophy: true, ended: day(2025, 8), counted: true, entered: [[bo, 1], [ann, 1]] },
            { name: 'Won', earnsTrophy: true, ended: day(2025, 3), counted: true, entered: [[ann, 1], [bo, 2]] },
            { name: 'Unplaced', earnsTrophy: true, ended: day(2025, 5), counted: false, entered: [[ann, null]] },
            { name: 'No trophy', ended: day(2025, 6), counted: true, entered: [[ann, 1]] },
          ],
        });
        const runs = async (years: number[]) => (await w.closedYears.findTrophyRuns(w.leagueId, years)).map((run) => [run.name, run.season.championshipYear, run.trophy.setupName, run.winnerSquadIds]);

        expect(await runs([2025])).toEqual([['Won', 2025, 'Tiered', [ann]], ['Unplaced', 2025, 'Tiered', []], ['Shared', 2025, 'Tiered', [ann, bo]]]);
        expect((await runs([2024, 2025])).at(0)).toEqual(['Earlier year', 2024, 'Tiered', [bo]]);
        expect(await runs([])).toEqual([]);
        expect(await w.closedYears.findTrophyRuns(w.otherLeagueId, [2025])).toEqual([]);
      });
    });

    describe('ClosedYearReader.findSquadTrophyRuns', () => {
      it('answers the runs of trophies in the closed years named in the order they settled with who won it, the one squad\'s finish and the entries ranked, no finish in a run it missed or only entered, and no contest that earned no trophy', async () => {
        const w = world();
        const [ann, bo] = await w.squads(2) as [string, string];
        const day = (year: number, month: number) => new Date(Date.UTC(year, month, 1));
        await w.close(2024, { standings: [], contests: [{ name: 'Earlier year', earnsTrophy: true, ended: day(2024, 5), counted: true, entered: [[ann, 1]] }] });
        await w.close(2025, {
          standings: [],
          contests: [
            { name: 'Second', earnsTrophy: true, ended: day(2025, 8), counted: true, entered: [[bo, 1], [ann, 2]] },
            { name: 'Missed', earnsTrophy: true, ended: day(2025, 3), counted: true, entered: [[bo, 1]] },
            { name: 'Unplaced', earnsTrophy: true, ended: day(2025, 5), counted: false, entered: [[ann, null]] },
            { name: 'No trophy', ended: day(2025, 6), counted: true, entered: [[ann, 1]] },
          ],
        });
        const runs = async (years: number[]) => (await w.closedYears.findSquadTrophyRuns(w.leagueId, ann, years))
          .map((run) => [run.name, run.contestId !== null, run.season.championshipYear, run.trophy.setupName, run.winnerSquadIds, run.rankedEntryCount, run.squadFinish]);

        expect(await runs([2025])).toEqual([
          ['Missed', true, 2025, 'Tiered', [bo], 1, null],
          ['Unplaced', true, 2025, 'Tiered', [], 0, null],
          ['Second', true, 2025, 'Tiered', [bo], 2, { place: 2, tiedCount: 1 }],
        ]);
        expect((await runs([2024, 2025])).at(0)).toEqual(['Earlier year', true, 2024, 'Tiered', [ann], 1, { place: 1, tiedCount: 1 }]);
        expect(await runs([])).toEqual([]);
        expect(await w.closedYears.findSquadTrophyRuns(w.otherLeagueId, ann, [2025])).toEqual([]);
      });
    });
  },
);

interface CupSeed {
  /** Each squad's [id, position, points, trophy]. */
  standings: ReadonlyArray<readonly [squadId: string, position: number, points: number, trophy: CupTrophy | null]>;
  /** Each contest by name: when its first event started, when it ended, and each placed squad's [id, place, points]. */
  contests: ReadonlyArray<{ name: string; startsAt: string; endedAt: string | null; finishes: ReadonlyArray<readonly [squadId: string, place: number, points: number]> }>;
}

interface CrownedCupsWorld extends HistoryWorld {
  crownedCups: CrownedCupReader;
  /** The league's (the other's when asked) open Season Cup of the year; answers its id. */
  open(championshipYear: number, inOtherLeague?: boolean): Promise<string>;
  crown(cupId: string, championshipYear: number, seed: CupSeed): Promise<void>;
}

function crowningOf(cupId: string, championshipYear: number, seed: CupSeed, contestIds: readonly string[]) {
  return {
    crownedAt: CROWNED_AT,
    pointsProfileId: STANDARD_PROFILE.id,
    championshipYear,
    sportLeagueName: TOUR,
    standings: seed.standings.map(([squadId, position, points, trophy]): CupStanding => ({ cupId, squadId, position, displayPosition: String(position), points, wins: 0, podiums: 1, contestsCounted: 1, trophy })),
    contests: seed.contests.map((contest, index): CrownedCupContestRecord => ({
      contestId: contestIds[index],
      contestName: contest.name,
      contestType: ContestType.TIERED,
      firstEventStartsAt: new Date(contest.startsAt),
      endedAt: contest.endedAt === null ? null : new Date(contest.endedAt),
      rankedEntryCount: contest.finishes.length,
      finishes: contest.finishes.map(([squadId, place, points]) => ({ squadId, place, tiedCount: 1, points })),
    })),
  };
}

async function postgresCrownedCups(): Promise<CrownedCupsWorld> {
  const league = await postgresLeague();
  const cups = asWriteRouteCalls(integrationOwners().cups.cups);
  return {
    ...league,
    crownedCups: integrationAdapters().crownedCups,
    open: async (championshipYear, inOtherLeague = false) => {
      const { sportLeagueId, sportLeagueSeasonId } = await freshEventEdition(getPrisma(), { championshipYear });
      const cupDefinitionId = await ensureSeasonCupDefinition(sportLeagueId, getPrisma());
      return (await cups.ensure({ leagueId: inOtherLeague ? league.otherLeagueId : league.leagueId, sportLeagueId, sportLeagueSeasonId, cupDefinitionId })).id;
    },
    crown: async (cupId, championshipYear, seed) => {
      const contestIds: string[] = [];
      while (contestIds.length < seed.contests.length) contestIds.push((await league.contest(league.leagueId, championshipYear)).contestId);
      await expect(cups.crown(cupId, crowningOf(cupId, championshipYear, seed, contestIds))).resolves.toMatchObject({ status: 'crowned' });
    },
  };
}

function inMemoryCrownedCups(): CrownedCupsWorld {
  const league = inMemoryLeague();
  const crownedCups = new InMemoryCrownedCups();
  const cups = new InMemoryCups(crownedCups);
  const definition = seasonCupDefinition('tour');
  cups.definitions.push(definition);
  cups.sportLeagueNames.set('tour', TOUR);
  return {
    ...league,
    crownedCups,
    open: async (championshipYear, inOtherLeague = false) => (await cups.ensure({
      leagueId: inOtherLeague ? league.otherLeagueId : league.leagueId, sportLeagueId: 'tour', sportLeagueSeasonId: cups.season('tour', championshipYear).id, cupDefinitionId: definition.id,
    })).id,
    crown: async (cupId, championshipYear, seed) => {
      await cups.crown(cupId, crowningOf(cupId, championshipYear, seed, seed.contests.map(() => randomUUID())));
    },
  };
}

describeRepositoryContract<CrownedCupsWorld>(
  'CrownedCupReader',
  { postgres: postgresCrownedCups, inMemory: inMemoryCrownedCups },
  (world) => {
    /**
     * 2025: crowned, the first two squads champions together and the third behind, over two
     * contests with places and a washout. 2024: crowned, the third squad's. 2023: crowned with no
     * contest in it. 2026: open. Another league's 2025 cup is crowned too.
     */
    async function crownedLeague(w: CrownedCupsWorld) {
      const [ann, bo, cy] = await w.squads(3) as [string, string, string];
      const cups = { last: await w.open(2025), before: await w.open(2024), empty: await w.open(2023), current: await w.open(2026), other: await w.open(2025, true) };
      await w.crown(cups.last, 2025, {
        standings: [[cy, 3, 700, CupTrophy.THIRD], [bo, 1, 900, CupTrophy.CHAMPION], [ann, 1, 900, CupTrophy.CHAMPION]],
        contests: [
          { name: 'Open', startsAt: '2025-06-12T12:00:00.000Z', endedAt: '2025-06-15T23:00:00.000Z', finishes: [[cy, 2, 400], [bo, 1, 900]] },
          { name: 'Washout', startsAt: '2025-05-01T12:00:00.000Z', endedAt: '2025-05-02T23:00:00.000Z', finishes: [] },
          { name: 'Masters', startsAt: '2025-04-10T12:00:00.000Z', endedAt: '2025-04-13T23:00:00.000Z', finishes: [[ann, 1, 900], [cy, 3, 300]] },
          { name: 'Old', startsAt: '2025-07-01T12:00:00.000Z', endedAt: null, finishes: [[cy, 9, 0]] },
        ],
      });
      await w.crown(cups.before, 2024, { standings: [[cy, 1, 500, CupTrophy.CHAMPION]], contests: [{ name: 'Masters', startsAt: '2024-04-10T12:00:00.000Z', endedAt: '2024-04-13T23:00:00.000Z', finishes: [[cy, 1, 500]] }] });
      await w.crown(cups.empty, 2023, { standings: [], contests: [] });
      await w.crown(cups.other, 2025, { standings: [], contests: [{ name: 'Theirs', startsAt: '2025-04-10T12:00:00.000Z', endedAt: '2025-04-13T23:00:00.000Z', finishes: [] }] });
      return { ann, bo, cy, cups };
    }

    describe('CrownedCupReader.findCupsOfYear', () => {
      it('answers the year\'s crowned cups with places best first and every contest by first event start with its squads\' points, none open, of another year or of another league', async () => {
        const w = world();
        const { ann, bo, cy, cups } = await crownedLeague(w);
        const found = await w.crownedCups.findCupsOfYear(w.leagueId, 2025);
        expect(found.map((record) => [record.cup.id, record.cup.championshipYear, record.cup.sportLeagueName, record.crownedAt])).toEqual([[cups.last, 2025, TOUR, CROWNED_AT]]);
        expect(found[0].standings.map((row) => [row.squadId, row.position, row.points, row.trophy])).toEqual([[ann, 1, 900, CupTrophy.CHAMPION], [bo, 1, 900, CupTrophy.CHAMPION], [cy, 3, 700, CupTrophy.THIRD]]);
        expect(found[0].contests.map((contest) => [contest.contestName, contest.finishes])).toEqual([
          ['Masters', [{ squadId: ann, place: 1, points: 900 }, { squadId: cy, place: 3, points: 300 }]],
          ['Washout', []],
          ['Open', [{ squadId: bo, place: 1, points: 900 }, { squadId: cy, place: 2, points: 400 }]],
          ['Old', [{ squadId: cy, place: 9, points: 0 }]],
        ]);
        expect(await w.crownedCups.findCupsOfYear(w.leagueId, 2026)).toEqual([]);
        expect(await w.crownedCups.findCupsOfYear(w.leagueId, 2023)).toEqual([]);
      });
    });

    describe('CrownedCupReader.findStandingsOfYear', () => {
      it('answers each crowned cup of the year with every squad\'s place best first and how many contests somebody placed in', async () => {
        const w = world();
        const { ann, bo, cy, cups } = await crownedLeague(w);
        const found = await w.crownedCups.findStandingsOfYear(w.leagueId, 2025);
        expect(found.map((row) => [row.cup.id, row.contestsCounted, row.standings.map((standing) => standing.squadId)])).toEqual([[cups.last, 3, [ann, bo, cy]]]);
        expect(await w.crownedCups.findStandingsOfYear(w.leagueId, 2026)).toEqual([]);
      });
    });

    describe('CrownedCupReader.findChampions', () => {
      it('answers every crowned cup of the league that held a contest with its champions, several on a tie, none open or of another league', async () => {
        const w = world();
        const { ann, bo, cy, cups } = await crownedLeague(w);
        const found = await w.crownedCups.findChampions(w.leagueId);
        expect(new Map(found.map((row) => [row.cup.id, [row.contestsCounted, row.championSquadIds]]))).toEqual(new Map([[cups.last, [3, [ann, bo]]], [cups.before, [1, [cy]]]]));
        expect((await w.crownedCups.findChampions(w.otherLeagueId)).map((row) => [row.cup.id, row.contestsCounted, row.championSquadIds])).toEqual([[cups.other, 0, []]]);
      });
    });

    describe('CrownedCupReader.findSquadCups and CrownedCupReader.findSquadCupsOfYear', () => {
      it('answers the squad\'s row of every crowned cup, with the field and whether its place is shared, no row where it was not placed, and one year\'s alone when asked', async () => {
        const w = world();
        const { ann, cy, cups } = await crownedLeague(w);
        const every = await w.crownedCups.findSquadCups(w.leagueId, ann);
        expect(new Map(every.map((row) => [row.cup.id, [row.contestsCounted, row.squadCount, row.standing?.points ?? null, row.standing?.tied ?? null]]))).toEqual(new Map<string, unknown>([
          [cups.last, [3, 3, 900, true]], [cups.before, [1, 1, null, null]],
        ]));
        expect(await w.crownedCups.findSquadCupsOfYear(w.leagueId, ann, 2025)).toEqual(every.filter((row) => row.cup.id === cups.last));
        expect((await w.crownedCups.findSquadCupsOfYear(w.leagueId, cy, 2025)).map((row) => [row.standing?.position, row.standing?.tied, row.standing?.trophy])).toEqual([[3, false, CupTrophy.THIRD]]);
        expect(await w.crownedCups.findSquadCupsOfYear(w.leagueId, ann, 2026)).toEqual([]);
      });
    });

    describe('CrownedCupReader.findSquadPoints', () => {
      it('answers the squad\'s points in each contest somebody placed in, in the order they ended with an undated one first, no finish where it did not place, and null for an open cup or another league\'s', async () => {
        const w = world();
        const { ann, cups } = await crownedLeague(w);
        const points = await w.crownedCups.findSquadPoints({ leagueId: w.leagueId, cupId: cups.last }, ann);
        expect([points?.cup.id, points?.points]).toEqual([cups.last, 900]);
        expect(points?.contests.map((contest) => [contest.contestName, contest.finish])).toEqual([
          ['Old', null],
          ['Masters', { place: 1, tiedCount: 1, points: 900, rankedEntryCount: 2 }],
          ['Open', null],
        ]);
        expect((await w.crownedCups.findSquadPoints({ leagueId: w.leagueId, cupId: cups.before }, ann))?.points).toBe(0);
        expect(await w.crownedCups.findSquadPoints({ leagueId: w.leagueId, cupId: cups.current }, ann)).toBeNull();
        expect(await w.crownedCups.findSquadPoints({ leagueId: w.leagueId, cupId: cups.other }, ann)).toBeNull();
      });
    });

    describe('CrownedCupReader.findYearOf', () => {
      it('answers the year of one crowned cup, null for an open one or none', async () => {
        const w = world();
        const { cups } = await crownedLeague(w);
        expect(await w.crownedCups.findYearOf(cups.before)).toBe(2024);
        expect(await w.crownedCups.findYearOf(cups.current)).toBeNull();
        expect(await w.crownedCups.findYearOf(randomUUID())).toBeNull();
      });
    });

    describe('CrownedCupReader.findCrowningResults', () => {
      it('answers the points profile the cup was crowned on and each contest\'s results as saved, one nobody placed in with none, no other cup\'s, and null for an open cup', async () => {
        const w = world();
        const { ann, bo, cy, cups } = await crownedLeague(w);
        const results = await w.crownedCups.findCrowningResults(cups.last);
        const shown = results?.contests.map((row) => JSON.stringify([row.rankedEntryCount, [...row.finishes].sort((left, right) => left.place - right.place).map(({ squadId, place, tiedCount, points }) => [squadId, place, tiedCount, points])])).sort();
        expect(shown).toEqual([
          [0, []],
          [1, [[cy, 9, 1, 0]]],
          [2, [[ann, 1, 1, 900], [cy, 3, 1, 300]]],
          [2, [[bo, 1, 1, 900], [cy, 2, 1, 400]]],
        ].map((row) => JSON.stringify(row)).sort());
        expect(new Set(results?.contests.map((row) => row.contestId)).size).toBe(4);
        expect(results?.pointsProfileId).toEqual(expect.any(String));
        expect(await w.crownedCups.findCrowningResults(cups.current)).toBeNull();
      });
    });
  },
);
