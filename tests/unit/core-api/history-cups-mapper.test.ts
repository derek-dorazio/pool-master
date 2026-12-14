/**
 * The championship, cup and league history response mappers: what each read shows a member, built
 * from the service views. Squads are named and iconed the same everywhere; places on a tie read
 * "T<n>"; a value not there yet reads null.
 */
import {
  ChampionshipTile,
  ContestStatus,
  ContestResultCount,
  CupContestCount,
  CupCoverage,
  CupName,
  CupStatus,
  CupTrophy,
  RecordType,
  ContestType,
  SummaryTile,
  TeamIconKey,
  TrophyKind,
  type CupDefinition,
  type Squad,
} from '@poolmaster/shared/domain';
import {
  toChampionshipDto,
  toChampionshipYearAdminDto,
  toChampionshipYearDto,
} from '../../../packages/core-api/src/mappers/championship.mapper';
import {
  toCupDto,
  toCupProjectionDto,
  toCupSquadPointsDto,
} from '../../../packages/core-api/src/mappers/cups.mapper';
import {
  toContestResultSummaryDto,
  toHistorySummaryDto,
  toPerpetualTrophyDto,
  toRecordDto,
  toSquadHistoryDto,
  toSquadYearDto,
} from '../../../packages/core-api/src/mappers/history.mapper';
import type { ChampionshipStandingView, ChampionshipYearView } from '../../../packages/core-api/src/modules/championship/service';
import type { CupProjectionView, CupSquadPointsView, CupStandingView, CupView } from '../../../packages/core-api/src/modules/cups/service';
import { buildCupContest } from '../../factories';
import type { ContestResultView, SquadHistoryView, SquadYearView } from '../../../packages/core-api/src/modules/history/service';

function squad(id: string, name: string): Squad {
  return { id, name, iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD, isActive: true, leagueId: 'league-1', createdBy: 'user-1', createdAt: new Date(0), updatedAt: new Date(0) };
}

const eagles = squad('squad-eagles', 'Eagles');
const birdies = squad('squad-birdies', 'Birdies');

const crownedAt = new Date('2026-09-01T00:00:00.000Z');
const pgaCup = { id: 'cup-pga', leagueId: 'league-1', championshipYear: 2026, sportLeagueId: 'pga', cupDefinitionId: 'pga-season', status: CupStatus.CROWNED, crownedAt, crownedPointsProfileId: null, createdAt: new Date(0) };
const pgaSeasonCup: CupDefinition = {
  id: 'pga-season', sportLeagueId: 'pga', key: 'SEASON', coverage: CupCoverage.ALL_SLOTS, nameKind: CupName.SEASON, properName: null, slotDefinitionIds: [], contestTypes: [ContestType.TIERED],
};

const eaglesCupRow: CupStandingView = {
  squad: eagles,
  position: 1,
  tied: false,
  displayPosition: '1',
  points: 250,
  wins: 2,
  podiums: 3,
  contestsCounted: 4,
  movement: 1,
  pointsAfter: [100, 250],
  trophy: CupTrophy.CHAMPION,
};

const pgaCupView: CupView = {
  cup: pgaCup,
  definition: pgaSeasonCup,
  sportLeagueName: 'PGA Tour',
  isShown: true,
  isOver: true,
  expectedCrowning: null,
  isRecentlyCrowned: true,
  standings: [eaglesCupRow],
  contests: [
    {
      contest: buildCupContest({ id: 'masters', name: 'Masters Pool', status: ContestStatus.COMPLETED, contestType: ContestType.TIERED, firstEventStartsAt: new Date('2026-04-09T12:00:00.000Z'), completedAt: new Date('2026-04-12T23:00:00.000Z') }),
      count: CupContestCount.COUNTED,
      winners: [eagles],
    },
    {
      contest: buildCupContest({ id: 'open', name: 'Open Pool', status: ContestStatus.OPEN, contestType: ContestType.TIERED, firstEventStartsAt: new Date('2026-07-16T06:00:00.000Z'), completedAt: null }),
      count: CupContestCount.NOT_FINAL,
      winners: [],
    },
  ],
};

const eaglesChampionshipRow: ChampionshipStandingView = {
  squad: eagles,
  position: 1,
  tied: true,
  displayPosition: 'T1',
  points: 900,
  finishes: [2, 1, 0],
  podiums: 3,
  medals: { firsts: 2, seconds: 1, thirds: 0, topTens: 5 },
  played: 6,
  movement: null,
};

describe('championship mappers', () => {
  it('names the championship by year and cup name, sends the finish matrix\'s ten places, and lists its standings and tiles with each squad named and iconed', () => {
    const view: ChampionshipYearView = {
      leagueId: 'league-1',
      year: 2026,
      cupName: "Derek's Pool Cup",
      isOver: false,
      contestsCounted: 6,
      contestsToGo: 2,
      standings: [eaglesChampionshipRow],
      tiles: [{ tile: ChampionshipTile.MOST_FIRSTS, count: 2, squads: [eagles] }],
    };

    expect(toChampionshipDto(view)).toEqual({
      leagueId: 'league-1',
      year: 2026,
      cupName: "Derek's Pool Cup",
      name: "2026 Derek's Pool Cup",
      isOver: false,
      contestsCounted: 6,
      contestsToGo: 2,
      matrixPlaces: 10,
      standings: [{
        squadId: 'squad-eagles',
        squadName: 'Eagles',
        squadIconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
        squadIsActive: true,
        position: 1,
        tied: true,
        displayPosition: 'T1',
        points: 900,
        finishes: [2, 1, 0],
        podiums: 3,
        topTens: 5,
        played: 6,
        movement: null,
      }],
      tiles: [{ tile: ChampionshipTile.MOST_FIRSTS, count: 2, squads: [{ squadId: 'squad-eagles', squadName: 'Eagles', squadIconKey: TeamIconKey.CAPTAIN_SMILE_FIELD }] }],
    });
  });

  it('lists a year with whether it is over and its leaders', () => {
    expect(toChampionshipYearDto({ year: 2025, isOver: true, leaders: [birdies] })).toEqual({
      year: 2025,
      isOver: true,
      leaders: [{ squadId: 'squad-birdies', squadName: 'Birdies', squadIconKey: TeamIconKey.CAPTAIN_SMILE_FIELD }],
    });
  });
});

describe('championship year admin mapper (#2666)', () => {
  it('sends a settled year\'s settle and settled times as ISO strings, and an undated open year\'s as null, with each waiting contest by id, name, status and league', () => {
    const settlesAt = new Date('2027-02-17T04:00:00.000Z');
    const settledAt = new Date('2027-02-17T05:00:00.000Z');
    expect(toChampionshipYearAdminDto({ year: 2026, status: 'SETTLED', settlesAt, settledAt, waitingOn: [] })).toEqual({
      year: 2026, status: 'SETTLED', settlesAt: '2027-02-17T04:00:00.000Z', settledAt: '2027-02-17T05:00:00.000Z', waitingOn: [],
    });
    expect(toChampionshipYearAdminDto({
      year: 2027,
      status: 'OPEN',
      settlesAt: null,
      settledAt: null,
      waitingOn: [{ id: 'pool-1', championshipYear: 2027, name: 'Finals pool', status: 'ACTIVE', leagueId: 'league-1', leagueName: 'Office League', sportLeagueId: 'nba' }],
    })).toEqual({
      year: 2027,
      status: 'OPEN',
      settlesAt: null,
      settledAt: null,
      waitingOn: [{ contestId: 'pool-1', name: 'Finals pool', status: 'ACTIVE', leagueId: 'league-1', leagueName: 'Office League' }],
    });
  });
});

describe('cup mappers', () => {
  it('names a cup by season and sports league, dates its crowning and each contest, and gives an unfinished contest a null completion', () => {
    const dto = toCupDto(pgaCupView);

    expect(dto).toMatchObject({
      id: 'cup-pga',
      cupDefinitionId: 'pga-season',
      nameKind: CupName.SEASON,
      properName: null,
      name: '2026 PGA Tour Season Cup',
      status: CupStatus.CROWNED,
      crownedAt: '2026-09-01T00:00:00.000Z',
      isShown: true,
      isOver: true,
      expectedCrowningAt: null,
      expectedCrowningEvent: null,
      isRecentlyCrowned: true,
      standings: [{ squadId: 'squad-eagles', pointsAfter: [100, 250], trophy: CupTrophy.CHAMPION, movement: 1 }],
    });
    expect(dto.contests).toEqual([
      {
        contestId: 'masters',
        name: 'Masters Pool',
        status: 'COMPLETED',
        contestType: ContestType.TIERED,
        count: CupContestCount.COUNTED,
        firstEventStartsAt: '2026-04-09T12:00:00.000Z',
        completedAt: '2026-04-12T23:00:00.000Z',
        winners: [{ squadId: 'squad-eagles', squadName: 'Eagles' }],
      },
      expect.objectContaining({ contestId: 'open', completedAt: null, winners: [] }),
    ]);
  });

  it('gives an open cup a null crowning time', () => {
    const open = { ...pgaCupView, cup: { ...pgaCup, status: CupStatus.OPEN, crownedAt: null } } as CupView;

    expect(toCupDto(open)).toMatchObject({ status: CupStatus.OPEN, crownedAt: null });
  });

  it('dates an open cup\'s expected crowning by its last covered slot and names that slot\'s event (#2036)', () => {
    const open = {
      ...pgaCupView,
      cup: { ...pgaCup, status: CupStatus.OPEN, crownedAt: null },
      isOver: false,
      isRecentlyCrowned: false,
      expectedCrowning: { at: new Date('2026-08-24T23:00:00.000Z'), event: { name: 'Tour Championship', weekName: null } },
    } as CupView;

    expect(toCupDto(open)).toMatchObject({ isOver: false, isRecentlyCrowned: false, expectedCrowningAt: '2026-08-24T23:00:00.000Z', expectedCrowningEvent: { name: 'Tour Championship', weekName: null } });
  });

  it('names a listed cup by its kind, and a named cup by its proper part (#2036)', () => {
    const majors = { ...pgaCupView, definition: { ...pgaSeasonCup, nameKind: CupName.MAJORS } } as CupView;
    const named = { ...pgaCupView, definition: { ...pgaSeasonCup, nameKind: CupName.NAMED, properName: 'FedEx' } } as CupView;

    expect([toCupDto(majors).name, toCupDto(named).properName]).toEqual([expect.stringContaining('Majors'), 'FedEx']);
  });

  it('shows a squad\'s cup points per contest: its place, "T" on a tie, and null place, null completion and no ranked entries where it had no finish', () => {
    const view: CupSquadPointsView = {
      cup: pgaCup,
      definition: pgaSeasonCup,
      sportLeagueName: 'PGA Tour',
      squad: eagles,
      points: 250,
      contests: [
        { contest: buildCupContest({ id: 'masters', name: 'Masters Pool', completedAt: new Date('2026-04-12T23:00:00.000Z') }), finish: { squadId: 'squad-eagles', place: 1, tiedCount: 1, rankedEntryCount: 12 }, points: 200 },
        { contest: buildCupContest({ id: 'pga', name: 'PGA Pool', completedAt: new Date('2026-05-17T23:00:00.000Z') }), finish: { squadId: 'squad-eagles', place: 3, tiedCount: 2, rankedEntryCount: 10 }, points: 50 },
        { contest: buildCupContest({ id: 'open', name: 'Open Pool', status: ContestStatus.OPEN, completedAt: null }), finish: null, points: 0 },
      ],
    };

    expect(toCupSquadPointsDto(view)).toEqual({
      cupId: 'cup-pga',
      cupName: '2026 PGA Tour Season Cup',
      squadId: 'squad-eagles',
      squadName: 'Eagles',
      points: 250,
      contests: [
        { contestId: 'masters', name: 'Masters Pool', completedAt: '2026-04-12T23:00:00.000Z', place: 1, displayPlace: '1', rankedEntryCount: 12, points: 200 },
        { contestId: 'pga', name: 'PGA Pool', completedAt: '2026-05-17T23:00:00.000Z', place: 3, displayPlace: 'T3', rankedEntryCount: 10, points: 50 },
        { contestId: 'open', name: 'Open Pool', completedAt: null, place: null, displayPlace: null, rankedEntryCount: 0, points: 0 },
      ],
    });
  });

  it('projects a cup with the live contests it counts and each squad\'s projected place, points gained and movement', () => {
    const view: CupProjectionView = {
      cup: pgaCup,
      contests: [buildCupContest({ id: 'open', name: 'Open Pool', status: ContestStatus.ACTIVE, completedAt: null })],
      standings: [{ squad: birdies, position: 1, tied: false, displayPosition: '1', points: 300, gained: 120, movement: 2 }],
    };

    expect(toCupProjectionDto(view)).toEqual({
      cupId: 'cup-pga',
      contests: [{ contestId: 'open', name: 'Open Pool' }],
      standings: [{ squadId: 'squad-birdies', position: 1, tied: false, displayPosition: '1', points: 300, gained: 120, movement: 2 }],
    });
  });
});

describe('history mappers', () => {
  const result: ContestResultView = {
    contestId: 'masters',
    name: 'Masters Pool',
    sportLeagueName: 'PGA Tour',
    contestType: ContestType.TIERED,
    completedAt: new Date('2026-04-12T23:00:00.000Z'),
    rankedEntryCount: 12,
    count: ContestResultCount.COUNTED,
    winners: [eagles],
    squadFinish: { place: 2, tied: false, points: 80 },
    squadEntered: true,
  };

  it('summarises a contest result with its winners and the squad\'s place, "T" on a tie', () => {
    expect(toContestResultSummaryDto(result)).toEqual({
      contestId: 'masters',
      name: 'Masters Pool',
      sportLeagueName: 'PGA Tour',
      contestType: ContestType.TIERED,
      completedAt: '2026-04-12T23:00:00.000Z',
      rankedEntryCount: 12,
      count: ContestResultCount.COUNTED,
      winners: [{ squadId: 'squad-eagles', squadName: 'Eagles', squadIconKey: TeamIconKey.CAPTAIN_SMILE_FIELD }],
      squadFinish: { place: 2, tied: false, displayPlace: '2', points: 80 },
      squadEntered: true,
    });
    expect(toContestResultSummaryDto({ ...result, squadFinish: { place: 2, tied: true, points: 60 } }).squadFinish?.displayPlace).toBe('T2');
  });

  it('gives a contest result with no finish for the squad a null finish', () => {
    expect(toContestResultSummaryDto({ ...result, squadFinish: null }).squadFinish).toBeNull();
  });

  it('summarises the league history: its tiles, and each year\'s champions and cups by name', () => {
    const dto = toHistorySummaryDto({
      tiles: [{ tile: SummaryTile.MOST_CUPS, count: 2, squads: [eagles] }],
      years: [{ year: 2026, isOver: true, champions: [birdies], cups: [{ view: pgaCupView, contestsCounted: 4, winners: [eagles] }] }],
    });

    expect(dto).toEqual({
      tiles: [{ tile: SummaryTile.MOST_CUPS, count: 2, squads: [{ squadId: 'squad-eagles', squadName: 'Eagles', squadIconKey: TeamIconKey.CAPTAIN_SMILE_FIELD }] }],
      years: [{
        year: 2026,
        isOver: true,
        champions: [{ squadId: 'squad-birdies', squadName: 'Birdies', squadIconKey: TeamIconKey.CAPTAIN_SMILE_FIELD }],
        cups: [{
          cupId: 'cup-pga',
          sportLeagueId: 'pga',
          name: '2026 PGA Tour Season Cup',
          status: CupStatus.CROWNED,
          contestsCounted: 4,
          winners: [{ squadId: 'squad-eagles', squadName: 'Eagles', squadIconKey: TeamIconKey.CAPTAIN_SMILE_FIELD }],
        }],
      }],
    });
  });

  const yearWithChampionship: SquadYearView = {
    squad: eagles,
    year: 2026,
    isOver: false,
    championship: {
      cupName: "Derek's Pool Cup",
      isOver: false,
      standing: eaglesChampionshipRow,
      squadCount: 8,
      pointsBehindLeader: 0,
      contestsCounted: 6,
      contestsToGo: 2,
    },
    cups: [{ view: pgaCupView, contestsCounted: 4, standing: eaglesCupRow }],
  };

  it('shows a squad\'s year: its championship row with how far behind 1st it is, and each cup\'s row with the field size', () => {
    expect(toSquadYearDto(yearWithChampionship)).toMatchObject({
      squadId: 'squad-eagles',
      year: 2026,
      isOver: false,
      championship: {
        name: "2026 Derek's Pool Cup",
        isOver: false,
        squadCount: 8,
        pointsBehindLeader: 0,
        contestsCounted: 6,
        contestsToGo: 2,
        standing: { squadId: 'squad-eagles', displayPosition: 'T1' },
      },
      cups: [{
        cupId: 'cup-pga',
        sportLeagueId: 'pga',
        name: '2026 PGA Tour Season Cup',
        status: CupStatus.CROWNED,
        contestsCounted: 4,
        squadCount: 1,
        standing: { squadId: 'squad-eagles', trophy: CupTrophy.CHAMPION },
      }],
    });
  });

  it('gives a squad\'s year with no championship season a null championship', () => {
    expect(toSquadYearDto({ ...yearWithChampionship, isOver: true, championship: null, cups: [] })).toMatchObject({ isOver: true, championship: null, cups: [] });
  });

  it('shelves a championship trophy by its championship name with no cup, a cup trophy by its cup name and ids, and each plate with its trophy', () => {
    const trophy = { templateId: 'masters-tiered', slotDefinitionIds: ['masters'], name: 'Masters Tiered', templateName: 'Tiered majors pool', sportLeagueId: 'pga', sportLeagueName: 'PGA Tour', contestType: ContestType.TIERED };
    const view: SquadHistoryView = {
      squad: eagles,
      medals: { firsts: 3, seconds: 1, thirds: 0, topTens: 6 },
      trophies: [
        { kind: TrophyKind.CHAMPIONSHIP, year: 2025, trophy: CupTrophy.RUNNER_UP, cupName: "Derek's Pool Cup" },
        { kind: TrophyKind.CUP, year: 2026, trophy: CupTrophy.CHAMPION, cup: pgaCupView },
      ],
      years: [],
      plates: [{ trophy, plate: { seasonId: 's-2026', seasonName: '2026', year: 2026, contestIds: ['masters-2026'], winners: [eagles] } }],
    };

    expect(toSquadHistoryDto(view)).toEqual({
      squadId: 'squad-eagles',
      medals: { firsts: 3, seconds: 1, thirds: 0, topTens: 6 },
      trophies: [
        { kind: TrophyKind.CHAMPIONSHIP, year: 2025, trophy: CupTrophy.RUNNER_UP, name: "2025 Derek's Pool Cup", cupId: null, sportLeagueId: null },
        { kind: TrophyKind.CUP, year: 2026, trophy: CupTrophy.CHAMPION, name: '2026 PGA Tour Season Cup', cupId: 'cup-pga', sportLeagueId: 'pga' },
      ],
      years: [],
      plates: [{
        trophy: { templateId: 'masters-tiered', slotDefinitionIds: ['masters'], name: 'Masters Tiered', templateName: 'Tiered majors pool', sportLeagueName: 'PGA Tour', contestType: ContestType.TIERED },
        plate: { seasonId: 's-2026', seasonName: '2026', year: 2026, contestIds: ['masters-2026'], winners: [{ squadId: 'squad-eagles', squadName: 'Eagles', squadIconKey: TeamIconKey.CAPTAIN_SMILE_FIELD }] },
      }],
    });
  });

  it('shows a record\'s holders with the year and contest it was set in, or nulls when it names none, and a null next best when there is none', () => {
    const record = toRecordDto({
      type: RecordType.MOST_CHAMPIONSHIPS,
      best: {
        value: 3,
        holders: [
          { squad: eagles, year: 2025, contest: { id: 'masters', name: 'Masters Pool', contestType: ContestType.TIERED, sportLeagueName: 'PGA Tour', completedAt: new Date('2025-04-13T23:00:00.000Z'), championshipYear: 2025 } },
          { squad: birdies, year: null, contest: null },
        ],
      },
      nextBest: null,
    });

    expect(record).toEqual({
      type: RecordType.MOST_CHAMPIONSHIPS,
      isHallOfLame: false,
      best: {
        value: 3,
        holders: [
          { squad: { squadId: 'squad-eagles', squadName: 'Eagles', squadIconKey: TeamIconKey.CAPTAIN_SMILE_FIELD }, year: 2025, contestId: 'masters', contestName: 'Masters Pool' },
          { squad: { squadId: 'squad-birdies', squadName: 'Birdies', squadIconKey: TeamIconKey.CAPTAIN_SMILE_FIELD }, year: null, contestId: null, contestName: null },
        ],
      },
      nextBest: null,
    });
  });

  it('tells the screens a Hall of Lame record from a record book one, so they list it apart', () => {
    const stand = { value: 4, holders: [] };

    expect(toRecordDto({ type: RecordType.MOST_LAST_PLACES, best: stand, nextBest: null }).isHallOfLame).toBe(true);
    expect(toRecordDto({ type: RecordType.LONGEST_DROUGHT, best: stand, nextBest: null }).isHallOfLame).toBe(true);
    expect(toRecordDto({ type: RecordType.MOST_WINS_ALL_TIME, best: stand, nextBest: null }).isHallOfLame).toBe(false);
  });

  it('shows a record\'s next best when there is one', () => {
    const record = toRecordDto({
      type: RecordType.MOST_CHAMPIONSHIPS,
      best: { value: 3, holders: [] },
      nextBest: { value: 2, holders: [{ squad: birdies, year: 2024, contest: null }] },
    });

    expect(record.nextBest).toEqual({ value: 2, holders: [{ squad: { squadId: 'squad-birdies', squadName: 'Birdies', squadIconKey: TeamIconKey.CAPTAIN_SMILE_FIELD }, year: 2024, contestId: null, contestName: null }] });
  });

  it('shows a perpetual trophy by its template and slots, with a plate per Season by its name and each plate\'s winners', () => {
    const trophy = { templateId: 'masters-tiered', slotDefinitionIds: ['masters'], name: 'Masters Tiered', templateName: 'Tiered majors pool', sportLeagueId: 'pga', sportLeagueName: 'PGA Tour', contestType: ContestType.TIERED };
    expect(toPerpetualTrophyDto({
      ...trophy,
      plates: [
        { seasonId: 's-2026', seasonName: '2026', year: 2026, contestIds: ['masters-2026'], winners: [eagles] },
        { seasonId: 's-2025', seasonName: '2025', year: 2025, contestIds: ['masters-2025'], winners: [] },
      ],
    })).toEqual({
      templateId: trophy.templateId,
      slotDefinitionIds: trophy.slotDefinitionIds,
      name: trophy.name,
      templateName: trophy.templateName,
      sportLeagueName: trophy.sportLeagueName,
      contestType: trophy.contestType,
      plates: [
        { seasonId: 's-2026', seasonName: '2026', year: 2026, contestIds: ['masters-2026'], winners: [{ squadId: 'squad-eagles', squadName: 'Eagles', squadIconKey: TeamIconKey.CAPTAIN_SMILE_FIELD }] },
        { seasonId: 's-2025', seasonName: '2025', year: 2025, contestIds: ['masters-2025'], winners: [] },
      ],
    });
  });
});
