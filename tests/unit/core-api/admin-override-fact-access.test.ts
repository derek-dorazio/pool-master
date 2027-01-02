import type { RoundCallOffOwner } from '../../../packages/core-api/src/modules/scoring-families/round-call-off';
import { recordingDerivations } from '../../support/event-derivations';
import { jest } from '@jest/globals';
import {
  JobStartedAs,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideStatus,
  AdminOverrideSubject,
  ContestStatus,
  GameSideStatus,
  gameNumbered,
  MatchStatus,
  SeriesFormat,
  ParticipantStandingStatus,
  ParticipantStatus,
  PeriodKind,
  ProviderCode,
  ProviderSyncKind,
  BackgroundJobType,
  JobTrigger,
  ScoringFamily,
  SeasonScheduleState,
  SeasonSlotStatus,
  SportEventParticipantStatus,
  SportStat,
  StartPrecision,
  type AdminOverrideFactsOf,
  type AdminOverrideRecord,
  type BackgroundJobRequest,
  type FactSource,
  matchPlaceOf,
  type FeedFactSource,
  type GamePeriodScore,
  type SportEventParticipant,
  type SportEventRoundMatchResults,
} from '@poolmaster/shared/domain';
import type { SportEventBracketService } from '../../../packages/core-api/src/modules/events/sport-event-bracket-service';
import { AdminOverrideFeedReturn, type AdminOverrideFactAccess, type AdminOverrideFeedReturnOf } from '../../../packages/core-api/src/modules/admin-overrides/admin-override-actions';
import type { FieldRoundGameInSlot, FieldSideResult, FieldStanding, EventSlotState, SportEventRoundMatchGameSync, ValuationTierKey } from '@poolmaster/shared/db';
import type { FieldRowPlace, StrokePlayRound } from '../../../packages/core-api/src/modules/admin-overrides/fact-policies';
import { createAdminOverrideFactAccesses } from '../../../packages/core-api/src/modules/events/admin-override-fact-access';
import { eightTeamBracket } from '../../support/bracket-fixtures';
import { testDomainEvents } from '../../support/domain-events';
import { gameReadersOver, inMemoryMatchReads } from '../../support/in-memory-match-reads';
import { expectDefined } from '../../support/expect-defined';
import { buildParticipant, buildProviderMapping, buildSportLeague } from '../../factories';
import { calledVia, viaAdmin } from '../../support/in-memory-background-jobs';
import { InMemorySportEvents } from '../../support/in-memory-sport-events';
import { sportEventPlayOf } from '../../support/sport-event-reads';

// Where each fact a root admin may override lives, on a Game (#3281) or an Event Field row (#3286): read from its owner's rows, and
// written through the fact's own owner writer, the one the admin's entry uses.

const EVENT_ID = 'event-bracket';
const KICKOFF = new Date('2027-01-12T01:30:00.000Z');
const SLOT_START = { at: new Date('2027-04-08T12:40:00.000Z'), precision: StartPrecision.DATE_TIME };
const AT = new Date('2027-01-10T12:00:00.000Z');
const ADMIN: Extract<FactSource, { kind: 'ADMIN' }> = { kind: 'ADMIN', userId: 'admin-1', note: 'The league published it.' };
const FEED: FeedFactSource = { kind: 'FEED', providerCode: ProviderCode.BALLDONTLIE };
/** The facts of one side of a Game, and of an Event Field row. */
type SideFact = AdminOverrideFactsOf<typeof AdminOverrideSubject.GAME_SIDE>;
type FieldRowFact = AdminOverrideFactsOf<typeof AdminOverrideSubject.FIELD_ROW>;
/** An Event Field row ranked 3, seeded 2, at odds of 12.5, and withdrawn. */
const FIELD_ROW: SportEventParticipant = {
  id: 'field-row-1', sportEventId: EVENT_ID, participantId: 'participant-1', status: SportEventParticipantStatus.WITHDRAWN, ranking: 3, seedNumber: 2, oddsToWin: 12.5,
  createdAt: AT, updatedAt: AT,
};
const QUARTERS: GamePeriodScore[] = [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 7 }, { kind: PeriodKind.REGULAR, periodNumber: 2, score: 3 }];
const SETTLED_SLOT: EventSlotState = {
  sportEventId: EVENT_ID, seasonSlotId: 'slot-1', sportLeagueSeasonId: 'season-1', seasonCompetitionId: 'competition-1', sportLeagueId: 'league-1',
  status: SeasonSlotStatus.COMPLETED, isTestData: false,
};
const SHOOTOUT: GamePeriodScore = { kind: PeriodKind.SHOOTOUT, periodNumber: 1, score: 4 };
/** A golf round's FIELD Game: side 1's golfer finished at 70, two under; side 2's has no strokes yet. */
const FIELD_GAME_ID = 'field-game-1';
const FIELD_SLOT_ID = 'season-slot-golf';
const golfSide = (sideNumber: number, values: Pick<FieldSideResult, 'score' | 'scoreToPar' | 'periodsCompleted' | 'status'>): FieldSideResult => ({
  sideResultId: `side-result-${String(sideNumber)}`, gameId: FIELD_GAME_ID, sideNumber, roundNumber: 1, seasonSlotId: FIELD_SLOT_ID, gameStatus: MatchStatus.IN_PROGRESS, gameCompletedAt: null, updatedAt: AT,
  sportEventParticipantId: `field-row-${String(sideNumber)}`, position: null, startPosition: null, ...values,
});
/** Field row 1's standing: shares third. Row 2 has none. */
const PLACE_STANDINGS: FieldStanding[] = [
  { id: 'standing-1', sportEventParticipantId: 'field-row-1', position: 3, displayPosition: 'T3', status: ParticipantStandingStatus.IN_PROGRESS, asOf: null, total: 140, scoreToPar: -4, createdAt: AT },
];
const GOLF_ROUNDS: FieldSideResult[] = [
  golfSide(1, { score: 70, scoreToPar: -2, periodsCompleted: 18, status: GameSideStatus.FINISHED }),
  golfSide(2, { score: null, scoreToPar: null, periodsCompleted: null, status: null }),
];

/** A fact's feed return that its event's syncs bring back, or a failure naming that it is not one. */
function eventSyncReturn<Fact extends AdminOverrideFact>(returns: AdminOverrideFeedReturnOf<Fact> | undefined) {
  if (returns?.by !== AdminOverrideFeedReturn.EVENT_SYNC) throw new Error('The fact\'s feed value comes back by its event\'s sync.');
  return returns;
}

/** The bracket with match 1 decided, kicking off at `KICKOFF`, its Game 1's side 1 holding a final of 17, two quarters and a shoot-out, and a Game 2 with no kickoff. */
function bracket(): SportEventRoundMatchResults[] {
  return eightTeamBracket(EVENT_ID).map((match) => {
    if (match.matchNumber !== 1 || match.roundNumber !== 1) return match;
    const first = expectDefined(gameNumbered(match, 1), 'game 1');
    const played = { ...first, status: MatchStatus.COMPLETED, sideResults: first.sideResults.map((result) => (result.sideNumber === 1 ? { ...result, score: 17, periodScores: [...QUARTERS, SHOOTOUT] } : { ...result, score: null, periodScores: [] })) };
    return { ...match, status: MatchStatus.COMPLETED, scheduledDate: KICKOFF, scheduledDatePrecision: StartPrecision.DATE_TIME, games: [played, { ...first, id: 'game-2', gameNumber: 2, scheduledDate: null, scheduledDatePrecision: null }] };
  });
}

/** How the feed writes the fact back after a correction's removal; null for a fact no feed writes back. */
function feedOf<Value, Fact extends AdminOverrideFact>(access: AdminOverrideFactAccess<Value, Fact>) {
  return access.afterRemoval.kind === 'FEED' ? access.afterRemoval : null;
}

/** The bracket with match 1 a best of three its slot's tiebreakers were measured against, its Games 1 to `played` played. */
function seriesBracket(played: number): SportEventRoundMatchResults[] {
  return bracket().map((match) => (match.matchNumber !== 1 || match.roundNumber !== 1 ? match : {
    ...match,
    slot: { ...match.slot, seriesGames: 3, seriesFormat: SeriesFormat.BEST_OF, tiebreakerMatchId: match.id },
    games: match.games.map((game) => ({ ...game, status: game.gameNumber <= played ? MatchStatus.COMPLETED : MatchStatus.SCHEDULED })),
  }));
}

function setup(matches: SportEventRoundMatchResults[] = bracket()) {
  const match = expectDefined(matches.find((each) => each.roundNumber === 1 && each.matchNumber === 1), 'match 1');
  const gameOneId = expectDefined(gameNumbered(match, 1), 'game 1').id;
  const updateMatch = jest.fn<SportEventBracketService['updateMatch']>().mockResolvedValue(undefined);
  const applySync = jest.fn(async (_sync: SportEventRoundMatchGameSync, _jobs?: readonly BackgroundJobRequest[]) => undefined);
  const saveSidePeriodScores = jest.fn(async () => undefined);
  const saveSideFinal = jest.fn(async () => undefined);
  const writeGameStatus = jest.fn(async () => []);
  const gameStatusOwner = { roundToCallOff: jest.fn<RoundCallOffOwner['roundToCallOff']>(), callOffRound: jest.fn<RoundCallOffOwner['callOffRound']>(), writeGameStatus };
  const reads = inMemoryMatchReads(async () => matches);
  const findScheduledGames = jest.spyOn(reads, 'findScheduledGames');
  const findResultsByGameIds = jest.spyOn(reads, 'findResultsByGameIds');
  const findSideResults = jest.fn(async (sides: ReadonlyArray<{ gameId: string; sideNumber: number }>) => GOLF_ROUNDS.filter((round) => sides.some((side) => side.gameId === round.gameId && side.sideNumber === round.sideNumber)));
  const correctResult = jest.fn(async (_sportEventId: string, _at: { gameId: string; sideNumber: number }, _result: unknown, _source: unknown, _when: Date) => ({ sideResultId: 'side-result-written' }));
  const correctRound = jest.fn(async (_sportEventId: string, _at: { gameId: string; sideNumber: number }, _round: StrokePlayRound, _source: unknown, _when: Date) => undefined);
  const findStandingsOfRows = jest.fn(async (_rowIds: readonly string[]): Promise<FieldStanding[]> => PLACE_STANDINGS);
  // A field round's FIELD Game (#3700), held apart from the bracket's Games.
  const findRoundGamesInSlots = jest.fn(async (gameIds: readonly string[]): Promise<FieldRoundGameInSlot[]> => [{ sportEventId: EVENT_ID, roundNumber: 4, gameId: 'field-game-4', status: MatchStatus.CANCELLED, seasonSlotId: 'slot-round-4' }].filter((game) => gameIds.includes(game.gameId)));
  const writePlace = jest.fn(async (_sportEventId: string, _rowId: string, _place: FieldRowPlace | null, _source: unknown, _when: Date) => undefined);
  // The decided match's slot is COMPLETED, and a COMPLETED squares contest was played on its Game 1.
  const slotsOf = jest.fn(async (_slots: ReadonlyArray<{ sportEventId: string; seasonSlotId: string }>) => [{ ...SETTLED_SLOT, seasonSlotId: match.slot.seasonSlotId }]);
  const squaresOn = jest.fn(async (gameIds: readonly string[]) => gameIds.includes(gameOneId) ? [{ id: 'contest-1', sportEventRoundMatchGameId: gameOneId }] : []);
  const fieldRows: SportEventParticipant[] = [FIELD_ROW];
  const findByIds = jest.fn(async (ids: readonly string[]) => fieldRows.filter((row) => ids.includes(row.id)));
  const writeNumberValue = jest.fn(async () => undefined);
  const writeStatus = jest.fn(async () => undefined);
  const event = sportEventPlayOf(new InMemorySportEvents().addEvent({ id: EVENT_ID }));
  const requireEvent = jest.fn(async (_sportEventId: string) => event);
  // Season season-1 is stated complete; any other Season is unstated.
  const findScheduleStates = jest.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, id === 'season-1' ? SeasonScheduleState.COMPLETE : null] as const)));
  // Slot 1's start is the tee time an admin entered; any other slot is not found.
  const findSlotStarts = jest.fn(async (ids: readonly string[]) => new Map(ids.filter((id) => id === 'slot-1').map((id) => [id, SLOT_START] as const)));
  const writeSlotStart = jest.fn(async () => undefined);
  const writeByAdmin = jest.fn(async () => undefined);
  const writeFacts = jest.fn(async (..._input: unknown[]) => undefined);
  // Player player-1 scored 12 points in Game 1, the only stat row stored.
  const findStats = jest.fn(async (keys: ReadonlyArray<{ sportEventRoundMatchGameId: string; participantId: string; stat: SportStat }>) => [{ id: 'stat-row-1', sportEventRoundMatchId: match.id, sportEventRoundMatchGameId: gameOneId, sportEventRoundMatchSideId: 'side-1', participantId: 'player-1', stat: SportStat.POINTS, value: 12 }].filter((row) => keys.some((key) => key.sportEventRoundMatchGameId === row.sportEventRoundMatchGameId && key.participantId === row.participantId && key.stat === row.stat)));
  const writeStat = jest.fn(async (..._input: unknown[]) => undefined);
  const boxScoreProviderOf = jest.fn(async (_sportEventId: string) => ProviderCode.BALLDONTLIE);
  // Participant 1 corrected to a Danish name, its status INACTIVE; no other participant is stored.
  const participants = [buildParticipant({ id: 'participant-1', name: 'Nicolai Højgaard', firstName: 'Nicolai', lastName: 'Højgaard', nationality: 'DEN', status: ParticipantStatus.INACTIVE })];
  const findParticipants = jest.fn(async (ids: readonly string[]) => participants.filter((participant) => ids.includes(participant.id)));
  // The event, its name the feed's and its venue a root admin's correction; no other event is stored.
  const ownEvent = { ...event, name: 'The 153rd Open', venue: 'Royal Troon', sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1' };
  const findEvents = jest.fn(async (ids: readonly string[]) => [ownEvent].filter((each) => ids.includes(each.id)));
  const writeEventFacts = jest.fn(async (..._input: unknown[]) => undefined);
  const eventsJob: BackgroundJobRequest = { type: BackgroundJobType.SYNC_LEAGUE_EVENTS, payload: { of: 'SEASON', sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1' }, start: { trigger: JobTrigger.ADMIN, startedByUserId: 'admin-1' }, startedAs: JobStartedAs.FOLLOW_UP };
  // Season season-1's events sync can run; any other Season's has no provider id; league-unsynced has no events provider.
  const seasonSyncOf = jest.fn(async (sportLeagueId: string, sportLeagueSeasonId: string) => (sportLeagueId === 'league-unsynced' ? null : { providerCode: ProviderCode.BALLDONTLIE, job: sportLeagueSeasonId === 'season-1' ? eventsJob : null }));
  const enqueueAll = jest.fn(async (requests: readonly BackgroundJobRequest[]) => requests.length);
  const findTierKeys = jest.fn(async (ids: readonly string[]): Promise<ValuationTierKey[]> => ids.map((id) => ({ id, tierKey: 'TIER_2' })));
  const writeTierByHand = jest.fn(async () => undefined);
  const recalculateTier = jest.fn(async () => undefined);
  const findWeekPolls = jest.fn(async (ids: readonly string[]) => new Map(ids.filter((id) => id === 'slot-1').map((id) => [id, [{ participantId: 'team-a', rank: 1 }, { participantId: 'team-b', rank: 2 }]] as const)));
  const writeWeekPoll = jest.fn(async () => undefined);
  const accesses = createAdminOverrideFactAccesses({
    derivations: recordingDerivations(),
    ...gameReadersOver(reads),
    bracket: { updateMatch },
    games: { applySync },
    results: { saveSidePeriodScores, saveSideFinal },
    // The event's family writes its Games' statuses; a family with none declares no writer.
    gameStatusOwners: { [ScoringFamily.HEAD_TO_HEAD]: gameStatusOwner, [ScoringFamily.STROKE_PLAY]: gameStatusOwner, [ScoringFamily.FINISH_POSITION]: null },
    slots: { findSlots: slotsOf },
    contests: { findSquaresOnGames: squaresOn },
    domainEvents: testDomainEvents(),
    fieldRows: { findByIds },
    field: { writeNumberValue, writeStatus, requireEvent },
    fieldGames: { findSideResults, findStandingsOfRows, findRoundGamesInSlots },
    strokePlay: { correctRound, writePlace },
    raceResults: { correctResult },
    seasons: { findScheduleStates, findSlotStarts },
    seasonSlotStarts: { writeByAdmin: writeSlotStart },
    // slot-1 holds a two-team poll, and a ranked contest on slot-entered has been entered.
    polls: { findWeekPolls: findWeekPolls },
    rankedContests: { findRankedWeeksPastRemoval: jest.fn(async (weeks: ReadonlyArray<{ seasonSlotId: string }>) => new Set(weeks.map((week) => week.seasonSlotId).filter((id) => id === 'slot-entered'))) },
    weekPollFills: { writeByAdmin: writeWeekPoll, contestCountOf: jest.fn(async () => 2) },
    now: () => new Date('2027-01-01T00:00:00Z'),
    seasonSchedule: { writeByAdmin },
    participants: { findByIds: findParticipants },
    participantFacts: { writeFacts },
    events: { findRowsByIds: findEvents, findScoringFamily: async (id) => (id === ownEvent.id ? ownEvent : null) },
    eventFacts: { writeFacts: writeEventFacts },
    leagueEventsSync: { seasonSyncOf },
    jobs: { enqueueAll },
    boxScores: { findStats },
    boxScoreStats: { writeStat, boxScoreProviderOf },
    // league-1 reads BALLDONTLIE for its roster sync and nothing for its field or events syncs; any other league reads nothing.
    sportLeagues: { findSyncProvidersOf: jest.fn(async (id: string) => buildSportLeague({ id, syncProviders: id === 'league-1' ? [{ syncKind: ProviderSyncKind.ROSTER, mapping: buildProviderMapping({ providerCode: ProviderCode.BALLDONTLIE }) }] : [] })) },
    valuations: { findTierKeys },
    tiering: { writeTierByHand, recalculateTier },
  });
  const base: Omit<AdminOverrideRecord, 'where'> = {
    id: 'override-1',
    fact: AdminOverrideFact.GAME_KICKOFF,
    kind: AdminOverrideKind.FILL,
    status: AdminOverrideStatus.OPEN,
    subjectId: gameOneId,
    enteredByUserId: 'admin-1',
    enteredBy: null,
    enteredAt: AT,
    note: 'The league published it.',
    keptAgainstFeedValue: null,
    heldFeedValue: null,
    heldFeedValueAt: null,
    closeReason: null,
    closedValue: null,
  };
  /** A kickoff override of the Game (Game 1 unless named). */
  const atGame = (gameId = gameOneId, overrides: Partial<Omit<AdminOverrideRecord, 'fact' | 'where'>> = {}): AdminOverrideRecord<typeof AdminOverrideFact.GAME_KICKOFF> => ({
    ...base, subjectId: gameId, ...overrides, fact: AdminOverrideFact.GAME_KICKOFF, where: { subject: AdminOverrideSubject.GAME, sportEventId: EVENT_ID, gameId },
  });
  /** A status correction of the Game (Game 1 unless named). */
  const atGameStatus = (gameId = gameOneId, overrides: Partial<Omit<AdminOverrideRecord, 'fact' | 'where'>> = {}): AdminOverrideRecord<typeof AdminOverrideFact.GAME_STATUS> => ({
    ...base, kind: AdminOverrideKind.CORRECTION, subjectId: gameId, ...overrides, fact: AdminOverrideFact.GAME_STATUS, where: { subject: AdminOverrideSubject.GAME, sportEventId: EVENT_ID, gameId },
  });
  /** A correction of one side of Game 1's fact. */
  const sideOverride = <Fact extends SideFact>(fact: Fact, sideNumber: number, overrides: Partial<Omit<AdminOverrideRecord, 'fact' | 'where'>>): AdminOverrideRecord<Fact> => ({
    ...base, kind: AdminOverrideKind.CORRECTION, subjectId: 'side-result', ...overrides, fact,
    where: { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: EVENT_ID, gameId: gameOneId, sideNumber },
  });
  /** A period-scores correction of one side of Game 1. */
  const atSide = (sideNumber: number, overrides: Partial<Omit<AdminOverrideRecord, 'fact' | 'where'>> = {}) => sideOverride(AdminOverrideFact.GAME_PERIOD_SCORES, sideNumber, overrides);
  /** A final-score correction of one side of Game 1. */
  const atSideFinal = (sideNumber: number, overrides: Partial<Omit<AdminOverrideRecord, 'fact' | 'where'>> = {}) => sideOverride(AdminOverrideFact.GAME_SIDE_SCORE, sideNumber, overrides);
  /** An override of one of the Event Field row's facts (the ranked row unless named). */
  const atFieldRow = <Fact extends FieldRowFact>(fact: Fact, sportEventParticipantId = FIELD_ROW.id, overrides: Partial<Omit<AdminOverrideRecord, 'fact' | 'where'>> = {}): AdminOverrideRecord<Fact> => ({
    ...base, subjectId: sportEventParticipantId, ...overrides, fact,
    where: { subject: AdminOverrideSubject.FIELD_ROW, sportEventId: EVENT_ID, sportEventParticipantId },
  });
  /** A golfer's round override on side `sideNumber` of the FIELD Game. */
  const atRound = (sideNumber: number, overrides: Partial<Omit<AdminOverrideRecord, 'fact' | 'where'>> = {}): AdminOverrideRecord<typeof AdminOverrideFact.STROKE_PLAY_ROUND> => ({
    ...base, kind: AdminOverrideKind.CORRECTION, subjectId: `side-result-${String(sideNumber)}`, ...overrides, fact: AdminOverrideFact.STROKE_PLAY_ROUND,
    where: { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: EVENT_ID, gameId: FIELD_GAME_ID, sideNumber },
  });
  /** A stated schedule of a Season (season-1 unless named). */
  const atSeason = (sportLeagueSeasonId = 'season-1', overrides: Partial<Omit<AdminOverrideRecord, 'fact' | 'where'>> = {}): AdminOverrideRecord<typeof AdminOverrideFact.SEASON_SCHEDULE_STATE> => ({
    ...base, subjectId: sportLeagueSeasonId, ...overrides, fact: AdminOverrideFact.SEASON_SCHEDULE_STATE,
    where: { subject: AdminOverrideSubject.SEASON, sportLeagueId: 'league-1', sportLeagueSeasonId },
  });
  /** A poll fill of a week's Season slot (slot-1 unless named, #3898). */
  const atPoll = (seasonSlotId = 'slot-1', overrides: Partial<Omit<AdminOverrideRecord, 'fact' | 'where'>> = {}): AdminOverrideRecord<typeof AdminOverrideFact.WEEK_POLL> => ({
    ...base, subjectId: seasonSlotId, ...overrides, fact: AdminOverrideFact.WEEK_POLL,
    where: { subject: AdminOverrideSubject.SEASON_SLOT, sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1', seasonSlotId },
  });
  /** A start fill of a Season slot (slot-1 unless named). */
  const atSlot = (seasonSlotId = 'slot-1', overrides: Partial<Omit<AdminOverrideRecord, 'fact' | 'where'>> = {}): AdminOverrideRecord<typeof AdminOverrideFact.SEASON_SLOT_START> => ({
    ...base, subjectId: seasonSlotId, ...overrides, fact: AdminOverrideFact.SEASON_SLOT_START,
    where: { subject: AdminOverrideSubject.SEASON_SLOT, sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1', seasonSlotId },
  });
  /** A correction of a participant's own fact (participant-1 of league-1 unless named). */
  const atParticipant = <Fact extends AdminOverrideFactsOf<typeof AdminOverrideSubject.PARTICIPANT>>(fact: Fact, sportLeagueId = 'league-1', participantId = 'participant-1', id = 'override-1'): AdminOverrideRecord<Fact> => ({
    ...base, id, kind: AdminOverrideKind.CORRECTION, subjectId: participantId, fact,
    where: { subject: AdminOverrideSubject.PARTICIPANT, sportLeagueId, participantId },
  });
  /** A correction of the event's own fact. */
  const atEvent = <Fact extends AdminOverrideFactsOf<typeof AdminOverrideSubject.EVENT>>(fact: Fact, sportEventId = EVENT_ID): AdminOverrideRecord<Fact> => ({
    ...base, kind: AdminOverrideKind.CORRECTION, subjectId: sportEventId, fact,
    where: { subject: AdminOverrideSubject.EVENT, sportEventId, sportLeagueId: 'league-1' },
  });
  /** A correction of one of player-1's stats in Game 1 (points unless named). */
  const atStat = (stat: SportStat = SportStat.POINTS, overrides: Partial<Omit<AdminOverrideRecord, 'fact' | 'where'>> = {}): AdminOverrideRecord<typeof AdminOverrideFact.GAME_PLAYER_STAT> => ({
    ...base, kind: AdminOverrideKind.CORRECTION, subjectId: 'stat-row-1', ...overrides, fact: AdminOverrideFact.GAME_PLAYER_STAT,
    where: { subject: AdminOverrideSubject.GAME_PLAYER_STAT, sportEventId: EVENT_ID, gameId: gameOneId, participantId: 'player-1', stat },
  });
  /** An override of the Event Field row's tier in slot slot-1's set. */
  const atTier = (): AdminOverrideRecord<typeof AdminOverrideFact.SLOT_VALUATION_TIER> => ({
    ...base, subjectId: 'valuation-1', fact: AdminOverrideFact.SLOT_VALUATION_TIER,
    where: { subject: AdminOverrideSubject.SLOT_VALUATION, sportEventId: EVENT_ID, sportEventParticipantId: FIELD_ROW.id, seasonSlotId: 'slot-1', valuationId: 'valuation-1' },
  });
  return { accesses, atPoll, findWeekPolls, writeWeekPoll, atStat, findStats, writeStat, boxScoreProviderOf, atGameStatus, writeGameStatus, atSlot, findSlotStarts, writeSlotStart, atEvent, ownEvent, findEvents, writeEventFacts, seasonSyncOf, enqueueAll, eventsJob, atParticipant, writeFacts, findParticipants, findStandingsOfRows, findRoundGamesInSlots, writePlace, atSeason, findScheduleStates, writeByAdmin, atGame, atSide, atSideFinal, atFieldRow, atRound, findSideResults, correctRound, correctResult, match, updateMatch, applySync, saveSidePeriodScores, saveSideFinal, findScheduledGames, findResultsByGameIds, slotsOf, squaresOn, findByIds, writeNumberValue, writeStatus, requireEvent, event, atTier, findTierKeys, writeTierByHand, recalculateTier };
}

describe('a Game\'s kickoff, for the override actions', () => {
  it('reads Game 1\'s kickoff from its match with its precision, a later Game\'s none as null, and refuses a Game the event does not hold with 404', async () => {
    const { accesses, atGame } = setup();
    const kickoff = accesses[AdminOverrideFact.GAME_KICKOFF];

    expect((await kickoff.read(atGame())).value).toEqual({ at: KICKOFF, precision: StartPrecision.DATE_TIME });
    expect((await kickoff.read(atGame('game-2'))).value).toBeNull();
    await expect(kickoff.read(atGame('no-such-game'))).rejects.toMatchObject({ code: 'BRACKET_MATCH_NOT_FOUND' });
  });

  it('reads many overrides\' kickoffs by override id in one read of the Games they name, none read for no overrides, and fails on an override whose Game is gone, naming it', async () => {
    const { accesses, atGame, findScheduledGames } = setup();
    const kickoff = accesses[AdminOverrideFact.GAME_KICKOFF];

    const values = await kickoff.readValues([atGame(), atGame('game-2', { id: 'override-2' })]);

    expect([...values]).toEqual([['override-1', { at: KICKOFF, precision: StartPrecision.DATE_TIME }], ['override-2', null]]);
    expect(findScheduledGames.mock.calls).toEqual([[[atGame().where.gameId, 'game-2']]]);
    await expect(kickoff.readValues([])).resolves.toEqual(new Map());
    expect(findScheduledGames).toHaveBeenCalledTimes(1);
    await expect(kickoff.readValues([atGame('no-such-game')])).rejects.toThrow(/Override override-1 names Game no-such-game/);
  });

  it('clears Game 1\'s kickoff on its match and a later Game\'s on the Game itself, as the admin\'s write, and writes a kickoff back the same two ways', async () => {
    const { accesses, atGame, updateMatch, applySync } = setup();
    // A root admin writes an override through the admin routes.
    const kickoff = calledVia(accesses[AdminOverrideFact.GAME_KICKOFF], { write: viaAdmin() });

    await kickoff.write(atGame(), null, ADMIN, AT);
    await kickoff.write(atGame('game-2'), null, ADMIN, AT);
    await kickoff.write(atGame(), { at: KICKOFF, precision: StartPrecision.DATE_TIME }, ADMIN, AT);
    await kickoff.write(atGame('game-2'), { at: KICKOFF, precision: StartPrecision.DATE_TIME }, ADMIN, AT);

    expect(updateMatch.mock.calls.map(([match, edit]) => [match.sportEventId, matchPlaceOf(match), edit])).toEqual([
      [EVENT_ID, { roundNumber: 1, matchNumber: 1 }, { kickoff: { scheduled: null, source: ADMIN } }],
      [EVENT_ID, { roundNumber: 1, matchNumber: 1 }, { kickoff: { scheduled: { at: KICKOFF, precision: StartPrecision.DATE_TIME }, source: ADMIN } }],
    ]);
    expect(applySync.mock.calls.map(([sync]) => [sync.rescheduled, sync.enterableFacts])).toEqual([
      [[{ id: 'game-2', scheduledDate: null, scheduledDatePrecision: null }], { source: ADMIN, at: AT, overrideEffects: [] }],
      [[{ id: 'game-2', scheduledDate: KICKOFF, scheduledDatePrecision: StartPrecision.DATE_TIME }], { source: ADMIN, at: AT, overrideEffects: [] }],
    ]);
  });

  it('settles nothing again and waits on no event sync, since a kickoff is fill-only and comes with the league\'s slate', async () => {
    const { accesses, atGame } = setup();

    const settled = await accesses[AdminOverrideFact.GAME_KICKOFF].settledSlotsOf([atGame()]);

    expect([...settled]).toEqual([['override-1', null]]);
    expect(feedOf(accesses[AdminOverrideFact.GAME_KICKOFF])).toBeNull();
  });
});

describe('a side\'s period scores, for the override actions', () => {

  it('reads the side\'s periods of play without its shoot-out, and null for a side with none or a side the Game does not hold', async () => {
    const { accesses, atSide } = setup();
    const periods = accesses[AdminOverrideFact.GAME_PERIOD_SCORES];

    expect((await periods.read(atSide(1))).value).toEqual(QUARTERS);
    expect((await periods.read(atSide(2))).value).toBeNull();
    expect((await periods.read(atSide(9))).value).toBeNull();
  });

  it('reads many sides\' periods of play by override id in one read, each without its shoot-out and null for a side with none', async () => {
    const { accesses, atSide, findResultsByGameIds } = setup();

    const values = await accesses[AdminOverrideFact.GAME_PERIOD_SCORES].readValues([atSide(1), atSide(2, { id: 'override-2' })]);

    expect([...values]).toEqual([['override-1', QUARTERS], ['override-2', null]]);
    expect(findResultsByGameIds.mock.calls).toEqual([[[atSide(1).where.gameId, atSide(2).where.gameId]]]);
  });

  it('writes the side\'s whole set through the match results\' one-side write, an empty set for none, and fails for an override naming no side, which the database never holds', async () => {
    const { accesses, atSide, saveSidePeriodScores } = setup();
    const periods = accesses[AdminOverrideFact.GAME_PERIOD_SCORES];
    const one = atSide(1);

    await periods.write(one, QUARTERS, ADMIN, AT);
    await periods.write(one, null, ADMIN, AT);

    expect(saveSidePeriodScores.mock.calls).toEqual([[EVENT_ID, one.where.gameId, 1, QUARTERS, ADMIN], [EVENT_ID, one.where.gameId, 1, [], ADMIN]]);
  });

  it('writes the feed\'s scores a removed correction held out through the same one-side write, as the feed\'s (#3502)', async () => {
    const { accesses, atSide, saveSidePeriodScores } = setup();
    const one = atSide(1);

    await feedOf(accesses[AdminOverrideFact.GAME_PERIOD_SCORES])?.write(one, QUARTERS, FEED, AT);

    expect(saveSidePeriodScores.mock.calls).toEqual([[EVENT_ID, one.where.gameId, 1, QUARTERS, FEED]]);
  });

  it('answers the settled slot each side\'s write leaves behind by override id, a decided Game\'s slot where a COMPLETED squares contest was played on it, in one read of the Games, the squares contests and the slots, and waits on the scores sync', async () => {
    const { accesses, atSide, match, findScheduledGames, slotsOf, squaresOn } = setup();
    const gameTwo = atSide(1, { id: 'override-2' });

    const settled = await accesses[AdminOverrideFact.GAME_PERIOD_SCORES].settledSlotsOf([atSide(1), { ...gameTwo, where: { ...gameTwo.where, gameId: 'game-2' } }]);

    expect([...settled].map(([id, slot]) => [id, slot?.seasonSlotId ?? null])).toEqual([['override-1', match.slot.seasonSlotId], ['override-2', null]]);
    expect([findScheduledGames.mock.calls.length, squaresOn.mock.calls.length, slotsOf.mock.calls.length]).toEqual([1, 1, 1]);
    const periods = eventSyncReturn(feedOf(accesses[AdminOverrideFact.GAME_PERIOD_SCORES])?.returns);
    expect([periods.syncKinds, periods.sportEventIdOf(atSide(1))]).toEqual([[ProviderSyncKind.SCORES], EVENT_ID]);
  });
});

describe('an Event Field row\'s ranking, seed, odds and status, for the override actions (#3286)', () => {
  it('reads each number fact from the override\'s row, and null for a value the row does not hold', async () => {
    const { accesses, atFieldRow } = setup();

    expect((await accesses[AdminOverrideFact.FIELD_ROW_RANKING].read(atFieldRow(AdminOverrideFact.FIELD_ROW_RANKING))).value).toBe(3);
    expect((await accesses[AdminOverrideFact.FIELD_ROW_SEED].read(atFieldRow(AdminOverrideFact.FIELD_ROW_SEED))).value).toBe(2);
    expect((await accesses[AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN].read(atFieldRow(AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN))).value).toBe(12.5);
    expect((await accesses[AdminOverrideFact.FIELD_ROW_STATUS].read(atFieldRow(AdminOverrideFact.FIELD_ROW_STATUS))).value).toBe(SportEventParticipantStatus.WITHDRAWN);
  });

  it('reads many overrides\' values in one read of their rows, none for no overrides, and fails naming an override whose row is gone', async () => {
    const { accesses, atFieldRow, findByIds } = setup();
    const ranking = accesses[AdminOverrideFact.FIELD_ROW_RANKING];

    const values = await ranking.readValues([atFieldRow(AdminOverrideFact.FIELD_ROW_RANKING), atFieldRow(AdminOverrideFact.FIELD_ROW_RANKING, FIELD_ROW.id, { id: 'override-2' })]);

    expect([...values]).toEqual([['override-1', 3], ['override-2', 3]]);
    expect(findByIds).toHaveBeenCalledTimes(1);
    await expect(ranking.readValues([])).resolves.toEqual(new Map());
    expect(findByIds).toHaveBeenCalledTimes(1);
    await expect(ranking.readValues([atFieldRow(AdminOverrideFact.FIELD_ROW_RANKING, 'no-such-row')])).rejects.toThrow(/Override override-1 names field row no-such-row/);
  });

  it('writes a number fact, a cleared one too, through the field\'s one hand write of that column, and queues no sync for a fill\'s removal', async () => {
    const { accesses, atFieldRow, writeNumberValue } = setup();

    await accesses[AdminOverrideFact.FIELD_ROW_SEED].write(atFieldRow(AdminOverrideFact.FIELD_ROW_SEED), 4, ADMIN, AT);
    await accesses[AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN].write(atFieldRow(AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN), null, ADMIN, AT);

    expect(writeNumberValue.mock.calls).toEqual([[EVENT_ID, FIELD_ROW.id, 'seedNumber', 4, ADMIN, AT], [EVENT_ID, FIELD_ROW.id, 'oddsToWin', null, ADMIN, AT]]);
    expect([AdminOverrideFact.FIELD_ROW_RANKING, AdminOverrideFact.FIELD_ROW_SEED, AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN].map((fact) => accesses[fact].afterRemoval.kind)).toEqual(['CLEARS', 'CLEARS', 'CLEARS']);
  });

  it('writes a status back through the field\'s status write on the override\'s event, refuses to clear one, and waits on the field sync for a correction\'s removal', async () => {
    const { accesses, atFieldRow, writeStatus, requireEvent, event } = setup();
    const status = accesses[AdminOverrideFact.FIELD_ROW_STATUS];

    await status.write(atFieldRow(AdminOverrideFact.FIELD_ROW_STATUS), SportEventParticipantStatus.ACTIVE, ADMIN, AT);

    expect(requireEvent.mock.calls).toEqual([[EVENT_ID]]);
    expect(writeStatus.mock.calls).toEqual([[event, FIELD_ROW.id, SportEventParticipantStatus.ACTIVE, ADMIN, AT]]);
    await expect(status.write(atFieldRow(AdminOverrideFact.FIELD_ROW_STATUS), null, ADMIN, AT)).rejects.toThrow(/override-1 of a field row's status was asked to clear it/);
    const fieldSync = eventSyncReturn(feedOf(status)?.returns);
    expect([fieldSync.syncKinds, fieldSync.sportEventIdOf(atFieldRow(AdminOverrideFact.FIELD_ROW_STATUS))]).toEqual([[ProviderSyncKind.FIELD], EVENT_ID]);

    await feedOf(status)?.write(atFieldRow(AdminOverrideFact.FIELD_ROW_STATUS), SportEventParticipantStatus.WITHDRAWN, FEED, AT);

    expect(writeStatus.mock.calls[1]).toEqual([event, FIELD_ROW.id, SportEventParticipantStatus.WITHDRAWN, FEED, AT]);
  });
});

describe('the settled slot an override\'s read answers', () => {
  it('is the slot settledSlotsOf answers for the same override, each fact, read from the Game the read already holds and only when asked; a field row\'s fact settles nothing', async () => {
    const { accesses, atGame, atGameStatus, atSide, atSideFinal, atFieldRow, match, findScheduledGames, findResultsByGameIds } = setup();

    /** The read's settled slot and the batch's for the same override, and whether answering the read's read the Game again. */
    const agreement = async <Value, Fact extends AdminOverrideFact>(fact: Fact, access: AdminOverrideFactAccess<Value, Fact>, one: AdminOverrideRecord<Fact>) => {
      const state = await access.read(one);
      const reads = () => findScheduledGames.mock.calls.length + findResultsByGameIds.mock.calls.length;
      const readBefore = reads();
      const fromRead = await state.settledSlot();
      const readAgain = reads() > readBefore;
      return { fact, fromRead: fromRead?.seasonSlotId ?? null, fromBatch: (await access.settledSlotsOf([one])).get(one.id)?.seasonSlotId ?? null, gameReadAgain: readAgain };
    };

    const answers = [
      await agreement(AdminOverrideFact.GAME_PERIOD_SCORES, accesses[AdminOverrideFact.GAME_PERIOD_SCORES], atSide(1)),
      await agreement(AdminOverrideFact.GAME_SIDE_SCORE, accesses[AdminOverrideFact.GAME_SIDE_SCORE], atSideFinal(1)),
      await agreement(AdminOverrideFact.GAME_KICKOFF, accesses[AdminOverrideFact.GAME_KICKOFF], atGame()),
      await agreement(AdminOverrideFact.GAME_STATUS, accesses[AdminOverrideFact.GAME_STATUS], atGameStatus()),
      await agreement(AdminOverrideFact.FIELD_ROW_RANKING, accesses[AdminOverrideFact.FIELD_ROW_RANKING], atFieldRow(AdminOverrideFact.FIELD_ROW_RANKING)),
      await agreement(AdminOverrideFact.FIELD_ROW_SEED, accesses[AdminOverrideFact.FIELD_ROW_SEED], atFieldRow(AdminOverrideFact.FIELD_ROW_SEED)),
      await agreement(AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN, accesses[AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN], atFieldRow(AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN)),
      await agreement(AdminOverrideFact.FIELD_ROW_STATUS, accesses[AdminOverrideFact.FIELD_ROW_STATUS], atFieldRow(AdminOverrideFact.FIELD_ROW_STATUS)),
    ];

    const settles = (fact: AdminOverrideFact, slot: string | null) => ({ fact, fromRead: slot, fromBatch: slot, gameReadAgain: false });
    expect(answers).toEqual([
      settles(AdminOverrideFact.GAME_PERIOD_SCORES, match.slot.seasonSlotId),
      settles(AdminOverrideFact.GAME_SIDE_SCORE, match.slot.seasonSlotId),
      settles(AdminOverrideFact.GAME_KICKOFF, null),
      settles(AdminOverrideFact.GAME_STATUS, match.slot.seasonSlotId),
      settles(AdminOverrideFact.FIELD_ROW_RANKING, null),
      settles(AdminOverrideFact.FIELD_ROW_SEED, null),
      settles(AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN, null),
      settles(AdminOverrideFact.FIELD_ROW_STATUS, null),
    ]);
  });
});

describe('a Game\'s status, for the override actions (#3284)', () => {
  it('reads a Game\'s status as its match\'s, for each override by id in one read, and refuses a Game the event does not hold with 404', async () => {
    const { accesses, atGameStatus, match, findScheduledGames } = setup();
    const status = accesses[AdminOverrideFact.GAME_STATUS];

    const values = await status.readValues([atGameStatus(), atGameStatus(undefined, { id: 'override-2' })]);
    const gameReads = findScheduledGames.mock.calls.length;

    expect((await status.read(atGameStatus())).value).toBe(match.status);
    expect([...values]).toEqual([['override-1', match.status], ['override-2', match.status]]);
    expect(gameReads).toBe(1);
    await expect(status.read(atGameStatus('no-such-game'))).rejects.toMatchObject({ code: 'BRACKET_MATCH_NOT_FOUND' });
  });

  it('reads a field round\'s FIELD Game status beside the bracket\'s, asked for by its Game id, and settles by the round\'s slot (#3700)', async () => {
    const { accesses, atGameStatus, findScheduledGames, findRoundGamesInSlots } = setup();
    const status = accesses[AdminOverrideFact.GAME_STATUS];
    const round = atGameStatus('field-game-4', { id: 'override-round' });

    const values = await status.readValues([atGameStatus(), round]);
    const settled = await status.settledSlotsOf([round]);

    expect(values.get('override-round')).toBe(MatchStatus.CANCELLED);
    expect((await status.read(round)).value).toBe(MatchStatus.CANCELLED);
    expect(await (await status.read(round)).settledSlot()).toBeNull();
    expect([...settled]).toEqual([['override-round', null]]);
    expect(findScheduledGames.mock.calls[0]).toEqual([[atGameStatus().subjectId, 'field-game-4']]);
    expect(findRoundGamesInSlots.mock.calls[0]).toEqual([[atGameStatus().subjectId, 'field-game-4']]);
    expect(await status.readValues([])).toEqual(new Map());
  });

  it('writes a status back through the event\'s scoring family\'s status write, the admin\'s and the feed\'s held one alike, and refuses to clear one, since a Game always has a status', async () => {
    const { accesses, atGameStatus, writeGameStatus } = setup();
    const status = accesses[AdminOverrideFact.GAME_STATUS];
    const one = atGameStatus();

    await status.write(one, MatchStatus.SCHEDULED, ADMIN, AT);
    await feedOf(status)?.write(one, MatchStatus.CANCELLED, FEED, AT);

    expect(writeGameStatus.mock.calls).toEqual([[EVENT_ID, one.where.gameId, MatchStatus.SCHEDULED, ADMIN, AT], [EVENT_ID, one.where.gameId, MatchStatus.CANCELLED, FEED, AT]]);
    await expect(status.write(one, null, ADMIN, AT)).rejects.toThrow(/asked to clear it/);
  });

  it('ends the removal of a cancellation once it ended a squares contest on the game, read from the contest rows in one read, or once its slot settled; a game with neither keeps Remove', async () => {
    const { accesses, atGameStatus, squaresOn } = setup();
    const status = accesses[AdminOverrideFact.GAME_STATUS];
    const onGameTwo = atGameStatus('game-2', { id: 'override-2' });

    const ended = await status.removalsEndedOf([atGameStatus(), onGameTwo], new Map([['override-1', null], ['override-2', null]]));
    const settled = await status.removalsEndedOf([onGameTwo], new Map([['override-2', SETTLED_SLOT]]));

    expect([...ended]).toEqual(['override-1']);
    expect([...settled]).toEqual(['override-2']);
    expect(squaresOn.mock.calls[0]).toEqual([[atGameStatus().where.gameId, 'game-2'], [ContestStatus.COMPLETED]]);
  });

  it('comes back by the event\'s scores sync, which never moves a cancelled game back itself, so a removal first puts the game back on the schedule', () => {
    const { accesses, atGameStatus } = setup();
    const feed = feedOf(accesses[AdminOverrideFact.GAME_STATUS]);
    const returns = eventSyncReturn(feed?.returns);

    expect([returns.syncKinds, returns.sportEventIdOf(atGameStatus()), feed?.unstatedValue, feed?.syncLeavesCorrectedValue]).toEqual([[ProviderSyncKind.SCORES], EVENT_ID, MatchStatus.SCHEDULED, true]);
  });
});

describe('a side\'s final score, for the override actions (#3284)', () => {
  it('reads the side\'s final with its shoot-out kicks apart, and null for a side with no score yet or a side the Game does not hold', async () => {
    const { accesses, atSideFinal } = setup();
    const finals = accesses[AdminOverrideFact.GAME_SIDE_SCORE];
    const at = (sideNumber: number) => atSideFinal(sideNumber);

    expect((await finals.read(at(1))).value).toEqual({ score: 17, shootoutScore: 4 });
    expect((await finals.read(at(2))).value).toBeNull();
    expect((await finals.read(at(9))).value).toBeNull();
  });

  it('reads many sides\' finals by override id in one read', async () => {
    const { accesses, atSideFinal, findResultsByGameIds } = setup();

    const values = await accesses[AdminOverrideFact.GAME_SIDE_SCORE].readValues([atSideFinal(1), atSideFinal(2, { id: 'override-2' })]);

    expect([...values]).toEqual([['override-1', { score: 17, shootoutScore: 4 }], ['override-2', null]]);
    expect(findResultsByGameIds).toHaveBeenCalledTimes(1);
  });

  it('says correcting a final leaves the settled slot behind when its Game is the last one played of the series the tiebreakers were measured against, and not when a later Game was played (#4622)', async () => {
    const settledBy = async (played: number) => {
      const { accesses, atSideFinal, squaresOn } = setup(seriesBracket(played));
      // No squares contest was played on the Game, so only its slot's own contests can be left behind.
      squaresOn.mockResolvedValue([]);
      const finals = accesses[AdminOverrideFact.GAME_SIDE_SCORE];
      const override = atSideFinal(1);
      const fromRead = await (await finals.read(override)).settledSlot();
      const fromBatch = (await finals.settledSlotsOf([override])).get(override.id) ?? null;
      return [fromRead, fromBatch].map((slot) => slot?.status ?? null);
    };

    expect(await settledBy(1)).toEqual([SeasonSlotStatus.COMPLETED, SeasonSlotStatus.COMPLETED]);
    expect(await settledBy(2)).toEqual([null, null]);
  });

  it('writes the side\'s final through the match results\' one-side final write, null clearing it', async () => {
    const { accesses, atSideFinal, saveSideFinal } = setup();
    const finals = accesses[AdminOverrideFact.GAME_SIDE_SCORE];
    const one = atSideFinal(1);

    await finals.write(one, { score: 20, shootoutScore: null }, ADMIN, AT);
    await finals.write(one, null, ADMIN, AT);

    expect(saveSideFinal.mock.calls).toEqual([[EVENT_ID, one.where.gameId, 1, { score: 20, shootoutScore: null }, ADMIN], [EVENT_ID, one.where.gameId, 1, null, ADMIN]]);

    await feedOf(finals)?.write(one, { score: 17, shootoutScore: null }, FEED, AT);

    expect(saveSideFinal.mock.calls[2]).toEqual([EVENT_ID, one.where.gameId, 1, { score: 17, shootoutScore: null }, FEED]);
  });

  it('answers the settled slot each final\'s write leaves behind by override id, a decided single game\'s slot, and waits on the scores sync', async () => {
    const { accesses, atSideFinal, match } = setup();

    const settled = await accesses[AdminOverrideFact.GAME_SIDE_SCORE].settledSlotsOf([atSideFinal(1)]);

    expect([...settled].map(([id, slot]) => [id, slot?.seasonSlotId ?? null])).toEqual([['override-1', match.slot.seasonSlotId]]);
    const finals = eventSyncReturn(feedOf(accesses[AdminOverrideFact.GAME_SIDE_SCORE])?.returns);
    expect([finals.syncKinds, finals.sportEventIdOf(atSideFinal(1))]).toEqual([[ProviderSyncKind.SCORES], EVENT_ID]);
  });

  it('reads a hand-set tier from the valuation row by its key, writes it through the tier set\'s owner, refuses to clear it, and calculates the row again on removal (#3287)', async () => {
    const { accesses, atTier, findTierKeys, writeTierByHand, recalculateTier } = setup();
    const tier = accesses[AdminOverrideFact.SLOT_VALUATION_TIER];
    const onTier = atTier();

    expect((await tier.read(onTier)).value).toBe('TIER_2');
    expect(findTierKeys.mock.calls).toEqual([[['valuation-1']]]);
    await tier.write(onTier, 'TIER_1', ADMIN, AT);
    await expect(tier.write(onTier, null, ADMIN, AT)).rejects.toThrow(/override-1 of a calculated tier was asked to clear it/);
    expect(writeTierByHand.mock.calls).toEqual([[onTier.where, 'TIER_1']]);

    if (tier.afterRemoval.kind !== 'RECALCULATES') throw new Error('a tier is calculated again on removal');
    await tier.afterRemoval.recalculate(onTier, AT);

    expect(recalculateTier.mock.calls).toEqual([[onTier.where, AT]]);
  });

  it('reads many hand-set tiers in one read of their valuations, null for a row in no tier, and fails naming an override whose valuation is gone (#3287)', async () => {
    const { accesses, atTier, findTierKeys } = setup();
    const tier = accesses[AdminOverrideFact.SLOT_VALUATION_TIER];
    const onTier = atTier();
    findTierKeys.mockResolvedValueOnce([{ id: 'valuation-1', tierKey: null }]);

    await expect(tier.readValues([onTier])).resolves.toEqual(new Map([[onTier.id, null]]));
    findTierKeys.mockResolvedValueOnce([]);
    await expect(tier.readValues([onTier])).rejects.toThrow(`Override ${onTier.id} names valuation valuation-1, which does not exist.`);
    await expect(tier.settledSlotsOf([onTier])).resolves.toEqual(new Map([[onTier.id, null]]));
  });
});

describe('a player\'s box score stat, for the override actions (#3284)', () => {
  it('reads the player\'s stat from its Game\'s stat rows, and null for a stat the player has no row of', async () => {
    const { accesses, atStat } = setup();
    const stats = accesses[AdminOverrideFact.GAME_PLAYER_STAT];

    expect((await stats.read(atStat())).value).toBe(12);
    expect((await stats.read(atStat(SportStat.REBOUNDS))).value).toBeNull();
  });

  it('reads many stats by override id with one read of the stats named, and reads nothing for none', async () => {
    const { accesses, atStat, findStats } = setup();
    const stats = accesses[AdminOverrideFact.GAME_PLAYER_STAT];

    const values = await stats.readValues([atStat(), atStat(SportStat.ASSISTS, { id: 'override-2' })]);

    expect([...values]).toEqual([['override-1', 12], ['override-2', null]]);
    expect(findStats).toHaveBeenCalledTimes(1);
    await expect(stats.readValues([])).resolves.toEqual(new Map());
    expect(findStats).toHaveBeenCalledTimes(1);
  });

  it('answers the Game\'s own Season slot as the one a stat\'s write leaves settled, for one override and for many', async () => {
    const { accesses, atStat, match } = setup();
    const stats = accesses[AdminOverrideFact.GAME_PLAYER_STAT];

    const settled = await stats.settledSlotsOf([atStat()]);
    const read = await stats.read(atStat());

    expect([...settled].map(([id, slot]) => [id, slot?.seasonSlotId ?? null])).toEqual([['override-1', match.slot.seasonSlotId]]);
    expect((await read.settledSlot())?.seasonSlotId).toBe(match.slot.seasonSlotId);
  });

  it('writes the stat through the box score entry, null taking it away, and the feed\'s value back the same way after a correction\'s removal', async () => {
    const { accesses, atStat, writeStat } = setup();
    const stats = accesses[AdminOverrideFact.GAME_PLAYER_STAT];
    const one = atStat();

    await stats.write(one, 15, ADMIN, AT);
    await stats.write(one, null, ADMIN, AT);
    await feedOf(stats)?.write(one, 12, FEED, AT);

    expect(writeStat.mock.calls).toEqual([[one.where, 15, ADMIN], [one.where, null, ADMIN], [one.where, 12, FEED]]);
    expect(feedOf(stats)?.unstatedValue).toBeNull();
  });

  it('leaves a removed correction to the box score sync\'s next write, by the provider the event\'s league reads box scores from', async () => {
    const { accesses, atStat, boxScoreProviderOf } = setup();
    const returns = feedOf(accesses[AdminOverrideFact.GAME_PLAYER_STAT])?.returns;

    if (returns?.by !== AdminOverrideFeedReturn.NEXT_FEED_WRITE) throw new Error('A player\'s stat is written back by the box score sync\'s next write.');
    await expect(returns.selectedProviderOf(atStat())).resolves.toBe(ProviderCode.BALLDONTLIE);
    expect(boxScoreProviderOf).toHaveBeenCalledWith(EVENT_ID);
  });
});

describe('a golfer\'s round, for the override actions (#3284)', () => {
  it('reads the round\'s strokes, to par, holes thru and status together from its FIELD Game\'s side, and null for a side with no strokes yet', async () => {
    const { accesses, atRound } = setup();
    const rounds = accesses[AdminOverrideFact.STROKE_PLAY_ROUND];

    expect((await rounds.read(atRound(1))).value).toEqual({ strokes: 70, scoreToPar: -2, thru: 18, status: GameSideStatus.FINISHED });
    expect((await rounds.read(atRound(2))).value).toBeNull();
  });

  it('reads many rounds by override id in one read of their Games\' side results, and fails naming an override whose side has no result', async () => {
    const { accesses, atRound, findSideResults } = setup();
    const rounds = accesses[AdminOverrideFact.STROKE_PLAY_ROUND];

    const values = await rounds.readValues([atRound(1), atRound(2, { id: 'override-2' })]);

    expect([...values]).toEqual([['override-1', { strokes: 70, scoreToPar: -2, thru: 18, status: GameSideStatus.FINISHED }], ['override-2', null]]);
    expect(findSideResults.mock.calls).toEqual([[[{ gameId: FIELD_GAME_ID, sideNumber: 1 }, { gameId: FIELD_GAME_ID, sideNumber: 2 }]]]);
    await expect(rounds.readValues([atRound(9)])).rejects.toThrow('Override override-1 names side 9');
    // No overrides, no read: the two calls are the two reads above.
    await expect(rounds.readValues([])).resolves.toEqual(new Map());
    expect(findSideResults.mock.calls).toHaveLength(2);
  });

  it('writes a round back through the stroke-play results\' one round correction, clears a removed fill\'s round there with a null, and writes the feed\'s held round there as the feed\'s, or waits on the scores sync', async () => {
    const { accesses, atRound, correctRound } = setup();
    const rounds = accesses[AdminOverrideFact.STROKE_PLAY_ROUND];
    const round = { strokes: 71, scoreToPar: -1, thru: 18, status: GameSideStatus.FINISHED };

    await rounds.write(atRound(1), round, ADMIN, AT);
    await rounds.write(atRound(1), null, ADMIN, AT);
    await feedOf(rounds)?.write(atRound(1), round, FEED, AT);

    expect(correctRound.mock.calls).toEqual([
      [EVENT_ID, expect.objectContaining({ gameId: FIELD_GAME_ID, sideNumber: 1 }), round, ADMIN, AT],
      [EVENT_ID, expect.objectContaining({ gameId: FIELD_GAME_ID, sideNumber: 1 }), null, ADMIN, AT],
      [EVENT_ID, expect.objectContaining({ gameId: FIELD_GAME_ID, sideNumber: 1 }), round, FEED, AT],
    ]);
    expect(eventSyncReturn(feedOf(rounds)?.returns).syncKinds).toEqual([ProviderSyncKind.SCORES]);
  });

  it('answers the round\'s own Season slot as the settled slot a change leaves behind once it has COMPLETED, by the writers\' one rule, and none while another slot is the one completed', async () => {
    const { accesses, atRound, slotsOf } = setup();
    const rounds = accesses[AdminOverrideFact.STROKE_PLAY_ROUND];

    await expect(rounds.settledSlotsOf([atRound(1)])).resolves.toEqual(new Map([['override-1', null]]));
    slotsOf.mockResolvedValueOnce([{ ...SETTLED_SLOT, seasonSlotId: FIELD_SLOT_ID }]);
    await expect(rounds.settledSlotsOf([atRound(1)])).resolves.toEqual(new Map([['override-1', { ...SETTLED_SLOT, seasonSlotId: FIELD_SLOT_ID }]]));
    slotsOf.mockResolvedValueOnce([{ ...SETTLED_SLOT, seasonSlotId: FIELD_SLOT_ID }]);
    await expect((await rounds.read(atRound(1))).settledSlot()).resolves.toEqual({ ...SETTLED_SLOT, seasonSlotId: FIELD_SLOT_ID });
  });
});

describe('a runner\'s race result, for the override actions (#3284)', () => {
  const atRace = (sideNumber: number, overrides: Partial<Omit<AdminOverrideRecord, 'fact' | 'where'>> = {}) => ({ ...setup().atRound(sideNumber, overrides), fact: AdminOverrideFact.RACE_RESULT });

  it('reads the runner\'s status and place together from its FIELD Game\'s side, and null for a side with no result yet', async () => {
    const { accesses } = setup();
    const results = accesses[AdminOverrideFact.RACE_RESULT];

    expect((await results.read(atRace(1))).value).toEqual({ status: GameSideStatus.FINISHED, position: null });
    expect((await results.read(atRace(2))).value).toBeNull();
    await expect(results.readValues([atRace(1), atRace(2, { id: 'override-2' })])).resolves.toEqual(new Map([['override-1', { status: GameSideStatus.FINISHED, position: null }], ['override-2', null]]));
  });

  it('writes a result back through the race results\' one correction, clears a removed fill\'s result there with a null, and writes the feed\'s held result there as the feed\'s, or waits on the scores sync', async () => {
    const { accesses, correctResult } = setup();
    const results = accesses[AdminOverrideFact.RACE_RESULT];
    const third = { status: GameSideStatus.FINISHED, position: 3 };

    await results.write(atRace(1), third, ADMIN, AT);
    await results.write(atRace(1), null, ADMIN, AT);
    await feedOf(results)?.write(atRace(1), third, FEED, AT);

    expect(correctResult.mock.calls).toEqual([
      [EVENT_ID, expect.objectContaining({ gameId: FIELD_GAME_ID, sideNumber: 1 }), third, ADMIN, AT],
      [EVENT_ID, expect.objectContaining({ gameId: FIELD_GAME_ID, sideNumber: 1 }), null, ADMIN, AT],
      [EVENT_ID, expect.objectContaining({ gameId: FIELD_GAME_ID, sideNumber: 1 }), third, FEED, AT],
    ]);
    expect(eventSyncReturn(feedOf(results)?.returns).syncKinds).toEqual([ProviderSyncKind.SCORES]);
  });
});

describe('a field row\'s place, for the override actions (#3284)', () => {
  it('reads the place from the row\'s standing, the position with how it is shown, and null for a row with no standing yet', async () => {
    const { accesses, atFieldRow } = setup();
    const places = accesses[AdminOverrideFact.FIELD_ROW_PLACE];

    expect((await places.read(atFieldRow(AdminOverrideFact.FIELD_ROW_PLACE, 'field-row-1'))).value).toEqual({ position: 3, displayPosition: 'T3' });
    expect((await places.read(atFieldRow(AdminOverrideFact.FIELD_ROW_PLACE, 'field-row-2'))).value).toBeNull();
  });

  it('reads many places by override id in one read of their rows\' standings, and none for no overrides', async () => {
    const { accesses, atFieldRow, findStandingsOfRows } = setup();
    const places = accesses[AdminOverrideFact.FIELD_ROW_PLACE];

    const values = await places.readValues([atFieldRow(AdminOverrideFact.FIELD_ROW_PLACE, 'field-row-1'), atFieldRow(AdminOverrideFact.FIELD_ROW_PLACE, 'field-row-2', { id: 'override-2' })]);

    expect([...values]).toEqual([['override-1', { position: 3, displayPosition: 'T3' }], ['override-2', null]]);
    expect(findStandingsOfRows.mock.calls).toEqual([[['field-row-1', 'field-row-2']]]);
    await expect(places.readValues([])).resolves.toEqual(new Map());
    expect(findStandingsOfRows.mock.calls).toHaveLength(1);
  });

  it('writes a place back through the stroke-play results\' one place write, clears a removed fill\'s place there with a null, writes the feed\'s held place there as the feed\'s, and is unplaced when nothing is held', async () => {
    const { accesses, atFieldRow, writePlace } = setup();
    const places = accesses[AdminOverrideFact.FIELD_ROW_PLACE];
    const place: FieldRowPlace = { position: 2, displayPosition: '2' };
    const override = atFieldRow(AdminOverrideFact.FIELD_ROW_PLACE, 'field-row-1');

    await places.write(override, place, ADMIN, AT);
    await places.write(override, null, ADMIN, AT);
    await feedOf(places)?.write(override, place, FEED, AT);

    expect(writePlace.mock.calls).toEqual([
      [EVENT_ID, 'field-row-1', place, ADMIN, AT],
      [EVENT_ID, 'field-row-1', null, ADMIN, AT],
      [EVENT_ID, 'field-row-1', place, FEED, AT],
    ]);
    expect(eventSyncReturn(feedOf(places)?.returns).syncKinds).toEqual([ProviderSyncKind.SCORES]);
    expect(feedOf(places)?.unstatedValue).toBeNull();
  });

  it('answers no settled slot for a place, from one override or many: an event\'s place settles no contest', async () => {
    const { accesses, atFieldRow } = setup();
    const places = accesses[AdminOverrideFact.FIELD_ROW_PLACE];
    const override = atFieldRow(AdminOverrideFact.FIELD_ROW_PLACE, 'field-row-1');

    await expect(places.settledSlotsOf([override])).resolves.toEqual(new Map([['override-1', null]]));
    await expect((await places.read(override)).settledSlot()).resolves.toBeNull();
  });
});

describe('a Season\'s stated schedule, for the override actions (#2644)', () => {
  it('reads the Season\'s schedule state, and null for a Season with none stated', async () => {
    const { accesses, atSeason } = setup();
    const schedule = accesses[AdminOverrideFact.SEASON_SCHEDULE_STATE];

    expect((await schedule.read(atSeason())).value).toBe(SeasonScheduleState.COMPLETE);
    expect((await schedule.read(atSeason('season-2'))).value).toBeNull();
  });

  it('reads many Seasons\' states by override id in one read, and none for no overrides', async () => {
    const { accesses, atSeason, findScheduleStates } = setup();

    const values = await accesses[AdminOverrideFact.SEASON_SCHEDULE_STATE].readValues([atSeason(), atSeason('season-2', { id: 'override-2' })]);

    expect([...values]).toEqual([['override-1', SeasonScheduleState.COMPLETE], ['override-2', null]]);
    expect(findScheduleStates.mock.calls).toEqual([[['season-1', 'season-2']]]);
  });

  it('writes the state, a cleared one too, through the Season schedule\'s one admin write, settles nothing and queues no sync for a fill\'s removal', async () => {
    const { accesses, atSeason, writeByAdmin } = setup();
    const schedule = accesses[AdminOverrideFact.SEASON_SCHEDULE_STATE];

    await schedule.write(atSeason(), null, ADMIN, AT);
    await schedule.write(atSeason(), SeasonScheduleState.COMPLETE, ADMIN, AT);

    const where = { subject: AdminOverrideSubject.SEASON, sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1' };
    expect(writeByAdmin.mock.calls).toEqual([[where, null, ADMIN, AT], [where, SeasonScheduleState.COMPLETE, ADMIN, AT]]);
    expect([...(await schedule.settledSlotsOf([atSeason()]))]).toEqual([['override-1', null]]);
    expect(schedule.afterRemoval.kind).toBe('CLEARS');
  });
});

describe('a week\'s poll, for the override actions (#3898)', () => {
  it('reads the week\'s poll, null for a week with none, many weeks by override id in one read', async () => {
    const { accesses, atPoll, findWeekPolls } = setup();
    const poll = accesses[AdminOverrideFact.WEEK_POLL];

    expect((await poll.read(atPoll())).value).toEqual([{ participantId: 'team-a', rank: 1 }, { participantId: 'team-b', rank: 2 }]);
    findWeekPolls.mockClear();
    const values = await poll.readValues([atPoll(), atPoll('slot-2', { id: 'override-2' })]);

    expect([...values].map(([id, value]) => [id, value === null ? null : value.length])).toEqual([['override-1', 2], ['override-2', null]]);
    expect(findWeekPolls.mock.calls).toEqual([[['slot-1', 'slot-2']]]);
  });

  it('writes the poll and clears it through the poll fill\'s one admin write, settles nothing, and clears on removal, naming the week\'s contests', async () => {
    const { accesses, atPoll, writeWeekPoll } = setup();
    const poll = accesses[AdminOverrideFact.WEEK_POLL];

    await poll.write(atPoll(), null, ADMIN, AT);

    expect(writeWeekPoll.mock.calls).toEqual([[atPoll().where, null]]);
    expect([...(await poll.settledSlotsOf([atPoll()]))]).toEqual([['override-1', null]]);
    expect(poll.afterRemoval).toMatchObject({ kind: 'CLEARS' });
    // Remove's confirm names the contests on the week, through the poll fill's one count.
    expect(poll.afterRemoval.kind === 'CLEARS' ? await poll.afterRemoval.contestCountOf?.(atPoll()) : undefined).toBe(2);
  });

  it('ends a poll fill\'s removal once a ranked contest on its week has locked or been entered, and on no other week', async () => {
    const { accesses, atPoll } = setup();

    const ended = await accesses[AdminOverrideFact.WEEK_POLL].removalsEndedOf([atPoll(), atPoll('slot-entered', { id: 'override-2' })], new Map());

    expect([...ended]).toEqual(['override-2']);
  });
});

describe('a Season slot\'s start, for the override actions (#3498)', () => {
  it('reads the slot\'s start with its precision, null for a slot not found, and many slots\' starts by override id in one read', async () => {
    const { accesses, atSlot, findSlotStarts } = setup();
    const start = accesses[AdminOverrideFact.SEASON_SLOT_START];

    expect((await start.read(atSlot())).value).toEqual(SLOT_START);
    expect((await start.read(atSlot('slot-2'))).value).toBeNull();
    findSlotStarts.mockClear();
    const values = await start.readValues([atSlot(), atSlot('slot-2', { id: 'override-2' })]);

    expect([...values]).toEqual([['override-1', SLOT_START], ['override-2', null]]);
    expect(findSlotStarts.mock.calls).toEqual([[['slot-1', 'slot-2']]]);
  });

  it('writes the start, a cleared one too, through the slot start\'s one admin write, settles nothing and has no feed to sync on removal', async () => {
    const { accesses, atSlot, writeSlotStart } = setup();
    const start = accesses[AdminOverrideFact.SEASON_SLOT_START];

    await start.write(atSlot(), null, ADMIN, AT);
    await start.write(atSlot(), SLOT_START, ADMIN, AT);

    const where = { subject: AdminOverrideSubject.SEASON_SLOT, sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1', seasonSlotId: 'slot-1' };
    expect(writeSlotStart.mock.calls).toEqual([[where, null, ADMIN, AT], [where, SLOT_START, ADMIN, AT]]);
    expect([...(await start.settledSlotsOf([atSlot()]))]).toEqual([['override-1', null]]);
    expect(await (await start.read(atSlot())).settledSlot()).toBeNull();
    expect(start.afterRemoval).toEqual({ kind: 'CLEARS' });
  });
});

describe('a participant\'s own facts (#3285)', () => {
  it('declare that their feed value comes back by the feed\'s next write, read by the provider the league selects for a sync that writes participants, and none where the league selects none', async () => {
    const { accesses, atParticipant } = setup();
    const returns = feedOf(accesses[AdminOverrideFact.PARTICIPANT_NAME])?.returns;

    if (returns?.by !== AdminOverrideFeedReturn.NEXT_FEED_WRITE) throw new Error('A participant\'s name is written back by the feed\'s next write.');
    await expect(returns.selectedProviderOf(atParticipant(AdminOverrideFact.PARTICIPANT_NAME))).resolves.toBe(ProviderCode.BALLDONTLIE);
    await expect(returns.selectedProviderOf(atParticipant(AdminOverrideFact.PARTICIPANT_NAME, 'league-unsynced'))).resolves.toBeNull();
  });

  it('write the feed\'s held name back through the participants\' one writer, as the feed\'s, and refuse to clear a name or a status', async () => {
    const { accesses, atParticipant, writeFacts } = setup();
    const name = { name: 'Ludvig Aberg', firstName: 'Ludvig', lastName: 'Aberg' };

    await feedOf(accesses[AdminOverrideFact.PARTICIPANT_NAME])?.write(atParticipant(AdminOverrideFact.PARTICIPANT_NAME), name, FEED, AT);

    expect(writeFacts.mock.calls).toEqual([['participant-1', name, FEED, AT]]);
    await expect(accesses[AdminOverrideFact.PARTICIPANT_NAME].write(atParticipant(AdminOverrideFact.PARTICIPANT_NAME), null, ADMIN, AT)).rejects.toThrow(/participant's name was asked to clear it/);
    await expect(accesses[AdminOverrideFact.PARTICIPANT_STATUS].write(atParticipant(AdminOverrideFact.PARTICIPANT_STATUS), null, ADMIN, AT)).rejects.toThrow(/participant's status was asked to clear it/);
  });

  it('read each fact from the participant\'s own row, many in one read and one alone, settle nothing, and fail an override whose participant is gone', async () => {
    const { accesses, atParticipant, findParticipants } = setup();
    const NAME = AdminOverrideFact.PARTICIPANT_NAME;
    const NATIONALITY = AdminOverrideFact.PARTICIPANT_NATIONALITY;
    const STATUS = AdminOverrideFact.PARTICIPANT_STATUS;

    const names = await accesses[NAME].readValues([atParticipant(NAME)]);
    const one = await accesses[NATIONALITY].read(atParticipant(NATIONALITY));
    const statuses = await accesses[STATUS].readValues([atParticipant(STATUS)]);

    expect([[...names], one.value, [...statuses], await one.settledSlot()]).toEqual([
      [['override-1', { name: 'Nicolai Højgaard', firstName: 'Nicolai', lastName: 'Højgaard' }]],
      'DEN',
      [['override-1', ParticipantStatus.INACTIVE]],
      null,
    ]);
    expect([...(await accesses[NAME].settledSlotsOf([atParticipant(NAME)]))]).toEqual([['override-1', null]]);
    expect([...(await accesses[NAME].readValues([]))]).toEqual([]);
    expect(findParticipants).toHaveBeenCalledTimes(3);
    await expect(accesses[STATUS].readValues([atParticipant(STATUS, 'league-1', 'participant-gone', 'override-2')])).rejects.toThrow(/override-2 names participant participant-gone, which does not exist/);
  });

  it('write an admin\'s nationality, a cleared one too, and status as the columns they set, through the participants\' one writer', async () => {
    const { accesses, atParticipant, writeFacts } = setup();

    await accesses[AdminOverrideFact.PARTICIPANT_NATIONALITY].write(atParticipant(AdminOverrideFact.PARTICIPANT_NATIONALITY), 'SWE', ADMIN, AT);
    await accesses[AdminOverrideFact.PARTICIPANT_NATIONALITY].write(atParticipant(AdminOverrideFact.PARTICIPANT_NATIONALITY), null, ADMIN, AT);
    await accesses[AdminOverrideFact.PARTICIPANT_STATUS].write(atParticipant(AdminOverrideFact.PARTICIPANT_STATUS), ParticipantStatus.RETIRED, ADMIN, AT);

    expect(writeFacts.mock.calls).toEqual([
      ['participant-1', { nationality: 'SWE' }, ADMIN, AT],
      ['participant-1', { nationality: null }, ADMIN, AT],
      ['participant-1', { status: ParticipantStatus.RETIRED }, ADMIN, AT],
    ]);
  });
});

describe('an event\'s own name, venue and location (#3285, #3710)', () => {
  it('read each from the event\'s own row, many in one read and one alone, settle nothing, and fail an override whose event is gone', async () => {
    const { accesses, atEvent, findEvents } = setup();

    const names = await accesses[AdminOverrideFact.EVENT_NAME].readValues([atEvent(AdminOverrideFact.EVENT_NAME)]);
    const venue = await accesses[AdminOverrideFact.EVENT_VENUE].read(atEvent(AdminOverrideFact.EVENT_VENUE));

    expect([[...names], venue.value, await venue.settledSlot()]).toEqual([[['override-1', 'The 153rd Open']], 'Royal Troon', null]);
    expect([...(await accesses[AdminOverrideFact.EVENT_NAME].settledSlotsOf([atEvent(AdminOverrideFact.EVENT_NAME)]))]).toEqual([['override-1', null]]);
    expect([...(await accesses[AdminOverrideFact.EVENT_VENUE].readValues([]))]).toEqual([]);
    expect(findEvents).toHaveBeenCalledTimes(2);
    await expect(accesses[AdminOverrideFact.EVENT_VENUE].readValues([atEvent(AdminOverrideFact.EVENT_VENUE, 'event-gone')])).rejects.toThrow(/names sport event event-gone, which does not exist/);
  });

  it('write a value, the feed\'s held one as the feed\'s, through the event\'s one writer of them; a fill\'s venue or location clears, and a name never does', async () => {
    const { accesses, atEvent, writeEventFacts } = setup();

    await accesses[AdminOverrideFact.EVENT_NAME].write(atEvent(AdminOverrideFact.EVENT_NAME), 'The Open', ADMIN, AT);
    await feedOf(accesses[AdminOverrideFact.EVENT_VENUE])?.write(atEvent(AdminOverrideFact.EVENT_VENUE), 'Royal Portrush', FEED, AT);
    await accesses[AdminOverrideFact.EVENT_VENUE].write(atEvent(AdminOverrideFact.EVENT_VENUE), null, ADMIN, AT);
    await feedOf(accesses[AdminOverrideFact.EVENT_LOCATION])?.write(atEvent(AdminOverrideFact.EVENT_LOCATION), 'Portrush, Northern Ireland', FEED, AT);
    await accesses[AdminOverrideFact.EVENT_LOCATION].write(atEvent(AdminOverrideFact.EVENT_LOCATION), null, ADMIN, AT);

    expect(writeEventFacts.mock.calls).toEqual([
      [EVENT_ID, { name: 'The Open' }, ADMIN, AT],
      [EVENT_ID, { venue: 'Royal Portrush' }, FEED, AT],
      [EVENT_ID, { venue: null }, ADMIN, AT],
      [EVENT_ID, { location: 'Portrush, Northern Ireland' }, FEED, AT],
      [EVENT_ID, { location: null }, ADMIN, AT],
    ]);
    await expect(accesses[AdminOverrideFact.EVENT_NAME].write(atEvent(AdminOverrideFact.EVENT_NAME), null, ADMIN, AT)).rejects.toThrow(/event's name was asked to clear it/);
  });

  it('declare that the feed\'s value comes back by the league\'s events sync of the event\'s Season, which runs while its provider has an id for the Season, and queue that sync\'s job', async () => {
    const { accesses, atEvent, ownEvent, seasonSyncOf, enqueueAll, eventsJob } = setup();
    const returns = feedOf(accesses[AdminOverrideFact.EVENT_VENUE])?.returns;
    if (returns?.by !== AdminOverrideFeedReturn.LEAGUE_EVENTS_SYNC) throw new Error('An event\'s venue is written back by its league\'s events sync.');

    await expect(returns.syncOf(atEvent(AdminOverrideFact.EVENT_VENUE))).resolves.toEqual({ providerCode: ProviderCode.BALLDONTLIE, runs: true });
    ownEvent.sportLeagueSeasonId = 'season-unmapped';
    await expect(returns.syncOf(atEvent(AdminOverrideFact.EVENT_VENUE))).resolves.toEqual({ providerCode: ProviderCode.BALLDONTLIE, runs: false });
    await expect(returns.queueSync(atEvent(AdminOverrideFact.EVENT_VENUE), { userId: 'admin-1' })).rejects.toThrow(/has no events sync to queue/);
    ownEvent.sportLeagueSeasonId = 'season-1';
    await returns.queueSync(atEvent(AdminOverrideFact.EVENT_VENUE), { userId: 'admin-1' });

    expect(seasonSyncOf.mock.calls.at(-1)).toEqual(['league-1', 'season-1']);
    expect(enqueueAll.mock.calls).toEqual([[[eventsJob]]]);
    ownEvent.sportLeagueId = 'league-unsynced';
    await expect(returns.syncOf(atEvent(AdminOverrideFact.EVENT_VENUE))).resolves.toBeNull();
  });
});
