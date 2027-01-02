/**
 * One entry's opened leaderboard row (#4096): which facts come off the kept board, which are the
 * entry's own saved rows, and who may see a pick. The reads themselves are proven against the
 * database in `settled-board-reads`, `roster-pick-results` and `contest-route-query-scaling`.
 */
import { PickHolderKind } from '@poolmaster/contract';
import { expect } from '@jest/globals';
import {
  ContestEntryStatus, ContestStatus, ContestType, HomeAway, LeaderboardKind, MatchSideOutcome, MatchStatus, ParticipantStandingStatus, PickOutcome, ScoringDefinition, ScoringFamily, SeasonSlotStatus, SeriesFormat, SlotKind, SportEventStatus, SurvivorWeekOutcome, TemplateCoverageMode, PodiumPlace,
  type Contest, type ContestCoveredSlot, type ContestEntryRoundMatchPrediction, type ContestScoring, type ContestWithDraw,
} from '@poolmaster/shared/domain';
import type { ContestEntrySlotStandingResult, ContestEntryStandingResult, ContestEntryWithSquad, PickedFieldRow, SportEventParticipantView } from '@poolmaster/shared/db';
import type { ContestEntryStandingSummaryDto } from '@poolmaster/shared/dto';
import { pickedParticipantOfField } from '../../../packages/core-api/src/mappers/contest-entry-standing.mapper';
import type { PickEmBoardGameRow } from '../../../packages/core-api/src/mappers/pick-em-leaderboard.mapper';
import { ContestEntryStandingService, type ContestEntryStandingServiceDeps } from '../../../packages/core-api/src/modules/contests/entry-standing';
import type { LineupPickScore, LiveBracket, LiveLineups, LivePickEmPick, LivePickEmWeek, LiveSurvivorWeek } from '../../../packages/core-api/src/modules/contests/board-detail';
import type { ContestService, KeptBoard } from '../../../packages/core-api/src/modules/contests/service';
import {
  buildBracketLeaderboard, buildContest, buildContestConfiguration, buildContestLeaderboard, buildCoveredSlot, buildParticipant, buildPickEmLeaderboard, buildSportEvent, buildSportEventParticipant, buildSportEventParticipantView, buildSurvivorLeaderboard,
} from '../../factories';
import { EIGHT_SEEDS, eightTeamBracket, withResults } from '../../support/bracket-fixtures';
import { expectDefined } from '../../support/expect-defined';
import { fakeLogger } from '../../support/fake-logger';
import { golfRound, golfStanding } from '../../support/golf-rounds';
import { mockFn } from '../../support/mock-fn';
import { NO_BRACKET_SEATS } from '../../support/no-bracket-seats';
import { HOME_SIDE, legacyMatch, MatchSide } from '../../support/match-sides';
import {
  fakeContestConfigurationRepo, fakeRosterPicks, fakeEntriesWithSquads, fakeContestEntrySlotStandingRepo, fakeContestEntryStandingRepo, fakeContestRepo, fakeSportEventParticipantRepo, fakeSportEventRepo,
  fakeSquadMembershipRepo,
} from '../../support/repo-fakes';

const NOW = new Date('2026-10-04T20:00:00.000Z');
const HOUR = 60 * 60 * 1000;
/** Knockout scoring worth a point a win. */
const ONE_A_WIN: ContestScoring = { scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS, settings: { pointsPerWin: 1, roundMultiplier: 1, upsetBonusPerSeed: 0 } };
const CONTEST = 'contest-1';
const OWNER = 'owner';
const STRANGER = 'stranger';

/** A covered slot whose contest row, Season slot and event are named after `id`. */
const slotNamed = (id: string, overrides: Partial<ContestCoveredSlot> = {}) => buildCoveredSlot({ contestSeasonSlotId: `slot-${id}`, seasonSlotId: `season-slot-${id}`, sportEventId: `event-${id}`, ...overrides });

/** A contest of the type covering the slots, in play. */
function contestOf(contestType: ContestType, slots: ContestCoveredSlot[], overrides: Partial<Contest> = {}): ContestWithDraw {
  return buildContest({
    id: CONTEST, contestType, status: ContestStatus.ACTIVE, coveredSlots: slots, sportEventIds: slots.flatMap((slot) => slot.sportEventId ?? []),
    coveredSeasonSlotIds: slots.map((slot) => slot.seasonSlotId), coveredSlotDefinitionIds: slots.map((slot) => slot.slotDefinitionId), ...overrides,
  });
}

/** The entry every case opens: submitted for each slot, its tiebreaker guess 41. */
function entryOf(contest: ContestWithDraw, status: ContestEntryStatus = ContestEntryStatus.SUBMITTED): ContestEntryWithSquad {
  return {
    id: 'entry-1', contestId: CONTEST, squadId: 'squad-1', squadName: 'Hill Runners', entryNumber: 1, name: 'Hill Runners 1',
    slots: contest.coveredSlots.map((slot) => ({ contestSeasonSlotId: slot.contestSeasonSlotId, status, tiebreakerValue: 41 })),
    createdAt: NOW, updatedAt: NOW,
  };
}

const savedStanding = (overrides: Partial<ContestEntryStandingResult> = {}): ContestEntryStandingResult => ({
  id: 'standing-1', contestId: CONTEST, contestEntryId: 'entry-1', position: 2, displayPosition: 'T2', scoredPickCount: 3, correctPickCount: 2, asOf: NOW, settledAt: NOW, totalScore: 7, ...overrides,
});
const savedSlotStanding = (contestSeasonSlotId: string, overrides: Partial<ContestEntrySlotStandingResult> = {}): ContestEntrySlotStandingResult => ({ ...savedStanding(), contestSeasonSlotId, position: 1, displayPosition: '1', totalScore: 3, ...overrides });

type KeptBoards = { [Kind in LeaderboardKind]?: Omit<KeptBoard<Kind>, 'kind'> };

/**
 * The kept boards by kind, and a second one where a case keeps one for a named slot. Asking for a
 * board a case keeps none of fails it: that read would have worked one out.
 */
function keptBoards(boards: KeptBoards, ofSlot: { slotId: string; boards: KeptBoards } | null = null): { boards: Pick<ContestService, 'keptBoardOf'>; asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    boards: {
      keptBoardOf: async <Kind extends LeaderboardKind>(_contestId: string, kind: Kind, shownSlot: string | null): Promise<KeptBoard<Kind>> => {
        asked.push(kind);
        const kept: KeptBoards[Kind] = (ofSlot !== null && shownSlot === ofSlot.slotId ? ofSlot.boards : boards)[kind];
        if (kept === undefined) throw new Error(`No ${kind} board is kept: this read must not work one out.`);
        return { kind, ...kept };
      },
    },
  };
}

/** The service over fakes that answer nothing unless a case says what is stored. */
function open(contest: ContestWithDraw, deps: Partial<ContestEntryStandingServiceDeps>, { slot = 0, viewer = STRANGER, entry = entryOf(contest) }: { slot?: number; viewer?: string; entry?: ContestEntryWithSquad | null } = {}) {
  const service = new ContestEntryStandingService({
    boards: keptBoards({}).boards,
    contests: fakeContestRepo({ findWithDrawById: async (id) => (id === contest.id ? contest : null) }),
    entriesWithSquads: fakeEntriesWithSquads({ findByIdWithSquad: async () => entry }),
    squadMemberships: fakeSquadMembershipRepo({
      findByLeagueAndUser: async (leagueId, userId) => (userId === OWNER ? { id: 'membership-1', leagueId, userId, squadId: 'squad-1', status: 'ACTIVE', joinedAt: NOW, createdAt: NOW, updatedAt: NOW } : null),
    }),
    standings: fakeContestEntryStandingRepo(),
    slotStandings: fakeContestEntrySlotStandingRepo(),
    sportEvents: fakeSportEventRepo({ findContestEvents: async (ids) => ids.map((id) => buildSportEvent({ id, startDate: NOW, status: SportEventStatus.IN_PROGRESS })) }),
    eventField: { pickedRows: async () => [], highestStartedRound: async () => 0, bracketTeams: async () => [] },
    eventGames: { eventShapes: async () => [], matchSchedules: async () => [] },
    seats: NO_BRACKET_SEATS,
    predictions: { findByEntryAndEvent: async () => [] },
    gamePicks: { findInSeasonSlots: async () => [] },
    fieldRows: fakeSportEventParticipantRepo(),
    participants: { findByIds: async (ids) => ids.map((id) => buildParticipant({ id, name: `Name of ${id}`, shortName: id.toUpperCase() })) },
    tiers: { pickValuesOfRows: async () => null },
    configurations: fakeContestConfigurationRepo({ findRosterScoringByContest: async () => buildContestConfiguration() }),
    picks: fakeRosterPicks(),
    compositeTotals: { findCompositeTotals: async () => [] },
    fieldGames: { findFieldRounds: async () => [] },
    logger: fakeLogger(),
    now: () => NOW,
    ...deps,
  });
  return service.getEntryStanding({ contestId: CONTEST, entryId: 'entry-1', contestSeasonSlotId: expectDefined(contest.coveredSlots[slot]).contestSeasonSlotId, viewerUserId: viewer });
}

type PickResult = NonNullable<ContestEntryRoundMatchPrediction['settled']>;

/** The entry's stored pick of a match, with what its settle saved of it. */
const storedPick = (matchId: string, team: string, settled: PickResult | null, confidence: number | null = null) => ({
  id: `prediction-${matchId}`, contestEntryId: 'entry-1', sportEventRoundMatchId: matchId, sportEventRoundMatchSideId: `${matchId}-side`, sportEventParticipantId: team, fedSeasonSeatId: null, confidence, pickedAt: NOW, settled, void: null, createdAt: NOW, updatedAt: NOW,
});
/** The pick as the read of a week answers it. */
const inSeason = (pick: ReturnType<typeof storedPick>) => ({ ...pick, sportEventId: 'event-week', seasonSlotId: 'season-slot-week', participantId: `p-${pick.sportEventParticipantId}` });


/** A place on a board, shared at second. */
const SECOND = { id: 'entry-1', name: 'Hill Runners 1', squad: { id: 'squad-1', name: 'Hill Runners' } };
const PLACE = { position: 2, tied: true, displayPosition: 'T2', podiumPlace: null };
/** The same place on the final board, which says the prize place it earns. */
const FINAL_PLACE = { ...PLACE, podiumPlace: PodiumPlace.SECOND };
/** The entry's row on a pick'em board, three of its picks winning in games being played. */
const pickEmRow = (totalText: string, correctPickCount: number): ContestEntryStandingSummaryDto => ({
  ...SECOND, ...PLACE, totalText, standing: { kind: LeaderboardKind.PICK_EM, correctPickCount, winningInPlayPickCount: 3 },
});

describe('what an opened row refuses', () => {
  const contest = contestOf(ContestType.PICK_EM, [slotNamed('week-1')]);

  it('refuses a contest that is not there, a squares contest, an entry of another contest and one with no row on the board', async () => {
    await expect(open({ ...contest, id: 'another' }, {})).rejects.toMatchObject({ code: 'CONTEST_NOT_FOUND' });
    await expect(open(contestOf(ContestType.SQUARES, [slotNamed('game')]), {})).rejects.toMatchObject({ code: 'CONTEST_FORMAT_MISMATCH' });
    await expect(open(contest, {}, { entry: { ...entryOf(contest), contestId: 'another' } })).rejects.toMatchObject({ code: 'CONTEST_ENTRY_NOT_FOUND' });
    await expect(open(contest, {}, { entry: null })).rejects.toMatchObject({ code: 'CONTEST_ENTRY_NOT_FOUND' });
    await expect(open(contest, { boards: keptBoards({ PICK_EM: { board: buildPickEmLeaderboard(), detail: new Map() } }).boards })).rejects.toMatchObject({ code: 'CONTEST_ENTRY_NOT_FOUND' });
  });

  it('refuses a slot no event plays yet, whose picks there are none of', async () => {
    const boards = keptBoards({}).boards;
    await expect(open(contestOf(ContestType.TIERED, [slotNamed('later', { sportEventId: null })]), { boards })).rejects.toMatchObject({ code: 'CONTEST_LEADERBOARD_PICKS_HIDDEN' });
  });
});

describe('when an entry is read again', () => {
  const settled = slotNamed('week-1', { status: SeasonSlotStatus.COMPLETED, gamesSettled: true });
  const live = slotNamed('week-2', { status: SeasonSlotStatus.IN_PROGRESS });
  const { boards } = keptBoards({ PICK_EM: {
    board: buildPickEmLeaderboard({ entries: [pickEmRow('4', 4)] }),
    detail: new Map([['slot-week-2', { games: new Map(), picksByEntry: new Map(), resultByEntry: new Map(), tiebreakerRevealed: false }]]),
  } });

  it('is half a minute on in a week still being played, and never on a timer in one that has settled', async () => {
    const contest = contestOf(ContestType.PICK_EM, [settled, live]);

    expect(await open(contest, { boards }, { slot: 1 })).toMatchObject({ answeredAt: NOW.toISOString(), checkAgainAt: new Date(NOW.getTime() + 30_000).toISOString() });
    expect(await open(contest, { boards })).toMatchObject({ answeredAt: NOW.toISOString(), checkAgainAt: null });
  });

  it('is never once the contest is final', async () => {
    const contest = contestOf(ContestType.PICK_EM, [settled], { status: ContestStatus.COMPLETED });

    expect((await open(contest, { standings: fakeContestEntryStandingRepo({ findOfEntry: async () => savedStanding() }) })).checkAgainAt).toBeNull();
  });
});

describe('a lineup', () => {
  const golf = slotNamed('open');
  const next = slotNamed('masters');
  /** A row of the event's field as its board keeps it, named after its id. */
  const fieldRow = (id: string, { shortName, ...view }: { shortName?: string } & Pick<Partial<SportEventParticipantView>, 'standing' | 'fieldResults'> = {}): [string, ReturnType<LiveLineups['field']['get']> & object] =>
    [id, { ...pickedParticipantOfField(buildSportEventParticipantView({ entry: { id, participantId: `p-${id}` }, participant: { name: `Name of ${id}` }, ...view })), shortName: shortName ?? null }];
  const boardPick = (rowId: string, totalText: string, detail: LineupPickScore['detail']): LineupPickScore => ({ pickId: 'pick-1', sportEventParticipantId: rowId, isDropped: false, totalText, detail });
  type Lineup = NonNullable<ReturnType<LiveLineups['lineupsByEntry']['get']>>;
  /** The board showing the event, the opened entry's row on it at -9, and its lineup there. */
  const board = (sportEventId: string, field: ReturnType<typeof fieldRow>[] = [], lineup: Partial<Lineup> = {}): Omit<KeptBoard<typeof LeaderboardKind.ROSTER>, 'kind'> => ({
    board: buildContestLeaderboard({ sportEventId, entries: [{ ...SECOND, ...PLACE, totalText: '-9', standing: { kind: LeaderboardKind.ROSTER } }] }),
    detail: { field: new Map(field), upsetBonus: false, unplayedRoundToParText: '+8', lineupsByEntry: new Map([[SECOND.id, { slotResult: null, picks: [], picksOutsideField: [], ...lineup }]]) },
  });

  it('in play, is a slice of the board that shows its event: the contest\'s place, the event\'s, and each pick with its name, tier and rounds', async () => {
    const participants = [fieldRow('scottie', {
      standing: golfStanding({ scoreToPar: -9, status: ParticipantStandingStatus.ACTIVE, displayPosition: 'T4' }), fieldResults: [golfRound({ roundNumber: 1, strokes: 67, scoreToPar: -5 })],
    })];
    const { boards, asked } = keptBoards({ ROSTER: board('event-open', participants, {
      picks: [boardPick('scottie', '-9', { scoringFamily: ScoringFamily.STROKE_PLAY, unplayedRoundNumbers: [3] })],
      slotResult: { displayPosition: '1', totalText: '-9' },
    }) });
    const detail = await open(contestOf(ContestType.TIERED, [golf, next]), {
      boards, tiers: { pickValuesOfRows: async () => ({ byRowId: new Map([['scottie', { tierNumber: 3, price: 900 }]]), salaryCap: null }) },
    });

    expect(asked).toHaveLength(1);
    expect(detail.checkAgainAt).not.toBeNull();
    expect(detail).toMatchObject({
      name: 'Hill Runners 1', squad: { name: 'Hill Runners' }, ...PLACE, totalText: '-9', slotResult: { displayPosition: '1', totalText: '-9' },
      picks: {
        lineupValue: 'TIER', spend: null, roundNumbers: [1, 3], upsetBonus: false,
        picks: [{
          participantName: 'Name of scottie', totalText: '-9', tierNumber: 3, price: null, eventDisplayPosition: 'T4', standingStatus: 'ACTIVE',
          golf: { unplayedRoundNumbers: [3], rounds: [{ roundNumber: 1, scoreText: '67' }], currentRoundNumber: 1 },
        }],
      },
    });
  });

  it('in an event the default board does not show, reads that event\'s own kept board, and names who a team played and plays next', async () => {
    const knockout: LineupPickScore['detail'] = {
      scoringFamily: ScoringFamily.HEAD_TO_HEAD, wins: 1, upsetBonusPoints: 0, standing: 'IN', outInRoundNumber: null, games: [{ roundNumber: 1, opponentId: 'siena', outcome: 'WON' }],
      nextGame: { roundNumber: 2, opponentId: null, scheduledDate: null, inProgress: false },
    };
    const { boards, asked } = keptBoards({ ROSTER: board('event-open') }, {
      slotId: 'slot-masters', boards: { ROSTER: board('event-masters', [fieldRow('duke'), fieldRow('siena', { shortName: 'SIE' })], { picks: [boardPick('duke', '1', knockout)] }) },
    });
    const detail = await open(contestOf(ContestType.RANDOM_DRAW, [golf, next]), { boards }, { slot: 1 });

    expect(asked).toHaveLength(2);
    expect(detail).toMatchObject({
      slotResult: null,
      picks: { lineupValue: null, picks: [{ totalText: '1', tierNumber: null, knockout: { games: [{ roundNumber: 1, opponent: { name: 'Name of siena', shortName: 'SIE' }, outcome: 'WON' }], nextGame: { roundNumber: 2, opponent: null } } }] },
    });
  });

  it('over one event has no result of its own there, though the event is played over several slots: it is the contest\'s', async () => {
    const rounds = [golf, slotNamed('open-weekend', { sportEventId: 'event-open' })];
    const { boards } = keptBoards({ ROSTER: board('event-open', [], { slotResult: { displayPosition: '1', totalText: '-9' } }) });

    expect(await open(contestOf(ContestType.TIERED, rounds), { boards })).toMatchObject({ ...PLACE, totalText: '-9', slotResult: null });
  });

  /** A golfer's own row, read by id. */
  const golferRow = (id: string): PickedFieldRow => ({
    entry: buildSportEventParticipant({ id, participantId: `p-${id}` }), participant: { id: `p-${id}`, name: `Name of ${id}` },
    standing: { position: 4, displayPosition: 'T4', status: ParticipantStandingStatus.COMPLETE, scoreToPar: -3, asOf: NOW }, fieldResults: [golfRound({ roundNumber: 1, strokes: 67, scoreToPar: -5 })], holdsSeat: null,
  });
  const pickIn = (sportEventParticipantId: string) => ({ id: `pick-${sportEventParticipantId}`, entryId: 'entry-1', pickedAt: NOW, isAutoPicked: false, createdAt: NOW, updatedAt: NOW, sportEventId: 'event-open', sportEventParticipantId });
  const settledGolf = {
    picks: fakeRosterPicks({ findByEntriesAndEvents: async () => [pickIn('scottie'), pickIn('rory')] }),
    eventField: { pickedRows: async (_event: string, ids: readonly string[]) => ids.map(golferRow), highestStartedRound: async () => 1, bracketTeams: async () => [] },
  };

  it('settled, shows its saved place, total and picks with their own result lines, what a budget lineup spent, and builds no board', async () => {
    const contest = contestOf(ContestType.BUDGET_PICK, [{ ...golf, status: SeasonSlotStatus.COMPLETED }, next], { status: ContestStatus.COMPLETED });
    const detail = await open(contest, {
      ...settledGolf,
      standings: fakeContestEntryStandingRepo({ findOfEntry: async () => savedStanding({ totalScore: -8 }) }),
      slotStandings: fakeContestEntrySlotStandingRepo({
        findOfEntryInSlot: async () => savedSlotStanding('slot-open', { totalScore: -8 }),
        findSettledPicksOfEntry: async () => [
          { contestSeasonSlotId: 'slot-open', pickId: 'pick-scottie', result: 'COUNTED', scoredValue: -8 },
          { contestSeasonSlotId: 'slot-open', pickId: 'pick-rory', result: 'DROPPED', scoredValue: -1 },
        ],
      }),
      tiers: { pickValuesOfRows: async () => ({ byRowId: new Map([['scottie', { tierNumber: 1, price: 900 }], ['rory', { tierNumber: 1, price: 700 }]]), salaryCap: 5000 }) },
    });

    expect(detail).toMatchObject({ ...FINAL_PLACE, totalText: '-8', slotResult: { displayPosition: '1', totalText: '-8' }, picks: { lineupValue: 'PRICE', spend: { spent: 1600, salaryCap: 5000 }, roundNumbers: [1], upsetBonus: false } });
    if (detail.picks.kind !== LeaderboardKind.ROSTER) throw new Error('expected a lineup');
    // The saved values are shown, never the golfer's own standing (-3).
    expect(detail.picks.picks.map((pick) => [pick.participantName, pick.totalText, pick.isDropped, pick.eventDisplayPosition, pick.golf?.rounds.map((round) => round.scoreText)])).toEqual([
      ['Name of scottie', '-8', false, 'T4', ['67']], ['Name of rory', '-1', true, 'T4', ['67']],
    ]);
  });

  it('settled while the contest runs on, takes the contest\'s place off the kept board and the event\'s from its saved rows', async () => {
    const detail = await open(contestOf(ContestType.TIERED, [golf, next]), {
      ...settledGolf,
      boards: keptBoards({ ROSTER: board('event-masters') }).boards,
      slotStandings: fakeContestEntrySlotStandingRepo({
        findOfEntryInSlot: async () => savedSlotStanding('slot-open', { totalScore: -8 }),
        findSettledPicksOfEntry: async () => ['scottie', 'rory'].map((id) => ({ contestSeasonSlotId: 'slot-open', pickId: `pick-${id}`, result: 'COUNTED' as const, scoredValue: -4 })),
      }),
    });

    // The event has settled, so its results are not read again though the contest is live.
    expect(detail.checkAgainAt).toBeNull();
    expect([detail.totalText, detail.slotResult]).toEqual(['-9', { displayPosition: '1', totalText: '-8' }]);
  });

  it('in an event that settles between its two reads, whose board keeps no lineups by then, shows what was saved for the entry (#4159)', async () => {
    const findOfEntryInSlot = mockFn<ContestEntryStandingServiceDeps['slotStandings']['findOfEntryInSlot']>(async () => savedSlotStanding('slot-open', { totalScore: -8 }));
    findOfEntryInSlot.mockResolvedValueOnce(null);
    const detail = await open(contestOf(ContestType.TIERED, [golf, next]), {
      ...settledGolf,
      boards: keptBoards({ ROSTER: { ...board('event-open'), detail: null } }).boards,
      slotStandings: fakeContestEntrySlotStandingRepo({
        findOfEntryInSlot,
        findSettledPicksOfEntry: async () => ['scottie', 'rory'].map((id) => ({ contestSeasonSlotId: 'slot-open', pickId: `pick-${id}`, result: 'COUNTED' as const, scoredValue: -4 })),
      }),
    });

    expect(detail.checkAgainAt).toBeNull();
    expect([detail.totalText, detail.slotResult]).toEqual(['-9', { displayPosition: '1', totalText: '-8' }]);
    expect(detail.picks).toMatchObject({ picks: [{ totalText: '-4' }, { totalText: '-4' }] });
  });

  it('lists the picks of an event that counted for nothing in a completed contest, unscored', async () => {
    const contest = contestOf(ContestType.TIERED, [{ ...golf, status: SeasonSlotStatus.CANCELLED }, { ...next, status: SeasonSlotStatus.COMPLETED }], { status: ContestStatus.COMPLETED });
    const detail = await open(contest, { ...settledGolf, standings: fakeContestEntryStandingRepo({ findOfEntry: async () => savedStanding() }) });

    expect(detail.slotResult).toBeNull();
    expect(detail.picks).toMatchObject({ picks: [{ totalText: null, isDropped: false }, { totalText: null, isDropped: false }] });
  });

  it('names a whole-Season team with no row in a settled event, out once the event\'s field is known, and the short names of those a picked team played', async () => {
    const team = (id: string, seedNumber: number) => ({ id, sportEventId: 'event-open', participantId: `p-${id}`, status: 'ACTIVE' as const, seedNumber, name: id });
    const contest = contestOf(ContestType.RANDOM_DRAW, [{ ...golf, status: SeasonSlotStatus.COMPLETED }], { status: ContestStatus.COMPLETED });
    const event = buildSportEvent({ id: 'event-open', status: SportEventStatus.COMPLETED, scoringFamily: ScoringFamily.HEAD_TO_HEAD });
    const detail = await open(contest, {
      sportEvents: fakeSportEventRepo({ findContestEvents: async () => [event] }),
      configurations: fakeContestConfigurationRepo({
        findRosterScoringByContest: async () => buildContestConfiguration({
          coverageMode: TemplateCoverageMode.SEASON, rules: { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 2, countedScores: 2 }, scoring: ONE_A_WIN,
        }),
      }),
      picks: fakeRosterPicks({
        findByEntriesAndEvents: async () => [
          pickIn('duke'),
          { id: 'pick-absent', entryId: 'entry-1', pickedAt: NOW, sportEventId: 'event-open', sportEventParticipantId: null, seasonTeam: { sportLeagueSeasonTeamId: 'st-1', participantId: 'p-absent', participantName: 'Absent State' } },
        ],
      }),
      eventGames: { eventShapes: async () => [legacyMatch({ id: 'match-1', sportEventId: 'event-open', roundNumber: 1, homeSportEventParticipantId: 'duke', awaySportEventParticipantId: 'siena', winnerSide: 'HOME', status: MatchStatus.COMPLETED })], matchSchedules: async () => [] },
      eventField: { pickedRows: async (_event, ids) => ids.map(golferRow), highestStartedRound: async () => 0, bracketTeams: async () => [team('duke', 1), team('siena', 16), team('elon', 8)] },
      standings: fakeContestEntryStandingRepo({ findOfEntry: async () => savedStanding() }),
      slotStandings: fakeContestEntrySlotStandingRepo({
        findOfEntryInSlot: async () => savedSlotStanding('slot-open'),
        findSettledSeasonTeamPicksOfEntry: async () => [{ contestSeasonSlotId: 'slot-open', pickId: 'pick-duke', result: 'COUNTED', scoredValue: 3 }],
      }),
    });

    expect(detail.picks).toMatchObject({
      picks: [{ totalText: '3', knockout: { games: [{ opponent: { name: 'siena', shortName: 'P-SIENA' }, outcome: 'WON' }] } }],
      picksOutsideField: [{ participantName: 'Absent State', standing: 'OUT' }],
    });
  });

  it('refuses a settled event of a contest whose configuration is missing', async () => {
    const contest = contestOf(ContestType.TIERED, [{ ...golf, status: SeasonSlotStatus.COMPLETED }], { status: ContestStatus.COMPLETED });
    await expect(open(contest, { configurations: fakeContestConfigurationRepo({ findRosterScoringByContest: async () => null }) })).rejects.toThrow('has no configuration');
  });
});

describe('a bracket', () => {
  const matches = eightTeamBracket('event-bracket');
  const bracketSlot = slotNamed('bracket', { status: SeasonSlotStatus.IN_PROGRESS, slotDefinitionId: expectDefined(matches[0]).slot.slotDefinitionId });
  const everyRound = { coveredSlotDefinitionIds: [...new Set(matches.map((match) => match.slot.slotDefinitionId))] };
  const teams = [...EIGHT_SEEDS].map(([id, seedNumber]) => ({ id, sportEventId: 'event-bracket', participantId: `p-${id}`, status: 'ACTIVE' as const, seedNumber: seedNumber ?? undefined, name: `Name of ${id}` }));
  const reads: Partial<ContestEntryStandingServiceDeps> = {
    sportEvents: fakeSportEventRepo({ findContestEvents: async (ids) => ids.map((id) => buildSportEvent({ id, scoringFamily: ScoringFamily.HEAD_TO_HEAD, status: SportEventStatus.COMPLETED })) }),
    eventGames: { eventShapes: async () => matches, matchSchedules: async () => [] },
    eventField: { pickedRows: async () => [], highestStartedRound: async () => 0, bracketTeams: async () => teams },
    gamePicks: { findInSeasonSlots: async () => [] },
    predictions: {
      findByEntryAndEvent: async () => [
        storedPick(expectDefined(matches[0]).id, 'T1', { result: PickOutcome.CORRECT, points: 1, sportEventParticipantId: 'T1' }),
        storedPick(expectDefined(matches[1]).id, 'T4', null),
      ],
    },
  };
  const boardRow: ContestEntryStandingSummaryDto = { ...SECOND, ...PLACE, totalText: '5', standing: { kind: LeaderboardKind.BRACKET, maxPossiblePoints: 9, champion: null } };

  it('says the guess is of a best-of series\' last game when the slot its final is played in is won that way', async () => {
    const live: LiveBracket = { bracket: { games: matches, matches, teams, seedOf: EIGHT_SEEDS, withdrawn: new Set<string>(), fedSeats: [], reseedByes: [] }, picksByEntry: new Map() };
    const detail = await open(contestOf(ContestType.BRACKET, [{ ...bracketSlot, slotKind: SlotKind.FINAL, seriesFormat: SeriesFormat.BEST_OF }]), { boards: keptBoards({ BRACKET: { board: buildBracketLeaderboard({ entries: [boardRow] }), detail: live } }).boards });

    expect(detail.picks).toMatchObject({ kind: LeaderboardKind.BRACKET, tiebreakerSeriesFormat: SeriesFormat.BEST_OF });
  });

  it('in play, is a slice of the kept board and the picks kept with it', async () => {
    const live: LiveBracket = { bracket: { games: matches, matches, teams, seedOf: EIGHT_SEEDS, withdrawn: new Set<string>(), fedSeats: [], reseedByes: [] }, picksByEntry: new Map() };
    const detail = await open(contestOf(ContestType.BRACKET, [bracketSlot]), { boards: keptBoards({ BRACKET: { board: buildBracketLeaderboard({ entries: [boardRow] }), detail: live } }).boards });

    expect(detail).toMatchObject({ ...SECOND, ...PLACE, totalText: '5', standing: { maxPossiblePoints: 9, champion: null }, slotResult: null, picks: { tiebreakerValue: 41, tiebreakerSeriesFormat: SeriesFormat.SINGLE_GAME } });
    expect(detail.picks.kind === LeaderboardKind.BRACKET && detail.picks.games.map((game) => game.pick)).toEqual(Array.from({ length: 7 }, () => null));
  });

  it('settled, shows its saved place, points and champion, and each pick as its settle saved it, one never decided still pending', async () => {
    const detail = await open(contestOf(ContestType.BRACKET, [{ ...bracketSlot, status: SeasonSlotStatus.COMPLETED }], { ...everyRound, status: ContestStatus.COMPLETED }), {
      ...reads,
      standings: fakeContestEntryStandingRepo({
        findOfEntry: async () => savedStanding({ position: 1, displayPosition: '1' }), findSettledChampionOfEntry: async () => ({ contestEntryId: 'entry-1', sportEventParticipantId: 'T1', result: PickOutcome.CORRECT }),
      }),
    });

    expect(detail).toMatchObject({ position: 1, tied: false, displayPosition: '1', podiumPlace: PodiumPlace.FIRST, totalText: '7', standing: { maxPossiblePoints: 7, champion: { name: 'Name of T1', seedNumber: 1, outcome: PickOutcome.CORRECT } } });
    if (detail.picks.kind !== LeaderboardKind.BRACKET) throw new Error('expected a bracket');
    // No game of it is decided here, so it is on its first round, each side still pending (#4389).
    expect(detail.picks.currentRoundNumber).toBe(1);
    expect(detail.picks.games[0]?.sides.map((side) => side.outcome)).toEqual([MatchSideOutcome.PENDING, MatchSideOutcome.PENDING]);
    expect(detail.picks.games.slice(0, 3).map((game) => game.pick && [game.pick.holder, game.pick.sideNumber, game.pick.outcome, game.pick.points])).toEqual([[{ kind: PickHolderKind.TEAM, sportEventParticipantId: 'T1' }, 2, PickOutcome.CORRECT, 1], [{ kind: PickHolderKind.TEAM, sportEventParticipantId: 'T4' }, 2, PickOutcome.PENDING, null], null]);
  });

  it('names the round it is on and the side that won each game, so a wrong pick can name the team that beat it (#4389)', async () => {
    const playedMatches = withResults(matches, new Map([1, 2, 3, 4].map((matchNumber) => [matchNumber, { winner: matchNumber === 1 ? MatchSide.AWAY : MatchSide.HOME }])));
    const live: LiveBracket = { bracket: { games: playedMatches, matches: playedMatches, teams, seedOf: EIGHT_SEEDS, withdrawn: new Set<string>(), fedSeats: [], reseedByes: [] }, picksByEntry: new Map() };
    const { picks } = await open(contestOf(ContestType.BRACKET, [bracketSlot]), { boards: keptBoards({ BRACKET: { board: buildBracketLeaderboard({ entries: [boardRow] }), detail: live } }).boards });
    if (picks.kind !== LeaderboardKind.BRACKET) throw new Error('expected a bracket');

    expect(picks.currentRoundNumber).toBe(2);
    expect(picks.games[0]?.sides.find((side) => side.outcome === MatchSideOutcome.WON)?.team?.sportEventParticipantId).toBe('T8');
  });

  it('cancelled, takes its place off the board, which keeps no live picks, and lists its stored ones', async () => {
    const contest = contestOf(ContestType.BRACKET, [{ ...bracketSlot, status: SeasonSlotStatus.CANCELLED }], { status: ContestStatus.COMPLETED });
    const detail = await open(contest, { ...reads, boards: keptBoards({ BRACKET: { board: buildBracketLeaderboard({ entries: [boardRow] }), detail: null } }).boards });

    expect([detail.totalText, detail.picks.kind]).toEqual(['5', LeaderboardKind.BRACKET]);
  });
});

describe('a pick\'em week', () => {
  const settled = slotNamed('week-1', { status: SeasonSlotStatus.COMPLETED, gamesSettled: true });
  const live = slotNamed('week-2', { status: SeasonSlotStatus.IN_PROGRESS });
  const upcoming = slotNamed('week-3');
  const contest = contestOf(ContestType.PICK_EM, [settled, live, upcoming]);
  const boardGame = (id: string): PickEmBoardGameRow => ({ sportEventRoundMatchId: id, kickoff: NOW, kickoffScheduled: true, status: MatchStatus.SCHEDULED, isNeutralSite: false, sides: [] });
  const livePick = (id: string, revealed: boolean): LivePickEmPick => ({ sportEventRoundMatchId: id, sportEventParticipantId: `home-${id}`, confidence: null, outcome: PickOutcome.PENDING, points: null, winningNow: false, revealed });
  const liveWeek: LivePickEmWeek = {
    games: new Map([['early', boardGame('early')], ['late', boardGame('late')]]), picksByEntry: new Map([['entry-1', [livePick('early', true), livePick('late', false)]]]),
    resultByEntry: new Map([['entry-1', { displayPosition: '3', totalText: '2' }]]), tiebreakerRevealed: false,
  };
  const { boards } = keptBoards({ PICK_EM: { board: buildPickEmLeaderboard({ entries: [pickEmRow('6', 6)] }), detail: new Map([['slot-week-2', liveWeek]]) } });
  /** The week's one stored game, at `kickoff`, with the entry's pick of its home team saved as `result`. */
  const stored = (kickoff: Date, result: 'CORRECT' | null): Partial<ContestEntryStandingServiceDeps> => ({
    boards,
    eventGames: {
      eventShapes: async () => [],
      matchSchedules: async (ids) => ids.filter((id) => id === 'stored').map((id) => legacyMatch({ id, sportEventId: 'event-week-3', homeSportEventParticipantId: 'home', awaySportEventParticipantId: 'away', scheduledDate: kickoff })),
    },
    fieldRows: fakeSportEventParticipantRepo({ findByIds: async (ids) => ids.map((id) => buildSportEventParticipant({ id, participantId: `p-${id}` })) }),
    predictions: { findByEntryAndEvent: async () => [] },
    gamePicks: {
      findInSeasonSlots: async () => ['stored', 'gone'].map((id) => inSeason(storedPick(id, 'home', result === null ? null : { result, points: 2, sportEventParticipantId: 'home' }, 2))),
    },
  });
  const picksOf = (detail: Awaited<ReturnType<typeof open>>) => {
    if (detail.picks.kind !== LeaderboardKind.PICK_EM) throw new Error('expected a pick\'em week');
    return { ids: detail.picks.picks.map((pick) => pick.game.sportEventRoundMatchId), guess: detail.picks.tiebreakerValue };
  };

  it('in play, shows another team only the picks whose games have kicked off, and the entry\'s own team all of them with its tiebreaker', async () => {
    const strangers = await open(contest, { boards }, { slot: 1 });

    expect(strangers).toMatchObject({ ...PLACE, totalText: '6', standing: { correctPickCount: 6, winningInPlayPickCount: 3 }, slotResult: { displayPosition: '3', totalText: '2' } });
    expect(picksOf(strangers)).toEqual({ ids: ['early'], guess: null });
    expect(picksOf(await open(contest, { boards }, { slot: 1, viewer: OWNER }))).toEqual({ ids: ['early', 'late'], guess: 41 });
  });

  it('the only one of its contest has no result of its own, whether being played or settled: it is the contest\'s', async () => {
    const only = (slot: typeof live) => contestOf(ContestType.PICK_EM, [slot]);
    const slotStandings = fakeContestEntrySlotStandingRepo({ findOfEntryInSlot: async () => savedSlotStanding('slot-week-1', { totalScore: 2 }) });

    expect(await open(only(live), { boards })).toMatchObject({ ...PLACE, totalText: '6', slotResult: null });
    expect(await open(only(settled), { ...stored(NOW, 'CORRECT'), slotStandings })).toMatchObject({ ...PLACE, totalText: '6', slotResult: null });
  });

  it('still to come, shows its stored picks to its own team alone, with no place there', async () => {
    const later = stored(new Date(NOW.getTime() + HOUR), null);

    expect(picksOf(await open(contest, later, { slot: 2 }))).toEqual({ ids: [], guess: null });
    const own = await open(contest, later, { slot: 2, viewer: OWNER });
    expect([picksOf(own), own.slotResult]).toEqual([{ ids: ['stored'], guess: 41 }, null]);
    expect(own.picks).toMatchObject({ picks: [{ outcome: PickOutcome.PENDING, points: null, confidence: 2, game: { isNeutralSite: false, sides: [{ homeAway: HomeAway.AWAY, team: { name: expect.any(String) } }, { homeAway: HomeAway.HOME, team: { name: expect.any(String) } }] } }] });
  });

  it('settled, shows every member the picks its settle saved and the week\'s own place, and none for a week it did not submit', async () => {
    const saved = { ...stored(NOW, 'CORRECT'), slotStandings: fakeContestEntrySlotStandingRepo({ findOfEntryInSlot: async () => savedSlotStanding('slot-week-1', { totalScore: 2 }) }) };
    const detail = await open(contest, saved);

    expect([picksOf(detail), detail.slotResult]).toEqual([{ ids: ['stored'], guess: 41 }, { displayPosition: '1', totalText: '2' }]);
    expect(detail.picks).toMatchObject({ picks: [{ outcome: PickOutcome.CORRECT, points: 2 }] });
    expect(picksOf(await open(contest, saved, { entry: { ...entryOf(contest), slots: [] } })).ids).toEqual([]);
  });

  it('is missed once it locks with nothing submitted: never before its lock, with none yet, when submitted, or when the slot was cancelled (#4381)', async () => {
    const lockedAt = (locksAt: Date | null, status: SeasonSlotStatus = SeasonSlotStatus.SCHEDULED) => contestOf(ContestType.PICK_EM, [settled, slotNamed('week-3', { status, locksAt })]);
    /** Whether week 3 is missed by an entry that submitted week 1, with week 3 as given. */
    const missed = async (weeks: ContestWithDraw, status: ContestEntryStatus) => {
      const entry = entryOf(weeks);
      const slots = entry.slots.map((slot) => (slot.contestSeasonSlotId === 'slot-week-3' ? { ...slot, status } : slot));
      return (await open(weeks, stored(NOW, null), { slot: 1, entry: { ...entry, slots } })).slotMissed;
    };

    expect(await missed(lockedAt(NOW), ContestEntryStatus.DRAFT)).toBe(true);
    expect(await missed(lockedAt(new Date(NOW.getTime() + 1)), ContestEntryStatus.DRAFT)).toBe(false);
    expect(await missed(lockedAt(null), ContestEntryStatus.DRAFT)).toBe(false);
    expect(await missed(lockedAt(NOW), ContestEntryStatus.SUBMITTED)).toBe(false);
    expect(await missed(lockedAt(NOW, SeasonSlotStatus.CANCELLED), ContestEntryStatus.DRAFT)).toBe(false);
  });

  describe('of a completed season', () => {
    const completed = contestOf(ContestType.PICK_EM, [settled], { status: ContestStatus.COMPLETED });

    it('shows the saved place, total and correct picks; no place for an entry settlement ranked nowhere', async () => {
      expect(await open(completed, { ...stored(NOW, 'CORRECT'), standings: fakeContestEntryStandingRepo({ findOfEntry: async () => savedStanding() }) })).toMatchObject({ ...FINAL_PLACE, totalText: '7', standing: { correctPickCount: 2, winningInPlayPickCount: null } });
      expect(await open(completed, stored(NOW, 'CORRECT'))).toMatchObject({ position: null, displayPosition: null, tied: false, totalText: null, standing: { correctPickCount: 0, winningInPlayPickCount: null } });
    });

    it('has no row for an entry that never submitted, and refuses a week result with no contest standing beside it', async () => {
      await expect(open(completed, {}, { entry: entryOf(completed, ContestEntryStatus.DRAFT) })).rejects.toMatchObject({ code: 'CONTEST_ENTRY_NOT_FOUND' });
      await expect(open(completed, { slotStandings: fakeContestEntrySlotStandingRepo({ findOfEntryInSlot: async () => savedSlotStanding('slot-week-1') }) })).rejects.toThrow('saved no standing');
    });
  });
});

describe('a survivor week', () => {
  const settled = slotNamed('week-1', { status: SeasonSlotStatus.COMPLETED, gamesSettled: true });
  const live = slotNamed('week-2', { status: SeasonSlotStatus.IN_PROGRESS });
  const contest = contestOf(ContestType.SURVIVOR, [settled, live]);
  const game: NonNullable<NonNullable<LiveSurvivorWeek['pick']>['game']> = { opponent: 'Bears', opponentShortName: 'CHI', sideNumber: 2, homeAway: HomeAway.HOME, scheduledDate: null, status: MatchStatus.IN_PROGRESS, outcome: MatchSideOutcome.PENDING, teamScore: 14, opponentScore: 3 };
  const boards = (pick: LiveSurvivorWeek['pick']) => {
    const row: ContestEntryStandingSummaryDto = { ...SECOND, ...PLACE, totalText: '1', standing: { kind: LeaderboardKind.SURVIVOR, alive: true, eliminatedInSlotId: null, livesLeft: 1, currentWeekPick: null } };
    const detail = new Map([['slot-week-2', new Map([[SECOND.id, { outcome: SurvivorWeekOutcome.PENDING, pick }]])]]);
    return keptBoards({ SURVIVOR: { board: buildSurvivorLeaderboard({ entries: [row] }), detail } }).boards;
  };
  const prediction = (settledAs: PickResult | null) => ({ findInSeasonSlots: async () => [inSeason(storedPick('match-1', 'home', settledAs))] });
  const reads = (away: string | null): Partial<ContestEntryStandingServiceDeps> => ({
    eventGames: { eventShapes: async () => [], matchSchedules: async (ids) => ids.map((id) => legacyMatch({ id, homeSportEventParticipantId: 'home', awaySportEventParticipantId: away, scheduledDate: new Date(NOW.getTime() + HOUR) })) },
    fieldRows: fakeSportEventParticipantRepo({ findByIds: async (ids) => ids.map((id) => buildSportEventParticipant({ id, participantId: `p-${id}` })) }),
  });

  it('in play, shows its pick off the board with the game\'s score once the game has kicked off', async () => {
    const detail = await open(contest, { boards: boards({ team: 'Packers', teamShortName: 'GB', game }) }, { slot: 1 });

    expect(detail).toMatchObject({ ...PLACE, totalText: '1', standing: { alive: true }, slotResult: null, picks: { outcome: SurvivorWeekOutcome.PENDING, pick: { team: 'Packers', teamShortName: 'GB', game: { teamScore: 14 } } } });
  });

  it('before its game, shows its pick to its own team alone, with no score, and no game while its opponent is not known', async () => {
    const hidden = boards(null);
    const deps = { ...reads('away'), boards: hidden, gamePicks: prediction(null) };

    expect((await open(contest, deps, { slot: 1 })).picks).toMatchObject({ pick: null });
    expect((await open(contest, deps, { slot: 1, viewer: OWNER })).picks).toMatchObject({ pick: { team: 'Name of p-home', teamShortName: 'P-HOME', game: { opponent: 'Name of p-away', sideNumber: HOME_SIDE, teamScore: null } } });
    expect((await open(contest, { ...deps, ...reads(null) }, { slot: 1, viewer: OWNER })).picks).toMatchObject({ pick: { team: 'Name of p-home', game: null } });
  });

  it('settled, shows its saved outcome and pick', async () => {
    const detail = await open(contest, {
      ...reads('away'), boards: boards(null), gamePicks: prediction({ result: PickOutcome.CORRECT, points: null, sportEventParticipantId: 'home' }),
      slotStandings: fakeContestEntrySlotStandingRepo({ findSettledSurvivorOutcomeOfEntry: async () => SurvivorWeekOutcome.SURVIVED }),
    });

    expect(detail.picks).toMatchObject({ outcome: SurvivorWeekOutcome.SURVIVED, pick: { team: 'Name of p-home', game: { opponent: 'Name of p-away' } } });
  });

  it.each([
    ['won', PickOutcome.CORRECT, MatchSide.HOME, MatchSideOutcome.WON],
    ['lost', PickOutcome.BUSTED, MatchSide.AWAY, MatchSideOutcome.LOST],
    ['tied', PickOutcome.BUSTED, null, MatchSideOutcome.TIED],
    ['won, and the result was corrected since', PickOutcome.CORRECT, MatchSide.AWAY, MatchSideOutcome.WON],
    ['lost, and the result was corrected since', PickOutcome.BUSTED, MatchSide.HOME, MatchSideOutcome.LOST],
  ])('settled, says how the picked team came out of its game as the week settled, with no score to compare: %s', async (_case, result, winnerSide, outcome) => {
    const played = legacyMatch({ id: 'match-1', homeSportEventParticipantId: 'home', awaySportEventParticipantId: 'away', status: MatchStatus.COMPLETED, winnerSide });
    const detail = await open(contest, {
      ...reads('away'), eventGames: { eventShapes: async () => [], matchSchedules: async () => [played] },
      boards: boards(null), gamePicks: prediction({ result, points: null, sportEventParticipantId: 'home' }),
    });

    expect(detail.picks).toMatchObject({ pick: { game: { outcome, teamScore: null, opponentScore: null } } });
  });

  it('is missed in the week an unsubmitted entry went out on, and not in a later one it had no part in (#4381)', async () => {
    const weeks = ['week-1', 'week-2', 'week-3'].map((id) => slotNamed(id, { status: SeasonSlotStatus.COMPLETED, gamesSettled: true, locksAt: NOW }));
    const completed = contestOf(ContestType.SURVIVOR, weeks, { status: ContestStatus.COMPLETED });
    const standings = fakeContestEntryStandingRepo({ findOfEntry: async () => savedStanding(), findSettledSurvivorSeasonOfEntry: async () => ({ weeksSurvived: 1, outContestSeasonSlotId: 'slot-week-2' }) });
    const entry = entryOf(completed);
    const slots = entry.slots.map((slot, index) => (index === 0 ? slot : { ...slot, status: ContestEntryStatus.DRAFT }));
    const missed = await Promise.all([0, 1, 2].map(async (slot) => (await open(completed, { standings }, { slot, entry: { ...entry, slots } })).slotMissed));

    expect(missed).toEqual([false, true, false]);
  });

  it('of a completed season, shows the saved place and weeks survived, out only when a week put it out, and refuses a standing with no season saved', async () => {
    const completed = contestOf(ContestType.SURVIVOR, [settled], { status: ContestStatus.COMPLETED });
    const saved = (season: { weeksSurvived: number; outContestSeasonSlotId: string | null } | null) => open(completed, {
      standings: fakeContestEntryStandingRepo({ findOfEntry: async () => savedStanding(), findSettledSurvivorSeasonOfEntry: async () => season }),
    });

    expect(await saved({ weeksSurvived: 3, outContestSeasonSlotId: null })).toMatchObject({ ...FINAL_PLACE, totalText: '3', standing: { alive: true }, picks: { outcome: null, pick: null } });
    expect((await saved({ weeksSurvived: 2, outContestSeasonSlotId: 'slot-week-1' })).standing).toEqual({ kind: 'SURVIVOR', alive: false, eliminatedInSlotId: 'slot-week-1', livesLeft: null, currentWeekPick: null });
    await expect(saved(null)).rejects.toThrow('saved no survivor season');
  });
});
