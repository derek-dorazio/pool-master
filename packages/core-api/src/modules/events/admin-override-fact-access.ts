/**
 * Where each fact a root admin may override lives, for the override actions (#3281, #3286): each
 * fact's value read from its owner's rows and written through the fact's own owner writer, the one
 * the admin's entry uses. A kickoff through `writeAdminGameKickoff`, a side's period scores and its
 * final score through the match results' one-side writes, a field row's ranking, seed, odds and status through the
 * field's hand writes, a golfer's event place through the stroke-play standings writer (#3284), a Season's schedule state through its owner (#2644), a participant's name,
 * nationality and status through the participants' one writer of them (#3285), a Game's status
 * through the match results' status write (#3284). The reads (what each fact holds, and the settled slot a change leaves behind)
 * are built from the repositories alone, for the Findings page's offered actions too (#3349).
 * Built once, in the composition root.
 */
import type { RoundCallOffOwner, RoundCallOffOwners } from '../scoring-families/round-call-off';
import type {
  FieldGameRepository,
  FieldSideResult,
  GamePlayerStatRepository,
  SportLeagueParticipantRepository,
  WeekPollReader,
  ContestRepository,
  EventSlotState,
  SportEventParticipantRepository,
  SportEventFactValues,
  SportEventRepository,
  SportLeagueSeasonRepository,
  SportEventSlotParticipantValuationRepository,
  SportEventRow,
} from '@poolmaster/shared/db';
import {
  CodedError,
  AdminOverrideFact,
  atMostOne,
  ContestStatus,
  gameKickoffWithPrecisionOf,
  isDecidedTiebreakerSeries,
  seriesGameStateOf,
  ProviderSyncKind,
  MATCH_INITIAL_STATUS,
  SPORT_EVENT_PARTICIPANT_UNSTATED_STATUS,
  syncProviderOf,
  type AdminOverrideFactsOf,
  type AdminOverrideRecord,
  type AdminOverrideSubject,
  type FactSource,
  type GameResult,
  type MatchStatus,
  type NamedScheduledGame,
  type SeriesGameState,
  type SportLeagueParticipant,
  type SportEventParticipant,
  type SportEventRoundMatchStructure,
} from '@poolmaster/shared/domain';
import {
  AdminOverrideFeedReturn,
  type AdminOverrideFactAccess,
  type AdminOverrideFactAccesses,
  type AdminOverrideFactReads,
  type AdminOverrideFactReadsByFact,
  type AdminOverrideWhere,
} from '../admin-overrides/admin-override-actions';
import type { SportEventParticipantService } from './sport-event-participant-service';
import type { SportEventTierService } from './sport-event-tier-service';
import type { FieldRowNumberColumn } from './field-row-facts';
import {
  gameStatusChangeOf,
  sideFinalChangeOf,
  sidePeriodScoresChangeOf,
  type MatchResultService,
} from '../scoring-families/head-to-head/match-result-service';
import { settledSlotsOf, type ResultChange, type SettledSlotCorrectionsDeps } from '../scoring-families/settled-slot-corrections';
import { writeAdminGameKickoff, type GameKickoffWriterDeps } from './game-kickoff-writer';
import { ADMIN_OVERRIDE_FACT_POLICIES, sideFinalScoreOf, sidePeriodScoresOf, type FieldRowPlace } from '../admin-overrides/fact-policies';
import { fieldRowPlaceOf, strokePlayRoundOf, type StrokePlayResultService } from '../scoring-families/stroke-play/stroke-play-result-service';
import { raceResultOfSide, type RaceResultService } from '../scoring-families/finish-position/race-result-service';
import type { SeasonScheduleStateService } from '../sport-catalog/season-schedule-state-service';
import type { SeasonSlotStartService } from './season-slot-start-service';
import type { WeekPollFillService } from './week-poll-fill-service';
import type { Clock } from '../../core/clock';
import type { ParticipantFactEntries } from '../participants/participant-fact-entries';
import { participantNameOf } from '../participants/participant-fact-overrides';
import type { EventFactEntries } from './event-fact-entries';
import type { LeagueEventsSync } from './league-events-sync';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import type { BoxScoreStatEntry } from './box-score-stat-entry';
import type { EventGamesReads } from './event-games-reader';
import type { GameResultsReads } from './game-results-reader';
import type { SportLeagueSyncReads } from '../sport-catalog/sport-league-sync-reader';

/** What the facts' reads need: the Games, the field rows, and the slots and squares contests a change leaves settled. Repositories and the event reads over them. */
export interface AdminOverrideFactReadDeps extends Pick<SettledSlotCorrectionsDeps, 'slots' | 'contests'> {
  /** The kickoff, status and slot of the Games the overrides name, many in one read. */
  eventGames: Pick<EventGamesReads, 'scheduledGames'>;
  /** The scores and period scores of the Games the overrides name, many in one read. */
  gameResults: Pick<GameResultsReads, 'gameResults' | 'resultsOfMatches'>;
  /** A field row's facts are read from its row, many in one read. */
  fieldRows: Pick<SportEventParticipantRepository, 'findByIds'>;
  /** A golfer's round is read from its side result in the round's FIELD Game, and a field row's place from its standing, many in one read. */
  fieldGames: Pick<FieldGameRepository, 'findSideResults' | 'findStandingsOfRows' | 'findRoundGamesInSlots'>;
  /** A Season's own facts (whether its schedule is complete, #2644) are read from its row, many in one read. */
  seasons: Pick<SportLeagueSeasonRepository, 'findScheduleStates' | 'findSlotStarts'>;
  /** A participant's own facts (its name, nationality and status, #3285) are read from its row, many in one read. */
  participants: Pick<SportLeagueParticipantRepository, 'findByIds'>;
  /** A tier is read from the row's valuation, many in one read (#3287). */
  valuations: Pick<SportEventSlotParticipantValuationRepository, 'findTierKeys'>;
  /** An event's own facts (its name, venue and location, #3285, #3710) are read from its row, many in one read. */
  events: Pick<SportEventRepository, 'findRowsByIds' | 'findScoringFamily'>;
  /** A player's box score stats (#3284) are read from their Games' stat rows, many Games in one read. */
  boxScores: Pick<GamePlayerStatRepository, 'findStats'>;
  /** A week's poll (#3898) is read from its rank rows, many weeks in one read. */
  polls: Pick<WeekPollReader, 'findWeekPolls'>;
  /** The weeks whose ranked contests have locked or been entered (#3898), asked of the contests owner, many weeks in one read. */
  rankedContests: Pick<ContestRepository, 'findRankedWeeksPastRemoval'>;
  /** The clock a ranked contest's lock is judged by: a week's poll fill is removed only before it. */
  now: Clock;
}

export interface AdminOverrideFactAccessDeps extends GameKickoffWriterDeps, AdminOverrideFactReadDeps {
  results: Pick<MatchResultService, 'saveSidePeriodScores' | 'saveSideFinal'>;
  /**
   * A Game's status is written through its event's scoring family's one writer of it (#3700,
   * `RoundCallOffOwner.writeGameStatus`): a head-to-head game's, or a stroke-play round's FIELD Game's.
   */
  gameStatusOwners: RoundCallOffOwners;
  /** A golfer's round is written through the stroke-play results' own correction. */
  strokePlay: Pick<StrokePlayResultService, 'correctRound' | 'writePlace'>;
  /** A runner's race result is written through the race results' own correction (#3284). */
  raceResults: Pick<RaceResultService, 'correctResult'>;
  /** A field row's facts are written through the field's hand writes. */
  field: Pick<SportEventParticipantService, 'writeNumberValue' | 'writeStatus' | 'requireEvent'>;
  /** A Season's schedule state is written through its one owner (#2644). */
  seasonSchedule: Pick<SeasonScheduleStateService, 'writeByAdmin'>;
  /** A Season slot's start is written through its one owner (#3498). */
  seasonSlotStarts: Pick<SeasonSlotStartService, 'writeByAdmin'>;
  /** A week's poll is written and cleared through its one fill owner (#3898). */
  weekPollFills: Pick<WeekPollFillService, 'writeByAdmin' | 'contestCountOf'>;
  /** A participant's own facts are written through their one writer (#3285). */
  participantFacts: Pick<ParticipantFactEntries, 'writeFacts'>;
  /** A player's box score stat is written through the box score writer, as a root admin's entry is (#3284). */
  boxScoreStats: Pick<BoxScoreStatEntry, 'writeStat' | 'boxScoreProviderOf'>;
  /** Which provider a participant's league reads for each sync that writes its facts: whose value the feed's next write is (#3285). */
  sportLeagues: Pick<SportLeagueSyncReads, 'findSyncProvidersOf'>;
  /** A tier is written through the tier set's owner, and calculated again by it (#3287). */
  tiering: Pick<SportEventTierService, 'writeTierByHand' | 'recalculateTier'>;
  /** An event's own name, venue and location are written through their one writer (#3285, #3710). */
  eventFacts: Pick<EventFactEntries, 'writeFacts'>;
  /** The league's events sync of an event's Season: what a removed correction of an event's own fact queues (#3285). */
  leagueEventsSync: Pick<LeagueEventsSync, 'seasonSyncOf'>;
  jobs: Pick<BackgroundJobQueue, 'enqueueAll'>;
}

/**
 * The writer of a Game's status for the event's scoring family (#3700). A family that declares none
 * has no Game status a root admin enters, so an override of one there is a broken read.
 */
async function gameStatusOwnerOf(deps: Pick<AdminOverrideFactAccessDeps, 'events' | 'gameStatusOwners'>, sportEventId: string): Promise<RoundCallOffOwner> {
  const event = await deps.events.findScoringFamily(sportEventId);
  if (event === null) throw new CodedError('EVENT_NOT_FOUND', `Sport event ${sportEventId} was not found.`);
  const owner = deps.gameStatusOwners[event.scoringFamily];
  if (owner === null) throw new Error(`Sport event ${sportEventId}'s scoring family ${event.scoringFamily} writes no Game status, yet an override of one stands on it.`);
  return owner;
}

/** An override of a Game's status (#3700): of a bracket's Game, or of a field round's FIELD Game. */
type GameStatusWhere = AdminOverrideWhere<typeof AdminOverrideFact.GAME_STATUS>;

/** A Game's status with the slot it is played in and the change a write to it is: what an override of the status reads. */
interface GameStatusOfOverride {
  status: MatchStatus;
  seasonSlotId: string;
  change: ResultChange;
}

/**
 * Each status override's Game, read by its id where Games are held: a bracket's Games and a field's round
 * Games, which between them hold every Game once, in two reads however many overrides. A bracket
 * Game's status is its match's (a single game's status is its match's, which its Game 1 takes with
 * it); a field round's status settles its slot and changes no Game's periods. An override's Game
 * goes only with the override, so a miss is a broken row.
 */
async function gameStatusesOf(deps: Pick<AdminOverrideFactReadDeps, 'eventGames' | 'fieldGames'>, overrides: readonly GameStatusWhere[]): Promise<ReadonlyMap<string, GameStatusOfOverride>> {
  if (overrides.length === 0) return new Map();
  const gameIds = overrides.map(({ where }) => where.gameId);
  const [bracketGames, roundGames] = await Promise.all([deps.eventGames.scheduledGames(gameIds), deps.fieldGames.findRoundGamesInSlots(gameIds)]);
  const byGame = new Map<string, GameStatusOfOverride>([
    ...bracketGames.map(({ match, game }) => [game.id, { status: match.status, seasonSlotId: match.slot.seasonSlotId, change: gameStatusChangeOf(match, game) }] as const),
    ...roundGames.map(({ sportEventId, gameId, status, seasonSlotId }) => [gameId, { status, seasonSlotId, change: { sportEventId, seasonSlotIds: [seasonSlotId], changedGames: [] } }] as const),
  ]);
  return new Map(overrides.map((override) => {
    const found = byGame.get(override.where.gameId);
    if (found === undefined) throw new CodedError('BRACKET_MATCH_NOT_FOUND', `Sport event ${override.where.sportEventId} has no Game ${override.where.gameId}.`);
    return [override.id, found] as const;
  }));
}

/** The settled slot a change to each status override's Game leaves behind, by override id (null for none): the one settled rule. */
async function settledSlotsOfStatuses(deps: AdminOverrideFactReadDeps, overrides: readonly GameStatusWhere[]): Promise<ReadonlyMap<string, EventSlotState | null>> {
  const found = [...(await gameStatusesOf(deps, overrides)).entries()];
  const settled = await settledSlotsOf(deps, found.map(([, { change }]) => change));
  return new Map(found.map(([id, { seasonSlotId }], index) => [id, settled[index]?.find((slot) => slot.seasonSlotId === seasonSlotId) ?? null] as const));
}

/** An override of a fact of a Game, or of a side of one: what its Game is read by. */
type GameFact = AdminOverrideFactsOf<typeof AdminOverrideSubject.GAME | typeof AdminOverrideSubject.GAME_SIDE | typeof AdminOverrideSubject.GAME_PLAYER_STAT>;
type GameWhere = AdminOverrideWhere<GameFact>;

/**
 * Each override with the Game it names, read by the Games' ids in one read (`read`: as they are
 * scheduled, or with their results, whichever its fact is). An override's Game goes only with the
 * override, so a miss is a broken row, which fails the read rather than answering for every
 * override it reads.
 */
async function gamesOf<Where extends GameWhere, Game extends { game: { id: string } }>(read: (gameIds: readonly string[]) => Promise<Game[]>, overrides: readonly Where[]): Promise<{ override: Where; found: Game }[]> {
  if (overrides.length === 0) return [];
  const gameById = new Map((await read(overrides.map(({ where }) => where.gameId))).map((each) => [each.game.id, each] as const));
  return overrides.map((override) => {
    const found = gameById.get(override.where.gameId);
    if (found === undefined) throw new Error(`Override ${override.id} names Game ${override.where.gameId}, which sport event ${override.where.sportEventId} does not hold.`);
    return { override, found };
  });
}

/** The one override's Game as it is scheduled; 404 where it is gone, as an action on an override answers. */
async function scheduledGameOf(deps: Pick<AdminOverrideFactReadDeps, 'eventGames'>, override: AdminOverrideRecord<GameFact>): Promise<NamedScheduledGame> {
  return requireGameOf(atMostOne(await deps.eventGames.scheduledGames([override.where.gameId]), 'an override\'s Game'), override);
}

/** The one override's Game with its results; 404 where it is gone, as an action on an override answers. */
async function gameResultOf(deps: Pick<AdminOverrideFactReadDeps, 'gameResults'>, override: AdminOverrideRecord<GameFact>): Promise<GameResult> {
  return requireGameOf(atMostOne(await deps.gameResults.gameResults([override.where.gameId]), 'an override\'s Game'), override);
}

function requireGameOf<Game>(found: Game | undefined, { where }: AdminOverrideRecord<GameFact>): Game {
  if (found === undefined) throw new CodedError('BRACKET_MATCH_NOT_FOUND', `Sport event ${where.sportEventId} has no Game ${where.gameId}.`);
  return found;
}

/**
 * The settled slot a change to each override's value leaves behind, by override id (null for
 * none): its Games in one read, then what the write would change (`changeOf`, the writer's own
 * rule) answered for them all by the one settled rule (`settledSlotsOf`), in two reads at most.
 */
async function settledSlotsOfChanges(deps: AdminOverrideFactReadDeps, overrides: readonly GameWhere[], changeOf: (match: SportEventRoundMatchStructure, game: NamedScheduledGame['game'], seriesGames: readonly SeriesGameState[]) => ResultChange | null): Promise<ReadonlyMap<string, EventSlotState | null>> {
  const games = await gamesOf((gameIds) => deps.eventGames.scheduledGames(gameIds), overrides);
  const seriesGames = await tiebreakerSeriesGamesOf(deps, games.map(({ found }) => found.match));
  const changing = games.flatMap(({ override, found: { match, game } }) => {
    const change = changeOf(match, game, seriesGames.get(match.id) ?? []);
    return change === null ? [] : [{ override, match, change }];
  });
  const settled = await settledSlotsOf(deps, changing.map(({ change }) => change));
  const slotOf = new Map(changing.map(({ override, match }, index) => [override.id, settled[index]?.find((slot) => slot.seasonSlotId === match.slot.seasonSlotId) ?? null] as const));
  // Every override asked is answered, a null for one whose write changes nothing settled.
  return new Map(overrides.map((override) => [override.id, slotOf.get(override.id) ?? null] as const));
}

/**
 * The Games of each decided series its slot's tiebreakers were measured against (#4622), by match:
 * what `sideFinalChangeOf` asks of them. Every other match is left out, and nothing is read when
 * there is none.
 */
async function tiebreakerSeriesGamesOf(deps: Pick<AdminOverrideFactReadDeps, 'gameResults'>, matches: readonly SportEventRoundMatchStructure[]): Promise<ReadonlyMap<string, readonly SeriesGameState[]>> {
  const seriesIds = [...new Set(matches.filter(isDecidedTiebreakerSeries).map((match) => match.id))];
  return new Map((await deps.gameResults.resultsOfMatches(seriesIds)).map((match) => [match.id, match.games.map(seriesGameStateOf)]));
}

/** The settled slot a write to the Game's value leaves behind, from the Game a read already holds: the same rule as `settledSlotsOfChanges`. */
async function settledSlotOfChange(deps: AdminOverrideFactReadDeps, change: ResultChange | null, match: SportEventRoundMatchStructure): Promise<EventSlotState | null> {
  if (change === null) return null;
  const [settled] = await settledSlotsOf(deps, [change]);
  return settled?.find((slot) => slot.seasonSlotId === match.slot.seasonSlotId) ?? null;
}

/** The settled slot a write to the round leaves behind, from the round a read already holds: the same rule as `settledSlotsOfRounds`. */
async function settledSlotOfRound(deps: AdminOverrideFactReadDeps, sportEventId: string, result: FieldSideResult): Promise<EventSlotState | null> {
  const [settled] = await settledSlotsOf(deps, [roundChangeOf(sportEventId, result)]);
  return settled?.find((slot) => slot.seasonSlotId === result.seasonSlotId) ?? null;
}

/** An override of one stat of a player's box score (#3284). */
type StatWhere = AdminOverrideWhere<typeof AdminOverrideFact.GAME_PLAYER_STAT>;

/** Each stat override's value: the stats named, in one read; null where the player's stat is not stated (a fill removed, or not yet written). */
async function statValuesOf(deps: Pick<AdminOverrideFactReadDeps, 'boxScores'>, overrides: readonly StatWhere[]): Promise<Map<string, number | null>> {
  if (overrides.length === 0) return new Map();
  const rows = await deps.boxScores.findStats(overrides.map(({ where: { gameId, participantId, stat } }) => ({ sportEventRoundMatchGameId: gameId, participantId, stat })));
  return new Map(overrides.map(({ id, where }) => [id, rows.find((row) => row.sportEventRoundMatchGameId === where.gameId && row.participantId === where.participantId && row.stat === where.stat)?.value ?? null] as const));
}

/**
 * What a write to a player's stat changes of settled play: the Game's own Season slot, as a box
 * score's change raises STATS_CHANGED_AFTER_SETTLEMENT by. A stat names no Game a squares contest
 * is played on.
 */
function statChangeOf(match: SportEventRoundMatchStructure): ResultChange {
  return { sportEventId: match.sportEventId, seasonSlotIds: [match.slot.seasonSlotId], changedGames: [] };
}

/** No settled slot for any override: a fact no contest settles on. Reads nothing. */
const settlesNothing = (overrides: readonly AdminOverrideWhere[]): Promise<ReadonlyMap<string, EventSlotState | null>> => Promise.resolve(new Map(overrides.map((override) => [override.id, null] as const)));

/** A fact whose removal is always offered: what a re-settle counts, or nothing settled at all. */
const removalNeverEnds = (): Promise<ReadonlySet<string>> => Promise.resolve(new Set<string>());

/**
 * The cancellations whose removal could no longer undo them (#3284): once the game's slot settled,
 * or once the cancellation ended a squares contest on the game (Final with no scores, which putting
 * the game back never reopens). The ended contests read from the contest rows, in one read.
 */
async function cancellationsEndedOf(deps: AdminOverrideFactReadDeps, overrides: readonly GameWhere[], settled: ReadonlyMap<string, EventSlotState | null>): Promise<ReadonlySet<string>> {
  if (overrides.length === 0) return new Set();
  const endedContests = await deps.contests.findSquaresOnGames([...new Set(overrides.map(({ where }) => where.gameId))], [ContestStatus.COMPLETED]);
  const endedGames = new Set(endedContests.map((contest) => contest.sportEventRoundMatchGameId));
  return new Set(overrides.filter(({ id, where }) => (settled.get(id) ?? null) !== null || endedGames.has(where.gameId)).map(({ id }) => id));
}

/** An override of a field row's fact. */
type FieldRowFact = AdminOverrideFactsOf<typeof AdminOverrideSubject.FIELD_ROW>;
type FieldRowWhere = AdminOverrideWhere<FieldRowFact>;

/** The overrides' field rows in one read. An override's row goes only with the override, so a miss is a broken read. */
async function fieldRowsOf(deps: Pick<AdminOverrideFactReadDeps, 'fieldRows'>, overrides: readonly FieldRowWhere[]): Promise<{ id: string; row: SportEventParticipant }[]> {
  if (overrides.length === 0) return [];
  const rows = new Map((await deps.fieldRows.findByIds(overrides.map(({ where }) => where.sportEventParticipantId))).map((row) => [row.id, row]));
  return overrides.map(({ id, where }) => {
    const row = rows.get(where.sportEventParticipantId);
    if (row === undefined) throw new Error(`Override ${id} names field row ${where.sportEventParticipantId}, which does not exist.`);
    return { id, row };
  });
}

/** A field row's fact read from its row, many in one read. A field value settles nothing: contests settle on results, and a withdrawal moves the event's results version through its own write, so the boards read it (#3089). */
function fieldRowReads<Value>(deps: AdminOverrideFactReadDeps, valueOf: (row: SportEventParticipant) => Value | null): AdminOverrideFactReads<Value, FieldRowFact> {
  return {
    readValues: async (overrides) => new Map((await fieldRowsOf(deps, overrides)).map(({ id, row }) => [id, valueOf(row)] as const)),
    settledSlotsOf: settlesNothing,
    removalsEndedOf: removalNeverEnds,
  };
}

/** An override of a participant's own fact (#3285). */
type ParticipantFact = AdminOverrideFactsOf<typeof AdminOverrideSubject.PARTICIPANT>;
type ParticipantWhere = AdminOverrideWhere<ParticipantFact>;

/** The overrides' participants in one read. An override's participant goes only with the override, so a miss is a broken read. */
async function participantsOf(deps: Pick<AdminOverrideFactReadDeps, 'participants'>, overrides: readonly ParticipantWhere[]): Promise<{ id: string; participant: SportLeagueParticipant }[]> {
  if (overrides.length === 0) return [];
  const found = new Map((await deps.participants.findByIds(overrides.map(({ where }) => where.participantId))).map((participant) => [participant.id, participant]));
  return overrides.map(({ id, where }) => {
    const participant = found.get(where.participantId);
    if (participant === undefined) throw new Error(`Override ${id} names participant ${where.participantId}, which does not exist.`);
    return { id, participant };
  });
}

/** A participant's own fact read from its row, many in one read. A participant's facts settle nothing: contests settle on results. */
function participantReads<Value>(deps: AdminOverrideFactReadDeps, valueOf: (participant: SportLeagueParticipant) => Value | null): AdminOverrideFactReads<Value, ParticipantFact> {
  return {
    readValues: async (overrides) => new Map((await participantsOf(deps, overrides)).map(({ id, participant }) => [id, valueOf(participant)] as const)),
    settledSlotsOf: settlesNothing,
    removalsEndedOf: removalNeverEnds,
  };
}

/** An override of an event's own fact (#3285). */
type EventFact = AdminOverrideFactsOf<typeof AdminOverrideSubject.EVENT>;
type EventWhere = AdminOverrideWhere<EventFact>;

/** The overrides' events in one read. An override's event goes only with the override, so a miss is a broken read. */
async function eventsOf(deps: Pick<AdminOverrideFactReadDeps, 'events'>, overrides: readonly EventWhere[]): Promise<{ id: string; event: SportEventRow }[]> {
  if (overrides.length === 0) return [];
  const found = new Map((await deps.events.findRowsByIds(overrides.map(({ where }) => where.sportEventId))).map((event) => [event.id, event]));
  return overrides.map(({ id, where }) => {
    const event = found.get(where.sportEventId);
    if (event === undefined) throw new Error(`Override ${id} names sport event ${where.sportEventId}, which does not exist.`);
    return { id, event };
  });
}

/** An event's own fact read from its row, many in one read. Its name and venue settle nothing: contests settle on results. */
function eventReads(deps: AdminOverrideFactReadDeps, valueOf: (event: SportEventRow) => string | null): AdminOverrideFactReads<string, EventFact> {
  return {
    readValues: async (overrides) => new Map((await eventsOf(deps, overrides)).map(({ id, event }) => [id, valueOf(event)] as const)),
    settledSlotsOf: settlesNothing,
    removalsEndedOf: removalNeverEnds,
  };
}

const eventNameOfRow = (event: SportEventRow): string | null => event.name;
const eventVenueOf = (event: SportEventRow): string | null => event.venue;
const eventLocationOf = (event: SportEventRow): string | null => event.location;

const participantNationalityOf = (participant: SportLeagueParticipant): string | null => participant.nationality ?? null;
const participantStatusOf = (participant: SportLeagueParticipant) => participant.status;

/** The value of a field row's number column; null where the row has none. */
const numberOf = (column: FieldRowNumberColumn) => (row: SportEventParticipant): number | null => row[column] ?? null;

/** An override of a field row's place in its event. */
type PlaceWhere = AdminOverrideWhere<typeof AdminOverrideFact.FIELD_ROW_PLACE>;

/**
 * Each override's place, by override id: the standings of their field rows in one read. A row with
 * no standing has no place (null): a place comes with its first result.
 */
async function overriddenPlacesOf(deps: Pick<AdminOverrideFactReadDeps, 'fieldGames'>, overrides: readonly PlaceWhere[]): Promise<ReadonlyMap<string, FieldRowPlace | null>> {
  if (overrides.length === 0) return new Map();
  const standings = new Map((await deps.fieldGames.findStandingsOfRows(overrides.map(({ where }) => where.sportEventParticipantId))).map((standing) => [standing.sportEventParticipantId, standing]));
  return new Map(overrides.map(({ id, where }) => {
    const standing = standings.get(where.sportEventParticipantId);
    return [id, standing === undefined ? null : fieldRowPlaceOf(standing)] as const;
  }));
}

/** An override of a competitor's side in a FIELD Game: a golfer's round, or a runner's race result (#3284). */
type RoundWhere = AdminOverrideWhere<typeof AdminOverrideFact.STROKE_PLAY_ROUND | typeof AdminOverrideFact.RACE_RESULT>;

/** Each override's round: their side results in one read. A round's override goes only with its side result, so a miss is a broken read. */
async function overriddenRoundResultsOf(deps: Pick<AdminOverrideFactReadDeps, 'fieldGames'>, overrides: readonly RoundWhere[]): Promise<{ id: string; result: FieldSideResult }[]> {
  if (overrides.length === 0) return [];
  const results = await deps.fieldGames.findSideResults(overrides.map(({ where: { gameId, sideNumber } }) => ({ gameId, sideNumber })));
  return overrides.map(({ id, where }) => {
    const result = results.find((each) => each.gameId === where.gameId && each.sideNumber === where.sideNumber);
    if (result === undefined) throw new Error(`Override ${id} names side ${String(where.sideNumber)} of FIELD Game ${where.gameId}, which has no result.`);
    return { id, result };
  });
}

/**
 * What a write to a golfer's round changes of settled play: the round's own Season slot, as the
 * round's writer raises a change by (`writeRounds`). Round results name no Game a squares contest
 * is played on.
 */
function roundChangeOf(sportEventId: string, result: FieldSideResult): ResultChange {
  return { sportEventId, seasonSlotIds: [result.seasonSlotId], changedGames: [] };
}

/** The settled slot a change to each round override's value leaves behind, by override id (null for none): the rounds in one read, then the one settled rule. */
async function settledSlotsOfRounds(deps: AdminOverrideFactReadDeps, overrides: readonly RoundWhere[]): Promise<ReadonlyMap<string, EventSlotState | null>> {
  const found = await overriddenRoundResultsOf(deps, overrides);
  const whereById = new Map(overrides.map((override) => [override.id, override.where] as const));
  const changes = found.map(({ id, result }) => roundChangeOf(expectWhere(whereById, id).sportEventId, result));
  const settled = await settledSlotsOf(deps, changes);
  return new Map(found.map(({ id, result }, index) => [id, settled[index]?.find((slot) => slot.seasonSlotId === result.seasonSlotId) ?? null] as const));
}

/** The place of an override asked about: always one of those asked. */
function expectWhere<Where>(whereById: ReadonlyMap<string, Where>, id: string): Where {
  const where = whereById.get(id);
  if (where === undefined) throw new Error(`Override ${id} was read but not asked about.`);
  return where;
}

/** An override of a row's tier. */
type TierWhere = AdminOverrideWhere<typeof AdminOverrideFact.SLOT_VALUATION_TIER>;

/** A row's tier read from its valuation, many in one read. A tier settles nothing: a contest reads it only before it locks. */
function tierReads(deps: AdminOverrideFactReadDeps): AdminOverrideFactReads<string, typeof AdminOverrideFact.SLOT_VALUATION_TIER> {
  return {
    readValues: async (overrides: readonly TierWhere[]) => {
      const rows = new Map((await deps.valuations.findTierKeys(overrides.map(({ where }) => where.valuationId))).map((row) => [row.id, row]));
      return new Map(overrides.map((override) => {
        const row = rows.get(override.where.valuationId);
        if (row === undefined) throw new Error(`Override ${override.id} names valuation ${override.where.valuationId}, which does not exist.`);
        return [override.id, row.tierKey] as const;
      }));
    },
    settledSlotsOf: settlesNothing,
    removalsEndedOf: removalNeverEnds,
  };
}

/**
 * A row's tier (#3287): read from its valuation, written by hand through the tier set's owner. A
 * calculated value: a removed override's value is calculated again for the row.
 */
function tierAccess(deps: AdminOverrideFactAccessDeps): AdminOverrideFactAccess<string, typeof AdminOverrideFact.SLOT_VALUATION_TIER> {
  const reads = tierReads(deps);
  return {
    ...reads,
    read: async (override) => ({ value: (await reads.readValues([override])).get(override.id) ?? null, settledSlot: () => Promise.resolve(null) }),
    write: async ({ id, where }, value) => {
      if (value === null) throw new Error(`Admin override ${id} of a calculated tier was asked to clear it.`);
      await deps.tiering.writeTierByHand(where, value);
    },
    afterRemoval: { kind: 'RECALCULATES', recalculate: ({ where }, at) => deps.tiering.recalculateTier(where, at) },
  };
}

/**
 * Each fact's reads for many overrides at once (#3349): what each holds now, and the settled slot a
 * change to it leaves behind, each in a fixed number of reads however many overrides. Built from
 * the repositories alone, so the Findings page's offered actions can be built before the findings
 * service; the fact accesses read through the same functions.
 */
export function createAdminOverrideFactReads(deps: AdminOverrideFactReadDeps): AdminOverrideFactReadsByFact {
  return {
    [AdminOverrideFact.GAME_KICKOFF]: {
      readValues: async (overrides) => new Map((await gamesOf((gameIds) => deps.eventGames.scheduledGames(gameIds), overrides)).map(({ override, found: { match, game } }) => [override.id, gameKickoffWithPrecisionOf(game, match)] as const)),
      // A kickoff settles nothing: contests settle on results.
      settledSlotsOf: settlesNothing,
      removalsEndedOf: removalNeverEnds,
    },
    [AdminOverrideFact.GAME_PERIOD_SCORES]: {
      readValues: async (overrides) => new Map((await gamesOf((gameIds) => deps.gameResults.gameResults(gameIds), overrides)).map(({ override, found: { game } }) => [override.id, sidePeriodScoresOf(game, override.where.sideNumber)] as const)),
      settledSlotsOf: (overrides) => settledSlotsOfChanges(deps, overrides, sidePeriodScoresChangeOf),
      removalsEndedOf: removalNeverEnds,
    },
    [AdminOverrideFact.GAME_SIDE_SCORE]: {
      readValues: async (overrides) => new Map((await gamesOf((gameIds) => deps.gameResults.gameResults(gameIds), overrides)).map(({ override, found: { game } }) => [override.id, sideFinalScoreOf(game, override.where.sideNumber)] as const)),
      settledSlotsOf: (overrides) => settledSlotsOfChanges(deps, overrides, sideFinalChangeOf),
      removalsEndedOf: removalNeverEnds,
    },
    [AdminOverrideFact.STROKE_PLAY_ROUND]: {
      readValues: async (overrides) => new Map((await overriddenRoundResultsOf(deps, overrides)).map(({ id, result }) => [id, strokePlayRoundOf(result)] as const)),
      settledSlotsOf: (overrides) => settledSlotsOfRounds(deps, overrides),
      removalsEndedOf: removalNeverEnds,
    },
    [AdminOverrideFact.GAME_STATUS]: {
      readValues: async (overrides) => new Map([...(await gameStatusesOf(deps, overrides)).entries()].map(([id, { status }]) => [id, status] as const)),
      settledSlotsOf: (overrides) => settledSlotsOfStatuses(deps, overrides),
      // A cancellation that ended play is kept: putting the game back would not undo it.
      removalsEndedOf: (overrides, settled) => cancellationsEndedOf(deps, overrides, settled),
    },
    [AdminOverrideFact.RACE_RESULT]: {
      readValues: async (overrides) => new Map((await overriddenRoundResultsOf(deps, overrides)).map(({ id, result }) => [id, raceResultOfSide(result)] as const)),
      settledSlotsOf: (overrides) => settledSlotsOfRounds(deps, overrides),
      removalsEndedOf: removalNeverEnds,
    },
    [AdminOverrideFact.GAME_PLAYER_STAT]: {
      readValues: (overrides) => statValuesOf(deps, overrides),
      settledSlotsOf: (overrides) => settledSlotsOfChanges(deps, overrides, statChangeOf),
      removalsEndedOf: removalNeverEnds,
    },
    [AdminOverrideFact.FIELD_ROW_RANKING]: fieldRowReads(deps, numberOf('ranking')),
    [AdminOverrideFact.FIELD_ROW_SEED]: fieldRowReads(deps, numberOf('seedNumber')),
    [AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]: fieldRowReads(deps, numberOf('oddsToWin')),
    [AdminOverrideFact.FIELD_ROW_STATUS]: fieldRowReads(deps, (row) => row.status),
    [AdminOverrideFact.FIELD_ROW_PLACE]: {
      readValues: (overrides) => overriddenPlacesOf(deps, overrides),
      // An event's place settles nothing: contests score their entries' picks on results, and the place is shown beside them.
      settledSlotsOf: settlesNothing,
      removalsEndedOf: removalNeverEnds,
    },
    [AdminOverrideFact.SEASON_SCHEDULE_STATE]: {
      readValues: async (overrides) => {
        const states = await deps.seasons.findScheduleStates(overrides.map(({ where }) => where.sportLeagueSeasonId));
        return new Map(overrides.map(({ id, where }) => [id, states.get(where.sportLeagueSeasonId) ?? null] as const));
      },
      // A Season's schedule settles nothing: contests settle on results.
      settledSlotsOf: settlesNothing,
      removalsEndedOf: removalNeverEnds,
    },
    [AdminOverrideFact.SEASON_SLOT_START]: {
      readValues: async (overrides) => {
        const starts = await deps.seasons.findSlotStarts(overrides.map(({ where }) => where.seasonSlotId));
        return new Map(overrides.map(({ id, where }) => [id, starts.get(where.seasonSlotId) ?? null] as const));
      },
      // A slot's start settles nothing: contests settle on results.
      settledSlotsOf: settlesNothing,
      removalsEndedOf: removalNeverEnds,
    },
    [AdminOverrideFact.WEEK_POLL]: {
      readValues: async (overrides) => {
        const polls = await deps.polls.findWeekPolls(overrides.map(({ where }) => where.seasonSlotId));
        return new Map(overrides.map(({ id, where }) => [id, polls.get(where.seasonSlotId) ?? null] as const));
      },
      // A week's poll settles nothing: contests settle on results.
      settledSlotsOf: settlesNothing,
      // A fill's removal ends once a ranked contest on the week has locked or holds an entry (the #3898 verdict): its poll was played on.
      // The verdict's "holds a pick" is read as "holds an entry": a ranked week takes no pick until its poll is stored, so an entry is play's first sign.
      removalsEndedOf: async (overrides) => {
        const ended = await deps.rankedContests.findRankedWeeksPastRemoval(overrides.map(({ where }) => ({ sportLeagueSeasonId: where.sportLeagueSeasonId, seasonSlotId: where.seasonSlotId })), deps.now());
        return new Set(overrides.flatMap(({ id, where }) => (ended.has(where.seasonSlotId) ? [id] : [])));
      },
    },
    [AdminOverrideFact.PARTICIPANT_NAME]: participantReads(deps, participantNameOf),
    [AdminOverrideFact.PARTICIPANT_NATIONALITY]: participantReads(deps, participantNationalityOf),
    [AdminOverrideFact.PARTICIPANT_STATUS]: participantReads(deps, participantStatusOf),
    [AdminOverrideFact.SLOT_VALUATION_TIER]: tierReads(deps),
    [AdminOverrideFact.EVENT_NAME]: eventReads(deps, eventNameOfRow),
    [AdminOverrideFact.EVENT_VENUE]: eventReads(deps, eventVenueOf),
    [AdminOverrideFact.EVENT_LOCATION]: eventReads(deps, eventLocationOf),
  };
}

/** The event's own fact as the one write of them takes it: a name is never cleared. */
function factValuesOf(column: 'name' | 'venue' | 'location', value: string | null): SportEventFactValues {
  switch (column) {
    case 'name': return { name: value ?? undefined };
    case 'venue': return { venue: value };
    case 'location': return { location: value };
  }
}

/**
 * An event's own name, venue or location (#3285, #3710): read from its row, written through their one writer. A
 * correction: its removal writes the feed's value it held out, or else queues the league's events
 * sync of the event's Season, which writes the feed's.
 */
function eventAccess(deps: AdminOverrideFactAccessDeps, valueOf: (event: SportEventRow) => string | null, column: 'name' | 'venue' | 'location'): AdminOverrideFactAccess<string, EventFact> {
  const write = async (override: AdminOverrideRecord<EventFact>, value: string | null, source: FactSource, at: Date) => {
    // A name is never cleared: a correction's removal brings the feed's back. A venue or location a
    // fill gave is cleared by the fill's removal.
    if (value === null && column === 'name') throw new Error(`Admin override ${override.id} of an event's name was asked to clear it.`);
    await deps.eventFacts.writeFacts(override.where.sportEventId, factValuesOf(column, value), source, at);
  };
  const seasonSyncOf = async (override: AdminOverrideRecord<EventFact>) => {
    const [found] = await eventsOf(deps, [override]);
    return found === undefined ? null : deps.leagueEventsSync.seasonSyncOf(found.event.sportLeagueId, found.event.sportLeagueSeasonId);
  };
  return {
    ...eventReads(deps, valueOf),
    read: async (override) => {
      const [found] = await eventsOf(deps, [override]);
      return { value: found === undefined ? null : valueOf(found.event), settledSlot: () => Promise.resolve(null) };
    },
    write,
    afterRemoval: {
      kind: 'FEED',
      // An event's name, venue or location goes back by its events sync, never by an unstated value.
      unstatedValue: null,
      syncLeavesCorrectedValue: false,
      returns: {
        by: AdminOverrideFeedReturn.LEAGUE_EVENTS_SYNC,
        syncOf: async (override) => {
          const sync = await seasonSyncOf(override);
          return sync === null ? null : { providerCode: sync.providerCode, runs: sync.job !== null };
        },
        queueSync: async (override) => {
          const sync = await seasonSyncOf(override);
          if (sync?.job == null) throw new Error(`Admin override ${override.id}'s event has no events sync to queue.`);
          await deps.jobs.enqueueAll([sync.job]);
        },
      },
      write,
    },
  };
}

/**
 * A participant's own fact (#3285): read from its row, written through the participants' one
 * writer of them. A correction: its removal brings the feed's value back as the fact's feed access says.
 */
function participantAccess<Value>(deps: AdminOverrideFactAccessDeps, valueOf: (participant: SportLeagueParticipant) => Value | null, columnsOf: (override: { id: string }, value: Value | null) => Parameters<ParticipantFactEntries['writeFacts']>[1]): AdminOverrideFactAccess<Value, ParticipantFact> {
  return {
    ...participantReads(deps, valueOf),
    read: async (override) => {
      const [found] = await participantsOf(deps, [override]);
      return { value: found === undefined ? null : valueOf(found.participant), settledSlot: () => Promise.resolve(null) };
    },
    write: async (override, value, source, at) => { await deps.participantFacts.writeFacts(override.where.participantId, columnsOf(override, value), source, at); },
    afterRemoval: {
      kind: 'FEED',
      // No run can be queued for a participant (#3285): its feed value comes back by the feed's next
      // write of it, by any of the syncs that write it the league has a provider selected for.
      returns: {
        by: AdminOverrideFeedReturn.NEXT_FEED_WRITE,
        selectedProviderOf: async (override) => {
          const league = await deps.sportLeagues.findSyncProvidersOf(override.where.sportLeagueId);
          const kinds = ADMIN_OVERRIDE_FACT_POLICIES[override.fact].syncKinds;
          return league === null ? null : kinds.map((kind) => syncProviderOf(league, kind)?.providerCode).find((code) => code !== undefined) ?? null;
        },
      },
      write: async (override, value, source, at) => { await deps.participantFacts.writeFacts(override.where.participantId, columnsOf(override, value), source, at); },
      // A participant's correction goes back by the feed's next write, never by an unstated value.
      unstatedValue: null,
      syncLeavesCorrectedValue: false,
    },
  };
}

/**
 * A field row's number fact (#3286): read from the row, written through the field's hand write. A
 * fill: its removal clears it, and no event sync is queued for it.
 */
function fieldRowNumberAccess(deps: AdminOverrideFactAccessDeps, column: FieldRowNumberColumn): AdminOverrideFactAccess<number, FieldRowFact> {
  return {
    ...fieldRowReads(deps, numberOf(column)),
    read: async (override) => {
      const [found] = await fieldRowsOf(deps, [override]);
      return { value: found === undefined ? null : numberOf(column)(found.row), settledSlot: () => Promise.resolve(null) };
    },
    write: (override, value, source, at) => deps.field.writeNumberValue(override.where.sportEventId, override.where.sportEventParticipantId, column, value, source, at),
    // A fill is never held against the feed: its removal clears it.
    afterRemoval: { kind: 'CLEARS' },
  };
}

export function createAdminOverrideFactAccesses(deps: AdminOverrideFactAccessDeps): AdminOverrideFactAccesses {
  const reads = createAdminOverrideFactReads(deps);
  return {
    [AdminOverrideFact.GAME_KICKOFF]: {
      ...reads[AdminOverrideFact.GAME_KICKOFF],
      read: async (override) => {
        const { match, game } = await scheduledGameOf(deps, override);
        // A kickoff settles nothing: contests settle on results.
        return { value: gameKickoffWithPrecisionOf(game, match), settledSlot: () => Promise.resolve(null) };
      },
      write: async (override, kickoff, source, at) => {
        const { match, game } = await scheduledGameOf(deps, override);
        await writeAdminGameKickoff(deps, { sportEventId: override.where.sportEventId, match, game }, kickoff, source, at);
      },
      // A kickoff comes with its league's game slate, which no event's Sync now runs; it is fill-only, so its removal clears it.
      afterRemoval: { kind: 'CLEARS' },
    },
    [AdminOverrideFact.GAME_PERIOD_SCORES]: {
      ...reads[AdminOverrideFact.GAME_PERIOD_SCORES],
      read: async (override) => {
        const { match, game } = await gameResultOf(deps, override);
        return { value: sidePeriodScoresOf(game, override.where.sideNumber), settledSlot: () => settledSlotOfChange(deps, sidePeriodScoresChangeOf(match, game), match) };
      },
      write: async ({ where }, periods, source) => {
        // The side's periods of play as a whole; its shoot-out is the final's, and the write keeps it.
        await deps.results.saveSidePeriodScores(where.sportEventId, where.gameId, where.sideNumber, periods ?? [], source);
      },
      // A removed correction brings the feed's scores back with the event's score sync, or as the scores the correction held out.
      afterRemoval: {
        kind: 'FEED',
        returns: { by: AdminOverrideFeedReturn.EVENT_SYNC, syncKinds: [ProviderSyncKind.SCORES], sportEventIdOf: ({ where }) => where.sportEventId },
        write: async ({ where }, periods, source) => {
          await deps.results.saveSidePeriodScores(where.sportEventId, where.gameId, where.sideNumber, periods, source);
        },
        // A side's period scores can be empty: a removal leaves them to the feed's sync.
        unstatedValue: null,
        syncLeavesCorrectedValue: false,
      },
    },
    [AdminOverrideFact.GAME_SIDE_SCORE]: {
      ...reads[AdminOverrideFact.GAME_SIDE_SCORE],
      read: async (override) => {
        const { match, game } = await gameResultOf(deps, override);
        return { value: sideFinalScoreOf(game, override.where.sideNumber), settledSlot: async () => settledSlotOfChange(deps, sideFinalChangeOf(match, game, (await tiebreakerSeriesGamesOf(deps, [match])).get(match.id) ?? []), match) };
      },
      write: async ({ where }, final, source) => {
        await deps.results.saveSideFinal(where.sportEventId, where.gameId, where.sideNumber, final, source);
      },
      afterRemoval: {
        kind: 'FEED',
        returns: { by: AdminOverrideFeedReturn.EVENT_SYNC, syncKinds: [ProviderSyncKind.SCORES], sportEventIdOf: ({ where }) => where.sportEventId },
        write: async ({ where }, final, source) => {
          await deps.results.saveSideFinal(where.sportEventId, where.gameId, where.sideNumber, final, source);
        },
        // A side's final score can be empty: a removal leaves it to the feed's sync.
        unstatedValue: null,
        syncLeavesCorrectedValue: false,
      },
    },
    [AdminOverrideFact.STROKE_PLAY_ROUND]: {
      ...reads[AdminOverrideFact.STROKE_PLAY_ROUND],
      read: async (override) => {
        const [found] = await overriddenRoundResultsOf(deps, [override]);
        if (found === undefined) return { value: null, settledSlot: () => Promise.resolve(null) };
        return { value: strokePlayRoundOf(found.result), settledSlot: () => settledSlotOfRound(deps, override.where.sportEventId, found.result) };
      },
      // A removed fill clears the round (null): the golfer had none before it, so the round returns to missing.
      write: async ({ where }, round, source, at) => deps.strokePlay.correctRound(where.sportEventId, where, round, source, at),
      // A removed correction brings the feed's round back with the event's score sync, or as the round the correction held out.
      afterRemoval: {
        kind: 'FEED',
        returns: { by: AdminOverrideFeedReturn.EVENT_SYNC, syncKinds: [ProviderSyncKind.SCORES], sportEventIdOf: ({ where }) => where.sportEventId },
        write: async ({ where }, round, source, at) => deps.strokePlay.correctRound(where.sportEventId, where, round, source, at),
        // A golfer's round can be empty: a removal the feed holds nothing against clears it.
        unstatedValue: null,
        syncLeavesCorrectedValue: false,
      },
    },
    [AdminOverrideFact.GAME_STATUS]: {
      ...reads[AdminOverrideFact.GAME_STATUS],
      read: async (override) => {
        const found = (await gameStatusesOf(deps, [override])).get(override.id);
        if (found === undefined) throw new Error(`Admin override ${override.id}'s Game was not read.`);
        return { value: found.status, settledSlot: async () => (await settledSlotsOf(deps, [found.change]))[0]?.find((slot) => slot.seasonSlotId === found.seasonSlotId) ?? null };
      },
      write: async ({ id, where }, status, source, at) => {
        // A Game always has a status: a correction's removal writes one back, and nothing clears it.
        if (status === null) throw new Error(`Admin override ${id} of a Game's status was asked to clear it.`);
        await (await gameStatusOwnerOf(deps, where.sportEventId)).writeGameStatus(where.sportEventId, where.gameId, status, source, at);
      },
      // A removed correction brings the feed's status back with the event's score sync, or as the
      // status the correction held out; holding none, it puts the game back on the schedule (#3510).
      afterRemoval: {
        kind: 'FEED',
        returns: { by: AdminOverrideFeedReturn.EVENT_SYNC, syncKinds: [ProviderSyncKind.SCORES], sportEventIdOf: ({ where }) => where.sportEventId },
        write: async ({ where }, status, source, at) => {
          await (await gameStatusOwnerOf(deps, where.sportEventId)).writeGameStatus(where.sportEventId, where.gameId, status, source, at);
        },
        unstatedValue: MATCH_INITIAL_STATUS,
        // The score sync never moves a cancelled game back by itself: Remove puts it on the schedule first.
        syncLeavesCorrectedValue: true,
      },
    },
    [AdminOverrideFact.RACE_RESULT]: {
      ...reads[AdminOverrideFact.RACE_RESULT],
      read: async (override) => {
        const [found] = await overriddenRoundResultsOf(deps, [override]);
        if (found === undefined) return { value: null, settledSlot: () => Promise.resolve(null) };
        return { value: raceResultOfSide(found.result), settledSlot: () => settledSlotOfRound(deps, override.where.sportEventId, found.result) };
      },
      // A removed fill clears the result (null): the runner had none before it.
      write: async ({ where }, result, source, at) => { await deps.raceResults.correctResult(where.sportEventId, where, result, source, at); },
      // A removed correction brings the feed's result back with the event's score sync, or as the result the correction held out.
      afterRemoval: {
        kind: 'FEED',
        syncLeavesCorrectedValue: false,
        returns: { by: AdminOverrideFeedReturn.EVENT_SYNC, syncKinds: [ProviderSyncKind.SCORES], sportEventIdOf: ({ where }) => where.sportEventId },
        write: async ({ where }, result, source, at) => { await deps.raceResults.correctResult(where.sportEventId, where, result, source, at); },
        // A runner's result can be empty: a removal the feed holds nothing against clears it.
        unstatedValue: null,
      },
    },
    [AdminOverrideFact.GAME_PLAYER_STAT]: {
      ...reads[AdminOverrideFact.GAME_PLAYER_STAT],
      read: async (override) => {
        const [values, { match }] = await Promise.all([statValuesOf(deps, [override]), scheduledGameOf(deps, override)]);
        return { value: values.get(override.id) ?? null, settledSlot: () => settledSlotOfChange(deps, statChangeOf(match), match) };
      },
      // A fill creates the stat's row, through the box score writer, before its override keys it.
      // A removed fill empties the stat (null): the row stays, as every row an override has keyed,
      // and reads as a stat not stated.
      write: ({ where }, value, source) => deps.boxScoreStats.writeStat(where, value, source),
      // No event sync reads box scores (the sync tick reads the Games contests cover): a removed
      // correction writes the feed's value it held out now, or the box score sync's next write of the stat brings it.
      afterRemoval: {
        kind: 'FEED',
        syncLeavesCorrectedValue: false,
        returns: { by: AdminOverrideFeedReturn.NEXT_FEED_WRITE, selectedProviderOf: ({ where }) => deps.boxScoreStats.boxScoreProviderOf(where.sportEventId) },
        write: ({ where }, value, source) => deps.boxScoreStats.writeStat(where, value, source),
        // A player's stat can be absent: a removal the feed holds nothing against leaves it to the sync.
        unstatedValue: null,
      },
    },
    [AdminOverrideFact.FIELD_ROW_RANKING]: fieldRowNumberAccess(deps, 'ranking'),
    [AdminOverrideFact.FIELD_ROW_SEED]: fieldRowNumberAccess(deps, 'seedNumber'),
    [AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]: fieldRowNumberAccess(deps, 'oddsToWin'),
    [AdminOverrideFact.FIELD_ROW_STATUS]: {
      ...reads[AdminOverrideFact.FIELD_ROW_STATUS],
      read: async (override) => {
        const [found] = await fieldRowsOf(deps, [override]);
        // A status settles nothing again by itself: a withdrawal moves the results version through its own write (#3089).
        return { value: found?.row.status ?? null, settledSlot: () => Promise.resolve(null) };
      },
      write: async ({ id, where }, status, source, at) => {
        // A row always has a status: a correction's removal writes one back, and nothing clears it.
        if (status === null) throw new Error(`Admin override ${id} of a field row's status was asked to clear it.`);
        await deps.field.writeStatus(await deps.field.requireEvent(where.sportEventId), where.sportEventParticipantId, status, source, at);
      },
      // A removed correction brings the feed's status back with the event's field sync, or as the status the correction held out;
      // holding none, it writes the unstated status back (#3510), as a feed that states no status never will.
      afterRemoval: {
        kind: 'FEED',
        returns: { by: AdminOverrideFeedReturn.EVENT_SYNC, syncKinds: [ProviderSyncKind.FIELD], sportEventIdOf: ({ where }) => where.sportEventId },
        write: async ({ where }, status, source, at) => {
          await deps.field.writeStatus(await deps.field.requireEvent(where.sportEventId), where.sportEventParticipantId, status, source, at);
        },
        unstatedValue: SPORT_EVENT_PARTICIPANT_UNSTATED_STATUS,
        syncLeavesCorrectedValue: false,
      },
    },
    [AdminOverrideFact.FIELD_ROW_PLACE]: {
      ...reads[AdminOverrideFact.FIELD_ROW_PLACE],
      read: async (override) => ({ value: (await overriddenPlacesOf(deps, [override])).get(override.id) ?? null, settledSlot: () => Promise.resolve(null) }),
      // A removed fill clears the place (null): the feed had stated none, so the row is unplaced until it does.
      write: ({ where }, place, source, at) => deps.strokePlay.writePlace(where.sportEventId, where.sportEventParticipantId, place, source, at),
      // A removed correction brings the feed's place back with the event's score sync, or as the place the correction held out.
      afterRemoval: {
        kind: 'FEED',
        syncLeavesCorrectedValue: false,
        returns: { by: AdminOverrideFeedReturn.EVENT_SYNC, syncKinds: [ProviderSyncKind.SCORES], sportEventIdOf: ({ where }) => where.sportEventId },
        write: ({ where }, place, source, at) => deps.strokePlay.writePlace(where.sportEventId, where.sportEventParticipantId, place, source, at),
        // A field row can be unplaced: a removed correction holding no feed value leaves it to the score sync.
        unstatedValue: null,
      },
    },
    [AdminOverrideFact.SEASON_SCHEDULE_STATE]: {
      ...reads[AdminOverrideFact.SEASON_SCHEDULE_STATE],
      read: async (override) => {
        const states = await deps.seasons.findScheduleStates([override.where.sportLeagueSeasonId]);
        return { value: states.get(override.where.sportLeagueSeasonId) ?? null, settledSlot: () => Promise.resolve(null) };
      },
      write: (override, value, source, at) => deps.seasonSchedule.writeByAdmin(override.where, value, source, at),
      // A fill, in no event: its removal clears it, and the events sync's next run writes what the feed states.
      afterRemoval: { kind: 'CLEARS' },
    },
    [AdminOverrideFact.SEASON_SLOT_START]: {
      ...reads[AdminOverrideFact.SEASON_SLOT_START],
      read: async (override) => {
        const starts = await deps.seasons.findSlotStarts([override.where.seasonSlotId]);
        return { value: starts.get(override.where.seasonSlotId) ?? null, settledSlot: () => Promise.resolve(null) };
      },
      write: (override, value, source, at) => deps.seasonSlotStarts.writeByAdmin(override.where, value, source, at),
      // A fill, in no event: its removal clears it, and the events sync's next run writes what the feed states.
      afterRemoval: { kind: 'CLEARS' },
    },
    [AdminOverrideFact.WEEK_POLL]: {
      ...reads[AdminOverrideFact.WEEK_POLL],
      read: async (override) => {
        const polls = await deps.polls.findWeekPolls([override.where.seasonSlotId]);
        return { value: polls.get(override.where.seasonSlotId) ?? null, settledSlot: () => Promise.resolve(null) };
      },
      write: (override, value) => deps.weekPollFills.writeByAdmin(override.where, value),
      // A fill: its removal clears the week's poll, which waits for the feed's again; its confirm names the contests on the week, whose slate goes with it.
      afterRemoval: { kind: 'CLEARS', contestCountOf: (override) => deps.weekPollFills.contestCountOf(override.where.seasonSlotId) },
    },
    [AdminOverrideFact.PARTICIPANT_NAME]: participantAccess(deps, participantNameOf, ({ id }, name) => {
      // A participant always has a name: a correction's removal never clears it.
      if (name === null) throw new Error(`Admin override ${id} of a participant's name was asked to clear it.`);
      return { name: name.name, firstName: name.firstName, lastName: name.lastName };
    }),
    [AdminOverrideFact.PARTICIPANT_NATIONALITY]: participantAccess(deps, participantNationalityOf, (_override, nationality) => ({ nationality })),
    [AdminOverrideFact.PARTICIPANT_STATUS]: participantAccess(deps, participantStatusOf, ({ id }, status) => {
      // A participant always has a status: a correction's removal never clears it.
      if (status === null) throw new Error(`Admin override ${id} of a participant's status was asked to clear it.`);
      return { status };
    }),
    [AdminOverrideFact.SLOT_VALUATION_TIER]: tierAccess(deps),
    [AdminOverrideFact.EVENT_NAME]: eventAccess(deps, eventNameOfRow, 'name'),
    [AdminOverrideFact.EVENT_VENUE]: eventAccess(deps, eventVenueOf, 'venue'),
    [AdminOverrideFact.EVENT_LOCATION]: eventAccess(deps, eventLocationOf, 'location'),
  };
}
