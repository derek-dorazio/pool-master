/**
 * SportEventBracketService — an event's bracket (#698, the #599 knockout plan §2):
 * its matches, round by round, and where each winner moves on to. Only an event whose sport plays
 * a bracket has one (422 SPORT_EVENT_NOT_BRACKET otherwise).
 *
 * A feed loads the whole bracket at once, and a match is edited one at a time. Pairings can be
 * reloaded until the event is released; after that a match's kickoff can still move, and its
 * sides are filled by results (#699). Loading checks the bracket's shape; release checks
 * that it is complete (`releaseBlockers`), so a bracket can be loaded before its field is.
 *
 * An event whose slots are paired by reseeding (SlotPairing.RESEEDED, the NFL) leaves the
 * matches of a round before a reseed without links. Once every game of that round is final the
 * admin places the next round's teams region by region (`setRoundMatchups`), from the pairing the
 * server proposes from seeds (`proposeRoundMatchups`, bracket-reseed.ts).
 *
 * A play-in (the March Madness First Four) is a round of its own: each play-in match advances its
 * winner into an empty side of the next round, like any linked match (#2184).
 */

import { randomUUID } from 'node:crypto';
import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type {
  BracketSeatRepository,
  ContestEntryRoundMatchPredictionRepository,
  ContestRepository,
  MatchSideWrite,
  SportEventRoundMatchEdit,
  SportEventRoundMatchRepository,
  SportEventRoundMatchWrite,
  FeedMatchWrite,
  SportEventParticipantRepository,
  SportEventRepository,
  SportEventRoundRepository,
  AdminOverrideRepository,
  HeldBracket,
  SlotTiebreakerRepository,
  ScopeLocks,
  SportEventPlay,
} from '@poolmaster/shared/db';
import {
  eventPlaysMatches,
  type FactSource,
  type StartWithPrecision,
  eventSportDefinition,
  getSportDefinition,
  describeMatchPlace,
  type MatchPlace,
  MatchPlaceMap,
  matchPlaceOf,
  matchParticipantIds,
  type HomeAway,
  matchSpread,
  finalRoundNumbers,
  playsKnockoutRounds,
  type SportEventRoundMatchGame,
  type ProviderCode,
  SlotPairing,
  type SportEventParticipant,
  type SportEvent,
  type SportEventRound,
  type SportEventRoundMatchSchedule,
  type SportEventRoundMatchScheduledGame,
  type SportEventRoundMatchStructure,
  SportEventStatus,
  sportVocabulary,
  isInField,
  type SquaresGameChoice,
  StartPrecision,
  MATCH_INITIAL_STATUS,
  AdminOverrideFact,
  AdminOverrideStatus,
  AdminOverrideSubject,
  AdminOverrideLockScope,
  eventTakesScores,
  isGamePastScoresWindow,
  ProviderSyncKind,
} from '@poolmaster/shared/domain';
import { roundLabels } from '@poolmaster/shared/display-strings';
import type { EventGamesReads } from './event-games-reader';
import { SportEventError } from './errors';
import { combineJobsForWrite, NO_JOBS_FOR_WRITE, type JobsForWrite } from '../background-jobs/background-job-queue';
import type { EventDerivations } from './event-derivations';
import type { GameResultsReads } from './game-results-reader';
import { DomainEventType, type DomainEvents } from '../domain-events';
import { findReseededPlaceGaps, findRoundMatchupProblems, findUnevenReseedGroups, proposeRoundMatchups, reseededRounds, roundPlacementBlocker, type ReseedBye, type RoundMatchup } from './bracket-reseed';
import { reseedByesOf } from './seeded-bracket';
import { describeSide, findBracketProblems } from './bracket-problems';
import type { EventLockRule, LockRuleReader } from '../sport-catalog/lock-rule-reader';
import { gameLockOf } from './lock-time-service';
import { gamesHeldByOverrides } from '../admin-overrides/held-rows';
import { requireYearOpen, type ChampionshipYearFrozenRead } from '../championship/year-open';

/** Where a match's winner moves on to: the next match, by round and number, and the side it fills there. */
interface BracketAdvance extends MatchPlace {
  sideNumber: number;
}

/** One side of a match being loaded: its team, or null while it is not known, and where it plays Game 1. */
export interface BracketSideInput {
  sideNumber: number;
  sportEventParticipantId: string | null;
  homeAway: HomeAway;
  /** When the team was set (10h.2d): its seat's time for a bracket built from seats; left out, the time of the load. */
  teamSetAt?: Date | null;
}

/** One match of a bracket as the admin loads it, numbered within its round (#2161). */
export interface BracketMatchInput extends MatchPlace {
  /** Side 1 and side 2 (#2184). */
  sides: readonly BracketSideInput[];
  isNeutralSite: boolean;
  scheduledDate: Date | null;
  /**
   * How precise `scheduledDate` is, as the feed sent it (#3068). Omitted for a root admin's entry
   * (a test bracket), which is always a time of day (DATE_TIME).
   */
  scheduledDatePrecision?: StartPrecision | null;
  /** Null for the final, the one match whose winner goes nowhere; in a reseeded bracket, also a match before a reseed. */
  advancesTo: BracketAdvance | null;
  /**
   * Where a semifinal's loser goes (#2353): the third-place match and the side it fills, as the
   * slot definitions link them. Omitted or null for every other match.
   */
  loserAdvancesTo?: BracketAdvance | null;
  /** The seed group of the event's competition the match is played inside; omitted or null for none. */
  seedGroupId?: string | null;
}

/** A match the sync makes from a feed game (#3265): the provider id of its Game 1, or null when another event's Game holds it (a moved game). */
export type FeedBracketMatchInput = BracketMatchInput & { gameOneExternalId: string | null };

/**
 * A load from a feed (#3265): the provider whose ids its Game 1s are written with, and its matches.
 */
export interface FeedBracketLoad {
  providerCode: ProviderCode;
  matches: readonly FeedBracketMatchInput[];
}

/**
 * A stored match as a bracket reload matches it to the feed's (#3500, #4035): its place, its ids and
 * its Games' ids and numbers.
 */
export type ReloadedMatch = Pick<SportEventRoundMatchStructure, 'id' | 'roundNumber' | 'matchNumber'> & {
  games: ReadonlyArray<Pick<SportEventRoundMatchScheduledGame, 'id' | 'gameNumber'>>;
};

/**
 * The event's stored bracket as a reload takes it: read by the feed's placement in the write's own
 * unit of work, under the event's lock, so the reload reads no match itself.
 */
export interface ReloadedBracket {
  matches: readonly ReloadedMatch[];
  /** The load's provider's id of each Game that holds one, by the Game's id. */
  providerIdOf: ReadonlyMap<string, string>;
}

/**
 * A stored match as an edit of it names it: read by the caller in the write's own unit of work, under
 * the event's lock, so the edit reads no match itself.
 */
export type HeldBracketMatch = Pick<SportEventRoundMatchStructure, 'id' | 'sportEventId' | 'roundNumber' | 'matchNumber' | 'scheduledDate'>;

/** One match edit; a value left out keeps what is stored. Its teams and its site are no edit: a bracket load writes them. */
export interface BracketMatchEdit {
  /**
   * The match's kickoff, which is its Game 1's, with how precise it is (#3068), or null to clear
   * it, and who writes it (#3281): the feed, a root admin's entry, or a test event's route.
   */
  kickoff?: { scheduled: StartWithPrecision | null; source: FactSource };
  /** Where each side plays Game 1, by side number: the sync's only change to an existing match's sides. */
  gameOneHomeAway?: readonly { sideNumber: number; homeAway: HomeAway }[];
}

/**
 * Whether a link fills side `sideNumber` of `matchId`: an earlier match's winner, or its loser, as
 * a play-in's loser plays on in another of its games (#2369, #2778).
 */
function isFedSide(bracket: readonly SportEventRoundMatchStructure[], matchId: string, sideNumber: number): boolean {
  return bracket.some((other) => (other.advancesToMatchId === matchId && other.advancesToSideNumber === sideNumber)
    || (other.loserAdvancesToMatchId === matchId && other.loserAdvancesToSideNumber === sideNumber));
}

/** A match being created, on its sides (#2046), in side-number order. */
/** Each side to write, its team set at its seat's time where it says one, else at `now` (10h.2d); an empty side at none. */
function sidesOfInput(match: Pick<BracketMatchInput, 'sides'> & MatchPlace, now: Date): readonly [MatchSideWrite, MatchSideWrite] {
  const sideWrite = (sideNumber: number): MatchSideWrite => {
    const side = match.sides.find((each) => each.sideNumber === sideNumber);
    // Every load names side 1 and side 2 once each: the request schema, the feed slate and the seated bracket all build both.
    if (side === undefined) throw new Error(`${describeSide(match, sideNumber)} is missing from the load.`);
    const { sportEventParticipantId, homeAway, teamSetAt } = side;
    return { sideNumber, sportEventParticipantId, homeAway, teamSetAt: sportEventParticipantId === null ? null : teamSetAt === undefined ? now : teamSetAt };
  };
  return [sideWrite(1), sideWrite(2)];
}

/** An edit, as the stored match's patch. */
function toEdit({ kickoff, ...edit }: BracketMatchEdit): SportEventRoundMatchEdit {
  const kickoffWrite = kickoff === undefined ? {} : { kickoff: { scheduled: kickoff.scheduled === null ? null : { scheduledDate: kickoff.scheduled.at, scheduledDatePrecision: kickoff.scheduled.precision }, source: kickoff.source } };
  return { ...edit, ...kickoffWrite };
}

/**
 * Whether a round's stored matches are a round of games a later game can join (#2241): the round
 * holds matches, each with both teams, none sending its winner or loser on and none fed by another
 * match, and either the event plays a knockout round (a tournament: its group matchdays come before
 * its knockout rounds, their games arriving as the feed places them) or the event is a draft and
 * the round is a round of games (a week whose games are played already, #3265, which takes a game
 * the feed adds rather than being reloaded). A bracket's round, whose matches are linked or wait
 * for their teams, never is; nor is a released week event's one round (an NFL week, a league
 * matchweek), whose games are fixed, so a game the feed adds later is logged rather than joined.
 */
export function roundTakesMoreGames(
  stored: readonly SportEventRoundMatchStructure[],
  roundNumber: number,
  rounds: ReadonlyArray<Pick<SportEventRound, 'slot' | 'roundNumber'>>,
  eventStatus: SportEventStatus,
): boolean {
  const draftRoundOfGames = eventStatus === SportEventStatus.DRAFT
    && rounds.some((round) => round.roundNumber === roundNumber && !playsKnockoutRounds(round.slot.slotKind));
  if (!draftRoundOfGames && !rounds.some((round) => playsKnockoutRounds(round.slot.slotKind))) return false;
  const round = stored.filter((match) => match.roundNumber === roundNumber);
  const ids = new Set(round.map((match) => match.id));
  const fed = stored.some((match) => (match.advancesToMatchId !== null && ids.has(match.advancesToMatchId))
    || (match.loserAdvancesToMatchId !== null && ids.has(match.loserAdvancesToMatchId)));
  return round.length > 0 && !fed && round.every((match) => match.advancesToMatchId === null && match.loserAdvancesToMatchId === null
    && match.sides.every((side) => side.sportEventParticipantId !== null));
}

/** What a load kept (#3500): the matches left in place because something held them, which the caller gives their kickoffs. */
interface LoadedBracket {
  kept: HeldBracket['kept'];
}

/** A reseeded round with what its pairing is worked out from, and why it cannot be placed yet (null when it can). */
interface ReseededRound {
  bracket: SportEventRoundMatchStructure[];
  seedOf: Map<string, number | null>;
  byes: ReseedBye[];
  blocker: ReturnType<typeof roundPlacementBlocker>;
}

/** A reload that holds nothing: every stored match goes, every new one takes a new id. */
const NOTHING_HELD: HeldBracket = { kept: [], droppedOverrideIds: [], droppedTiebreakerSlotIds: [] };

/** A match's Game 1, which every match has from the start. */
function gameOneOf(match: ReloadedMatch): ReloadedMatch['games'][number] {
  const game = match.games.find((each) => each.gameNumber === 1);
  if (game === undefined) throw new Error(`Match ${match.id} has no Game 1.`);
  return game;
}

export interface SportEventBracketServiceDeps {
  /** Whether the row's championship year takes no change any more (#4017): each root admin write here is refused then (`requireYearOpen`). */
  years: ChampionshipYearFrozenRead;
  sportEvents: Pick<SportEventRepository, 'findPlay' | 'findSport' | 'findSyncDetail'>;
  rounds: Pick<SportEventRoundRepository, 'findBySportEvent'>;
  field: SportEventParticipantRepository;
  /** The writes of the bracket: its load, added rounds, a match's edit and a reseeded round's teams. */
  matches: Pick<SportEventRoundMatchRepository, 'replaceBracket' | 'addMatches' | 'edit' | 'placeSides'>;
  /** The event's matches as their shape: what a release still waits on, a reseeded round's bracket, the one match whose spread is set, and the Games a squares contest can be on (#4064); as scheduled: the event's games route and the match a spread changed. */
  eventGames: Pick<EventGamesReads, 'eventShapes' | 'shapeAtPlace' | 'squaresGameChoices' | 'gameSchedules' | 'matchSchedule'>;
  /** The route of one Game's result, and whether a reseeded round has begun. */
  gameResults: Pick<GameResultsReads, 'eventGameResult' | 'roundHoldsPeriodScore'>;
  /** The event's row lock, taken before a bracket load or added rounds read the Games (#3555). */
  scopeLocks: Pick<ScopeLocks, 'lock'>;
  /** The seats of the bracket's Season slots, read for the byes a reseeded round's teams include (#2749). */
  seats: Pick<BracketSeatRepository, 'findSlotSeats'>;
  /** Whether a game has picks: a released game's spread is fixed once it has (#720). */
  predictions: Pick<ContestEntryRoundMatchPredictionRepository, 'hasAnyOnMatch'>;
  /** A game's new time can move its contests' entry reminders (#1170). */
  contests: Pick<ContestRepository, 'recheckRemindersOnEvent'>;
  /** What follows each results, field or game change it writes (#1946): the app's one map. */
  domainEvents: Pick<DomainEvents, 'collect'>;
  /** A bracket write's new results version (#3113). */
  derivations: Pick<EventDerivations, 'afterResults'>;
  /** The lock rule of the event's sport league, which each new Game's lock is worked out by before its insert (#3376). */
  lockRules: Pick<LockRuleReader, 'findRule'>;
  /**
   * What a bracket reload keeps of the stored bracket (#3500): the overrides on its Games and their
   * sides, and the slots' tiebreaker Games.
   */
  held: {
    overrides: Pick<AdminOverrideRepository, 'overridesOnGames'>;
    tiebreakers: Pick<SlotTiebreakerRepository, 'findTiebreakerGameIds'>;
  };
  newId?: () => string;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** Owns an event's bracket: its matches, their links and the reseed; read a bracket here. */
export class SportEventBracketService {
  constructor(private readonly deps: SportEventBracketServiceDeps) {}

  /** The event's matches as they are scheduled, with who won each, in round order, then match-number order; empty until its bracket is loaded. No score. */
  async listSchedule(sportEventId: string): Promise<SportEventRoundMatchSchedule[]> {
    await this.requireBracketEvent(sportEventId);
    return this.deps.eventGames.gameSchedules([sportEventId]);
  }

  /** One Game's result by its id: 404 BRACKET_MATCH_NOT_FOUND for a Game that is not the event's. */
  async getGameResult(sportEventId: string, gameId: string): Promise<SportEventRoundMatchGame> {
    await this.requireBracketEvent(sportEventId);
    const found = await this.deps.gameResults.eventGameResult(sportEventId, gameId);
    if (found === null) throw new SportEventError(`Sport event ${sportEventId} has no Game ${gameId}.`, 'BRACKET_MATCH_NOT_FOUND', 404);
    return found;
  }

  /**
   * The Games a squares contest can be played on now (#2050), the default
   * first: what Create contest lists, and the one rule create checks a chosen Game against.
   * 422 SPORT_EVENT_NOT_BRACKET for an event that plays no matches.
   */
  async listSquaresGameChoices(sportEventId: string): Promise<SquaresGameChoice[]> {
    await this.requireBracketEvent(sportEventId);
    return this.deps.eventGames.squaresGameChoices(sportEventId, this.deps.now());
  }

  /**
   * Replaces the event's bracket with a feed's load, all or none, its Game 1s written holding their
   * games' provider ids (#3265); a test event's comes from its loaded documents (#3290). 409
   * SPORT_EVENT_BRACKET_LOCKED once the event is released; 422 BRACKET_INVALID with every problem
   * found when its shape is wrong. Each new Game is written with its lock (`gameLockOf`, #3376).
   * A match whose Game or side an override holds, or whose Game is its slot's tiebreaker, and
   * which the reload names again, is kept in place with its ids (#3500); one it no longer names is
   * removed with its overrides, and its slot's tiebreaker choice is cleared, as named steps.
   * `stored` is the bracket the load replaces, which the caller, the feed's placement, read under the
   * event's lock. Answers the matches it kept, never the bracket: the caller reads what it needs of
   * the loaded games itself.
   */
  async loadBracket(sportEventId: string, load: FeedBracketLoad, stored: ReloadedBracket): Promise<LoadedBracket> {
    const matches = load.matches;
    // The event's row first (#3555): a slot's tiebreaker write takes it before it reads the slots,
    // so the Games read and replaced here and the Game a slot names take turns.
    await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId });
    const event = await this.requireBracketEvent(sportEventId);
    this.assertPairingsEditable(event);
    const [rounds, field] = await Promise.all([
      this.deps.rounds.findBySportEvent(sportEventId),
      this.deps.field.findBySportEvent(sportEventId),
    ]);
    const problems = findBracketProblems(matches, {
      roundNumbers: new Set(rounds.map((round) => round.roundNumber)),
      finalRoundNumbers: finalRoundsOfInput(matches, rounds),
      fieldIds: new Set(field.map((entry) => entry.id)),
      reseeds: reseedsOf(rounds),
      nonKnockoutRounds: roundsOfGames(rounds),
    });
    if (problems.length > 0) {
      this.deps.logger?.warn({ sportEventId, matches: matches.length, problems }, 'Refused a bracket with problems');
      throw new SportEventError(`The bracket cannot be loaded: ${problems.join('; ')}.`, 'BRACKET_INVALID', 422);
    }

    // Only a draft's bracket is reloaded (`assertPairingsEditable`), so a held match it no longer names may go.
    const held = await this.heldOf(sportEventId, load, stored);
    const lockRule = await this.deps.lockRules.findRule(event.sportLeagueId);
    const writes = this.bracketWrite(load, lockRule, held.idOf);
    const followUps = combineJobsForWrite(await this.gamesWrite(sportEventId), await this.placedPastScoresWindow(sportEventId, load, lockRule.timeZone));
    await this.deps.matches.replaceBracket(sportEventId, writes, followUps.jobs, held.bracket);
    followUps.queued();
    await this.resultsChanged(sportEventId);
    this.deps.logger?.info({ sportEventId, matches: matches.length, kept: held.bracket.kept.length, droppedOverrides: held.bracket.droppedOverrideIds.length }, 'Loaded bracket');
    return { kept: held.bracket.kept };
  }

  /**
   * What a reload keeps of the stored bracket (#3500): each stored match an override (of any
   * status) or its slot's tiebreaker choice holds is matched to the reload's match by its model
   * keys alone (its Game 1's provider id where the feed's write names one, else its round and
   * number) and kept with its ids. A held match the reload does not name goes, its overrides and
   * its slot's tiebreaker choice removed first.
   */
  private async heldOf(sportEventId: string, load: FeedBracketLoad, stored: ReloadedBracket): Promise<{ bracket: HeldBracket; idOf: (place: MatchPlace) => string | undefined }> {
    const gameIds = stored.matches.flatMap((match) => match.games.map((game) => game.id));
    const [byOverrides, slots] = await Promise.all([
      gamesHeldByOverrides(this.deps.held.overrides, gameIds),
      gameIds.length === 0 ? Promise.resolve([]) : this.deps.held.tiebreakers.findTiebreakerGameIds(sportEventId),
    ]);
    const tiebreakerSlotOf = new Map(slots.map((slot) => [slot.gameId, slot.sportEventSlotId] as const));
    const heldMatches = stored.matches.filter((match) => match.games.some((game) => byOverrides.held.has(game.id) || tiebreakerSlotOf.has(game.id)));
    if (heldMatches.length === 0) return { bracket: NOTHING_HELD, idOf: () => undefined };
    const inputs = load.matches;
    const keptAt = new MatchPlaceMap<ReloadedMatch>([]);
    const taken = new Set<string>();
    for (const input of inputs) {
      const externalId = input.gameOneExternalId;
      const match = heldMatches.find((each) => !taken.has(each.id) && (externalId !== null
        ? stored.providerIdOf.get(gameOneOf(each).id) === externalId
        : each.roundNumber === input.roundNumber && each.matchNumber === input.matchNumber));
      if (match === undefined) continue;
      taken.add(match.id);
      keptAt.set(input, match);
    }
    const standingKickoff = new Set(byOverrides.overrides.flatMap((override) => (override.fact === AdminOverrideFact.GAME_KICKOFF && override.status !== AdminOverrideStatus.CLOSED ? [override.where.gameId] : [])));
    const kept = heldMatches.filter((match) => taken.has(match.id)).map((match) => ({ id: match.id, gameOneId: gameOneOf(match).id, keepsKickoff: standingKickoff.has(gameOneOf(match).id) }));
    const droppedGames = new Set(heldMatches.filter((match) => !taken.has(match.id)).flatMap((match) => match.games.map((game) => game.id)));
    const droppedOverrideIds = byOverrides.overrides.flatMap((override) => ((override.where.subject === AdminOverrideSubject.GAME || override.where.subject === AdminOverrideSubject.GAME_SIDE || override.where.subject === AdminOverrideSubject.GAME_PLAYER_STAT) && droppedGames.has(override.where.gameId) ? [override.id] : []));
    const droppedTiebreakerSlotIds = [...tiebreakerSlotOf].flatMap(([gameId, slotId]) => (droppedGames.has(gameId) ? [slotId] : []));
    if (droppedOverrideIds.length > 0) this.deps.logger?.warn({ sportEventId, droppedOverrideIds }, 'A bracket reload removed overrides of matches it no longer names');
    return { bracket: { kept, droppedOverrideIds, droppedTiebreakerSlotIds }, idOf: (place) => keptAt.get(place)?.id };
  }

  /**
   * Adds matches to the bracket (#2241), all or none, leaving every stored match as it is: a
   * tournament's group matchdays and knockout rounds as its feed places their games, and a game the
   * feed places later in a round of games already written (`roundTakesMoreGames`). It may run after
   * release, since a new match has no pick to change. A feed's Game 1s are written holding their
   * games' provider ids (#3265). 422 BRACKET_INVALID for a match in a round holding a bracket's
   * matches, one in a stored match's place, one sending a winner or loser on into a round of games,
   * one naming a team that already plays a stored match of its knockout round, and each problem
   * `findBracketProblems` finds in a round's new matches (a team named twice in a knockout round,
   * one on both sides of a game, one off the field), round by round. A round of games limits
   * nothing about how often a team plays in it. Each new Game is written with its lock
   * (`gameLockOf`, #3376). `stored` is every match of the event, which the caller, the feed's
   * placement of games, read under the event's lock; it also reads the new matches itself.
   */
  async addRoundMatches(sportEventId: string, load: FeedBracketLoad, stored: readonly SportEventRoundMatchStructure[]): Promise<void> {
    const matches = load.matches;
    // The event's row first, as `loadBracket` takes it (#3555).
    await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId });
    const event = await this.requireBracketEvent(sportEventId);
    const [rounds, field] = await Promise.all([
      this.deps.rounds.findBySportEvent(sportEventId),
      this.deps.field.findBySportEvent(sportEventId),
    ]);
    const storedRounds = new Set(stored.map((match) => match.roundNumber));
    const storedPlaces = new MatchPlaceMap(stored.map((match) => [match, match] as const));
    const nonKnockoutRounds = roundsOfGames(rounds);
    const context = {
      roundNumbers: new Set(rounds.map((round) => round.roundNumber)),
      finalRoundNumbers: null,
      fieldIds: new Set(field.map((entry) => entry.id)),
      reseeds: reseedsOf(rounds),
      nonKnockoutRounds,
    };
    const roundNumbers = [...new Set(matches.map((match) => match.roundNumber))].sort((left, right) => left - right);
    const problems = roundNumbers.flatMap((roundNumber) => {
      const added = matches.filter((match) => match.roundNumber === roundNumber);
      if (!storedRounds.has(roundNumber)) return findBracketProblems(added, context);
      if (!roundTakesMoreGames(stored, roundNumber, rounds, event.status)) return [`round ${roundNumber} already holds a bracket's matches`];
      // A knockout round names a team once (#2241); a round of games names it as often as it plays (#3265).
      const playing = new Set(nonKnockoutRounds.has(roundNumber) ? [] : stored.filter((match) => match.roundNumber === roundNumber).flatMap(matchParticipantIds));
      return [
        ...added.flatMap((match) => [
          ...(storedPlaces.has(match) ? [`${describeMatchPlace(match)} already holds a match`] : []),
          ...(match.advancesTo !== null || (match.loserAdvancesTo ?? null) !== null ? [`${describeMatchPlace(match)} sends a team on, but round ${roundNumber} is a round of games`] : []),
          ...(match.sides.some((side) => side.sportEventParticipantId !== null && playing.has(side.sportEventParticipantId))
            ? [`${describeMatchPlace(match)} names a team that already plays in round ${roundNumber}`] : []),
        ]),
        ...findBracketProblems(added, context),
      ];
    });
    if (problems.length > 0) {
      this.deps.logger?.warn({ sportEventId, matches: matches.length, problems }, 'Refused new rounds with problems');
      throw new SportEventError(`The rounds cannot be added: ${problems.join('; ')}.`, 'BRACKET_INVALID', 422);
    }
    // New matches only: every one takes a new id.
    const lockRule = await this.deps.lockRules.findRule(event.sportLeagueId);
    const writes = this.bracketWrite(load, lockRule, () => undefined);
    const followUps = combineJobsForWrite(await this.gamesWrite(sportEventId), await this.placedPastScoresWindow(sportEventId, load, lockRule.timeZone));
    await this.deps.matches.addMatches(sportEventId, writes, followUps.jobs);
    followUps.queued();
    await this.resultsChanged(sportEventId);
    this.deps.logger?.info({ sportEventId, rounds: roundNumbers, matches: matches.length }, 'Added rounds to the bracket');
  }

  /** A feed's load as the repository writes it, with each Game 1's provider id (#3265). */
  private bracketWrite(load: FeedBracketLoad, lockRule: EventLockRule, idOf: (place: MatchPlace) => string | undefined): { providerCode: ProviderCode; matches: FeedMatchWrite[] } {
    return { providerCode: load.providerCode, matches: this.matchWrites(load.matches, lockRule, idOf).map(({ input, write }) => ({ ...write, gameOneExternalId: input.gameOneExternalId })) };
  }

  /**
   * The rows of matches about to be written, each with a new id, its links to the others' ids and
   * its Game 1's lock by the one lock rule (#3376), beside the input it was made from (so a feed
   * match's Game 1 provider id joins its own row).
   */
  private matchWrites<Input extends BracketMatchInput>(matches: readonly Input[], lockRule: EventLockRule, idOf: (place: MatchPlace) => string | undefined): Array<{ input: Input; write: SportEventRoundMatchWrite }> {
    const newId = this.deps.newId ?? randomUUID;
    const now = this.deps.now();
    // A kept match's write carries its own id (#3500); every other match a new one.
    const idByPlace = new MatchPlaceMap(matches.map((match) => [match, idOf(match) ?? newId()] as const));
    return matches.map((match) => {
      const kickoff = kickoffOfInput(match);
      const scheduledDatePrecision = kickoff?.precision ?? null;
      return { input: match, write: {
        id: idByPlace.get(match) as string,
        roundNumber: match.roundNumber,
        matchNumber: match.matchNumber,
        sides: sidesOfInput(match, now),
        isNeutralSite: match.isNeutralSite,
        scheduledDate: match.scheduledDate,
        scheduledDatePrecision,
        seedGroupId: match.seedGroupId ?? null,
        advancesToMatchId: match.advancesTo ? idByPlace.get(match.advancesTo) as string : null,
        advancesToSideNumber: match.advancesTo ? match.advancesTo.sideNumber : null,
        loserAdvancesToMatchId: match.loserAdvancesTo ? idByPlace.get(match.loserAdvancesTo) as string : null,
        loserAdvancesToSideNumber: match.loserAdvancesTo ? match.loserAdvancesTo.sideNumber : null,
        // A new Game: not cancelled, not moved, and no lock yet.
        gameOneLock: gameLockOf({ status: MATCH_INITIAL_STATUS, moved: false, kickoff, lock: null }, lockRule, now),
      } };
    });
  }

  /**
   * Edits one match: its kickoff, which is its Game 1's, and where each side plays Game 1. Both can
   * change at any point, after release too. The match is the caller's, read in this write's unit of
   * work, and nothing of it is read or answered again. Called by the feed's placement for a game
   * that moved, and by a root admin's kickoff (`writeAdminGameKickoff`), which has checked the Game
   * is the event's.
   *
   * Don't use for: a match's spread (use `setSpread`, or `carrySpread` for a rebuilt draft); its
   * teams or its site (a load, `loadBracket`).
   */
  async updateMatch(match: HeldBracketMatch, edit: BracketMatchEdit): Promise<void> {
    const { sportEventId } = match;
    // The event's row before the edit's first write: the edit ends by moving its results version (#3113).
    await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId });
    const followUps = await this.gamesWrite(sportEventId);
    await this.deps.matches.edit(match.id, toEdit(edit), followUps.jobs);
    followUps.queued();
    await this.resultsChanged(sportEventId);
    // A squares grid closes at its game's start (#1170).
    if (edit.kickoff !== undefined && edit.kickoff.scheduled?.at.getTime() !== match.scheduledDate?.getTime()) {
      await this.deps.contests.recheckRemindersOnEvent(sportEventId, this.deps.now());
    }
    this.deps.logger?.info({ sportEventId, ...matchPlaceOf(match) }, 'Updated bracket match');
  }

  /**
   * Sets a game's spread (#720, #3673), side 1's, or clears it with null: the one entry of a
   * spread, on any event, loaded, synced or built by hand, the same for every league. No feed of
   * ours sends a spread, so the admin's value is the value: a plain entry, with no override and no
   * note. It can change freely until release; after it, only while no entry has picked the game
   * (409 MATCH_SPREAD_LOCKED), and never back to none (422 MATCH_SPREAD_REQUIRED). The same spread
   * sent again changes nothing and is never refused. A board shows and scores against it, so a
   * changed spread moves the event's results version (#3113), under the event's lock taken first.
   * 409 CHAMPIONSHIP_YEAR_CLOSED once its championship year is closing or settled (#4017).
   * Called by the spread's route.
   *
   * Don't use for: putting a draft's own spread back after its bracket is rebuilt (use `carrySpread`).
   */
  async setSpread(sportEventId: string, place: MatchPlace, spread: number | null): Promise<SportEventRoundMatchSchedule> {
    // The event's row before the first read: the check that no entry picked the game and the write line up with its other writers (#3113).
    await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId });
    await requireYearOpen(this.deps.years, { sportEventId });
    const event = await this.requireBracketEvent(sportEventId);
    const match = await this.deps.eventGames.shapeAtPlace(sportEventId, place);
    if (match === null) {
      throw new SportEventError(`Sport event ${sportEventId} has no ${describeMatchPlace(place)}.`, 'BRACKET_MATCH_NOT_FOUND', 404);
    }
    if (spread === matchSpread(match)) return this.deps.eventGames.matchSchedule(match.id);
    if (event.status !== SportEventStatus.DRAFT) {
      this.assertSpreadKept(event, match, spread);
      await this.assertSpreadUnpicked(event, match);
    }
    await this.writeSpread(match, spread);
    return this.deps.eventGames.matchSchedule(match.id);
  }

  /**
   * Puts back a spread an admin set on a draft's match whose bracket the feed rebuilt (#1737), on
   * the match that replaced it. The match is the caller's, read in this write's unit of work. A
   * draft has no picks, so nothing is judged. Called by the feed's placement, after a load.
   *
   * Don't use for: a spread an admin enters, or any match of a released event (use `setSpread`,
   * which refuses a change to a picked game).
   */
  async carrySpread(match: HeldBracketMatch & Pick<SportEventRoundMatchStructure, 'sides'>, spread: number): Promise<void> {
    if (spread === matchSpread(match)) return;
    // The event's row before the write, as `setSpread` takes it (#3113); the load holds it already.
    await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId: match.sportEventId });
    await this.writeSpread(match, spread);
  }

  /** The one write of a spread, with what follows it: the event's boards show it, so its results version moves (#3113). */
  private async writeSpread(match: HeldBracketMatch, spread: number | null): Promise<void> {
    const { sportEventId } = match;
    const followUps = await this.gamesWrite(sportEventId);
    await this.deps.matches.edit(match.id, { spread }, followUps.jobs);
    followUps.queued();
    await this.resultsChanged(sportEventId);
    this.deps.logger?.info({ sportEventId, ...matchPlaceOf(match), spread }, 'Set a game\'s spread');
  }

  /**
   * What still stops the event's release on its bracket's account (design Q3.6), in words an
   * admin can act on: every side of every match named or filled by an earlier winner, nobody
   * withdrawn left in it, and on a seated bracket every active field member in it. A seated bracket
   * states every place before play; a fed draw states a round's places only once the feed sends its
   * games, so a team that enters a later round is in the field and on no match until then (#3837). A reseeded round's empty
   * sides wait for the round before's winners, so in each of its regions there must be exactly one
   * per match of the round before that links nowhere (a bye team left out shows here). Empty for an
   * event whose sport plays no bracket.
   */
  async releaseBlockers(event: SportEvent): Promise<string[]> {
    if (!eventPlaysMatches(event)) {
      return [];
    }
    const [bracket, field] = await Promise.all([
      this.deps.eventGames.eventShapes([event.id]),
      this.deps.field.findTeamRows(event.id),
    ]);
    if (bracket.length === 0) {
      return ['its bracket is not loaded'];
    }
    // A reseeded round's teams are placed after the round before it is played: read off the
    // matches' own slots, so the rounds are read only to name a gap.
    const placedLater = reseededRounds(bracket);
    const reseeds = placedLater.size > 0;
    // A bye waits out its round's pairing on its seat (#2749): it is in the bracket, though no side names it yet.
    const byes = reseeds ? await this.reseedByes(bracket, field) : [];
    const named = new Set<string>(byes.map((bye) => bye.sportEventParticipantId));
    let emptySides = 0;
    for (const match of bracket) {
      for (const { sideNumber, sportEventParticipantId } of match.sides) {
        if (sportEventParticipantId !== null) {
          named.add(sportEventParticipantId);
        } else if (!isFedSide(bracket, match.id, sideNumber) && !placedLater.has(match.roundNumber)) {
          emptySides += 1;
        }
      }
    }

    const { participant } = sportVocabulary(eventSportDefinition(event));
    const blockers: string[] = [];
    if (emptySides > 0) {
      blockers.push(`${emptySides} bracket place(s) have no ${participant.one} and no earlier match to fill them`);
    }
    const gaps = reseeds ? findReseededPlaceGaps(bracket, byes) : [];
    const uneven = reseeds ? findUnevenReseedGroups(bracket, byes) : [];
    if (gaps.length > 0 || uneven.length > 0) {
      const nameOfRound = roundLabels(await this.deps.rounds.findBySportEvent(event.id));
      for (const gap of gaps) {
        const where = gap.seedGroupName === null ? nameOfRound(gap.roundNumber) : `${nameOfRound(gap.roundNumber)} in ${gap.seedGroupName}`;
        blockers.push(`${where} has ${gap.openPlaces} open place(s) for ${gap.winnersToCome} ${nameOfRound(gap.roundNumber - 1)} winner(s) still to come`);
      }
      for (const group of uneven) {
        blockers.push(`${nameOfRound(group.roundNumber)} has ${group.teamsToCome} ${group.seedGroupName ?? 'group'} team(s) to come, but a group's teams meet in pairs until one is left`);
      }
    }
    // Whether the bracket is seated is read only when a team is off every match, so a full bracket reads no more.
    const unplaced = field.filter((entry) => isInField(entry) && !named.has(entry.id)).length;
    const missing = unplaced > 0 && (await this.deps.field.isSeated(event.id)) ? unplaced : 0;
    if (missing > 0) {
      blockers.push(`${missing} active ${participant.many} are not in the bracket`);
    }
    const withdrawn = field.filter((entry) => !isInField(entry) && named.has(entry.id)).length;
    if (withdrawn > 0) {
      blockers.push(`${withdrawn} withdrawn ${participant.many} are still in the bracket`);
    }
    return blockers;
  }

  /**
   * The reseeded pairing the server proposes for one round of a reseeded bracket (#722): in each
   * region the best seed left hosts the worst. 422 BRACKET_NOT_RESEEDED for a sport league whose
   * bracket does not reseed, or a round its links fill; 409 BRACKET_ROUND_NOT_FINISHED while the
   * round before has a match without a result; 409 BRACKET_ROUND_ALREADY_PLAYED once the round has
   * started; 422 BRACKET_INVALID when the teams left do not fit the round's places. Called by the
   * root admin's route, which shows why a round cannot be placed yet.
   *
   * Don't use for: a sync's check of a round that may not be open (use `proposeOpenRound`).
   */
  async proposeRoundMatchups(sportEventId: string, roundNumber: number): Promise<RoundMatchup[]> {
    return this.proposalOf(sportEventId, roundNumber, await this.requireReseededRound(sportEventId, roundNumber));
  }

  /**
   * The pairing `proposeRoundMatchups` proposes, or null while the round cannot be placed: the round
   * before has a match without a result, or the round has started (`roundPlacementBlocker`). Its
   * other refusals stand. Called by the feed's placement, which leaves such a round alone.
   *
   * Don't use for: telling an admin why a round is not open (use `proposeRoundMatchups`).
   */
  async proposeOpenRound(sportEventId: string, roundNumber: number): Promise<RoundMatchup[] | null> {
    const round = await this.reseededRound(sportEventId, roundNumber);
    return round.blocker === null ? this.proposalOf(sportEventId, roundNumber, round) : null;
  }

  /** The pairing of a round that can be placed now, from its bracket, seeds and byes. */
  private proposalOf(sportEventId: string, roundNumber: number, { bracket, seedOf, byes }: Pick<ReseededRound, 'bracket' | 'seedOf' | 'byes'>): RoundMatchup[] {
    const { matchups, problems } = proposeRoundMatchups(bracket, roundNumber, seedOf, byes);
    if (problems.length > 0) {
      this.deps.logger?.warn({ sportEventId, roundNumber, problems }, 'Could not propose a reseeded round');
      throw new SportEventError(`Round ${roundNumber} cannot be reseeded: ${problems.join('; ')}.`, 'BRACKET_INVALID', 422);
    }
    return matchups;
  }

  /**
   * Places a reseeded round's teams (#722): both sides of every match of the round, all or none.
   * The refusals of `proposeRoundMatchups`, and 422 BRACKET_INVALID when a match is set twice or
   * left out, a team is not one left in the round or plays twice, a team leaves its region, or a
   * team holding its place (a bye, a link's winner) is moved. It can be set again until the round
   * starts. Called by the feed's placement, which reads the placed matches itself.
   */
  async setRoundMatchups(sportEventId: string, roundNumber: number, matchups: readonly RoundMatchup[]): Promise<void> {
    // The event's row before the round's first write: the write ends by moving its results version (#3113).
    await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId });
    const { bracket, seedOf, byes } = await this.requireReseededRound(sportEventId, roundNumber);
    const problems = findRoundMatchupProblems(bracket, roundNumber, matchups, seedOf, byes);
    if (problems.length > 0) {
      this.deps.logger?.warn({ sportEventId, roundNumber, problems }, 'Refused a reseeded round with problems');
      throw new SportEventError(`Round ${roundNumber} cannot be set: ${problems.join('; ')}.`, 'BRACKET_INVALID', 422);
    }
    // A reseeded round's matchups are numbered within the round.
    const idByNumber = new Map(bracket.filter((match) => match.roundNumber === roundNumber).map((match) => [match.matchNumber, match.id]));
    const followUps = await this.gamesWrite(sportEventId);
    await this.deps.matches.placeSides(matchups.map((matchup) => ({
      id: idByNumber.get(matchup.matchNumber) as string,
      sides: matchup.sides,
    })), this.deps.now(), followUps.jobs);
    followUps.queued();
    await this.resultsChanged(sportEventId);
    this.deps.logger?.info({ sportEventId, roundNumber, matches: matchups.length }, 'Placed a reseeded round');
  }

  /** A released event's reseeded round that can be placed now, refused with its blocker (409) when it cannot. */
  private async requireReseededRound(sportEventId: string, roundNumber: number): Promise<ReseededRound> {
    const round = await this.reseededRound(sportEventId, roundNumber);
    if (round.blocker !== null) {
      this.deps.logger?.warn({ sportEventId, roundNumber, code: round.blocker.code }, 'Refused to place a reseeded round');
      throw new SportEventError(`Round ${roundNumber} cannot be placed: ${round.blocker.reason}.`, round.blocker.code, 409);
    }
    return round;
  }

  /** The bracket, its seeds and its byes, for a released event's reseeded round, and why it cannot be placed yet. */
  private async reseededRound(sportEventId: string, roundNumber: number): Promise<ReseededRound> {
    const event = await this.requireBracketEvent(sportEventId);
    if (!(await this.reseeds(event))) {
      throw new SportEventError(`Sport event ${sportEventId}'s bracket does not reseed: each winner's next match is fixed by its link.`, 'BRACKET_NOT_RESEEDED', 422);
    }
    if (event.status === SportEventStatus.DRAFT) {
      throw new SportEventError(`Sport event ${sportEventId} is not released yet: set its pairings with the bracket.`, 'SPORT_EVENT_NOT_RELEASED', 409);
    }
    const [bracket, field, holdsPeriodScore] = await Promise.all([
      this.deps.eventGames.eventShapes([sportEventId]),
      this.deps.field.findBySportEvent(sportEventId),
      this.deps.gameResults.roundHoldsPeriodScore(sportEventId, roundNumber),
    ]);
    if (!reseededRounds(bracket).has(roundNumber)) {
      throw new SportEventError(`Round ${roundNumber} of sport event ${sportEventId} is not reseeded: its teams come from the links of the round before.`, 'BRACKET_NOT_RESEEDED', 422);
    }
    return { bracket, blocker: roundPlacementBlocker(bracket, roundNumber, holdsPeriodScore), seedOf: new Map(field.map((entry) => [entry.id, entry.seedNumber ?? null])), byes: await this.reseedByes(bracket, field) };
  }

  /** The teams entering a reseeded round on a bye, from the seats of the slots the bracket's matches are played in (#2749); none where no slot has a seat. */
  private async reseedByes(bracket: readonly SportEventRoundMatchStructure[], field: readonly Pick<SportEventParticipant, 'id' | 'participantId'>[]): Promise<ReseedBye[]> {
    const rounds = [...new Map(bracket.map(({ roundNumber, slot }) => [roundNumber, { roundNumber, seasonSlotId: slot.seasonSlotId, slotKind: slot.slotKind, pairing: slot.pairing }])).values()];
    return reseedByesOf({ rounds, seats: await this.deps.seats.findSlotSeats(rounds.map((round) => round.seasonSlotId)) }, field);
  }

  /** Whether the event's bracket reseeds: its slots are paired by reseeding (#2006). */
  private async reseeds(event: SportEventPlay): Promise<boolean> {
    return reseedsOf(await this.deps.rounds.findBySportEvent(event.id));
  }

  /**
   * A released game keeps a spread once it has one (#720): a pool against the spread checked every
   * spread when it took the week and never checks again, so a cleared spread would score every
   * pick on the game as a push. 422 MATCH_SPREAD_REQUIRED.
   */
  private assertSpreadKept(event: SportEventPlay, match: SportEventRoundMatchStructure, spread: number | null | undefined): void {
    if (spread === null) {
      this.deps.logger?.warn({ sportEventId: event.id, ...matchPlaceOf(match) }, 'Refused clearing a released game\'s spread');
      throw new SportEventError(
        `${describeMatchPlace(match, { sentenceStart: true })} has been released, so its spread can be changed but not cleared.`,
        'MATCH_SPREAD_REQUIRED',
        422,
      );
    }
  }

  /**
   * A released game's spread is corrected only while nobody has picked the game (#720, design
   * Q5.9): a correction then changes no pick already made. 409 MATCH_SPREAD_LOCKED after that.
   */
  private async assertSpreadUnpicked(event: SportEventPlay, match: SportEventRoundMatchStructure): Promise<void> {
    if (await this.deps.predictions.hasAnyOnMatch(match.id)) {
      this.deps.logger?.warn({ sportEventId: event.id, ...matchPlaceOf(match) }, 'Refused a spread change on a game that has picks');
      throw new SportEventError(
        `${describeMatchPlace(match, { sentenceStart: true })} already has picks, so its spread can no longer change.`,
        'MATCH_SPREAD_LOCKED',
        409,
      );
    }
  }

  /** Pairings are the admin's until release, as tiers and prices are. */
  private assertPairingsEditable(event: SportEventPlay): void {
    if (event.status !== SportEventStatus.DRAFT) {
      this.deps.logger?.warn({ sportEventId: event.id, status: event.status }, 'Refused a bracket change on a released sport event');
      throw new SportEventError(
        `Sport event ${event.id} has been released for contests, so its bracket's pairings are locked.`,
        'SPORT_EVENT_BRACKET_LOCKED',
        409,
      );
    }
  }

  /** A bracket write can change what the event's boards show (#1466): a new version of its results (#3113). */
  private async resultsChanged(sportEventId: string): Promise<void> {
    await this.deps.derivations.afterResults([{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId }]);
  }

  /**
   * What a write loading, timing or pairing the event's games carries: what follows a change to its games, and the job that works out its slots' dates, locks and
   * tiebreaker games (`SPORT_EVENT_BRACKET_WRITTEN`). Those are one value per round, each a write of
   * its own, so they follow by job (#2833); a new Game's lock comes with its insert (#3376).
   */
  private async gamesWrite(sportEventId: string): Promise<JobsForWrite> {
    return combineJobsForWrite(
      await this.deps.domainEvents.collect({ type: DomainEventType.SPORT_EVENT_GAMES_CHANGED, sportEventId }),
      await this.deps.domainEvents.collect({ type: DomainEventType.SPORT_EVENT_BRACKET_WRITTEN, sportEventId }),
    );
  }

  /**
   * What a feed's load says when it places Games already behind the scores window (#3278):
   * GAMES_PLACED_PAST_SCORES_WINDOW, so their scores are read at once rather than at the next events
   * sync, when some match it writes kicks off past the window (`isGamePastScoresWindow`) and the
   * event takes scores (`eventTakesScores`). An event with no scores provider says nothing.
   */
  private async placedPastScoresWindow(sportEventId: string, load: FeedBracketLoad, timeZone: string): Promise<JobsForWrite> {
    const now = this.deps.now();
    const placedLate = load.matches.some((match) => {
      const kickoff = kickoffOfInput(match);
      return kickoff !== null && isGamePastScoresWindow(kickoff, timeZone, now);
    });
    if (!placedLate) return NO_JOBS_FOR_WRITE;
    const event = await this.deps.sportEvents.findSyncDetail(sportEventId);
    const scoresProvider = event?.kindSyncProviders.find((each) => each.syncKind === ProviderSyncKind.SCORES);
    if (event === null || scoresProvider === undefined || !eventTakesScores(event, now)) return NO_JOBS_FOR_WRITE;
    return this.deps.domainEvents.collect({ type: DomainEventType.GAMES_PLACED_PAST_SCORES_WINDOW, sportEventId, scoresSyncStart: scoresProvider.syncStart });
  }

  private async requireBracketEvent(sportEventId: string): Promise<SportEventPlay> {
    const event = await this.deps.sportEvents.findPlay(sportEventId);
    if (!event) {
      throw new SportEventError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
    }
    if (!eventPlaysMatches(event)) {
      const sport = await this.deps.sportEvents.findSport(sportEventId);
      if (sport === null) throw new SportEventError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
      this.deps.logger?.warn({ sportEventId, sport }, 'Refused a bracket operation on an event that plays no bracket');
      throw new SportEventError(
        `A ${getSportDefinition(sport).name.toLowerCase()} event is not played as a bracket.`,
        'SPORT_EVENT_NOT_BRACKET',
        422,
      );
    }
    return event;
  }
}

/** A match's kickoff as a load gives it: none without a date, and a timed one when its precision is not given. */
function kickoffOfInput(match: Pick<BracketMatchInput, 'scheduledDate' | 'scheduledDatePrecision'>): StartWithPrecision | null {
  return match.scheduledDate === null ? null : { at: match.scheduledDate, precision: match.scheduledDatePrecision ?? StartPrecision.DATE_TIME };
}

/** The final's rounds of a bracket about to be loaded, by its rounds' slots and its own links (#2006). */
function finalRoundsOfInput(matches: readonly BracketMatchInput[], rounds: readonly SportEventRound[]): Set<number> {
  const slotOf = new Map(rounds.map((round) => [round.roundNumber, round.slot]));
  // A loaded bracket states its links, so its final is where they end (#3722).
  return finalRoundNumbers(matches.flatMap((match) => {
    const slot = slotOf.get(match.roundNumber);
    return slot === undefined ? [] : [{ roundNumber: match.roundNumber, slot, advances: match.advancesTo !== null }];
  }), null);
}

/** The event's rounds of games (#2241, #3265): those played in a slot that plays no knockout round. */
function roundsOfGames(rounds: ReadonlyArray<Pick<SportEventRound, 'roundNumber' | 'slot'>>): ReadonlySet<number> {
  return new Set(rounds.filter((round) => !playsKnockoutRounds(round.slot.slotKind)).map((round) => round.roundNumber));
}

/** Whether a bracket reseeds: its rounds' slots are paired by reseeding rather than fixed links (#2006). */
function reseedsOf(rounds: readonly Pick<SportEventRound, 'slot'>[]): boolean {
  return rounds.some((round) => round.slot.pairing === SlotPairing.RESEEDED);
}
