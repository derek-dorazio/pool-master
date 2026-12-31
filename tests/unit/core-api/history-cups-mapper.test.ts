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
  CupName,
  CupStatus,
  CupTrophy,
  PlanFeature,
  PodiumPlace,
  RecordType,
  ContestType,
  SummaryTile,
  TeamIconKey,
  TrophyKind,
  type Squad,
  SquadStatus,
} from '@poolmaster/shared/domain';
import {
  toChampionshipDto,
  toChampionshipYearAdminDto,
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
  toSquadAllTimeHistoryDto,
  toSquadYearHistoryDto,
} from '../../../packages/core-api/src/mappers/history.mapper';
import type { ChampionshipStandingView, ChampionshipYearView } from '../../../packages/core-api/src/modules/championship/championship-views';
import type { CupIdentityView, CupPlaceView, CupProjectionView, CupSquadPointsView, CupStandingView, SeasonCupView } from '../../../packages/core-api/src/modules/cups/cup-views';
import { buildCup, buildCupContest } from '../../factories';
import type { ContestResultView, SquadAllTimeHistoryView, SquadYearHistoryView } from '../../../packages/core-api/src/modules/history/history-views';

function squad(id: string, name: string): Squad {
  return { id, name, iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD, status: SquadStatus.ACTIVE, leagueId: 'league-1', createdBy: 'user-1', createdAt: new Date(0), updatedAt: new Date(0) };
}

const eagles = squad('squad-eagles', 'Eagles');
const birdies = squad('squad-birdies', 'Birdies');

const crownedAt = new Date('2026-09-01T00:00:00.000Z');
const pgaCup: CupIdentityView = { id: 'cup-pga', championshipYear: 2026, sportLeagueId: 'pga', sportLeagueName: 'PGA Tour', nameKind: CupName.SEASON, properName: null, status: CupStatus.CROWNED };

const eaglesCupPlace: CupPlaceView = {
  squad: eagles,
  position: 1,
  tied: false,
  displayPosition: '1',
  points: 250,
  wins: 2,
  podiums: 3,
  contestsCounted: 4,
  movement: 1,
  trophy: CupTrophy.CHAMPION,
};
const eaglesCupRow: CupStandingView = { ...eaglesCupPlace, podiumPlace: PodiumPlace.FIRST, leadMargin: 50, pointsAfter: [100, 250] };

const pgaCupView: SeasonCupView = {
  nextContestToCount: null,
  isSportLeagueDefault: true,
  leagueId: 'league-1',
  cup: pgaCup,
  crownedAt,
  isShown: true,
  isOver: true,
  expectedCrowning: null,
  isRecentlyCrowned: true,
  isProjectionOffered: false,
  standings: [eaglesCupRow],
  contests: [
    {
      id: 'saved-masters',
      contestId: 'masters',
      name: 'Masters Pool',
      contestType: ContestType.TIERED,
      firstEventStartsAt: new Date('2026-04-09T12:00:00.000Z'),
      completedAt: new Date('2026-04-12T23:00:00.000Z'),
      count: CupContestCount.COUNTED,
      winners: [eagles],
    },
    {
      id: 'open',
      contestId: 'open',
      name: 'Open Pool',
      contestType: ContestType.TIERED,
      firstEventStartsAt: new Date('2026-07-16T06:00:00.000Z'),
      completedAt: null,
      count: CupContestCount.OPEN,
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
      standings: [{ ...eaglesChampionshipRow, podiumPlace: PodiumPlace.FIRST, leadMargin: 125 }],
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
        squadStatus: SquadStatus.ACTIVE,
        position: 1,
        tied: true,
        displayPosition: 'T1',
        points: 900,
        finishes: [2, 1, 0],
        podiums: 3,
        topTens: 5,
        played: 6,
        movement: null,
        podiumPlace: PodiumPlace.FIRST,
        leadMargin: 125,
      }],
      tiles: [{ tile: ChampionshipTile.MOST_FIRSTS, count: 2, squads: [{ squadId: 'squad-eagles', squadName: 'Eagles', squadIconKey: TeamIconKey.CAPTAIN_SMILE_FIELD }] }],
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
      waitingOn: [{ id: 'pool-1', name: 'Finals pool', status: 'ACTIVE', leagueId: 'league-1', leagueName: 'Office League' }],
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
      nameKind: CupName.SEASON,
      properName: null,
      name: '2026 PGA Tour Season Cup',
      status: CupStatus.CROWNED,
      crownedAt: '2026-09-01T00:00:00.000Z',
      isShown: true,
      isOver: true,
      expectedCrowningAt: null,
      expectedCrowningDay: null,
      expectedCrowningEvent: null,
      isRecentlyCrowned: true,
      isProjectionOffered: false,
      standings: [{ squadId: 'squad-eagles', podiumPlace: PodiumPlace.FIRST, leadMargin: 50, pointsAfter: [100, 250], trophy: CupTrophy.CHAMPION, movement: 1 }],
    });
    expect(dto.contests).toEqual([
      {
        id: 'saved-masters',
        contestId: 'masters',
        name: 'Masters Pool',
        contestType: ContestType.TIERED,
        count: CupContestCount.COUNTED,
        firstEventStartsAt: '2026-04-09T12:00:00.000Z',
        completedAt: '2026-04-12T23:00:00.000Z',
        winners: [{ squadId: 'squad-eagles', squadName: 'Eagles' }],
      },
      expect.objectContaining({ contestId: 'open', count: CupContestCount.OPEN, completedAt: null, winners: [] }),
    ]);
  });

  it('gives an open cup a null crowning time', () => {
    const open: SeasonCupView = { ...pgaCupView, cup: { ...pgaCup, status: CupStatus.OPEN }, crownedAt: null };

    expect(toCupDto(open)).toMatchObject({ status: CupStatus.OPEN, crownedAt: null });
  });

  it('dates an open cup\'s expected crowning by its last covered slot and names that slot\'s event (#2036)', () => {
    const open: SeasonCupView = {
      ...pgaCupView,
      cup: { ...pgaCup, status: CupStatus.OPEN },
      crownedAt: null,
      isOver: false,
      isRecentlyCrowned: false,
      isProjectionOffered: true,
      expectedCrowning: { at: new Date('2026-08-24T23:00:00.000Z'), lastDay: '2026-08-24', event: { name: 'Tour Championship', weekName: null } },
    };

    expect(toCupDto(open)).toMatchObject({ isOver: false, isRecentlyCrowned: false, isProjectionOffered: true, expectedCrowningAt: '2026-08-24T23:00:00.000Z', expectedCrowningDay: '2026-08-24', expectedCrowningEvent: { name: 'Tour Championship', weekName: null } });
  });

  it('answers the contest that will count next with its cup status and start, null when none waits, and the sports league\'s default cup', () => {
    const next = { id: 'open', name: 'Open Pool', count: CupContestCount.OPEN, firstEventStartsAt: new Date('2026-07-16T06:00:00.000Z') };

    expect(toCupDto({ ...pgaCupView, nextContestToCount: next })).toMatchObject({
      nextContestToCount: { id: 'open', name: 'Open Pool', count: CupContestCount.OPEN, firstEventStartsAt: '2026-07-16T06:00:00.000Z' }, isSportLeagueDefault: true,
    });
    expect(toCupDto({ ...pgaCupView, isSportLeagueDefault: false })).toMatchObject({ nextContestToCount: null, isSportLeagueDefault: false });
  });

  it('names a listed cup by its kind, and a named cup by its proper part (#2036)', () => {
    const majors = { ...pgaCupView, cup: { ...pgaCup, nameKind: CupName.MAJORS } };
    const named = { ...pgaCupView, cup: { ...pgaCup, nameKind: CupName.NAMED, properName: 'FedEx' } };

    expect([toCupDto(majors).name, toCupDto(named).properName]).toEqual([expect.stringContaining('Majors'), 'FedEx']);
  });

  it('shows a squad\'s cup points per contest, with no contest id where the contest is gone: its place, "T" on a tie, and null place, null completion and no ranked entries where it had no finish', () => {
    const view: CupSquadPointsView = {
      cup: pgaCup,
      squad: eagles,
      points: 250,
      contests: [
        { id: 'saved-masters', contestId: null, name: 'Masters Pool', completedAt: new Date('2026-04-12T23:00:00.000Z'), finish: { place: 1, tiedCount: 1, rankedEntryCount: 12 }, points: 200 },
        { id: 'saved-pga', contestId: 'pga', name: 'PGA Pool', completedAt: new Date('2026-05-17T23:00:00.000Z'), finish: { place: 3, tiedCount: 2, rankedEntryCount: 10 }, points: 50 },
        { id: 'saved-open', contestId: 'open', name: 'Open Pool', completedAt: null, finish: null, points: 0 },
      ],
    };

    expect(toCupSquadPointsDto(view)).toEqual({
      cupId: 'cup-pga',
      cupName: '2026 PGA Tour Season Cup',
      squadId: 'squad-eagles',
      squadName: 'Eagles',
      points: 250,
      contests: [
        { id: 'saved-masters', contestId: null, name: 'Masters Pool', completedAt: '2026-04-12T23:00:00.000Z', place: 1, displayPlace: '1', rankedEntryCount: 12, points: 200 },
        { id: 'saved-pga', contestId: 'pga', name: 'PGA Pool', completedAt: '2026-05-17T23:00:00.000Z', place: 3, displayPlace: 'T3', rankedEntryCount: 10, points: 50 },
        { id: 'saved-open', contestId: 'open', name: 'Open Pool', completedAt: null, place: null, displayPlace: null, rankedEntryCount: 0, points: 0 },
      ],
    });
  });

  it('projects a cup with the live contests it counts and each squad\'s projected place, points and movement', () => {
    const view: CupProjectionView = {
      cup: buildCup({ id: 'cup-pga' }),
      asOf: new Date('2026-08-29T18:00:00.000Z'),
      contests: [buildCupContest({ id: 'open', name: 'Open Pool', status: ContestStatus.ACTIVE, completedAt: null })],
      standings: [{ squad: birdies, position: 1, tied: false, displayPosition: '1', points: 300, movement: 2 }],
    };

    expect(toCupProjectionDto(view)).toEqual({
      cupId: 'cup-pga',
      asOf: '2026-08-29T18:00:00.000Z',
      contests: [{ contestId: 'open', name: 'Open Pool' }],
      standings: [{ squadId: 'squad-birdies', position: 1, tied: false, displayPosition: '1', points: 300, movement: 2 }],
    });
  });
});

describe('history mappers', () => {
  const result: ContestResultView = {
    id: 'saved-masters',
    contestId: 'masters',
    name: 'Masters Pool',
    sportLeagueName: 'PGA Tour',
    contestType: ContestType.TIERED,
    completedAt: new Date('2026-04-12T23:00:00.000Z'),
    rankedEntryCount: 12,
    count: ContestResultCount.COUNTED,
    winners: [eagles],
    squadFinish: { place: 2, tied: false, points: 80 },
  };

  it('summarises a contest result with its winners and the squad\'s place, "T" on a tie', () => {
    expect(toContestResultSummaryDto(result)).toEqual({
      id: 'saved-masters',
      contestId: 'masters',
      name: 'Masters Pool',
      sportLeagueName: 'PGA Tour',
      contestType: ContestType.TIERED,
      completedAt: '2026-04-12T23:00:00.000Z',
      rankedEntryCount: 12,
      count: ContestResultCount.COUNTED,
      winners: [{ squadId: 'squad-eagles', squadName: 'Eagles', squadIconKey: TeamIconKey.CAPTAIN_SMILE_FIELD }],
      squadFinish: { place: 2, tied: false, displayPlace: '2', points: 80 },
    });
    expect(toContestResultSummaryDto({ ...result, squadFinish: { place: 2, tied: true, points: 60 } }).squadFinish?.displayPlace).toBe('T2');
  });

  it('gives a contest result with no finish for the squad a null finish', () => {
    expect(toContestResultSummaryDto({ ...result, squadFinish: null }).squadFinish).toBeNull();
  });

  it('summarises the league history: its tiles, and each year\'s champions and cups by name', () => {
    const dto = toHistorySummaryDto({
      tiles: [{ tile: SummaryTile.MOST_CUPS, count: 2, squads: [eagles] }],
      years: [{ year: 2026, isOver: true, champions: [birdies], cups: [{ cup: pgaCup, contestsCounted: 4, winners: [eagles] }] }],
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

  const yearWithChampionship: SquadYearHistoryView = {
    squad: eagles,
    year: 2026,
    isOver: false,
    championship: { lockedBy: null, place: {
      cupName: "Derek's Pool Cup",
      isOver: false,
      standing: eaglesChampionshipRow,
      squadCount: 8,
      pointsBehindLeader: 0,
      contestsCounted: 6,
      contestsToGo: 2,
    } },
    cups: { lockedBy: null, places: [{ cup: pgaCup, contestsCounted: 4, squadCount: 1, standing: eaglesCupPlace }] },
    contests: { areCounted: true, results: [] },
  };

  it('shows a team\'s year: its championship row with how far behind 1st it is, and each cup\'s row, with how many teams each places only once the year is over', () => {
    const running = toSquadYearHistoryDto(yearWithChampionship);

    expect(running).toMatchObject({
      squadId: 'squad-eagles',
      squadName: 'Eagles',
      year: 2026,
      isOver: false,
      championship: { lockedBy: null, place: {
        name: "2026 Derek's Pool Cup",
        isOver: false,
        squadCount: null,
        pointsBehindLeader: 0,
        contestsCounted: 6,
        contestsToGo: 2,
        standing: { squadId: 'squad-eagles', displayPosition: 'T1' },
      } },
      cups: { lockedBy: null, places: [{
        cupId: 'cup-pga',
        sportLeagueId: 'pga',
        name: '2026 PGA Tour Season Cup',
        status: CupStatus.CROWNED,
        contestsCounted: 4,
        squadCount: null,
        standing: { squadId: 'squad-eagles', trophy: CupTrophy.CHAMPION },
      }] },
      contests: { areCounted: true, results: [] },
    });
    const over = toSquadYearHistoryDto({ ...yearWithChampionship, isOver: true });
    expect([over.championship.place?.squadCount, over.cups.places.map((cup) => cup.squadCount)]).toEqual([8, [1]]);
  });

  it('gives a team\'s year with no championship row a null place, and each locked section the feature that locks it', () => {
    expect(toSquadYearHistoryDto({
      ...yearWithChampionship,
      championship: { lockedBy: PlanFeature.CHAMPIONSHIP, place: null },
      cups: { lockedBy: PlanFeature.CUP_STANDINGS, places: [] },
      contests: { areCounted: false, results: [] },
    })).toMatchObject({
      championship: { lockedBy: PlanFeature.CHAMPIONSHIP, place: null },
      cups: { lockedBy: PlanFeature.CUP_STANDINGS, places: [] },
      contests: { areCounted: false, results: [] },
    });
  });

  it('shelves a championship trophy by its championship name with no cup, a cup trophy by its cup name and ids, each plate with its trophy, a record with what it was set in, and a line per year with only the cups it placed in', () => {
    const trophy = { templateId: 'masters-tiered', slotDefinitionIds: ['masters'], name: 'Masters Tiered', templateName: 'Tiered majors pool', sportLeagueId: 'pga', sportLeagueName: 'PGA Tour', contestType: ContestType.TIERED };
    const placeIn = (cup: CupIdentityView, contestsCounted: number) => ({ cup, contestsCounted: 4, squadCount: 9, standing: { ...eaglesCupPlace, contestsCounted } });
    const championship = { cupName: "Derek's Pool Cup", isOver: true, standing: eaglesChampionshipRow, squadCount: 8, pointsBehindLeader: 0, contestsCounted: 6, contestsToGo: 0 };
    const view: SquadAllTimeHistoryView = {
      squad: eagles,
      trophyCase: {
        lockedBy: null,
        medals: { firsts: 3, seconds: 1, thirds: 0, topTens: 6 },
        trophies: [
          { kind: TrophyKind.CHAMPIONSHIP, year: 2025, trophy: CupTrophy.RUNNER_UP, cupName: "Derek's Pool Cup" },
          { kind: TrophyKind.CUP, year: 2026, trophy: CupTrophy.CHAMPION, cup: pgaCup },
        ],
        plates: [{ trophy, plate: { seasonId: 's-2026', seasonName: '2026', year: 2026, winners: [eagles] } }],
      },
      recurringContests: { lockedBy: null, sportLeagues: [] },
      records: { lockedBy: null, held: [{ type: RecordType.REPEAT_WINNER, value: 2, holdings: [{ year: 2026, contest: { contestId: null, name: 'Masters Tiered' } }, { year: 2024, contest: null }] }] },
      years: { lockedBy: null, placed: [
        { squad: eagles, year: 2026, isOver: false, championship: { ...championship, isOver: false }, cups: [placeIn(pgaCup, 4), placeIn({ ...pgaCup, id: 'cup-nfl' }, 0)] },
        { squad: eagles, year: 2025, isOver: true, championship, cups: [] },
        { squad: eagles, year: 2024, isOver: true, championship: { ...championship, standing: { ...eaglesChampionshipRow, played: 0 } }, cups: [placeIn(pgaCup, 1)] },
      ] },
    };
    const { position, tied } = eaglesChampionshipRow;
    const cupLine = { cupId: 'cup-pga', name: '2026 PGA Tour Season Cup', place: { position: 1, tied: false }, trophy: CupTrophy.CHAMPION };

    expect(toSquadAllTimeHistoryDto(view)).toEqual({
      squadId: 'squad-eagles',
      squadName: 'Eagles',
      trophyCase: {
        lockedBy: null,
        medals: { firsts: 3, seconds: 1, thirds: 0, topTens: 6 },
        trophies: [
          { kind: TrophyKind.CHAMPIONSHIP, year: 2025, trophy: CupTrophy.RUNNER_UP, name: "2025 Derek's Pool Cup", cupId: null, sportLeagueId: null },
          { kind: TrophyKind.CUP, year: 2026, trophy: CupTrophy.CHAMPION, name: '2026 PGA Tour Season Cup', cupId: 'cup-pga', sportLeagueId: 'pga' },
        ],
        plates: [{
          trophy: { templateId: 'masters-tiered', slotDefinitionIds: ['masters'], name: 'Masters Tiered', sportLeagueName: 'PGA Tour', contestType: ContestType.TIERED },
          plate: { seasonId: 's-2026', seasonName: '2026', year: 2026, winners: [{ squadId: 'squad-eagles', squadName: 'Eagles', squadIconKey: TeamIconKey.CAPTAIN_SMILE_FIELD }] },
        }],
      },
      recurringContests: { lockedBy: null, sportLeagues: [] },
      records: { lockedBy: null, held: [{ type: RecordType.REPEAT_WINNER, value: 2, holdings: [{ year: 2026, contestName: 'Masters Tiered' }, { year: 2024, contestName: null }] }] },
      years: { lockedBy: null, placed: [
        { year: 2026, isOver: false, championship: { place: { position, tied }, squadCount: null }, cups: [cupLine] },
        { year: 2025, isOver: true, championship: { place: { position, tied }, squadCount: 8 }, cups: [] },
        { year: 2024, isOver: true, championship: null, cups: [cupLine] },
      ] },
    });
  });

  it('shows a record\'s holders with the year and contest it was set in, or nulls when it names none, and a null next best when there is none', () => {
    const record = toRecordDto({
      type: RecordType.MOST_CHAMPIONSHIPS,
      best: {
        value: 3,
        holders: [
          { squad: eagles, year: 2025, contest: { contestId: 'masters', name: 'Masters Pool' } },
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
        { seasonId: 's-2026', seasonName: '2026', year: 2026, winners: [eagles] },
        { seasonId: 's-2025', seasonName: '2025', year: 2025, winners: [] },
      ],
    })).toEqual({
      templateId: trophy.templateId,
      slotDefinitionIds: trophy.slotDefinitionIds,
      name: trophy.name,
      sportLeagueName: trophy.sportLeagueName,
      contestType: trophy.contestType,
      plates: [
        { seasonId: 's-2026', seasonName: '2026', year: 2026, winners: [{ squadId: 'squad-eagles', squadName: 'Eagles', squadIconKey: TeamIconKey.CAPTAIN_SMILE_FIELD }] },
        { seasonId: 's-2025', seasonName: '2025', year: 2025, winners: [] },
      ],
    });
  });
});
