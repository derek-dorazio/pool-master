/**
 * Cup standings (#841), worked out on read from the contests' frozen places: which contests
 * count, how a squad scores from its best entry, how ties and movement read, and what a squad's
 * breakdown holds; which cups a Season's definitions make and count (#2036), and when one is due
 * to crown.
 */
import {
  ContestStatus,
  CupContestCount,
  CupCoverage,
  CupName,
  CupStatus,
  CupTrophy,
  ContestType,
  PodiumPlace,
  SeasonSlotStatus,
  TeamIconKey,
  type Cup,
  type RankedContestEntry,
  type Squad,
  SquadStatus,
} from '@poolmaster/shared/domain';
import { buildCupService } from '../../../packages/core-api/src/composition/services';
import type { OpenYears } from '../../../packages/core-api/src/modules/championship/open-championship-reader';
import type { CupService } from '../../../packages/core-api/src/modules/cups/service';
import { InMemoryCups, seasonCupDefinition, type InMemoryCupContest, type InMemorySeasonKey } from '../../support/in-memory-cups';
import { fakeSquadRepo } from '../../support/repo-fakes';
import { ALL_CONTESTS_PROFILE, scoringOn, STANDARD_PROFILE, TOP_TEN_PROFILE } from '../../support/points-profiles';
import { expectDefined } from '../../support/expect-defined';

const LEAGUE = 'league-1';
const PGA = 'sport-league-pga';
const NFL = 'sport-league-nfl';
const KEY = { leagueId: LEAGUE, championshipYear: 2026, sportLeagueId: PGA };
const CROWNED_AT = new Date('2026-09-30T12:00:00.000Z');
const PGA_SEASON_CUP = seasonCupDefinition(PGA);
const NFL_SEASON_CUP = seasonCupDefinition(NFL);
/** The PGA Tour's Majors Cup: tiered contests on the four majors only. */
const PGA_MAJORS_CUP = seasonCupDefinition(PGA, {
  id: 'pga-majors-cup',
  key: 'MAJORS',
  coverage: CupCoverage.LISTED_SLOTS,
  nameKind: CupName.MAJORS,
  slotDefinitionIds: ['slot-masters', 'slot-open'],
  contestTypes: [ContestType.TIERED],
});

function squad(id: string, name: string, overrides: Partial<Squad> = {}): Squad {
  return {
    id,
    leagueId: LEAGUE,
    createdBy: 'user-1',
    name,
    iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
    status: SquadStatus.ACTIVE,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

const EAGLES = squad('eagles', 'Eagles');
const BIRDIES = squad('birdies', 'Birdies');
const BOGEYS = squad('bogeys', 'Bogeys');

/** One cup as its season's Cups page reads it: the season list, found by id. */
async function cupViewOf(service: CupService, cups: InMemoryCups, cupId: string) {
  const cup = expectDefined(cups.cups.find((row) => row.id === cupId));
  return expectDefined((await service.listSeasonCups(cup.leagueId, expectDefined(cups.seasons.find((season) => season.id === cup.sportLeagueSeasonId)).championshipYear)).find((view) => view.cup.id === cupId));
}

/** What a CupService reads: the fake's cups and what they ask of other owners, its leagues and profiles, the squads, and each live contest's places as they stand. */
function serviceDeps(cups: InMemoryCups, squads: Squad[] = [EAGLES, BIRDIES, BOGEYS], live = new Map<string, RankedContestEntry[]>()) {
  return {
    cups,
    crownedCups: cups.crownedCups,
    cupContests: cups.cupContests,
    contestFinishes: cups.contestFinishes,
    championshipSeasons: cups.championshipSeasons,
    championshipEvents: cups.championshipEvents,
    leagues: cups.leagues,
    pointsProfiles: cups.pointsProfiles,
    liveContests: { livePositionsOfMany: async (contests: ReadonlyArray<{ id: string }>) => new Map(contests.map(({ id: contestId }) => [contestId, live.get(contestId) ?? []])) },
    squads: fakeSquadRepo({
      findAllOfLeague: jest.fn().mockResolvedValue(squads),
      findById: jest.fn().mockImplementation(async (id: string) => squads.find((candidate) => candidate.id === id) ?? null),
    }),
    now: () => CROWNED_AT,
  };
}

function build(squads: Squad[] = [EAGLES, BIRDIES, BOGEYS]) {
  const cups = new InMemoryCups();
  cups.addLeague(LEAGUE);
  cups.definitions.push(PGA_SEASON_CUP, NFL_SEASON_CUP);
  cups.sportLeagueNames.set(PGA, 'PGA Tour').set(NFL, 'NFL');
  // The 2026 PGA Tour Season's schedule is stated complete (#2644): its Season Cup covers every slot.
  cups.stateScheduleComplete(KEY.sportLeagueId, KEY.championshipYear);
  /** Each live contest's leaderboard places as they stand. */
  const live = new Map<string, RankedContestEntry[]>();
  const deps = serviceDeps(cups, squads, live);
  const service = buildCupService(deps, deps);
  /** The league's Season Cup of the key's Season and sports league, as contest creation makes it. */
  const ensure = ({ leagueId, sportLeagueId, championshipYear }: InMemorySeasonKey & { leagueId: string }, cupDefinitionId = seasonCupDefinition(sportLeagueId).id) =>
    cups.ensure({ leagueId, sportLeagueId, sportLeagueSeasonId: cups.season(sportLeagueId, championshipYear).id, cupDefinitionId });
  /** Crowns the cup as the crowning job does once it is due, and reads it back. */
  const crown = async (cupId: string) => {
    const cup = cups.cups.find((row) => row.id === cupId);
    const crowning = cup && await service.crowningOf(cup);
    if (!crowning) throw new Error(`Cup ${cupId} is not due to crown`);
    await cups.crown(cupId, { crownedAt: CROWNED_AT, ...crowning });
    return cupViewOf(service, cups, cupId);
  };
  let day = 0;
  /**
   * A tiered contest of the 2026 PGA Tour season on its own slot, final on the next day unless
   * told otherwise, with its ranked entries: its places as they stand while it is live. Its slot's
   * Season slot is made, finished that day, unless told it is not made yet.
   */
  const contest = (id: string, places: Array<[squadId: string, position: number]>, overrides: Partial<InMemoryCupContest> = {}, { slotMade = true }: { slotMade?: boolean } = {}) => {
    day += 1;
    if (slotMade) {
      cups.seasonSlots.push({
        id: `season-slot-${id}`, sportLeagueId: overrides.sportLeagueId ?? KEY.sportLeagueId, championshipYear: overrides.championshipYear ?? KEY.championshipYear, slotDefinitionId: `slot-${id}`,
        status: SeasonSlotStatus.COMPLETED, endsAt: new Date(Date.UTC(2026, 3, day, 18)), lastDay: null, event: null,
      });
    }
    const status = overrides.status ?? ContestStatus.COMPLETED;
    cups.contests.push({
      ...KEY,
      id,
      name: `Contest ${id}`,
      status,
      contestType: ContestType.TIERED,
      countsInCups: true,
      slotDefinitionIds: [`slot-${id}`],
      firstEventStartsAt: new Date(Date.UTC(2026, 3, day)),
      completedAt: status === ContestStatus.COMPLETED ? new Date(Date.UTC(2026, 3, day, 20)) : null,
      ...overrides,
    });
    cups.rankedEntries.push(...places.map(([squadId, position]) => ({ contestId: id, squadId, position })));
    if (status === ContestStatus.ACTIVE) {
      live.set(id, places.map(([squadId, position]) => ({ squadId, position })));
    }
    const completedAt = cups.contests.at(-1)?.completedAt ?? null;
    if (completedAt !== null) {
      cups.settle(id);
    }
  };
  return { cups, service, contest, ensure, crown };
}

describe('CupService (#841)', () => {
  it('makes the league one cup per Season definition that counts a new contest, once however many contests ask', async () => {
    const { cups, service, contest } = build();
    cups.definitions.push(PGA_MAJORS_CUP);
    contest('masters', [], { status: ContestStatus.OPEN });
    contest('players', [], { status: ContestStatus.OPEN });

    await service.ensureCups('masters');
    await service.ensureCups('masters');
    await service.ensureCups('players');

    // The Masters counts in the Season Cup and the Majors Cup; the Players only in the Season Cup.
    expect(cups.cups.map((cup) => cup.cupDefinitionId)).toEqual([PGA_SEASON_CUP.id, PGA_MAJORS_CUP.id]);
  });

  it('makes no cup for a contest no definition counts: a type the cups leave out, a template that counts in none, or a gone contest', async () => {
    const { cups, service, contest } = build();
    contest('squares', [], { status: ContestStatus.OPEN, contestType: ContestType.SQUARES });
    contest('season-long', [], { status: ContestStatus.OPEN, countsInCups: false });

    await service.ensureCups('squares');
    await service.ensureCups('season-long');
    await service.ensureCups('gone');

    expect(cups.cups).toEqual([]);
  });

  it('counts in a listed-slots cup only the contests on its listed slots, and in each cup only the contest types it lists', async () => {
    const { cups, service, contest, ensure } = build();
    cups.definitions.push(PGA_MAJORS_CUP);
    await ensure(KEY);
    await ensure(KEY, PGA_MAJORS_CUP.id);
    contest('masters', [['eagles', 1]]);
    contest('players', [['birdies', 1]]);
    contest('open', [['bogeys', 1]], { contestType: ContestType.BUDGET_PICK });

    const views = await service.listSeasonCups(LEAGUE, 2026);

    expect(views.map((view) => [view.cup.nameKind, view.contests.map((row) => row.id)])).toEqual([
      [CupName.SEASON, ['masters', 'players', 'open']],
      [CupName.MAJORS, ['masters']],
    ]);
  });

  it('counts a single-slot Clutch Card\'s finishes in the Clutch Cup, and neither the whole-playoff card nor a tiered contest in the same Season', async () => {
    const { cups, service, contest, ensure } = build();
    const clutchCup = seasonCupDefinition(PGA, { id: 'clutch-cup', key: 'CLUTCH', nameKind: CupName.CLUTCH, contestTypes: [ContestType.CLUTCH_CARD] });
    cups.definitions.push(clutchCup);
    await ensure(KEY, clutchCup.id);
    contest('conference-finals', [['eagles', 1]], { contestType: ContestType.CLUTCH_CARD });
    contest('whole-playoff', [['birdies', 1]], { contestType: ContestType.CLUTCH_CARD, countsInCups: false });
    contest('tiered', [['bogeys', 1]]);
    contest('finals', [['birdies', 1]], { contestType: ContestType.CLUTCH_CARD });

    const views = await service.listSeasonCups(LEAGUE, 2026);

    expect(views.filter((view) => view.cup.nameKind === CupName.CLUTCH).map((view) => view.contests.map((row) => row.id))).toEqual([
      ['conference-finals', 'finals'],
    ]);
  });

  it('answers the cups, open or crowned, whose definition counts a contest, and none for a contest no cup counts', async () => {
    const { cups, service, contest, ensure } = build();
    cups.definitions.push(PGA_MAJORS_CUP);
    const season = await ensure(KEY);
    const majors = await ensure(KEY, PGA_MAJORS_CUP.id);
    contest('masters', [['eagles', 1]]);
    contest('players', [['birdies', 1]]);
    contest('squares', [], { contestType: ContestType.SQUARES });

    await expect(service.cupsCountingContest('masters')).resolves.toEqual([season, majors]);
    await expect(service.cupsCountingContest('players')).resolves.toEqual([season]);
    await expect(service.cupsCountingContest('squares')).resolves.toEqual([]);
    await expect(service.cupsCountingContest('gone')).resolves.toEqual([]);
  });

  it('orders a season\'s cups by sports league name, then each league\'s cups by their name kind, open and crowned alike', async () => {
    const { cups, service, contest, ensure, crown } = build();
    cups.definitions.push(PGA_MAJORS_CUP);
    const majors = await ensure(KEY, PGA_MAJORS_CUP.id);
    await ensure(KEY);
    await ensure({ ...KEY, sportLeagueId: NFL });
    contest('masters', [['eagles', 1]]);
    contest('open', [['eagles', 1]]);
    contest('bowl', [['bogeys', 1]], { sportLeagueId: NFL });
    await crown(majors.id);

    const listed = await service.listSeasonCups(LEAGUE, 2026);

    expect(listed.map((view) => [view.cup.sportLeagueName, view.cup.nameKind, view.cup.status])).toEqual([
      ['NFL', CupName.SEASON, CupStatus.OPEN], ['PGA Tour', CupName.SEASON, CupStatus.OPEN], ['PGA Tour', CupName.MAJORS, CupStatus.CROWNED],
    ]);
  });

  it('names the cup from its season and sports league and ranks squads by Standard points from their best entry', async () => {
    const { service, contest, ensure } = build();
    await ensure(KEY);
    // The Eagles' second entry finishes 3rd: only their best, 1st, scores, but it still holds 3rd.
    contest('masters', [['eagles', 1], ['birdies', 2], ['eagles', 3], ['bogeys', 4]]);

    const [cup] = await service.listSeasonCups(LEAGUE, 2026);

    expect(cup.cup.sportLeagueName).toBe('PGA Tour');
    expect(cup.standings.map((row) => [row.squad.name, row.displayPosition, row.points, row.wins, row.podiums, row.contestsCounted])).toEqual([
      ['Eagles', '1', 1000, 1, 1, 1],
      ['Birdies', '2', 800, 0, 1, 1],
      ['Bogeys', '3', 550, 0, 0, 1],
    ]);
  });

  it('counts every final contest with places, and lists open, live and resultless ones as such, and no draft', async () => {
    const { service, contest, ensure } = build();
    await ensure(KEY);
    contest('final', [['eagles', 1], ['birdies', 2]]);
    contest('live', [], { status: ContestStatus.ACTIVE });
    contest('open', [], { status: ContestStatus.OPEN });
    contest('skins-game', [['birdies', 1], ['eagles', 2]]);
    contest('washed-out', []);
    contest('draft', [], { status: ContestStatus.DRAFT });

    const [cup] = await service.listSeasonCups(LEAGUE, 2026);

    expect(cup.contests.map((row) => [row.id, row.count, row.winners.map((winner) => winner.name)])).toEqual([
      ['final', CupContestCount.COUNTED, ['Eagles']],
      ['live', CupContestCount.LIVE, []],
      ['open', CupContestCount.OPEN, []],
      ['skins-game', CupContestCount.COUNTED, ['Birdies']],
      ['washed-out', CupContestCount.NO_RESULT, []],
    ]);
    expect(cup.standings.find((row) => row.squad.id === 'eagles')?.points).toBe(1800);
  });

  it('names the contest that will count next: the live one before an open one that starts sooner, then the open one that starts first, and none once every contest is final or the cup is crowned', async () => {
    const { cups, service, contest, ensure, crown } = build();
    const { id: cupId } = await ensure(KEY);
    contest('final', [['eagles', 1]]);
    contest('open-soon', [], { status: ContestStatus.OPEN });
    contest('open-later', [], { status: ContestStatus.OPEN });
    contest('live', [], { status: ContestStatus.ACTIVE });
    const next = async () => (await cupViewOf(service, cups, cupId)).nextContestToCount;
    const finish = (id: string) => {
      const row = expectDefined(cups.contests.find((candidate) => candidate.id === id));
      Object.assign(row, { status: ContestStatus.COMPLETED, completedAt: new Date('2026-05-01T20:00:00.000Z') });
      cups.settle(id);
    };

    expect(await next()).toMatchObject({ id: 'live', count: CupContestCount.LIVE });
    finish('live');
    expect(await next()).toMatchObject({ id: 'open-soon', count: CupContestCount.OPEN });
    finish('open-soon');
    finish('open-later');
    expect(await next()).toBeNull();
    expect((await crown(cupId)).nextContestToCount).toBeNull();
  });

  it('marks one cup of each sports league as the one its name alone opens: its Season Cup, else its first listed, open or crowned', async () => {
    const { cups, service, contest, ensure, crown } = build();
    const marginOfNfl = seasonCupDefinition(NFL, { id: 'nfl-margin-cup', key: 'MARGIN', nameKind: CupName.MARGIN });
    const majorsOfNfl = seasonCupDefinition(NFL, { id: 'nfl-majors-cup', key: 'MAJORS', nameKind: CupName.MAJORS });
    cups.definitions.push(PGA_MAJORS_CUP, majorsOfNfl, marginOfNfl);
    await ensure(KEY, PGA_MAJORS_CUP.id);
    const seasonCup = await ensure(KEY);
    await ensure({ ...KEY, sportLeagueId: NFL }, majorsOfNfl.id);
    await ensure({ ...KEY, sportLeagueId: NFL }, marginOfNfl.id);
    contest('masters', [['eagles', 1]]);
    contest('open', [['eagles', 1]]);
    contest('bowl', [['bogeys', 1]], { sportLeagueId: NFL });
    const marks = async () => (await service.listSeasonCups(LEAGUE, 2026)).map((view) => [view.cup.sportLeagueName, view.cup.nameKind, view.isSportLeagueDefault]);
    const expected = [
      ['NFL', CupName.MARGIN, true], ['NFL', CupName.MAJORS, false], ['PGA Tour', CupName.SEASON, true], ['PGA Tour', CupName.MAJORS, false],
    ];

    expect(await marks()).toEqual(expected);
    await crown(seasonCup.id);
    expect(await marks()).toEqual(expected);
  });

  it('scores every contest x1, and shares a place between squads equal on points, wins and podiums', async () => {
    const { service, contest, ensure } = build();
    await ensure(KEY);
    contest('players', [['eagles', 1], ['birdies', 2]]);
    contest('open', [['birdies', 1], ['eagles', 2]]);

    const [cup] = await service.listSeasonCups(LEAGUE, 2026);

    expect(cup.standings.map((row) => [row.squad.name, row.displayPosition, row.points])).toEqual([
      ['Birdies', 'T1', 1800],
      ['Eagles', 'T1', 1800],
      ['Bogeys', '3', 0],
    ]);
  });

  it('scores with the league\'s points profile', async () => {
    const { cups, service, contest, ensure } = build();
    cups.addLeague(LEAGUE, TOP_TEN_PROFILE);
    await ensure(KEY);
    contest('masters', [['eagles', 1], ['birdies', 2]]);

    const [cup] = await service.listSeasonCups(LEAGUE, 2026);

    expect(cup.standings.map((row) => row.points)).toEqual([250, 180, 0]);
  });

  it('takes the same one of two contests that ended together as the latest on the Cups page and on a squad\'s page, whichever event started first', async () => {
    const { cups, service, contest, ensure } = build();
    await ensure(KEY);
    const together = new Date('2026-04-20T23:00:00.000Z');
    // The one listed last by its event's start is not the one that is last by id.
    contest('z-longer', [['birdies', 1]], { completedAt: together, firstEventStartsAt: new Date('2026-04-10T12:00:00.000Z') });
    contest('a-shorter', [['eagles', 1], ['birdies', 2]], { completedAt: together, firstEventStartsAt: new Date('2026-04-17T12:00:00.000Z') });
    const openYear: OpenYears = { leagueId: LEAGUE, cupName: 'Pool Cup', leagueSquads: [EAGLES, BIRDIES, BOGEYS], finishes: cups.finishes.map((finish) => ({ ...finish, leagueId: LEAGUE, championshipYear: 2026, settledAt: together })), profiles: { points: STANDARD_PROFILE, championship: ALL_CONTESTS_PROFILE }, cupContestIds: new Set() };

    const [page] = await service.listSeasonCups(LEAGUE, 2026);
    const rows = await Promise.all([EAGLES, BIRDIES, BOGEYS].map(async (each) => (await service.listSquadCupsOfYear(openYear, each, 2026)).at(0)?.standing));

    const movementOf = (standings: ReadonlyArray<{ squad: Squad; movement: number | null } | null | undefined>) => new Map(standings.map((row) => [row?.squad.id, row?.movement]));
    expect(movementOf(page.standings)).toEqual(new Map([['birdies', 1], ['eagles', -1], ['bogeys', 0]]));
    expect(movementOf(rows)).toEqual(movementOf(page.standings));
  });

  it('names an open cup\'s leader and its margin on its row, and no leader while nothing has counted (#4392)', async () => {
    const { contest, ensure, service } = build();
    await ensure(KEY);
    const podium = async () => (await service.listSeasonCups(LEAGUE, 2026)).at(0)?.standings.map((row) => [row.podiumPlace, row.leadMargin]);
    contest('open', []);
    const before = await podium();
    contest('masters', [['eagles', 1], ['birdies', 2]]);

    expect(before).toEqual([[null, null], [null, null], [null, null]]);
    expect(await podium()).toEqual([[PodiumPlace.FIRST, 200], [PodiumPlace.SECOND, null], [null, null]]);
  });

  it('sends every squad tied for a cup\'s 1st, however many there are (#4392)', async () => {
    const field = Array.from({ length: 120 }, (_, index): Squad => ({ ...EAGLES, id: `squad-${String(index)}`, name: `Squad ${String(index)}` }));
    const { contest, ensure, service } = build(field);
    await ensure(KEY);
    contest('masters', field.map((each): [string, number] => [each.id, 1]));

    const [cup] = await service.listSeasonCups(LEAGUE, 2026);

    expect(cup.standings.filter((row) => row.podiumPlace === PodiumPlace.FIRST)).toHaveLength(120);
  });

  it('moves squads by the places they gained or lost in the latest contest to go final, and shows no movement before two have', async () => {
    const { service, contest, ensure } = build();
    await ensure(KEY);
    contest('first', [['eagles', 1], ['birdies', 2], ['bogeys', 3]]);

    const [afterOne] = await service.listSeasonCups(LEAGUE, 2026);
    expect(afterOne.standings.map((row) => row.movement)).toEqual([null, null, null]);

    contest('second', [['bogeys', 1], ['birdies', 2], ['eagles', 3]]);
    const [afterTwo] = await service.listSeasonCups(LEAGUE, 2026);

    // Eagles 100 + 65, Bogeys 65 + 100, Birdies 80 + 80: Bogeys climb from 3rd to T1.
    expect(afterTwo.standings.map((row) => [row.squad.name, row.displayPosition, row.movement])).toEqual([
      ['Bogeys', 'T1', 2],
      ['Eagles', 'T1', 0],
      ['Birdies', '3', -1],
    ]);
  });

  it('carries each squad\'s running total after each counted contest in the order they went final, 0 where it had no entry', async () => {
    const { service, contest, ensure } = build();
    await ensure(KEY);
    contest('first', [['eagles', 1], ['birdies', 2]]);
    contest('open', [['bogeys', 1]], { status: ContestStatus.OPEN });
    contest('second', [['bogeys', 1], ['eagles', 2]]);

    const [cup] = await service.listSeasonCups(LEAGUE, 2026);

    expect(Object.fromEntries(cup.standings.map((row) => [row.squad.name, row.pointsAfter]))).toEqual({
      Eagles: [1000, 1800],
      Birdies: [800, 800],
      Bogeys: [0, 1000],
    });
  });

  it('shows every active squad at 0, and an inactive squad only once it has placed', async () => {
    const retired = squad('retired', 'Retired', { status: SquadStatus.INACTIVE });
    const gone = squad('gone', 'Gone', { status: SquadStatus.INACTIVE });
    const { service, contest, ensure } = build([EAGLES, BIRDIES, retired, gone]);
    await ensure(KEY);
    contest('masters', [['retired', 1]]);

    const [cup] = await service.listSeasonCups(LEAGUE, 2026);

    expect(cup.standings.map((row) => [row.squad.name, row.points])).toEqual([
      ['Retired', 1000],
      ['Birdies', 0],
      ['Eagles', 0],
    ]);
  });

  it('breaks one squad\'s points down contest by contest in the order they went final, with no place where it had no entry, finding the cup by its id', async () => {
    const { cups, service, contest, ensure } = build();
    await ensure(KEY);
    await ensure({ ...KEY, sportLeagueId: NFL });
    contest('masters', [['eagles', 2], ['birdies', 2]]);
    contest('open', [['birdies', 1]]);
    const pgaCup = cups.cups.find((cup) => cup.sportLeagueId === PGA);

    const breakdown = await service.getSquadPoints(LEAGUE, pgaCup?.id ?? '', 'eagles');

    expect(breakdown.cup.id).toBe(pgaCup?.id);
    expect(breakdown.cup.sportLeagueName).toBe('PGA Tour');
    expect(breakdown.points).toBe(725);
    expect(breakdown.contests.map((row) => [row.id, row.finish?.place ?? null, row.finish?.tiedCount ?? null, row.points])).toEqual([
      ['masters', 2, 2, 725],
      ['open', null, null, 0],
    ]);
  });

  it('leaves out of the season list a cup none of whose contests is listed, as when its only contest moved to another season, while the cup itself still opens', async () => {
    const { cups, service, contest, ensure } = build();
    await ensure(KEY);
    await ensure({ ...KEY, sportLeagueId: NFL });
    contest('masters', [['eagles', 1]]);
    const emptyCupId = cups.cups.find((cup) => cup.sportLeagueId === NFL)?.id ?? '';

    const listed = await service.listSeasonCups(LEAGUE, 2026);

    expect(listed.map((view) => view.cup.sportLeagueName)).toEqual(['PGA Tour']);
    expect(listed.map((view) => view.cup.id)).not.toContain(emptyCupId);
  });

  /** A 2026 with an open cup in each of two sports leagues, and a 2025 whose one cup is crowned; a season with no cup and a draft-only one. */
  async function twoSeasons() {
    const built = build();
    const { cups, contest, ensure, crown } = built;
    await ensure(KEY);
    await ensure({ ...KEY, sportLeagueId: NFL });
    const lastSeason = await ensure({ ...KEY, championshipYear: 2025 });
    contest('masters', [['eagles', 1], ['birdies', 2]]);
    contest('bowl', [['bogeys', 1]], { sportLeagueId: NFL });
    contest('last-masters', [['birdies', 1]], { championshipYear: 2025 });
    // A contest moved to 2024 whose season has no cup, and a 2027 draft.
    contest('moved', [], { championshipYear: 2024, status: ContestStatus.OPEN });
    contest('next', [], { championshipYear: 2027, status: ContestStatus.DRAFT });
    cups.stateScheduleComplete(PGA, 2025);
    await crown(lastSeason.id);
    return built;
  }

  /** What a history page reads of the league's open years, on the finishes the cups' contests settled with. */
  async function openYearsOf(cups: InMemoryCups): Promise<OpenYears> {
    const finishes = await cups.contestFinishes.findOfContests(cups.contests.map((row) => row.id));
    return {
      leagueId: LEAGUE,
      cupName: 'Pool Cup',
      leagueSquads: [EAGLES, BIRDIES, BOGEYS],
      ...scoringOn(),
      finishes: finishes.map((finish) => ({ ...finish, leagueId: LEAGUE, championshipYear: 2026, settledAt: CROWNED_AT })),
    };
  }

  it('lists every season\'s cups with their champions, an open one\'s leaders, as each season\'s own list ranks them, none for a season with no cup or only a draft (#1166)', async () => {
    const { cups: world, service } = await twoSeasons();

    const cups = await service.listCupChampions(await openYearsOf(world));

    expect(cups.map((row) => [row.cup.championshipYear, row.cup.sportLeagueName, row.cup.status, row.contestsCounted, row.winners.map((winner) => winner.name)]).sort((left, right) => String(left).localeCompare(String(right)))).toEqual([
      [2025, 'PGA Tour', CupStatus.CROWNED, 1, ['Birdies']],
      [2026, 'NFL', CupStatus.OPEN, 1, ['Bogeys']],
      [2026, 'PGA Tour', CupStatus.OPEN, 1, ['Eagles']],
    ]);
  });

  it('gives one squad its row of every cup, and of one season\'s, each the row that season\'s list shows it, with the field and the contests counted', async () => {
    const { cups, service } = await twoSeasons();
    const openYears = await openYearsOf(cups);

    const every = await service.listSquadCups(openYears, BIRDIES);
    const seasons = [...await service.listSquadCupsOfYear(openYears, BIRDIES, 2026), ...await service.listSquadCupsOfClosedYear(LEAGUE, BIRDIES, 2025)];

    expect(every).toHaveLength(3);
    expect(every).toEqual(expect.arrayContaining(seasons));
    const listed = [...await service.listSeasonCups(LEAGUE, 2026), ...await service.listSeasonCups(LEAGUE, 2025)];
    for (const row of seasons) {
      const view = expectDefined(listed.find((candidate) => candidate.cup.id === row.cup.id));
      expect(row).toMatchObject({ cup: view.cup, isShown: true, contestsCounted: 1, squadCount: 3 });
      expect(view.standings.find((candidate) => candidate.squad.id === BIRDIES.id)).toMatchObject(expectDefined(row.standing));
    }
    expect(seasons.map((row) => [row.cup.championshipYear, row.standing?.trophy])).toEqual([[2026, null], [2026, null], [2025, CupTrophy.CHAMPION]]);
  });

  it('gives the final places of a season\'s crowned cups alone, as its list shows them, for the year in review', async () => {
    const { service } = await twoSeasons();

    const [crowned] = await service.listCrownedStandings(LEAGUE, 2025, [EAGLES, BIRDIES, BOGEYS]);
    const [view] = await service.listSeasonCups(LEAGUE, 2025);

    expect(crowned).toMatchObject({ cup: view.cup, isShown: true, contestsCounted: 1 });
    expect(view.standings).toMatchObject(crowned.standings);
    expect(await service.listCrownedStandings(LEAGUE, 2026, [EAGLES, BIRDIES, BOGEYS])).toEqual([]);
  });

  it('opens a crowned cup with its frozen standings and an open one with its live ones, reading both from one season list (#1166)', async () => {
    const { cups, service, contest, ensure, crown } = build();
    await ensure(KEY);
    await ensure({ ...KEY, sportLeagueId: NFL });
    contest('masters', [['eagles', 1], ['birdies', 2]]);
    contest('bowl', [['bogeys', 1], ['eagles', 2]], { sportLeagueId: NFL });
    const pga = cups.cups.find((cup) => cup.sportLeagueId === PGA);
    await crown(pga?.id ?? '');

    const listed = await service.listSeasonCups(LEAGUE, 2026);

    expect(listed.map((view) => view.cup.id)).toEqual([cups.cups.find((cup) => cup.sportLeagueId === NFL)?.id, pga?.id]);
    expect(listed.map((view) => [view.cup.status, view.standings.map((row) => row.trophy)])).toEqual([
      [CupStatus.OPEN, [null, null, null]],
      [CupStatus.CROWNED, [CupTrophy.CHAMPION, CupTrophy.RUNNER_UP, null]],
    ]);
  });

  it('refuses another league\'s cup with CUP_NOT_FOUND and another league\'s squad with SQUAD_NOT_FOUND', async () => {
    const { cups, service, ensure } = build();
    await ensure(KEY);
    const cupId = cups.cups[0]?.id ?? '';

    await expect(service.getProjection('league-2', cupId)).rejects.toMatchObject({ code: 'CUP_NOT_FOUND' });
    await expect(service.getSquadPoints(LEAGUE, cupId, 'strangers')).rejects.toMatchObject({ code: 'SQUAD_NOT_FOUND' });
  });

  it('refuses a squad\'s cup points with CUP_NOT_FOUND for a cup id the league has none of, or another league\'s cup', async () => {
    const { service, ensure } = build();
    const cup = await ensure(KEY);

    await expect(service.getSquadPoints(LEAGUE, 'no-such-cup', 'eagles')).rejects.toMatchObject({ code: 'CUP_NOT_FOUND' });
    await expect(service.getSquadPoints('league-2', cup.id, 'eagles')).rejects.toMatchObject({ code: 'CUP_NOT_FOUND' });
  });

  describe('projection', () => {
    it('ranks squads as if every live contest ended now, at x1 on top of the counted ones, with the points each gains and the places it moves', async () => {
      const { cups, service, contest, ensure } = build();
      await ensure(KEY);
      contest('masters', [['eagles', 1], ['birdies', 2], ['bogeys', 3]]);
      contest('open', [['bogeys', 1], ['eagles', 2], ['birdies', 3]], { status: ContestStatus.ACTIVE });

      const projection = await service.getProjection(LEAGUE, cups.cups[0]?.id ?? '');

      expect(projection.asOf).toEqual(CROWNED_AT);
      expect(projection.contests.map((row) => row.id)).toEqual(['open']);
      expect(projection.standings.map((row) => [row.squad.name, row.displayPosition, row.points, row.movement])).toEqual([
        ['Eagles', '1', 1800, 0],
        ['Bogeys', '2', 1650, 1],
        ['Birdies', '3', 1450, -1],
      ]);
    });

    it('leaves out a contest still taking entries, so with nothing live it matches the standings', async () => {
      const { cups, service, contest, ensure } = build();
      await ensure(KEY);
      contest('masters', [['eagles', 1], ['birdies', 2]]);
      contest('open', [], { status: ContestStatus.OPEN });

      const projection = await service.getProjection(LEAGUE, cups.cups[0]?.id ?? '');

      expect(projection.contests).toEqual([]);
      expect(projection.standings.map((row) => [row.squad.name, row.displayPosition, row.points, row.movement])).toEqual([
        ['Eagles', '1', 1000, 0],
        ['Birdies', '2', 800, 0],
        ['Bogeys', '3', 0, 0],
      ]);
    });

    it('is offered while a contest the cup counts is live, not while its contests are open or final', async () => {
      const { cups, service, contest, ensure } = build();
      const { id: cupId } = await ensure(KEY);
      const offered = async () => (await cupViewOf(service, cups, cupId)).isProjectionOffered;
      contest('masters', [['eagles', 1]]);
      contest('open', [], { status: ContestStatus.OPEN });
      expect(await offered()).toBe(false);

      contest('pga', [], { status: ContestStatus.ACTIVE });
      expect(await offered()).toBe(true);
    });

    it('is not offered for a crowned cup', async () => {
      const { service, contest, ensure, crown } = build();
      const { id: cupId } = await ensure(KEY);
      contest('masters', [['eagles', 1]]);

      expect((await crown(cupId)).isProjectionOffered).toBe(false);
      await expect(service.getProjection(LEAGUE, cupId)).rejects.toMatchObject({ code: 'CUP_CROWNED' });
    });

    it('refuses a crowned cup with CUP_CROWNED, its standings being final, and another league\'s cup with CUP_NOT_FOUND', async () => {
      const { cups, service, contest, ensure, crown } = build();
      await ensure(KEY);
      contest('masters', [['eagles', 1]]);
      const cupId = cups.cups[0]?.id ?? '';
      await crown(cupId);

      await expect(service.getProjection(LEAGUE, cupId)).rejects.toMatchObject({ code: 'CUP_CROWNED' });
      await expect(service.getProjection('league-2', cupId)).rejects.toMatchObject({ code: 'CUP_NOT_FOUND' });
    });
  });

  describe('the year of a crowned cup, which its plan gate reads', () => {
    it('names the year once the cup is crowned, and none while it is open or when it is not there', async () => {
      const { cups, service, contest, ensure, crown } = build();
      await ensure(KEY);
      contest('masters', [['eagles', 1]]);
      const cupId = cups.cups[0]?.id ?? '';

      expect(await service.crownedYearOf(cupId)).toBeNull();
      await crown(cupId);

      expect(await service.crownedYearOf(cupId)).toBe(2026);
      expect(await service.crownedYearOf('gone')).toBeNull();
    });
  });

  describe('what the cup pages read', () => {
    it('shows a cup once one of its contests has counted, not while its only contest is live or had no result', async () => {
      const { cups, service, contest, ensure } = build();
      await ensure(KEY);
      contest('live', [], { status: ContestStatus.ACTIVE });
      contest('washed-out', []);

      const [before] = await service.listSeasonCups(LEAGUE, 2026);
      contest('masters', [['eagles', 1]]);
      const after = await cupViewOf(service, cups, cups.cups[0]?.id ?? '');

      expect(before.isShown).toBe(false);
      expect(after.isShown).toBe(true);
    });

    it('expects the cup to crown when the last slot it covers ends, naming that slot\'s event, and is not sure while any covered slot\'s end is unknown', async () => {
      const { cups, service, contest, ensure } = build();
      await ensure(KEY);
      contest('masters', [['eagles', 1]]);
      const slot = { sportLeagueId: PGA, championshipYear: 2026, status: SeasonSlotStatus.SCHEDULED, lastDay: null, event: null };
      cups.seasonSlots.push(
        { ...slot, id: 'masters', slotDefinitionId: 'slot-masters', status: SeasonSlotStatus.COMPLETED, endsAt: new Date('2026-04-12T23:00:00.000Z'), event: { name: 'Masters', weekName: null } },
        { ...slot, id: 'tour-championship', slotDefinitionId: 'slot-tour-championship', endsAt: new Date('2026-08-30T23:00:00.000Z'), event: { name: 'Tour Championship', weekName: null } },
        // Another season's slot never moves this one's crowning.
        { ...slot, id: 'next-masters', championshipYear: 2027, slotDefinitionId: 'slot-masters', endsAt: new Date('2027-04-11T23:00:00.000Z') },
      );

      const [known] = await service.listSeasonCups(LEAGUE, 2026);
      cups.seasonSlots.push({ ...slot, id: 'open', slotDefinitionId: 'slot-open', endsAt: null });
      const [unknown] = await service.listSeasonCups(LEAGUE, 2026);

      expect(known.expectedCrowning).toEqual({ at: new Date('2026-08-30T23:00:00.000Z'), lastDay: null, event: { name: 'Tour Championship', weekName: null } });
      expect(known.isOver).toBe(false);
      expect(unknown.expectedCrowning).toBeNull();
    });

    it('expects no crowning for an all-slots cup while its Season\'s schedule is not stated complete, though every slot made so far has a known end, and does once it is, naming the day when its last slot states a day alone (#2644)', async () => {
      const { cups, service, contest, ensure } = build();
      await ensure({ ...KEY, championshipYear: 2027 });
      contest('masters', [['eagles', 1]], { championshipYear: 2027 }, { slotMade: false });
      cups.seasonSlots.push({ id: 'masters-2027', sportLeagueId: PGA, championshipYear: 2027, slotDefinitionId: 'slot-masters', status: SeasonSlotStatus.SCHEDULED, endsAt: new Date('2027-04-11T23:00:00.000Z'), lastDay: '2027-04-11', event: { name: 'Masters', weekName: null } });

      const [unstated] = await service.listSeasonCups(LEAGUE, 2027);
      cups.stateScheduleComplete(PGA, 2027);
      const [stated] = await service.listSeasonCups(LEAGUE, 2027);

      expect(unstated.expectedCrowning).toBeNull();
      expect(stated.expectedCrowning).toEqual({ at: new Date('2027-04-11T23:00:00.000Z'), lastDay: '2027-04-11', event: { name: 'Masters', weekName: null } });
    });

    it('says a cup is over once every slot it covers is settled and every contest it counts is final, a cancelled slot included', async () => {
      const { cups, service, contest, ensure } = build();
      await ensure(KEY);
      contest('masters', [['eagles', 1]]);
      const slot = { sportLeagueId: PGA, championshipYear: 2026, endsAt: new Date('2026-04-12T23:00:00.000Z'), lastDay: null, event: null };
      cups.seasonSlots.push(
        { ...slot, id: 'masters', slotDefinitionId: 'slot-masters', status: SeasonSlotStatus.COMPLETED },
        { ...slot, id: 'open', slotDefinitionId: 'slot-open', status: SeasonSlotStatus.CANCELLED },
      );

      const [cup] = await service.listSeasonCups(LEAGUE, 2026);

      expect(cup.isOver).toBe(true);
    });

    it('says a crowned cup was crowned recently for a week after its crowning, and then no longer', async () => {
      const { cups, contest, ensure, crown } = build();
      await ensure(KEY);
      contest('masters', [['eagles', 1]]);
      const crowned = await crown(cups.cups[0]?.id ?? '');
      const weekLater = buildCupService(serviceDeps(cups), { ...serviceDeps(cups), now: () => new Date(CROWNED_AT.getTime() + 7 * 24 * 60 * 60 * 1000) });

      expect(crowned.isRecentlyCrowned).toBe(true);
      expect(crowned.expectedCrowning).toBeNull();
      expect((await cupViewOf(weekLater, cups, crowned.cup.id)).isRecentlyCrowned).toBe(false);
    });
  });

  describe('crowningOf', () => {
    it('freezes every squad\'s place and hands 1st, 2nd and 3rd their trophies, none to a squad at 0', async () => {
      const { cups, contest, ensure, crown } = build();
      await ensure(KEY);
      contest('masters', [['eagles', 1], ['birdies', 2]]);
      contest('open', [['eagles', 1]]);
      const cupId = cups.cups[0]?.id ?? '';

      const crowned = await crown(cupId);

      expect(crowned).toMatchObject({ cup: { status: CupStatus.CROWNED }, crownedAt: CROWNED_AT });
      expect(crowned.standings.map((row) => [row.squad.name, row.displayPosition, row.points, row.trophy, row.movement])).toEqual([
        ['Eagles', '1', 2000, CupTrophy.CHAMPION, null],
        ['Birdies', '2', 800, CupTrophy.RUNNER_UP, null],
        ['Bogeys', '3', 0, null, null],
      ]);
      expect(crowned.standings.map((row) => [row.podiumPlace, row.leadMargin])).toEqual([[PodiumPlace.FIRST, 1200], [PodiumPlace.SECOND, null], [null, null]]);
    });

    it('answers the cup\'s own record of each contest it counts, in the order they went final, with each squad\'s place and points, and none for a contest nobody placed in (#3971)', async () => {
      const { cups, service, contest, ensure } = build();
      await ensure(KEY);
      contest('masters', [['eagles', 1], ['birdies', 2]]);
      contest('open', [['birdies', 1]]);
      contest('washout', []);

      const crowning = await service.crowningOf(expectDefined(cups.cups[0]));

      expect(crowning?.contests.map((row) => [row.contestId, row.contestName, row.rankedEntryCount, row.finishes])).toEqual([
        ['masters', 'Contest masters', 2, [{ squadId: 'eagles', place: 1, tiedCount: 1, points: 1000 }, { squadId: 'birdies', place: 2, tiedCount: 1, points: 800 }]],
        ['open', 'Contest open', 1, [{ squadId: 'birdies', place: 1, tiedCount: 1, points: 1000 }]],
        ['washout', 'Contest washout', 0, []],
      ]);
      expect(crowning?.contests.every((row) => row.endedAt !== null && row.contestType === ContestType.TIERED)).toBe(true);
    });

    it('gives squads sharing a place the same trophy, and its frozen standings still mark that place shared once reopened', async () => {
      const { cups, service, contest, ensure, crown } = build();
      await ensure(KEY);
      contest('masters', [['eagles', 1], ['birdies', 2], ['bogeys', 3]]);
      contest('open', [['birdies', 1], ['eagles', 2], ['bogeys', 3]]);
      const cupId = cups.cups[0]?.id ?? '';

      const crowned = await crown(cupId);
      const reopened = await cupViewOf(service, cups, cupId);

      expect(crowned.standings.map((row) => [row.squad.name, row.displayPosition, row.trophy])).toEqual([
        ['Birdies', 'T1', CupTrophy.CHAMPION],
        ['Eagles', 'T1', CupTrophy.CHAMPION],
        ['Bogeys', '3', CupTrophy.THIRD],
      ]);
      expect(reopened.standings.map((row) => [row.squad.name, row.tied])).toEqual([['Birdies', true], ['Eagles', true], ['Bogeys', false]]);
    });

    it('shows a crowned cup exactly as its crowning saved it once the league changes its points, a contest of it is renamed, re-settled or gone, another goes final late and its definition is renamed', async () => {
      const { cups, service, contest, ensure, crown } = build();
      await ensure(KEY);
      contest('masters', [['eagles', 1], ['birdies', 2]]);
      contest('open', [['birdies', 1], ['eagles', 3]]);
      const cupId = cups.cups[0]?.id ?? '';
      const atCrowning = await crown(cupId);
      const pointsAtCrowning = await service.getSquadPoints(LEAGUE, cupId, 'eagles');

      cups.addLeague(LEAGUE, TOP_TEN_PROFILE);
      cups.contests.splice(0, cups.contests.length, ...cups.contests.filter((row) => row.id !== 'open').map((row) => ({ ...row, name: 'Renamed' })));
      cups.finishes.splice(0, cups.finishes.length, { leagueId: LEAGUE, championshipYear: 2026, contestId: 'masters', squadId: 'bogeys', place: 1, tiedCount: 1, rankedEntryCount: 1 });
      cups.definitions.splice(0, cups.definitions.length, { ...PGA_SEASON_CUP, nameKind: CupName.MAJORS });
      contest('late', [['bogeys', 1]], { completedAt: new Date('2026-10-05T20:00:00.000Z') });

      expect(atCrowning.standings.map((row) => [row.squad.name, row.points, row.pointsAfter])).toEqual([
        ['Birdies', 1800, [800, 1800]],
        ['Eagles', 1650, [1000, 1650]],
        ['Bogeys', 0, [0, 0]],
      ]);
      expect(atCrowning.contests.map((row) => [row.contestId, row.name, row.count, row.winners.map((winner) => winner.name)])).toEqual([
        ['masters', 'Contest masters', CupContestCount.COUNTED, ['Eagles']],
        ['open', 'Contest open', CupContestCount.COUNTED, ['Birdies']],
      ]);
      expect(pointsAtCrowning.contests.map((row) => [row.name, row.finish?.place, row.points])).toEqual([['Contest masters', 1, 1000], ['Contest open', 3, 650]]);
      expect(await cupViewOf(service, cups, cupId)).toEqual(atCrowning);
      expect(await service.getSquadPoints(LEAGUE, cupId, 'eagles')).toEqual(pointsAtCrowning);
    });

    it('lists a crowned cup\'s contest that is gone with its saved name and no contest to link to, and one nobody placed in as no result', async () => {
      const { cups, service, contest, ensure, crown } = build();
      await ensure(KEY);
      contest('masters', [['eagles', 1]]);
      contest('washout', []);
      const cupId = cups.cups[0]?.id ?? '';
      await crown(cupId);
      // The database clears the saved row's contest id when the contest goes.
      for (const row of expectDefined(cups.crownedCups.records[0]).contests) if (row.contestName === 'Contest masters') row.contestId = null;

      const cup = await cupViewOf(service, cups, cupId);

      expect(cup.contests.map((row) => [row.id, row.contestId, row.name, row.count])).toEqual([
        ['saved-masters', null, 'Contest masters', CupContestCount.COUNTED],
        ['saved-washout', 'washout', 'Contest washout', CupContestCount.NO_RESULT],
      ]);
      // A contest with no result is no squad's miss.
      expect((await service.getSquadPoints(LEAGUE, cupId, 'birdies')).contests.map((row) => [row.name, row.finish, row.points])).toEqual([['Contest masters', null, 0]]);
    });

    it('is not due while a contest it counts is open or live', async () => {
      const { cups, service, contest, ensure } = build();
      await ensure(KEY);
      contest('masters', [['eagles', 1]]);
      contest('open', [], { status: ContestStatus.OPEN });

      await expect(service.crowningOf(cups.cups[0])).resolves.toBeNull();
    });

    it('is not due while a slot it covers is still to play, even with every contest final, and a slot it does not cover never holds it', async () => {
      const { cups, service, contest, ensure } = build();
      cups.definitions.push(PGA_MAJORS_CUP);
      const season = await ensure(KEY);
      const majors = await ensure(KEY, PGA_MAJORS_CUP.id);
      contest('masters', [['eagles', 1]]);
      const slot = { sportLeagueId: PGA, championshipYear: 2026, endsAt: null, lastDay: null, event: null };
      cups.seasonSlots.push(
        { ...slot, id: 'masters', slotDefinitionId: 'slot-masters', status: SeasonSlotStatus.COMPLETED },
        { ...slot, id: 'open', slotDefinitionId: 'slot-open', status: SeasonSlotStatus.CANCELLED },
        { ...slot, id: 'tour-championship', slotDefinitionId: 'slot-tour-championship', status: SeasonSlotStatus.IN_PROGRESS },
      );

      await expect(service.crowningOf(season)).resolves.toBeNull();
      await expect(service.crowningOf(majors)).resolves.toMatchObject({ pointsProfileId: STANDARD_PROFILE.id });
    });

    it('is not due, nor over, for a cup none of whose covered Season slots exist yet, though every contest it counts is final', async () => {
      const { cups, service, contest, ensure } = build();
      await ensure(KEY);
      // A test-slot contest in a Season whose real tournament slots the sync has not made yet.
      contest('test-slot', [['eagles', 1]], {}, { slotMade: false });

      await expect(service.crowningOf(cups.cups[0])).resolves.toBeNull();
      const [cup] = await service.listSeasonCups(LEAGUE, 2026);
      expect(cup.isOver).toBe(false);
    });

    it('is not due for a listed-slots cup while one of its listed slots has no Season slot yet, though the ones made have finished', async () => {
      const { cups, service, contest, ensure } = build();
      cups.definitions.push(PGA_MAJORS_CUP);
      const majors = await ensure(KEY, PGA_MAJORS_CUP.id);
      contest('masters', [['eagles', 1]]);
      // The Open's slot is not made yet.
      cups.seasonSlots.push({ sportLeagueId: PGA, championshipYear: 2026, endsAt: null, lastDay: null, event: null, id: 'masters', slotDefinitionId: 'slot-masters', status: SeasonSlotStatus.COMPLETED });

      await expect(service.crowningOf(majors)).resolves.toBeNull();
    });

    it('is not due, nor over, for an all-slots cup whose made slots have all finished while its Season\'s schedule is not stated complete, and is due once it is (#2644)', async () => {
      const { cups, service, contest, ensure } = build();
      const cup = await ensure({ ...KEY, championshipYear: 2027 });
      contest('masters', [['eagles', 1]], { championshipYear: 2027 });

      const unstated = await service.crowningOf(cup);
      const [unstatedView] = await service.listSeasonCups(LEAGUE, 2027);
      cups.stateScheduleComplete(PGA, 2027);

      expect(unstated).toBeNull();
      expect(unstatedView.isOver).toBe(false);
      await expect(service.crowningOf(cup)).resolves.toMatchObject({ pointsProfileId: STANDARD_PROFILE.id });
    });

    it('is due for a listed-slots cup once every listed slot has finished, whatever its Season\'s schedule says (#2644)', async () => {
      const { cups, service, contest, ensure } = build();
      cups.definitions.push(PGA_MAJORS_CUP);
      const majors = await ensure({ ...KEY, championshipYear: 2027 }, PGA_MAJORS_CUP.id);
      contest('masters', [['eagles', 1]], { championshipYear: 2027 });
      contest('open', [['birdies', 1]], { championshipYear: 2027 });

      await expect(service.crowningOf(majors)).resolves.toMatchObject({ pointsProfileId: STANDARD_PROFILE.id });
    });

    it('crowns a cup nothing counted in once its season is over, every squad at 0 with no trophy', async () => {
      const { cups, service, contest, ensure } = build();
      await ensure(KEY);
      contest('washed-out', []);

      const crowning = await service.crowningOf(cups.cups[0]);

      expect(crowning?.standings.map((row) => [row.squadId, row.points, row.trophy])).toEqual([
        ['birdies', 0, null], ['bogeys', 0, null], ['eagles', 0, null],
      ]);
    });

    it('is never due for a crowned cup', async () => {
      const { cups, service, contest, ensure, crown } = build();
      await ensure(KEY);
      contest('masters', [['eagles', 1]]);
      await crown(cups.cups[0]?.id ?? '');
      const crowned: Cup = cups.cups[0];

      await expect(service.crowningOf(crowned)).resolves.toBeNull();
    });
  });

  describe('contestsCrowningDifferently (#4542)', () => {
    /** The Season Cup crowned on the Masters (Eagles, then Birdies) and a contest nobody placed in; `correct` settles one of them again on new places. */
    async function crownedCup() {
      const built = build();
      const { cups, service, contest, ensure, crown } = built;
      await ensure(KEY);
      contest('masters', [['eagles', 1], ['birdies', 2]]);
      contest('washout', []);
      await crown(cups.cups[0].id);
      const correct = (contestId: string, places: Array<[squadId: string, position: number]>) => {
        cups.rankedEntries.splice(0, cups.rankedEntries.length, ...cups.rankedEntries.filter((entry) => entry.contestId !== contestId), ...places.map(([squadId, position]) => ({ contestId, squadId, position })));
        cups.settle(contestId);
      };
      return { ...built, correct, differing: () => service.contestsCrowningDifferently(cups.cups[0]) };
    }

    it('names no contest while every result is the one its crowning saved, settled again on the same places or not', async () => {
      const { correct, differing } = await crownedCup();
      await expect(differing()).resolves.toEqual([]);

      correct('masters', [['birdies', 2], ['eagles', 1]]);

      await expect(differing()).resolves.toEqual([]);
    });

    it.each<[string, string, Array<[string, number]>]>([
      ['two squads changed places', 'masters', [['birdies', 1], ['eagles', 2]]],
      ['a place became shared', 'masters', [['eagles', 1], ['birdies', 1]]],
      ['a squad no longer placed', 'masters', [['eagles', 1]]],
      ['somebody placed in a contest that had no result', 'washout', [['bogeys', 1]]],
    ])('names only the contest whose results moved when %s, and none once they are put back', async (_change, contestId, places) => {
      const { cups, correct, differing } = await crownedCup();
      const before = cups.rankedEntries.filter((entry) => entry.contestId === contestId).map((entry): [string, number] => [entry.squadId, entry.position]);

      correct(contestId, places);
      await expect(differing()).resolves.toEqual([contestId]);

      correct(contestId, before);
      await expect(differing()).resolves.toEqual([]);
    });

    it('names a contest the cup counts that went final after it crowned', async () => {
      const { contest, differing } = await crownedCup();

      contest('late', [['bogeys', 1]]);

      await expect(differing()).resolves.toEqual(['late']);
    });

    it('names none when only the league\'s points changed since, since it scores on the profile the cup was crowned on', async () => {
      const { cups, differing } = await crownedCup();
      cups.addLeague(LEAGUE, TOP_TEN_PROFILE);

      await expect(differing()).resolves.toEqual([]);
    });

    it('names none for an open cup', async () => {
      const { cups, service, contest, ensure } = build();
      await ensure(KEY);
      contest('masters', [['eagles', 1]]);

      await expect(service.contestsCrowningDifferently(cups.cups[0])).resolves.toEqual([]);
    });
  });

  describe('crowningHoldOf', () => {
    const slot = { sportLeagueId: PGA, championshipYear: 2026, lastDay: null, event: null };

    it('names the counted contests not final once every covered slot has finished, with the last slot\'s end', async () => {
      const { cups, service, contest, ensure } = build();
      await ensure(KEY);
      contest('masters', [['eagles', 1]]);
      contest('stuck', [], { status: ContestStatus.ACTIVE });
      cups.seasonSlots.push(
        { ...slot, id: 'masters', slotDefinitionId: 'slot-masters', status: SeasonSlotStatus.COMPLETED, endsAt: new Date('2026-04-13T23:00:00.000Z') },
        { ...slot, id: 'tour-championship', slotDefinitionId: 'slot-tour-championship', status: SeasonSlotStatus.COMPLETED, endsAt: new Date('2026-08-30T23:00:00.000Z') },
      );

      await expect(service.crowningHoldOf(cups.cups[0])).resolves.toEqual({ contestIds: ['stuck'], lastSlotEndsAt: new Date('2026-08-30T23:00:00.000Z') });
    });

    it('holds nothing while a covered slot is still to finish, or when every counted contest is final', async () => {
      const { cups, service, contest, ensure } = build();
      await ensure(KEY);
      contest('masters', [['eagles', 1]]);
      await expect(service.crowningHoldOf(cups.cups[0])).resolves.toBeNull();

      contest('stuck', [], { status: ContestStatus.ACTIVE });
      cups.seasonSlots.push({ ...slot, id: 'tour-championship', slotDefinitionId: 'slot-tour-championship', status: SeasonSlotStatus.IN_PROGRESS, endsAt: null });
      await expect(service.crowningHoldOf(cups.cups[0])).resolves.toBeNull();
    });
  });
});
