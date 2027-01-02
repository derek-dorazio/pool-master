import { ContestEntryStatus, ContestType, PickEmMode } from '@poolmaster/contract';
import { buildContest } from './contest-admin-fixtures';
import type {
  ContestDetailDto,
  ContestEntryDetailResponse,
  GamePicksResponse,
  PickEmBoardGameDto, PickEmLeaderboardResponse,
  EventFieldTeamDto,
  SurvivorLeaderboardResponse,
} from '@/lib/api';
import { awayAtHomeSides } from './game-pick-sides';
import { PLAYOFF_ROUND_SLOTS, weekSlot } from './round-slots';

/**
 * Pick'em contest fixtures (#718) in the generated contract's shapes: an NFL pick'em of two
 * weeks. Week 1 has three games: the Bills at the Chiefs and the Cowboys at the Eagles on Sunday,
 * and the Bears at the Packers on Monday night, the week's last game and so its tiebreaker game.
 */

type Game = GamePicksResponse['games'][number];
type Team = NonNullable<Game['sides'][number]['team']>;

function team(key: string, name: string, shortName: string): Team & { shortName: string } {
  return { sportEventParticipantId: `sep-${key}`, participantId: `participant-${key}`, name, shortName, seedNumber: null };
}

export const NFL_TEAMS = {
  bills: team('bills', 'Bills', 'BUF'),
  chiefs: team('chiefs', 'Chiefs', 'KC'),
  cowboys: team('cowboys', 'Cowboys', 'DAL'),
  eagles: team('eagles', 'Eagles', 'PHI'),
  bears: team('bears', 'Bears', 'CHI'),
  packers: team('packers', 'Packers', 'GB'),
} as const;

/** Far enough ahead that "has not kicked off" holds whatever day the suite runs. */
export const WEEK_1_START = '2099-09-13T17:00:00.000Z';
export const WEEK_2_START = '2099-09-20T17:00:00.000Z';

function game(matchNumber: number, kickoff: string, away: Team, home: Team, overrides: Partial<Game> = {}): Game {
  return {
    sportEventRoundMatchId: `match-${matchNumber}`,
    matchNumber,
    roundNumber: 1,
    slot: weekSlot(2),
    isFinal: false,
    kickoff,
    kickoffScheduled: true,
    locksAt: new Date(Date.parse(kickoff) - 5 * 60_000).toISOString(),
    status: 'SCHEDULED',
    isNeutralSite: false,
    seedGroupId: null,
    seedGroupName: null,
    sides: awayAtHomeSides(away, home),
    locked: false,
    inSlate: true,
    canPick: true,
    revealed: false,
    pick: null,
    ...overrides,
  };
}

/** The pick a game holds: its team, still pending until the game is played. */
export function weekPick(picked: Team, overrides: Partial<NonNullable<Game['pick']>> = {}): NonNullable<Game['pick']> {
  return {
    sportEventParticipantId: picked.sportEventParticipantId,
    fedSeasonSeatId: null,
    sideNumber: null,
    confidence: null,
    pickedAt: '2099-09-01T12:00:00.000Z',
    outcome: 'PENDING',
    points: null,
    survivorOutcome: null,
    ...overrides,
  };
}

/**
 * Week 1's games, listed out of kickoff order on purpose: Monday's game is game 1 by number.
 * `overrides` are applied by game number.
 */
export function week1Games(overrides: Partial<Record<1 | 2 | 3, Partial<Game>>> = {}): Game[] {
  return [
    game(1, '2099-09-15T00:15:00.000Z', NFL_TEAMS.bears, NFL_TEAMS.packers, overrides[1]),
    game(2, WEEK_1_START, NFL_TEAMS.bills, NFL_TEAMS.chiefs, overrides[2]),
    game(3, '2099-09-13T20:25:00.000Z', NFL_TEAMS.cowboys, NFL_TEAMS.eagles, overrides[3]),
  ];
}

/**
 * Whether a fixture week can change, as the API answers `canEdit` for it (#2633): the caller's own
 * entry, a game not kicked off, a draft week not past its first kickoff, a survivor week whose pick
 * has not kicked off and a survivor entry still in.
 */
function fixtureCanEdit(week: Pick<GamePicksResponse, 'games' | 'ownEntry' | 'status' | 'contestType' | 'survivor'>): boolean {
  const { games } = week;
  if (!week.ownEntry || (week.survivor?.eliminatedInSlotId ?? null) !== null || !games.some((each) => !each.locked)) return false;
  if (week.contestType === ContestType.SURVIVOR && games.some((each) => each.locked && each.pick !== null)) return false;
  return week.status === ContestEntryStatus.SUBMITTED || !games.some((each) => each.locked);
}

/** What the API works out for each game of a week (#4294): whether it takes a pick, why a side cannot be picked, and an outcome only once its pick has locked. */
function asAnswered(week: Pick<GamePicksResponse, 'canEdit' | 'games'>): Game[] {
  return week.games.map((each) => {
    const canPick = week.canEdit && !each.locked && each.inSlate;
    return {
      ...each,
      canPick,
      pick: each.pick === null || each.locked ? each.pick : { ...each.pick, outcome: null, points: null, survivorOutcome: null },
      sides: each.sides.map((side) => (canPick ? side : { ...side, pickRefusal: null, usedInSlot: null })),
    };
  });
}

/** The games with one team already used in an earlier week: each side it is on says so, naming the week. */
function withTeamUsed(games: readonly Game[], participantId: string, usedInSlot: { contestSeasonSlotId: string; name: string }): Game[] {
  return games.map((each) => ({
    ...each,
    sides: each.sides.map((side) => (side.predictedTeam?.participantId === participantId ? { ...side, pickRefusal: 'TEAM_USED' as const, usedInSlot } : side)),
  }));
}

export function pickEmWeekFixture(overrides: Partial<GamePicksResponse> = {}): GamePicksResponse {
  const given = overrides.games ?? week1Games();
  const canEdit = overrides.canEdit ?? fixtureCanEdit({
    games: given,
    ownEntry: overrides.ownEntry ?? true,
    status: overrides.status ?? 'DRAFT',
    contestType: overrides.contestType ?? 'PICK_EM',
    survivor: overrides.survivor ?? null,
  });
  const games = asAnswered({ canEdit, games: given });
  const lockedValues = games.flatMap((each) => (each.locked && each.pick !== null ? [each.pick.confidence] : []));
  return {
    contestId: 'contest-1',
    entryId: 'entry-1',
    entryName: 'Morgan’s Picks',
    sportEventId: 'week-1',
    contestSeasonSlotId: 'contest-slot-week-1',
    contestType: 'PICK_EM',
    mode: 'STRAIGHT_UP',
    againstTheSpread: false,
    slate: null,
    survivor: null,
    bracket: null,
    voidedPicks: [],
    status: 'DRAFT',
    ownEntry: true,
    submitRefusal: overrides.contestType === ContestType.SURVIVOR ? 'ONE_PICK_REQUIRED' : 'PICKS_INCOMPLETE',
    pickedCount: games.filter((each) => each.pick !== null).length,
    gameCount: games.length,
    // As the API answers them (#2629): 1 to the game count, largest first, without a locked pick's, in a confidence pool only.
    confidenceCount: overrides.mode === PickEmMode.CONFIDENCE ? games.length : null,
    confidenceValues: overrides.mode === PickEmMode.CONFIDENCE ? games.map((_, index) => games.length - index).filter((value) => !lockedValues.includes(value)) : [],
    tiebreakerMatchId: 'match-1',
    tiebreakerSeriesFormat: 'SINGLE_GAME',
    tiebreaker: { kind: 'GAME_TOTAL_POINTS', min: 0, max: 999 },
    tiebreakerValue: null,
    points: 0,
    maxPossiblePoints: games.length,
    answeredAt: '2026-04-11T18:00:00.000Z',
    checkAgainAt: null,
    ...overrides,
    games,
    canEdit,
    // As the API answers it (#4613): no tiebreaker, or picks the caller cannot change, take no guess.
    tiebreakerRefusal: overrides.tiebreakerRefusal !== undefined ? overrides.tiebreakerRefusal : overrides.tiebreaker === null ? 'NO_TIEBREAKER' : canEdit ? null : 'PICKS_CLOSED',
    missedWeek: overrides.missedWeek ?? ((overrides.ownEntry ?? true) && (overrides.status ?? 'DRAFT') === ContestEntryStatus.DRAFT && games.some((each) => each.locked)),
  };
}

/** A two-week NFL pick'em contest, open and not started unless told otherwise. */
export function pickEmContestFixture(overrides: Partial<ContestDetailDto> = {}): ContestDetailDto {
  return buildContest({
    id: 'contest-1',
    leagueId: 'league-1',
    sport: 'FOOTBALL',
    name: 'Big Dawgs Pick’em',
    status: 'OPEN',
    contestFormat: 'PREDICTION',
    contestType: 'PICK_EM',
    entryMethod: 'GAME_PICKS',
    myEntryIds: ['entry-1'],
    sportEvents: [
      { tierSetSeasonSlotId: null, sportEventId: 'week-1', name: 'Week 1', weekName: null, startDate: WEEK_1_START, endDate: null, status: 'SCHEDULED', participantType: 'TEAM', scoringFamily: 'HEAD_TO_HEAD' },
      { tierSetSeasonSlotId: null, sportEventId: 'week-2', name: 'Week 2', weekName: null, startDate: WEEK_2_START, endDate: null, status: 'SCHEDULED', participantType: 'TEAM', scoringFamily: 'HEAD_TO_HEAD' },
    ],
    ...overrides,
  });
}

/**
 * The pick'em contest as its boards read it (18.A0): each week a covered slot named as the board
 * names its weeks (`slot-week-N`), played in the Season slot its games are (`weekSlot(N)`).
 */
export function pickEmBoardContestFixture(overrides: Partial<ContestDetailDto> = {}): ContestDetailDto {
  const contest = pickEmContestFixture(overrides);
  const coveredSlots = contest.coveredSlots.map((slot, index) => ({
    ...slot,
    contestSeasonSlotId: `slot-week-${String(index + 1)}`,
    entrySlotId: `slot-week-${String(index + 1)}`,
    seasonSlotId: weekSlot(index + 1).seasonSlotId,
  }));
  return { ...contest, coveredSlots, currentSlotId: coveredSlots.find((slot) => slot.sportEventId === eventOfCurrent(contest))?.seasonSlotId ?? null };
}

function eventOfCurrent(contest: ContestDetailDto): string | null {
  return contest.coveredSlots.find((slot) => slot.seasonSlotId === contest.currentSlotId)?.sportEventId ?? null;
}

/**
 * One of the contest's entries as its entry read returns it: the viewer's own (entry-1), which
 * submitted week 2 only, or another member's (entry-2).
 */
export function pickEmEntryFixture(entryId: string, overrides: Partial<ContestEntryDetailResponse> = {}): ContestEntryDetailResponse {
  const entry = (id: string, squadId: string, squadName: string, name: string, week2: 'DRAFT' | 'SUBMITTED') => ({
    id,
    contestId: 'contest-1',
    squad: { id: squadId, name: squadName },
    currentPick: null,
    currentSlotStatus: null,
    name,
    slots: [
      { contestSeasonSlotId: 'contest-slot-week-1', status: 'DRAFT' as const, editRefusal: null },
      { contestSeasonSlotId: 'contest-slot-week-2', status: week2, editRefusal: null },
    ],
    shownSlotId: 'contest-slot-week-1',
    resultSlotIds: [],
    tiebreakerValue: null,
    picksCount: 0,
    lineups: [],
    lineupValue: null,
    createdAt: '2099-09-01T12:00:00.000Z',
    updatedAt: '2099-09-01T12:00:00.000Z',
  });
  return {
    contestId: 'contest-1',
    entry: entryId === 'entry-1'
      ? entry('entry-1', 'squad-1', 'Morgan’s Madness', 'Morgan’s Picks', 'SUBMITTED')
      : entry(entryId, 'squad-2', 'Derek’s Great Golf Guys', 'Chalk All The Way', 'DRAFT'),
    ...overrides,
  };
}

/**
 * The season board after week 1 settled and with week 2 under way: Chalk All The Way won week 1
 * on the tiebreaker and leads the season, with one pick winning in a game being played; Morgan's
 * Picks (the viewer's) missed week 1 and is second.
 */
export function pickEmLeaderboardFixture(overrides: Partial<PickEmLeaderboardResponse> = {}): PickEmLeaderboardResponse {
  return {
    contestId: 'contest-1',
    contestStatus: 'ACTIVE',
    entryCount: overrides.entries?.length ?? 2,
    standsLevel: false,
    answeredAt: '2099-09-20T18:00:00.000Z',
    checkAgainAt: '2099-09-20T18:00:30.000Z',
    mode: 'STRAIGHT_UP',
    againstTheSpread: false,
    rankedTopN: null,
    currentWeekId: 'slot-week-2',
    weeks: [
      { contestSeasonSlotId: 'slot-week-1', name: 'Week 1', status: 'COMPLETED', started: true },
      { contestSeasonSlotId: 'slot-week-2', name: 'Week 2', status: 'IN_PROGRESS', started: true },
    ],
    entries: [
      {
        id: 'entry-2', name: 'Chalk All The Way', squad: { id: 'squad-2', name: 'Derek’s Great Golf Guys' },
        position: 1, tied: false, displayPosition: '1', podiumPlace: null, totalText: '3',
        standing: { kind: 'PICK_EM', correctPickCount: 3, winningInPlayPickCount: 1 },
      },
      {
        id: 'entry-1', name: 'Morgan’s Picks', squad: { id: 'squad-1', name: 'Morgan’s Madness' },
        position: 2, tied: false, displayPosition: '2', podiumPlace: null, totalText: '1',
        standing: { kind: 'PICK_EM', correctPickCount: 1, winningInPlayPickCount: 0 },
      },
    ],
    ...overrides,
  };
}

/**
 * A survivor week (#719) on week 1's games: one pick, no tiebreaker or points, and the Bills
 * already used in another week. The contest starts at the league's Week 5 (#2634), so its first
 * week is called Week 5 and the week on screen, its second, Week 6.
 */
export function survivorWeekFixture(overrides: Partial<GamePicksResponse> = {}): GamePicksResponse {
  const week5 = { contestSeasonSlotId: 'contest-slot-week-5', name: 'Week 5' };
  // A season given without that week has no pick in it, so no team used.
  const hasWeek5 = overrides.survivor?.slotWeeks.some((week) => week.contestSeasonSlotId === week5.contestSeasonSlotId) ?? true;
  const games = overrides.games ?? week1Games();
  return pickEmWeekFixture({
    contestType: 'SURVIVOR',
    mode: null,
    survivor: {
      eliminatedInSlotId: null,
      slotWeeks: [
        { ...week5, weekNumber: 1, roundOfEvent: false },
        { contestSeasonSlotId: 'contest-slot-week-1', weekNumber: 2, name: 'Week 6', roundOfEvent: false },
      ],
    },
    tiebreakerMatchId: null,
    tiebreakerSeriesFormat: null,
    tiebreaker: null,
    points: null,
    maxPossiblePoints: null,
    ...overrides,
    games: hasWeek5 ? withTeamUsed(games, NFL_TEAMS.bills.participantId, week5) : games,
  });
}

/**
 * A survivor board in week 2: Morgan's Picks survived week 1 and is still in, its week 2 pick
 * not shown until its game kicks off; Chalk All The Way went out in week 2 on the Bears.
 */
export function survivorLeaderboardFixture(overrides: Partial<SurvivorLeaderboardResponse> = {}): SurvivorLeaderboardResponse {
  return {
    contestId: 'contest-1',
    contestStatus: 'ACTIVE',
    entryCount: overrides.entries?.length ?? 2,
    standsLevel: false,
    answeredAt: '2099-09-20T18:00:00.000Z',
    checkAgainAt: '2099-09-20T18:00:30.000Z',
    rules: { contestType: 'SURVIVOR', lives: 1, reuseTeamsOnceAllUsed: true },
    stillInCount: 1,
    currentWeekId: 'slot-week-2',
    weeks: [
      { contestSeasonSlotId: 'slot-week-1', name: 'Week 1', status: 'COMPLETED', started: true },
      { contestSeasonSlotId: 'slot-week-2', name: 'Week 2', status: 'IN_PROGRESS', started: true },
    ],
    entries: [
      {
        id: 'entry-1', name: 'Morgan’s Picks', squad: { id: 'squad-1', name: 'Morgan’s Madness' },
        position: 1, tied: false, displayPosition: '1', podiumPlace: null, totalText: '1',
        standing: { kind: 'SURVIVOR', alive: true, eliminatedInSlotId: null, livesLeft: 1, currentWeekPick: null },
      },
      {
        id: 'entry-2', name: 'Chalk All The Way', squad: { id: 'squad-2', name: 'Derek’s Great Golf Guys' },
        position: 2, tied: false, displayPosition: '2', podiumPlace: null, totalText: '1',
        standing: { kind: 'SURVIVOR', alive: false, eliminatedInSlotId: 'slot-week-2', livesLeft: 0, currentWeekPick: { team: 'Bears', teamShortName: 'CHI' } },
      },
    ],
    ...overrides,
  };
}

/** A two-round playoff survivor pool's rounds, each a week of its own (#785), as the picks read names them. */
const PLAYOFF_SLOT_WEEKS = [
  { contestSeasonSlotId: 'slot-round-1', weekNumber: 1, name: 'Conference Championship', roundOfEvent: true },
  { contestSeasonSlotId: 'slot-round-2', weekNumber: 2, name: 'Super Bowl', roundOfEvent: true },
];

/**
 * One round of a playoff survivor pool (#785) on a two-round bracket, read on that round's own
 * covered slot (18.A0) with only its own games: in round 1 the entry picked the Bills, who beat the
 * Chiefs, and submitted it; round 2's two games are still to kick off and unpicked, the Bills used
 * in round 1. Round 2 unless `round` says otherwise.
 */
export function playoffSurvivorFixture(overrides: Partial<GamePicksResponse> = {}, round: 1 | 2 = 2): GamePicksResponse {
  const [, billsAtChiefs] = week1Games();
  const roundGames: Record<1 | 2, Game[]> = {
    1: [{ ...billsAtChiefs, slot: PLAYOFF_ROUND_SLOTS[0], matchNumber: 1, sportEventRoundMatchId: 'match-1', status: 'COMPLETED', locked: true, revealed: true, pick: weekPick(NFL_TEAMS.bills, { outcome: 'CORRECT' }) }],
    2: [
      // Round 2 numbers its games from 1 again (#2161).
      game(1, WEEK_2_START, NFL_TEAMS.bills, NFL_TEAMS.eagles, { roundNumber: 2, slot: PLAYOFF_ROUND_SLOTS[1], sportEventRoundMatchId: 'match-2' }),
      game(2, WEEK_2_START, NFL_TEAMS.bears, NFL_TEAMS.packers, { roundNumber: 2, slot: PLAYOFF_ROUND_SLOTS[1], sportEventRoundMatchId: 'match-3' }),
    ],
  };
  const games = round === 2
    ? withTeamUsed(roundGames[2], NFL_TEAMS.bills.participantId, { contestSeasonSlotId: 'slot-round-1', name: 'Conference Championship' })
    : roundGames[1];
  return survivorWeekFixture({
    sportEventId: 'playoffs',
    contestSeasonSlotId: `slot-round-${String(round)}`,
    status: round === 1 ? 'SUBMITTED' : 'DRAFT',
    gameCount: games.length,
    pickedCount: games.filter((each) => each.pick !== null).length,
    survivor: {
      eliminatedInSlotId: null,
      slotWeeks: PLAYOFF_SLOT_WEEKS,
    },
    games,
    ...overrides,
  });
}

/** A survivor contest on one playoff event (#785). */
export function playoffSurvivorContestFixture(overrides: Partial<ContestDetailDto> = {}): ContestDetailDto {
  return pickEmContestFixture({
    contestType: 'SURVIVOR',
    status: 'ACTIVE',
    sportEvents: [{ tierSetSeasonSlotId: null, sportEventId: 'playoffs', name: 'Playoffs', weekName: null, startDate: WEEK_1_START, endDate: null, status: 'IN_PROGRESS', participantType: 'TEAM', scoringFamily: 'HEAD_TO_HEAD' }],
    // Each round of the playoff is a covered slot of its own, in play order (#2016).
    coveredSlots: PLAYOFF_ROUND_SLOTS.map((slot, index) => ({
      contestSeasonSlotId: `slot-round-${String(index + 1)}`, seasonSlotId: slot.seasonSlotId, slotDefinitionId: `def-${slot.slotKind}`,
      key: slot.slotKind, name: slot.name, slotKind: slot.slotKind, weekNumber: null, status: index === 0 ? 'COMPLETED' as const : 'SCHEDULED' as const,
      startsAt: null, endsAt: null, sportEventId: 'playoffs', entrySlotId: `slot-round-${String(index + 1)}`, competitionCode: 'POST',
      closesAt: null, isOpen: index !== 0, isRevealed: index === 0,
    })),
    // Round 1 is played: the API opens the contest's pages on round 2.
    currentSlotId: PLAYOFF_ROUND_SLOTS[1].seasonSlotId,
    ...overrides,
  });
}

/**
 * A playoff survivor board (#785) after round 1 of two: Morgan's Picks survived it on the Bills;
 * Chalk All The Way went out on the Chiefs.
 */
export function playoffSurvivorLeaderboardFixture(): SurvivorLeaderboardResponse {
  const [morgan, chalk] = survivorLeaderboardFixture().entries;
  return survivorLeaderboardFixture({
    // Round 1 is decided and round 2 not started: the board is on round 1. Each is named by its slot.
    currentWeekId: 'slot-round-1',
    weeks: PLAYOFF_ROUND_SLOTS.map((slot, index) => ({ contestSeasonSlotId: `slot-round-${String(index + 1)}`, name: slot.name ?? 'Playoffs', status: 'IN_PROGRESS', started: index === 0 })),
    entries: [
      { ...morgan },
      { ...chalk, totalText: '0', standing: { kind: 'SURVIVOR', alive: false, eliminatedInSlotId: 'slot-round-1', livesLeft: 0, currentWeekPick: null } },
    ],
  });
}

/** Every team of the league as an event's field teams read names them, by its short name too. */
export function eventFieldTeamsFixture(): EventFieldTeamDto[] {
  return Object.values(NFL_TEAMS).map((team) => ({
    id: team.sportEventParticipantId,
    participant: { id: team.participantId, name: team.name, shortName: team.shortName },
  }));
}

type BoardGame = PickEmBoardGameDto;

/** A board game's two sides, away team on side 1 and home team on side 2, with the home team's result. */
function boardSides(away: Team, home: Team, result: { homeScore: number; awayScore: number } | null): BoardGame['sides'] {
  const outcome = (won: boolean) => (result === null ? 'PENDING' : won ? 'WON' : 'LOST');
  const homeWon = result !== null && result.homeScore > result.awayScore;
  return [
    { sideNumber: 1, homeAway: 'AWAY', team: away, score: result?.awayScore ?? null, outcome: outcome(result !== null && !homeWon) },
    { sideNumber: 2, homeAway: 'HOME', team: home, score: result?.homeScore ?? null, outcome: outcome(homeWon) },
  ];
}

/**
 * Week 2's games as an opened entry's read sends them (#3140), in kickoff order: the Chiefs beat the Bills and
 * the Eagles the Cowboys on Sunday; the Bears at the Packers on Monday night is still to come.
 * `overrides` are applied by game number.
 */
export function week2BoardGamesFixture(overrides: Partial<Record<1 | 2 | 3, Partial<BoardGame>>> = {}): BoardGame[] {
  const boardGame = (matchNumber: 1 | 2 | 3, kickoff: string, sides: BoardGame['sides'], status: BoardGame['status']): BoardGame => ({
    sportEventRoundMatchId: `week2-game-${String(matchNumber)}`,
    kickoff,
    kickoffScheduled: true,
    isNeutralSite: false,
    status,
    sides,
    ...overrides[matchNumber],
  });
  return [
    boardGame(1, WEEK_2_START, boardSides(NFL_TEAMS.bills, NFL_TEAMS.chiefs, { homeScore: 27, awayScore: 20 }), 'COMPLETED'),
    boardGame(2, '2099-09-20T20:25:00.000Z', boardSides(NFL_TEAMS.cowboys, NFL_TEAMS.eagles, { homeScore: 31, awayScore: 17 }), 'COMPLETED'),
    boardGame(3, '2099-09-22T00:15:00.000Z', boardSides(NFL_TEAMS.bears, NFL_TEAMS.packers, null), 'SCHEDULED'),
  ];
}
