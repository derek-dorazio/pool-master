import { buildContest } from './contest-admin-fixtures';
import type {
  BracketLeaderboardResponse,
  ContestDetailDto,
  ContestEntryStandingDetailDto,
  ContestEntryDetailResponse,
  GamePicksResponse,
  LeagueContextResponse,
} from '@/lib/api';
import { buildPlanEntitlements } from '@/features/plans/test/fixtures';
import { SlotKind, LeagueStatus } from '@poolmaster/contract';
import { neutralSides } from './game-pick-sides';
import { TOURNAMENT_ROUND_SLOTS } from './round-slots';

/**
 * Bracket contest fixtures (#721) in the generated contract's shapes: an eight-team basketball
 * bracket of three rounds. The East's games 1 and 2 and the West's games 3 and 4 open it; game 5
 * (East) and game 6 (West) follow; game 7, where the regions meet, is the final.
 */

type Game = GamePicksResponse['games'][number];
type Team = NonNullable<Game['sides'][number]['predictedTeam']>;

function team(key: string, name: string, seedNumber: number): Team {
  return { sportEventParticipantId: `sep-${key}`, participantId: `participant-${key}`, name, shortName: null, seedNumber };
}

/** Each region seeds its four teams 1 to 4. */
export const TEAMS = {
  duke: team('duke', 'Duke', 1),
  vermont: team('vermont', 'Vermont', 4),
  houston: team('houston', 'Houston', 2),
  texas: team('texas', 'Texas', 3),
  kansas: team('kansas', 'Kansas', 1),
  akron: team('akron', 'Akron', 4),
  gonzaga: team('gonzaga', 'Gonzaga', 2),
  yale: team('yale', 'Yale', 3),
} as const;

/** Far enough ahead that "has not started" holds whatever day the suite runs. */
export const BRACKET_START = '2099-03-19T16:00:00.000Z';
/** The bracket's one lock, five minutes before its start, as a lock profile seeds it (#3079). */
export const BRACKET_LOCK = '2099-03-19T15:55:00.000Z';

/**
 * Each fixture round's slot: rounds 1 to 3 are the seven-game bracket's (an Elite Eight on), its
 * round 3 the final; rounds 4 to 6 are a six-round tournament's last three, as a second-chance
 * bracket shows them.
 */
const FIXTURE_ROUND_SLOTS: Readonly<Record<number, Game['slot']>> = {
  1: TOURNAMENT_ROUND_SLOTS[3],
  2: TOURNAMENT_ROUND_SLOTS[4],
  3: TOURNAMENT_ROUND_SLOTS[5],
  4: TOURNAMENT_ROUND_SLOTS[3],
  5: TOURNAMENT_ROUND_SLOTS[4],
  6: TOURNAMENT_ROUND_SLOTS[5],
};

/** A game's region in the contract's shape: its seed group's id and the name the API gives it. */
export function inRegion(name: string): Pick<Game, 'seedGroupId' | 'seedGroupName'> {
  return { seedGroupId: `group-${name.toLowerCase()}`, seedGroupName: name };
}

export function bracketGame(overrides: Partial<Game> & Pick<Game, 'matchNumber' | 'roundNumber'>): Game {
  const { matchNumber, roundNumber } = overrides;
  return {
    sportEventRoundMatchId: `match-${roundNumber}-${matchNumber}`,
    slot: FIXTURE_ROUND_SLOTS[roundNumber],
    isFinal: FIXTURE_ROUND_SLOTS[roundNumber].slotKind === SlotKind.FINAL,
    kickoff: BRACKET_START,
    kickoffScheduled: true,
    locksAt: BRACKET_LOCK,
    status: 'SCHEDULED',
    isNeutralSite: true,
    seedGroupId: null,
    seedGroupName: null,
    sides: neutralSides(null, null),
    locked: false,
    inSlate: true,
    canPick: !(overrides.locked ?? false),
    revealed: false,
    pick: null,
    ...overrides,
  };
}

/** A first-round game: its teams are the bracket's own, so they are also the ones offered. */
function openingGame(matchNumber: number, region: string, sideOne: Team, sideTwo: Team): Game {
  return bracketGame({ matchNumber, roundNumber: 1, ...inRegion(region), sides: neutralSides(sideOne, sideTwo) });
}

/** The pick a game holds: its team, still pending until the games are played. */
export function gamePick(picked: Team, overrides: Partial<NonNullable<Game['pick']>> = {}): NonNullable<Game['pick']> {
  return {
    sportEventParticipantId: picked.sportEventParticipantId,
    fedSeasonSeatId: null,
    sideNumber: null,
    confidence: null,
    pickedAt: '2099-03-01T12:00:00.000Z',
    outcome: 'PENDING',
    points: null,
    survivorOutcome: null,
    ...overrides,
  };
}

/** A bracket's games and what the API says of them together: the round it is on and the champion picked. */
export interface BracketFacts extends NonNullable<GamePicksResponse['bracket']> {
  games: Game[];
}

/** Games before the bracket starts, with no champion picked. */
export function beforeStart(games: Game[]): BracketFacts {
  return { games, currentRoundNumber: 1, champion: null };
}

/** The empty bracket: every first-round game offers its two teams, every later side waits. */
export function emptyBracketGames(): Game[] {
  return [
    openingGame(1, 'East', TEAMS.duke, TEAMS.vermont),
    openingGame(2, 'East', TEAMS.houston, TEAMS.texas),
    openingGame(3, 'West', TEAMS.kansas, TEAMS.akron),
    openingGame(4, 'West', TEAMS.gonzaga, TEAMS.yale),
    bracketGame({ matchNumber: 1, roundNumber: 2, ...inRegion('East') }),
    bracketGame({ matchNumber: 2, roundNumber: 2, ...inRegion('West') }),
    bracketGame({ matchNumber: 1, roundNumber: 3 }),
  ];
}

/**
 * A bracket with byes: each region's top seed sits out the first round, so the second round's
 * games each hold one decided team and one line waiting on a first-round winner.
 */
export function byeBracketGames(): Game[] {
  return [
    openingGame(1, 'East', TEAMS.houston, TEAMS.texas),
    openingGame(2, 'West', TEAMS.gonzaga, TEAMS.yale),
    bracketGame({ matchNumber: 1, roundNumber: 2, ...inRegion('East'), sides: neutralSides(TEAMS.duke, null) }),
    bracketGame({ matchNumber: 2, roundNumber: 2, ...inRegion('West'), sides: neutralSides(TEAMS.kansas, null) }),
    bracketGame({ matchNumber: 1, roundNumber: 3 }),
  ];
}

/**
 * A second-chance bracket's games (#721): only those from its starting round on, here the Elite
 * Eight, Final Four and final of a six-round bracket, each numbered within its round.
 * The Elite Eight's teams are decided, so they are offered as the first round's are.
 */
export function secondChanceBracketGames(): Game[] {
  const eliteEight = (matchNumber: number, region: string, sideOne: Team, sideTwo: Team) =>
    bracketGame({ matchNumber, roundNumber: 4, ...inRegion(region), sides: neutralSides(sideOne, sideTwo) });
  return [
    eliteEight(1, 'East', TEAMS.duke, TEAMS.vermont),
    eliteEight(2, 'East', TEAMS.houston, TEAMS.texas),
    eliteEight(3, 'West', TEAMS.kansas, TEAMS.akron),
    eliteEight(4, 'West', TEAMS.gonzaga, TEAMS.yale),
    bracketGame({ matchNumber: 1, roundNumber: 5 }),
    bracketGame({ matchNumber: 2, roundNumber: 5 }),
    bracketGame({ matchNumber: 1, roundNumber: 6 }),
  ];
}

/**
 * Every game picked: Duke, Houston, Kansas and Gonzaga through the first round, Duke and Kansas
 * through the second, and Duke to win the final.
 */
export function filledBracketGames(): Game[] {
  const [g1, g2, g3, g4] = emptyBracketGames();
  return [
    { ...g1, pick: gamePick(TEAMS.duke) },
    { ...g2, pick: gamePick(TEAMS.houston) },
    { ...g3, pick: gamePick(TEAMS.kansas) },
    { ...g4, pick: gamePick(TEAMS.gonzaga) },
    bracketGame({ matchNumber: 1, roundNumber: 2, ...inRegion('East'), sides: neutralSides(null, null, { predictedOne: TEAMS.duke, predictedTwo: TEAMS.houston }), pick: gamePick(TEAMS.duke) }),
    bracketGame({ matchNumber: 2, roundNumber: 2, ...inRegion('West'), sides: neutralSides(null, null, { predictedOne: TEAMS.kansas, predictedTwo: TEAMS.gonzaga }), pick: gamePick(TEAMS.kansas) }),
    bracketGame({ matchNumber: 1, roundNumber: 3, sides: neutralSides(null, null, { predictedOne: TEAMS.duke, predictedTwo: TEAMS.kansas }), pick: gamePick(TEAMS.duke) }),
  ];
}

export function gamePicksFixture(overrides: Partial<GamePicksResponse> = {}): GamePicksResponse {
  const games = overrides.games ?? emptyBracketGames();
  return {
    contestId: 'contest-1',
    entryId: 'entry-1',
    entryName: 'Derek’s Bracket',
    sportEventId: 'event-1',
    contestSeasonSlotId: 'contest-slot-event-1',
    contestType: 'BRACKET',
    mode: null,
    againstTheSpread: false,
    slate: null,
    survivor: null,
    bracket: { currentRoundNumber: 1, champion: null },
    voidedPicks: [],
    status: 'DRAFT',
    ownEntry: true,
    submitRefusal: 'PICKS_INCOMPLETE',
    missedWeek: false,
    canEdit: overrides.ownEntry ?? true,
    pickedCount: games.filter((game) => game.pick !== null).length,
    gameCount: games.length,
    confidenceCount: null,
    confidenceValues: [],
    tiebreakerMatchId: null,
    tiebreakerSeriesFormat: 'SINGLE_GAME',
    tiebreaker: { kind: 'GAME_TOTAL_POINTS', min: 0, max: 999 },
    tiebreakerValue: null,
    // As the API answers it (#4613): no tiebreaker, or picks the caller cannot change, take no guess.
    tiebreakerRefusal: overrides.tiebreaker === null ? 'NO_TIEBREAKER' : (overrides.canEdit ?? overrides.ownEntry ?? true) ? null : 'PICKS_CLOSED',
    points: 0,
    maxPossiblePoints: 0,
    games,
    answeredAt: '2026-04-11T18:00:00.000Z',
    checkAgainAt: null,
    ...overrides,
  };
}

/** A one-event basketball bracket contest, open and not started unless told otherwise. */
export function bracketContestFixture(overrides: Partial<ContestDetailDto> = {}): ContestDetailDto {
  return buildContest({
    id: 'contest-1',
    leagueId: 'league-1',
    sport: 'BASKETBALL',
    name: 'Big Dawgs Bracket',
    status: 'OPEN',
    contestFormat: 'PREDICTION',
    contestType: 'BRACKET',
    entryMethod: 'BRACKET',
    myEntryIds: ['entry-1'],
    // The contest's lock and first start, as the API gives them (#3079).
    locksAt: BRACKET_LOCK,
    startsAt: BRACKET_START,
    sportEvents: [{ tierSetSeasonSlotId: null, sportEventId: 'event-1', name: 'March Madness', weekName: null, startDate: BRACKET_START, endDate: null, status: 'SCHEDULED', participantType: 'TEAM', scoringFamily: 'HEAD_TO_HEAD' }],
    ...overrides,
  });
}

/** A bracket's games as an opened leaderboard row answers them. */
export function openedRowGames(games: readonly Game[]): Extract<ContestEntryStandingDetailDto['picks'], { kind: 'BRACKET' }>['games'] {
  return games.map(({ sportEventRoundMatchId, roundNumber, matchNumber, slot, isFinal, seedGroupId, seedGroupName, status, sides, pick }) => ({
    sportEventRoundMatchId, roundNumber, matchNumber, slot, isFinal, seedGroupId, seedGroupName, status,
    sides: sides.map(({ sideNumber, outcome, team, predictedTeam, predictedFedSeat }) => ({ sideNumber, outcome, team, predictedTeam, predictedFedSeat })),
    pick: pick && { sportEventParticipantId: pick.sportEventParticipantId, fedSeasonSeatId: pick.fedSeasonSeatId, outcome: pick.outcome ?? 'PENDING', points: pick.points },
  }));
}

/** entry-2's opened leaderboard row (#4096): its place and its filled bracket, as `getContestEntryStanding` answers. */
export function bracketStandingFixture(overrides: Partial<ContestEntryStandingDetailDto> = {}): ContestEntryStandingDetailDto {
  return {
    id: 'entry-2',
    name: 'Chalk All The Way',
    squad: { id: 'squad-2', name: 'Derek’s Great Golf Guys' },
    position: 1,
    tied: false,
    displayPosition: '1',
    podiumPlace: null,
    totalText: '12',
    standing: { kind: 'BRACKET', maxPossiblePoints: 20, champion: { sportEventParticipantId: TEAMS.duke.sportEventParticipantId, name: 'Duke', seedNumber: 1, outcome: 'PENDING' } },
    contestSeasonSlotId: 'contest-slot-event-1',
    slotResult: null,
    slotMissed: false,
    picks: {
      kind: 'BRACKET',
      currentRoundNumber: 1,
      games: openedRowGames(filledBracketGames()),
      tiebreakerSeriesFormat: 'SINGLE_GAME',
      tiebreakerValue: 141,
    },
    answeredAt: '2099-03-19T17:00:00.000Z',
    checkAgainAt: '2099-03-19T17:00:30.000Z',
    ...overrides,
  };
}

export function bracketLeaderboardFixture(overrides: Partial<BracketLeaderboardResponse> = {}): BracketLeaderboardResponse {
  return {
    contestId: 'contest-1',
    contestStatus: 'ACTIVE',
    entryCount: overrides.entries?.length ?? 2,
    events: [{ sportEventId: 'event-1', name: 'March Madness', weekName: null, startDate: '2026-03-19T16:15:00.000Z', status: 'IN_PROGRESS', isRevealed: true }],
    standsLevel: false,
    answeredAt: '2026-03-20T16:15:00.000Z',
    checkAgainAt: null,
    myBestEntryId: 'entry-1',
    eventCancelled: false,
    finalTotalPoints: null,
    tiebreakerSeriesFormat: 'SINGLE_GAME',
    entries: [
      {
        id: 'entry-2',
        name: 'Chalk All The Way',
        squad: { id: 'squad-2', name: 'Derek’s Great Golf Guys' },
        position: 1,
        tied: false, displayPosition: '1', podiumPlace: null,
        totalText: '12',
        standing: { kind: 'BRACKET', maxPossiblePoints: 20, champion: { sportEventParticipantId: TEAMS.duke.sportEventParticipantId, name: 'Duke', seedNumber: 1, outcome: 'PENDING' } },
      },
      {
        id: 'entry-1',
        name: 'Derek’s Bracket',
        squad: { id: 'squad-1', name: 'Morgan’s Madness' },
        position: 2,
        tied: false, displayPosition: '2', podiumPlace: null,
        totalText: '8',
        standing: { kind: 'BRACKET', maxPossiblePoints: 16, champion: { sportEventParticipantId: TEAMS.houston.sportEventParticipantId, name: 'Houston', seedNumber: 2, outcome: 'BUSTED' } },
      },
    ],
    ...overrides,
  };
}

/** One of the contest's entries as its entry read returns it: the viewer's own (entry-1) or another member's (entry-2). */
export function bracketEntryFixture(entryId: string, overrides: Partial<ContestEntryDetailResponse> = {}): ContestEntryDetailResponse {
  const entry = (id: string, squadId: string, squadName: string, name: string) => ({
    id,
    contestId: 'contest-1',
    squad: { id: squadId, name: squadName },
    currentPick: null,
    currentSlotStatus: null,
    name,
    slots: [{ contestSeasonSlotId: 'contest-slot-event-1', status: 'DRAFT' as const, editRefusal: null }],
    shownSlotId: 'contest-slot-event-1',
    resultSlotIds: [],
    tiebreakerValue: null,
    picksCount: 0,
    lineups: [],
    lineupValue: null,
    createdAt: '2099-03-01T12:00:00.000Z',
    updatedAt: '2099-03-01T12:00:00.000Z',
  });
  return {
    contestId: 'contest-1',
    entry: entryId === 'entry-1'
      ? entry('entry-1', 'squad-1', 'Morgan’s Madness', 'Derek’s Bracket')
      : entry(entryId, 'squad-2', 'Derek’s Great Golf Guys', 'Chalk All The Way'),
    ...overrides,
  };
}

const VIEWER = {
  id: 'user-1',
  email: 'member@example.com',
  username: 'member@example.com',
  firstName: 'Morgan',
  lastName: 'Member',
  status: 'ACTIVE' as const,
  name: 'Morgan Member',
  isRootAdmin: false,
  createdAt: '2026-04-15T00:00:00.000Z',
};

/** The league as its context read returns it, with the viewer a member owning squad-1. */
export function bracketLeagueContextFixture(): LeagueContextResponse {
  return {
    league: {
      id: 'league-1',
      leagueCode: 'BIGDAWGS',
      name: 'Big Dawgs',
      description: null,
      status: LeagueStatus.ACTIVE,
      iconKey: 'TROPHY',
      createdAt: '2026-04-15T00:00:00.000Z',
      cupName: 'Big Dawgs Cup',
      platformPointsProfileId: 'a0000000-0000-4000-8000-000000000001',
      platformChampionshipProfileId: 'b0000000-0000-4000-8000-000000000001',
      hallOfLameVisible: true,
      planEntitlements: buildPlanEntitlements(),
      planRenewsAt: '2027-04-24T00:00:00.000Z',
      giftEndsAt: '2027-04-24T00:00:00.000Z',
      eventEmailDelivery: 'PER_EVENT',
      championshipSwitch: 'ON',
      cupsSwitch: 'ON',
    },
    membership: {
      id: 'league-membership-1',
      leagueId: 'league-1',
      userId: 'user-1',
      user: VIEWER,
      role: 'MEMBER',
      status: 'ACTIVE',
      joinedAt: '2026-04-15T00:00:00.000Z',
      createdAt: '2026-04-15T00:00:00.000Z',
      updatedAt: '2026-04-15T00:00:00.000Z',
    },
    managesLeague: false,
    seesSetupGuide: false,
    changeRefusal: null,
    canLeave: true,
    canActivate: false,
    squadMembership: {
      id: 'squad-membership-1',
      squadId: 'squad-1',
      leagueId: 'league-1',
      userId: 'user-1',
      user: VIEWER,
      status: 'ACTIVE',
      joinedAt: '2026-04-15T00:00:00.000Z',
      createdAt: '2026-04-15T00:00:00.000Z',
      updatedAt: '2026-04-15T00:00:00.000Z',
    },
    squadName: 'Morgan Member',
  };
}
