import { SquadStatus } from '@poolmaster/contract';
import type { ChampionshipCalendarResponse, RecurringSportLeagueDto, ChampionshipDto, ChampionshipPlaceDto, ChampionshipProfilesResponse, ChampionshipStandingRowDto, ContestResultSummaryDto, CupContestRowDto, CupDto, CupPlaceDto, CupProjectionDto, CupStandingRowDto, SquadAllTimeHistoryDto, SquadChampionshipDto, SquadCupDto, SquadYearHistoryDto, SquadYearLineDto } from '@/lib/api';

/** A squad's place in a cup; points in tenths. */
function buildCupPlace(overrides: Partial<CupPlaceDto> = {}): CupPlaceDto {
  return {
    squadId: 'team-1',
    squadName: 'Casey Crushers',
    squadIconKey: 'CAPTAIN_SMILE_FIELD',
    squadStatus: SquadStatus.ACTIVE,
    position: 1,
    tied: false,
    displayPosition: '1',
    points: 0,
    wins: 0,
    podiums: 0,
    contestsCounted: 0,
    movement: null,
    trophy: null,
    ...overrides,
  };
}

/** A cup standings row: the squad's place with its podium place and race chart line. */
export function buildCupStanding({ pointsAfter = [], podiumPlace = null, leadMargin = null, ...place }: Partial<CupStandingRowDto> = {}): CupStandingRowDto {
  return { ...buildCupPlace(place), podiumPlace, leadMargin, pointsAfter };
}

/** A cup's contest row; its own id is the contest's, as an open cup's is, unless told. */
export function buildCupContest(overrides: Partial<CupContestRowDto> = {}): CupContestRowDto {
  return {
    id: overrides.contestId ?? 'contest-1',
    contestId: 'contest-1',
    name: 'Masters Tiers',
    contestType: 'TIERED',
    count: 'COUNTED',
    firstEventStartsAt: '2026-04-09T12:00:00.000Z',
    completedAt: '2026-04-13T22:00:00.000Z',
    winners: [],
    ...overrides,
  };
}

export function buildCup(overrides: Partial<CupDto> = {}): CupDto {
  return {
    id: 'cup-pga',
    leagueId: 'league-1',
    championshipYear: 2026,
    sportLeagueId: 'sport-league-pga',
    sportLeagueName: 'PGA Tour',
    nameKind: 'SEASON',
    properName: null,
    name: '2026 PGA Tour Season Cup',
    status: 'OPEN',
    crownedAt: null,
    isShown: true,
    isOver: false,
    isRecentlyCrowned: false,
    expectedCrowningAt: '2026-08-30T23:00:00.000Z',
    expectedCrowningDay: null,
    expectedCrowningEvent: { name: 'Tour Championship', weekName: null },
    isProjectionOffered: false,
    standings: [],
    contests: [],
    nextContestToCount: null,
    isSportLeagueDefault: true,
    ...overrides,
  };
}

/**
 * A PGA Tour cup two contests in: Birdie Bandits lead, the viewer's Casey Crushers are 2nd, and
 * the Tour Championship is live.
 */
export function buildRunningCup(): CupDto {
  return buildCup({
    isProjectionOffered: true,
    standings: [
      buildCupStanding({
        squadId: 'team-2', squadName: 'Birdie Bandits', position: 1, displayPosition: '1',
        points: 1800, wins: 1, podiums: 2, contestsCounted: 2, movement: 1, podiumPlace: 'FIRST', leadMargin: 150, pointsAfter: [800, 1800],
      }),
      buildCupStanding({
        squadId: 'team-1', squadName: 'Casey Crushers', position: 2, displayPosition: '2',
        points: 1650, wins: 1, podiums: 2, contestsCounted: 2, movement: -1, podiumPlace: 'SECOND', pointsAfter: [1000, 1650],
      }),
      buildCupStanding({
        squadId: 'team-3', squadName: 'Bogey Men', position: 3, displayPosition: '3',
        points: 1350, podiums: 2, contestsCounted: 2, movement: 0, podiumPlace: 'THIRD', pointsAfter: [650, 1350],
      }),
    ],
    contests: [
      buildCupContest({ winners: [{ squadId: 'team-1', squadName: 'Casey Crushers' }] }),
      buildCupContest({
        contestId: 'contest-2', name: 'PGA Championship Budget',
        firstEventStartsAt: '2026-05-14T12:00:00.000Z', completedAt: '2026-05-17T22:00:00.000Z',
        winners: [{ squadId: 'team-2', squadName: 'Birdie Bandits' }],
      }),
      buildCupContest({
        contestId: 'contest-4', name: 'Tour Championship Tiers', count: 'LIVE',
        firstEventStartsAt: '2026-08-27T12:00:00.000Z', completedAt: null,
      }),
    ],
    nextContestToCount: { id: 'contest-4', name: 'Tour Championship Tiers', count: 'LIVE', firstEventStartsAt: '2026-08-27T12:00:00.000Z' },
  });
}

/**
 * The running cup if its live Tour Championship Tiers ended now: the viewer's Casey Crushers win
 * it and pass Birdie Bandits.
 */
export function buildRunningCupProjection(): CupProjectionDto {
  return {
    cupId: 'cup-pga',
    asOf: '2026-08-29T18:00:00.000Z',
    contests: [{ contestId: 'contest-4', name: 'Tour Championship Tiers' }],
    standings: [
      { squadId: 'team-1', position: 1, tied: false, displayPosition: '1', points: 2650, movement: 1 },
      { squadId: 'team-2', position: 2, tied: false, displayPosition: '2', points: 2600, movement: -1 },
      { squadId: 'team-3', position: 3, tied: false, displayPosition: '3', points: 2000, movement: 0 },
    ],
  };
}

/** A squad's place in a championship year; points in tenths. */
function buildChampionshipPlace(overrides: Partial<ChampionshipPlaceDto> = {}): ChampionshipPlaceDto {
  return {
    squadId: 'team-1',
    squadName: 'Casey Crushers',
    squadIconKey: 'CAPTAIN_SMILE_FIELD',
    squadStatus: SquadStatus.ACTIVE,
    position: 1,
    tied: false,
    displayPosition: '1',
    points: 0,
    finishes: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    podiums: 0,
    topTens: 0,
    played: 0,
    movement: null,
    ...overrides,
  };
}

/** A championship standings row: the squad's place with its podium place. */
export function buildChampionshipStanding({ podiumPlace = null, leadMargin = null, ...place }: Partial<ChampionshipStandingRowDto> = {}): ChampionshipStandingRowDto {
  return { ...buildChampionshipPlace(place), podiumPlace, leadMargin };
}

/**
 * A 2026 championship three contests in, two to go: Birdie Bandits lead the viewer's Casey
 * Crushers by 15 points, with Fore Play 3rd.
 */
export function buildRunningChampionship(overrides: Partial<ChampionshipDto> = {}): ChampionshipDto {
  const bandits = { squadId: 'team-2', squadName: 'Birdie Bandits', squadIconKey: 'CAPTAIN_SMILE_SUNSET' as const };
  const crushers = { squadId: 'team-1', squadName: 'Casey Crushers', squadIconKey: 'CAPTAIN_SMILE_FIELD' as const };
  return {
    leagueId: 'league-1',
    year: 2026,
    cupName: 'Big Dawgs Cup',
    name: '2026 Big Dawgs Cup',
    isOver: false,
    contestsCounted: 3,
    contestsToGo: 2,
    matrixPlaces: 10,
    standings: [
      buildChampionshipStanding({
        ...bandits, position: 1, tied: false, displayPosition: '1', points: 2450, podiumPlace: 'FIRST', leadMargin: 150,
        finishes: [2, 0, 1, 0, 0, 0, 0, 0, 0, 0], podiums: 3, topTens: 3, played: 3,
      }),
      buildChampionshipStanding({
        ...crushers, position: 2, tied: false, displayPosition: '2', points: 2300, podiumPlace: 'SECOND',
        finishes: [1, 2, 0, 0, 0, 0, 0, 0, 0, 0], podiums: 3, topTens: 3, played: 3,
      }),
      buildChampionshipStanding({
        squadId: 'team-3', squadName: 'Fore Play', squadIconKey: 'CAPTAIN_SMILE_SUNSET', position: 3, tied: false, displayPosition: '3', points: 1950, podiumPlace: 'THIRD',
        finishes: [0, 1, 2, 0, 0, 0, 0, 0, 0, 0], podiums: 3, topTens: 3, played: 3,
      }),
    ],
    tiles: [
      { tile: 'MOST_FIRSTS', count: 2, squads: [bandits] },
      { tile: 'MOST_SECONDS', count: 2, squads: [crushers] },
      { tile: 'MOST_THIRDS', count: 2, squads: [{ squadId: 'team-3', squadName: 'Fore Play', squadIconKey: 'CAPTAIN_SMILE_SUNSET' }] },
      { tile: 'MOST_PODIUMS', count: 3, squads: [bandits, crushers] },
      { tile: 'MOST_TOP_TENS', count: 3, squads: [bandits, crushers] },
      { tile: 'MOST_PLAYED', count: 3, squads: [bandits, crushers] },
    ],
    ...overrides,
  };
}

/** A contest that went final in 2026: the Masters, won by Birdie Bandits from 12 entries. */
export function buildContestResult(overrides: Partial<ContestResultSummaryDto> = {}): ContestResultSummaryDto {
  return {
    id: overrides.contestId ?? 'contest-1',
    contestId: 'contest-1',
    name: 'Masters Tiers',
    sportLeagueName: 'PGA Tour',
    contestType: 'TIERED',
    completedAt: '2026-04-13T22:00:00.000Z',
    rankedEntryCount: 12,
    count: 'COUNTED',
    winners: [{ squadId: 'team-2', squadName: 'Birdie Bandits', squadIconKey: 'CAPTAIN_SMILE_SUNSET' }],
    squadFinish: null,
    ...overrides,
  };
}

/** A squad's place in the championship: Casey Crushers 2nd in an open year, 6 points behind 1st. */
export function buildSquadChampionship(
  overrides: Partial<Omit<SquadChampionshipDto, 'standing'>> = {},
  standing: Partial<ChampionshipPlaceDto> = {},
): SquadChampionshipDto {
  return {
    name: '2026 Derek\'s Pool Cup',
    isOver: false,
    squadCount: null,
    pointsBehindLeader: 60,
    contestsCounted: 3,
    contestsToGo: 1,
    standing: buildChampionshipPlace({
      position: 2,
      displayPosition: '2',
      points: 1800,
      finishes: [1, 1, 0, 0, 0, 0, 0, 0, 0, 0],
      podiums: 2,
      topTens: 2,
      played: 2,
      movement: 1,
      ...standing,
    }),
    ...overrides,
  };
}

/** Casey Crushers' place in an open PGA Tour cup with three contests counted: 1st. */
export function buildSquadCup(
  overrides: Partial<Omit<SquadCupDto, 'standing'>> = {},
  standing: Partial<CupPlaceDto> = {},
): SquadCupDto {
  return {
    cupId: 'cup-1',
    sportLeagueId: 'pga-tour',
    name: '2026 PGA Tour Cup',
    status: 'OPEN',
    contestsCounted: 3,
    squadCount: null,
    standing: buildCupPlace({ points: 1600, contestsCounted: 2, ...standing }),
    ...overrides,
  };
}

/** Casey Crushers' open 2026: 2nd in the championship, 1st in the PGA Tour cup, no contest listed. */
export function buildSquadYearHistory(overrides: Partial<SquadYearHistoryDto> = {}): SquadYearHistoryDto {
  return {
    squadId: 'team-1',
    squadName: 'Casey Crushers',
    year: 2026,
    isOver: false,
    championship: { lockedBy: null, place: buildSquadChampionship() },
    cups: { lockedBy: null, places: [buildSquadCup()] },
    contests: { areCounted: true, results: [] },
    ...overrides,
  };
}

/** Casey Crushers' line for the closed 2025: 2nd of 12 and the NFL Cup's champion. */
export function buildSquadYearLine(overrides: Partial<SquadYearLineDto> = {}): SquadYearLineDto {
  return {
    year: 2025,
    isOver: true,
    championship: { place: { position: 2, tied: false }, squadCount: 12 },
    cups: [{ cupId: 'cup-nfl', name: '2025 NFL Cup', place: { position: 1, tied: false }, trophy: 'CHAMPION' }],
    ...overrides,
  };
}

/** Casey Crushers' history: four contest wins, a 2025 runner-up championship and a crowned NFL Cup, and no records. */
export function buildSquadAllTimeHistory(overrides: Partial<SquadAllTimeHistoryDto> = {}): SquadAllTimeHistoryDto {
  return {
    squadId: 'team-1',
    squadName: 'Casey Crushers',
    trophyCase: {
      lockedBy: null,
      medals: { firsts: 4, seconds: 2, thirds: 1, topTens: 9 },
      trophies: [
        { kind: 'CHAMPIONSHIP', year: 2025, trophy: 'RUNNER_UP', name: '2025 Derek\'s Pool Cup', cupId: null, sportLeagueId: null },
        { kind: 'CUP', year: 2025, trophy: 'CHAMPION', name: '2025 NFL Cup', cupId: 'cup-nfl', sportLeagueId: 'nfl' },
      ],
      plates: [],
    },
    recurringContests: { lockedBy: null, sportLeagues: [] },
    records: { lockedBy: null, held: [] },
    years: { lockedBy: null, placed: [buildSquadYearLine()] },
    ...overrides,
  };
}

/**
 * A team's recurring contests (#1996): the PGA Tour's Masters, where it won 2026 tied, came 3rd
 * of one in 2025 and did not play 2024, and its US Open; and the NFL's playoff bracket.
 */
export function buildRecurringSportLeagues(): RecurringSportLeagueDto[] {
  return [
    {
      sportLeagueId: '00000000-0000-4000-8000-000000000101',
      sportLeagueName: 'PGA Tour',
      recurringContests: [
        {
          templateId: '00000000-0000-4000-8000-000000000201',
          slotDefinitionIds: ['00000000-0000-4000-8000-000000000301'],
          name: 'Masters Tiered: 1 golfer per tier',
          contestType: 'TIERED',
          seasons: [
            { seasonId: '00000000-0000-4000-8000-000000000401', seasonName: '2026', year: 2026, finishes: [{ id: 'contest-masters-26', contestId: 'contest-masters-26', place: 1, tied: true, rankedEntryCount: 12 }] },
            { seasonId: '00000000-0000-4000-8000-000000000402', seasonName: '2025', year: 2025, finishes: [{ id: 'contest-masters-25', contestId: 'contest-masters-25', place: 3, tied: false, rankedEntryCount: 1 }] },
            { seasonId: '00000000-0000-4000-8000-000000000403', seasonName: '2024', year: 2024, finishes: [] },
          ],
        },
        {
          templateId: '00000000-0000-4000-8000-000000000201',
          slotDefinitionIds: ['00000000-0000-4000-8000-000000000302'],
          name: 'US Open Tiered: 1 golfer per tier',
          contestType: 'TIERED',
          seasons: [
            { seasonId: '00000000-0000-4000-8000-000000000401', seasonName: '2026', year: 2026, finishes: [{ id: 'contest-us-open-26', contestId: 'contest-us-open-26', place: 7, tied: false, rankedEntryCount: 12 }] },
          ],
        },
      ],
    },
    {
      sportLeagueId: '00000000-0000-4000-8000-000000000102',
      sportLeagueName: 'NFL',
      recurringContests: [
        {
          templateId: '00000000-0000-4000-8000-000000000202',
          slotDefinitionIds: [],
          name: 'NFL Playoffs Bracket',
          contestType: 'BRACKET',
          seasons: [
            { seasonId: '00000000-0000-4000-8000-000000000404', seasonName: '2025-26', year: 2026, finishes: [{ id: 'contest-bracket-26', contestId: 'contest-bracket-26', place: 2, tied: false, rankedEntryCount: 9 }] },
          ],
        },
      ],
    },
  ];
}

/**
 * A league's championship calendar (#2021): 2026 open and current, held open by the PGA Tour's
 * Tour Championship, and 2025 and 2024 closed.
 */
export function buildChampionshipCalendar(overrides: Partial<ChampionshipCalendarResponse> = {}): ChampionshipCalendarResponse {
  return {
    currentYear: 2026,
    years: [
      {
        championshipYear: 2026,
        isClosed: false, settlesAt: null,
        closesAfter: [{
          sportLeagueId: 'sport-league-pga',
          sportLeagueName: 'PGA Tour',
          key: 'TOUR_CHAMPIONSHIP',
          name: 'Tour Championship',
          slotKind: 'TOURNAMENT',
          weekNumber: null,
          startsAt: '2026-08-27T16:00:00.000Z',
          endsAt: '2026-08-30T23:00:00.000Z',
          lastDay: null,
        }],
        unfinishedContests: [],
      },
      { championshipYear: 2025, isClosed: true, settlesAt: null, closesAfter: [], unfinishedContests: [] },
      { championshipYear: 2024, isClosed: true, settlesAt: null, closesAfter: [], unfinishedContests: [] },
    ],
    ...overrides,
  };
}

/** A points profile's places, 1st first. */
function placesOf(points: readonly number[]) {
  return points.map((value, index) => ({ place: index + 1, points: value }));
}

/**
 * What the championship settings pick from, as the API lists it: the three platform points
 * profiles with their previews, both championship profiles, and 2026's five final contests, of
 * which Cup contests counts three.
 */
export function buildChampionshipProfiles(overrides: Partial<ChampionshipProfilesResponse> = {}): ChampionshipProfilesResponse {
  return {
    pointsProfiles: [
      { id: 'a0000000-0000-4000-8000-000000000003', code: 'FIELD_BEATEN', kind: 'FIELD_BEATEN', pointsAfterTable: 0, places: [], preview: placesOf([12, 11, 10, 9, 8, 7, 6, 5, 4, 3]) },
      {
        id: 'a0000000-0000-4000-8000-000000000001',
        code: 'STANDARD',
        kind: 'TABLE',
        pointsAfterTable: 5,
        places: placesOf([100, 80, 65, 55, 48, 42, 37, 33, 30, 27, 25, 23, 21, 19, 17, 15, 13, 11, 9, 7]),
        preview: placesOf([100, 80, 65, 55, 48, 42, 37, 33, 30, 27]),
      },
      {
        id: 'a0000000-0000-4000-8000-000000000002',
        code: 'TOP_TEN',
        kind: 'TABLE',
        pointsAfterTable: 0,
        places: placesOf([25, 18, 15, 12, 10, 8, 6, 4, 2, 1]),
        preview: placesOf([25, 18, 15, 12, 10, 8, 6, 4, 2, 1]),
      },
    ],
    championshipProfiles: [
      { id: 'b0000000-0000-4000-8000-000000000001', code: 'ALL_CONTESTS', counting: 'ALL_FINISHES', countedContestCount: 5 },
      { id: 'b0000000-0000-4000-8000-000000000002', code: 'CUP_CONTESTS', counting: 'CUP_CONTESTS', countedContestCount: 3 },
    ],
    finalContestCount: 5,
    previewEntryCount: 12,
    customPointsMaxPlaces: 50,
    customPointsMax: 1000,
    ...overrides,
  };
}

/** A league's own custom points, as the profiles list ends with them while the league is on them. */
export function buildCustomPointsProfile(points: readonly number[], id = 'custom-profile-1') {
  return { id, code: null, kind: 'TABLE' as const, pointsAfterTable: 0, places: placesOf(points), preview: placesOf([...points, ...Array.from({ length: Math.max(0, 10 - points.length) }, () => 0)]).slice(0, 10) };
}
