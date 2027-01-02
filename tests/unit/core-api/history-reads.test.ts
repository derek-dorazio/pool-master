/**
 * History and the trophy room read a league's past in a fixed number of reads (#1166): the All
 * years summary and a squad's whole history read every cup, contest and finish of the league
 * once, not once per year and per cup, and still show each year exactly as the year's own
 * Championship and Cups pages do.
 */
import {
  ContestStatus,
  CupContestCount,
  ContestType,
  PlanFeature,
  SeasonSlotStatus,
  TeamIconKey,
  type Cup,
  type Squad,
  SquadStatus,
} from '@poolmaster/shared/domain';
import { buildChampionshipService, buildCupService, buildHistoryService } from '../../../packages/core-api/src/composition/services';
import type { HistoryService } from '../../../packages/core-api/src/modules/history/service';
import { InMemoryClosedYears, closeInMemoryYear } from '../../support/in-memory-closed-years';
import { InMemoryChampionship } from '../../support/in-memory-championship';
import { InMemoryChampionshipProfiles } from '../../support/points-profiles';
import { InMemoryCups, inMemorySeasonId, seasonCupDefinition } from '../../support/in-memory-cups';
import { fakeLeagueRepo, fakeSquadRepo } from '../../support/repo-fakes';
import { typeDefinitionOf } from '../../support/contest-type-definitions';

/** The history service's clock: only where League Home's recently final window opens. */
const HISTORY_NOW = new Date('2026-04-10T12:00:00.000Z');

const LEAGUE = 'league-1';
const EVERY_FEATURE = new Set(Object.values(PlanFeature));
const NOW = new Date('2026-08-01T12:00:00.000Z');
const SPORT_LEAGUES = new Map([['pga', 'PGA Tour'], ['nfl', 'NFL'], ['nba', 'NBA']]);

function squad(id: string, name: string, status: SquadStatus = SquadStatus.ACTIVE): Squad {
  return {
    id,
    leagueId: LEAGUE,
    createdBy: 'user-1',
    name,
    iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
    status,
    createdAt: new Date('2020-01-01T00:00:00.000Z'),
    updatedAt: new Date('2020-01-01T00:00:00.000Z'),
  };
}

/** The Albatross placed in the oldest season and has since left the league. */
const SQUADS = [squad('eagles', 'Eagles'), squad('birdies', 'Birdies'), squad('bogeys', 'Bogeys'), squad('albatross', 'Albatross', SquadStatus.INACTIVE)];

/** Wraps a repository so every call to it is one read counted, as each is one query against Postgres. */
function counted<T extends object>(repository: T, reads: { count: number }): T {
  return new Proxy(repository, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        reads.count += 1;
        return (value as (...params: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

/**
 * A league with a season per year from 2026 back: a cup per sports league each season with two
 * contests settled in it, both won by the Eagles and Birdies tied, 2025's PGA Tour cup crowned,
 * and every year before 2025 closed with its every cup crowned. The Albatross, since inactive, placed only in the oldest of those
 * seasons, and the season before it has a single PGA Tour contest that went final with nobody placed.
 */
async function leagueWithSeasons(seasonCount: number) {
  const cups = new InMemoryCups();
  cups.addLeague(LEAGUE, undefined, 'Pool Cup');
  cups.definitions.push(...[...SPORT_LEAGUES.keys()].map((sportLeagueId) => seasonCupDefinition(sportLeagueId)));
  for (const [id, name] of SPORT_LEAGUES) cups.sportLeagueNames.set(id, name);
  const finishes = new InMemoryChampionship();
  const closedYears = new InMemoryClosedYears();
  const squads = fakeSquadRepo({
    findAllOfLeague: jest.fn().mockResolvedValue(SQUADS),
    findById: jest.fn((id: string) => Promise.resolve(SQUADS.find((row) => row.id === id) ?? null)),
  });
  const reads = { count: 0 };
  const ports = {
    contestFinishes: counted(finishes, reads),
    finalContests: counted(finishes.contests, reads),
    contestYears: counted(finishes.contestYears, reads),
    championshipSeasons: counted(cups.championshipSeasons, reads),
    championshipEvents: counted(cups.championshipEvents, reads),
    trophyContests: counted(finishes.trophies, reads),
    closedYears: counted(closedYears, reads),
    cups: counted(cups, reads),
    cupContests: counted(cups.cupContests, reads),
    crownedCups: counted(cups.crownedCups, reads),
    leagues: counted(cups.leagues, reads),
    pointsProfiles: counted(cups.pointsProfiles, reads),
    championshipProfiles: counted(new InMemoryChampionshipProfiles(), reads),
    squads: counted(squads, reads),
  };
  const cupService = buildCupService(ports, { liveContests: { livePositionsOfMany: () => Promise.resolve(new Map()) }, now: () => NOW });
  const championship = buildChampionshipService(ports, {});
  const history = buildHistoryService({ ...ports, leagues: counted(fakeLeagueRepo(), reads) }, { championship, cups: cupService, now: () => HISTORY_NOW });

  const crown = async (cup: Cup) => {
    const crowning = await cupService.crowningOf(cup);
    if (crowning === null) throw new Error('A finished season\'s cup is due to crown');
    await cups.crown(cup.id, { crownedAt: NOW, ...crowning });
  };
  for (let index = 0; index < seasonCount; index += 1) {
    const championshipYear = 2026 - index;
    for (const sportLeagueId of SPORT_LEAGUES.keys()) {
      await cups.ensure({ leagueId: LEAGUE, sportLeagueId, sportLeagueSeasonId: cups.season(sportLeagueId, championshipYear).id, cupDefinitionId: seasonCupDefinition(sportLeagueId).id });
      // Each Season's schedule is stated complete (#2644): its Season cup covers every slot.
      cups.stateScheduleComplete(sportLeagueId, championshipYear);
      const oldest = index === seasonCount - 1;
      const contests: Array<[day: number, places: Array<[squadId: string, position: number]>]> = [
        [1, [['eagles', 1], ['birdies', 1], ['bogeys', 3], ...(oldest ? [['albatross', 4] as [string, number]] : [])]],
        [2, [['birdies', 1], ['eagles', 1], ...(oldest ? [['albatross', 3] as [string, number]] : []), ['bogeys', 4]]],
      ];
      for (const [day, places] of contests) {
        const id = `${sportLeagueId}-${championshipYear}-${day}`;
        const completedAt = new Date(Date.UTC(championshipYear, 3, day + [...SPORT_LEAGUES.keys()].indexOf(sportLeagueId) * 3, 20));
        cups.contests.push({
          leagueId: LEAGUE,
          championshipYear,
          sportLeagueId,
          id,
          name: `Contest ${id}`,
          status: ContestStatus.COMPLETED,
          contestType: ContestType.TIERED,
          countsInCups: true,
          slotDefinitionIds: [`slot-${String(day)}`],
          firstEventStartsAt: new Date(completedAt.getTime() - 86_400_000),
          completedAt,
        });
        const ranked = places.map(([squadId, position]) => ({ squadId, position }));
        cups.rankedEntries.push(...ranked.map((entry) => ({ ...entry, contestId: id })));
        // Its Season slot is made and finished: a cup whose slots are not made never crowns.
        cups.seasonSlots.push({ id: `season-slot-${id}`, sportLeagueId, championshipYear, slotDefinitionId: `slot-${String(day)}`, status: SeasonSlotStatus.COMPLETED, endsAt: completedAt, lastDay: null, event: null });
        cups.settle(id);
        finishes.contestSettledAt.set(id, completedAt);
        await championship.recordContestFinishes({ id, leagueId: LEAGUE, championshipYear, status: ContestStatus.ACTIVE, typeDefinition: typeDefinitionOf(ContestType.TIERED) }, ranked);
      }
    }
    // A year closes only once its every cup is crowned; last year, not closed yet, has one crowned.
    for (const cup of cups.cups.filter((row) => row.sportLeagueSeasonId === inMemorySeasonId({ sportLeagueId: row.sportLeagueId, championshipYear }) && (championshipYear < 2025 || (championshipYear === 2025 && row.sportLeagueId === 'pga')))) await crown(cup);
  }
  const quietYear = 2026 - seasonCount;
  await cups.ensure({ leagueId: LEAGUE, sportLeagueId: 'pga', sportLeagueSeasonId: cups.season('pga', quietYear).id, cupDefinitionId: seasonCupDefinition('pga').id });
  cups.stateScheduleComplete('pga', quietYear);
  const quietAt = new Date(Date.UTC(quietYear, 5, 1, 20));
  cups.contests.push({
    leagueId: LEAGUE,
    championshipYear: quietYear,
    sportLeagueId: 'pga',
    id: `fun-${String(quietYear)}`,
    name: 'Just for fun',
    status: ContestStatus.COMPLETED,
    contestType: ContestType.TIERED,
    countsInCups: true,
    slotDefinitionIds: ['slot-fun'],
    firstEventStartsAt: new Date(quietAt.getTime() - 86_400_000),
    completedAt: quietAt,
  });
  cups.seasonSlots.push({ id: `season-slot-fun-${String(quietYear)}`, sportLeagueId: 'pga', championshipYear: quietYear, slotDefinitionId: 'slot-fun', status: SeasonSlotStatus.COMPLETED, endsAt: quietAt, lastDay: null, event: null });
  cups.settle(`fun-${String(quietYear)}`);
  finishes.contestSettledAt.set(`fun-${String(quietYear)}`, quietAt);
  await championship.recordContestFinishes({ id: `fun-${String(quietYear)}`, leagueId: LEAGUE, championshipYear: quietYear, status: ContestStatus.ACTIVE, typeDefinition: typeDefinitionOf(ContestType.TIERED) }, []);
  if (quietYear < 2025) for (const cup of cups.cups.filter((row) => row.sportLeagueSeasonId === inMemorySeasonId({ sportLeagueId: 'pga', championshipYear: quietYear }))) await crown(cup);
  // Every year but this one and the one before it is closed, so a history reads both parts.
  for (let championshipYear = quietYear; championshipYear < 2025; championshipYear += 1) {
    closeInMemoryYear(closedYears, finishes, { leagueId: LEAGUE, championshipYear }, { squads: SQUADS });
  }
  reads.count = 0;
  return { history, championship, cupService, reads };
}

async function readsFor(seasonCount: number, read: (history: HistoryService) => Promise<unknown>): Promise<number> {
  const { history, reads } = await leagueWithSeasons(seasonCount);
  await read(history);
  return reads.count;
}

describe('History reads (#1166)', () => {
  it('reads the All years summary of a ten-season league in no more reads than a two-season one', async () => {
    const summary = (history: HistoryService) => history.getSummary(LEAGUE);

    const [twoSeasons, tenSeasons] = [await readsFor(2, summary), await readsFor(10, summary)];

    expect(tenSeasons).toBe(twoSeasons);
  });

  it('reads a squad\'s whole history of a ten-season league in no more reads than a two-season one', async () => {
    const squadHistory = (history: HistoryService) => history.getSquadAllTimeHistory(LEAGUE, 'eagles', EVERY_FEATURE);

    const [twoSeasons, tenSeasons] = [await readsFor(2, squadHistory), await readsFor(10, squadHistory)];

    expect(tenSeasons).toBe(twoSeasons);
  });

  it('reads a season of three cups in no more reads than a season of one', async () => {
    const { cupService, reads } = await leagueWithSeasons(1);
    reads.count = 0;
    // The season before the league's one full season has a single cup.
    const quiet = await cupService.listSeasonCups(LEAGUE, 2025);
    const oneCup = reads.count;
    reads.count = 0;

    const season = await cupService.listSeasonCups(LEAGUE, 2026);

    expect([quiet.length, season.length, reads.count <= oneCup]).toEqual([1, 3, true]);
  });

  it('shows every year of the summary with the same cups on show, contests counted and leaders as that season\'s Cups page, and none with nothing counted', async () => {
    const { history, cupService } = await leagueWithSeasons(3);

    const summary = await history.getSummary(LEAGUE);

    for (const year of summary.years) {
      const seasonCups = await cupService.listSeasonCups(LEAGUE, year.year);
      // Every year sent has something to show (#4392): the season nothing counted in is left out.
      expect(year.cups).toEqual(seasonCups.filter((view) => view.isShown).map((view) => ({
        cup: view.cup,
        contestsCounted: view.contests.filter((row) => row.count === CupContestCount.COUNTED).length,
        winners: view.standings.filter((row) => row.position === 1 && row.points > 0).map((row) => row.squad),
      })));
    }
    expect(summary.years.map((year) => [year.year, year.cups.length, year.champions.map((squad) => squad.name)])).toEqual([
      [2026, 3, ['Birdies', 'Eagles']],
      [2025, 3, ['Birdies', 'Eagles']],
      [2024, 3, ['Birdies', 'Eagles']],
    ]);
    const [quietCup] = await cupService.listSeasonCups(LEAGUE, 2023);
    expect([quietCup.isShown, quietCup.contests.map((row) => row.count)]).toEqual([false, [CupContestCount.NO_RESULT]]);
  });

  it('shows every year a squad placed in on its history, tied, active or since gone, with the same championship and cup rows as that year\'s Championship tab and Cups page', async () => {
    const { history, championship, cupService } = await leagueWithSeasons(3);

    for (const squadId of ['eagles', 'albatross']) {
      const squadHistory = await history.getSquadAllTimeHistory(LEAGUE, squadId, EVERY_FEATURE);

      for (const year of squadHistory.years.placed) {
        const championshipYear = await championship.getYear(LEAGUE, year.year);
        const seasonCups = await cupService.listSeasonCups(LEAGUE, year.year);
        const standing = championshipYear.standings.find((row) => row.squad.id === squadId);
        // The tabs' rows also carry the podium place and lead margin, which take the whole ranking.
        expect([standing === undefined ? null : { standing, isOver: championshipYear.isOver, contestsCounted: championshipYear.contestsCounted }])
          .toMatchObject([year.championship === null ? null : { standing: year.championship.standing, isOver: year.championship.isOver, contestsCounted: year.championship.contestsCounted }]);
        expect(seasonCups
          .filter((view) => view.isShown)
          .flatMap((view) => view.standings.filter((row) => row.squad.id === squadId))).toMatchObject(year.cups.map((cup) => cup.standing));
      }
    }
    const eagles = await history.getSquadAllTimeHistory(LEAGUE, 'eagles', EVERY_FEATURE);
    const albatross = await history.getSquadAllTimeHistory(LEAGUE, 'albatross', EVERY_FEATURE);
    expect(eagles.years.placed.map((year) => [year.year, year.cups.length, year.championship?.standing.displayPosition])).toEqual([
      [2026, 3, 'T1'], [2025, 3, 'T1'], [2024, 3, 'T1'],
    ]);
    // Gone since 2024: no line for a year it never placed in, its 2024 rows kept.
    expect(albatross.years.placed.map((year) => [year.year, year.championship?.standing.played ?? null, year.cups.length])).toEqual([
      [2024, 6, 3],
    ]);
  });
});
