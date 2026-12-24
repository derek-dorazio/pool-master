/**
 * SportEventBracketService — an event's bracket (#698, the #599 knockout plan §2):
 * its matches, round by round, and where each winner moves on to. Only an event whose sport plays
 * a bracket has one (422 SPORT_EVENT_NOT_BRACKET otherwise).
 *
 * The admin loads the whole bracket at once and edits one match at a time. Pairings are the
 * admin's until the event is released; after that a match's time and site can still move, and
 * its sides are filled by results (#699). Loading checks the bracket's shape; release checks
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
  SportLeagueSeasonRepository,
  EventLockRule,
  AdminOverrideRepository,
  HeldBracket,
  SlotTiebreakerRepository,
  ScopeLocks,
  SportEventRoundMatchGameRepository,
} from '@poolmaster/shared/db';
import {
  eventPlaysMatches,
  type FactSource,
  type StartWithPrecision,
  eventSportDefinition,
  getSportDefinition,
  describeMatchPlace,
  isAtPlace,
  type MatchPlace,
  MatchPlaceMap,
  matchPlaceOf,
  matchParticipantIds,
  HomeAway,
  matchSpread,
  sideOfParticipant,
  sideParticipantId,
  finalRoundNumbers,
  playsKnockoutRounds,
  type ProviderCode,
  SlotPairing,
  type SportEvent,
  type SportEventParticipant,
  type SportEventRound,
  type SportEventRoundMatch,
  SportEventStatus,
  sportVocabulary,
  isInField,
  squaresGameChoices,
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
import { SportEventError } from './errors';
import { combineJobsForWrite, NO_JOBS_FOR_WRITE, type JobsForWrite } from '../background-jobs/background-job-queue';
import type { EventDerivations } from './event-derivations';
import { DomainEventType, type DomainEvents } from '../domain-events';
import { findReseededPlaceGaps, findRoundMatchupProblems, findUnevenReseedGroups, proposeRoundMatchups, reseededRounds, roundPlacementBlocker, type ReseedBye, type RoundMatchup } from './bracket-reseed';
import { reseedByesOf } from './seeded-bracket';
import { gameLockOf } from './lock-time-service';
import { gamesHeldByOverrides } from '../admin-overrides/held-rows';

/** Where a match's winner moves on to: the next match, by round and number, and the side it fills there. */
export interface BracketAdvance extends MatchPlace {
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
 * An admin's load (`loadTestBracket`) is a plain list of `BracketMatchInput`, which carries no id.
 */
export interface FeedBracketLoad {
  providerCode: ProviderCode;
  matches: readonly FeedBracketMatchInput[];
}

/** A test bracket's match as a root admin loads it: its seed group by code, which the load resolves. */
export type TestBracketMatchInput = Omit<BracketMatchInput, 'seedGroupId'> & { seedGroupCode?: string | null };

/** One match edit; a value left out keeps what is stored. */
export interface BracketMatchEdit {
  /** Teams by side number; a side left out keeps its team. */
  sides?: readonly { sideNumber: number; sportEventParticipantId: string | null }[];
  isNeutralSite?: boolean;
  /**
   * The match's kickoff, which is its Game 1's, with how precise it is (#3068), or null to clear
   * it, and who writes it (#3281): the feed, a root admin's entry, or a test event's route.
   */
  kickoff?: { scheduled: StartWithPrecision | null; source: FactSource };
  /** Where each side plays Game 1, by side number: the sync's only change to an existing match's sides. */
  gameOneHomeAway?: readonly { sideNumber: number; homeAway: HomeAway }[];
}

/** The side numbers every match has. */
const SIDE_NUMBERS = [1, 2] as const;

/** A match being loaded's team on a side, or null. */
function inputSideOf(match: Pick<BracketMatchInput, 'sides'>, sideNumber: number): string | null {
  return match.sides.find((side) => side.sideNumber === sideNumber)?.sportEventParticipantId ?? null;
}

/**
 * Whether a link fills side `sideNumber` of `matchId`: an earlier match's winner, or its loser, as
 * a play-in's loser plays on in another of its games (#2369, #2778).
 */
function isFedSide(bracket: readonly SportEventRoundMatch[], matchId: string, sideNumber: number): boolean {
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

/** An edit, as the stored match's patch by side. */
function toEdit({ sides, kickoff, ...edit }: BracketMatchEdit): SportEventRoundMatchEdit {
  const kickoffWrite = kickoff === undefined ? {} : { kickoff: { scheduled: kickoff.scheduled === null ? null : { scheduledDate: kickoff.scheduled.at, scheduledDatePrecision: kickoff.scheduled.precision }, source: kickoff.source } };
  return { ...edit, ...kickoffWrite, ...(sides !== undefined && sides.length > 0 && { sides }) };
}

/** "round 2 match 1 side 2": a side of a match, as the problems name it. */
function describeSide(place: MatchPlace, sideNumber: number): string {
  return `${describeMatchPlace(place)} side ${String(sideNumber)}`;
}

/** Whether a match's sides say where each plays Game 1 as its site does: both NONE at a neutral site, else one HOME and one AWAY. */
function homeAwayFitsSite(match: Pick<BracketMatchInput, 'sides' | 'isNeutralSite'>): boolean {
  const homeAways = match.sides.map((side) => side.homeAway).sort();
  return match.isNeutralSite
    ? homeAways.every((homeAway) => homeAway === HomeAway.NONE)
    : homeAways.join() === [HomeAway.AWAY, HomeAway.HOME].join();
}

/**
 * Whether the games are a set of games rather than a bracket (an NFL regular-season week, #715):
 * one round, none linking anywhere. Unlinked games over several rounds are still a (reseeded)
 * bracket. `links` says whether a game sends its winner on, for a loaded match or one being loaded.
 */
export function formsNoBracket<M extends { roundNumber: number }>(matches: readonly M[], links: (match: M) => boolean): boolean {
  return matches.every((match) => !links(match)) && new Set(matches.map((match) => match.roundNumber)).size <= 1;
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
  stored: readonly SportEventRoundMatch[],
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

/**
 * Everything wrong with a bracket's shape, in words an admin can act on; empty when it can be
 * loaded. A side may be empty here (its team is not known yet), but never both named and filled
 * by an earlier match's winner. A bracket that `reseeds` may leave a match before its last round
 * without a link: its winner is placed when the next round is reseeded. Games of one round none of
 * which link anywhere are a set of games rather than a bracket (a week of NFL games), and have no
 * final.
 */
export function findBracketProblems(
  matches: readonly BracketMatchInput[],
  context: {
    roundNumbers: ReadonlySet<number>;
    /**
     * The rounds played in the event's FINAL slot: the final's round. Null where the caller does
     * not know the event's slots (a test data file before it loads): the final and the unplaced
     * winners are then left to the check made when the bracket is loaded.
     */
    finalRoundNumbers: ReadonlySet<number> | null;
    fieldIds: ReadonlySet<string>;
    reseeds?: boolean;
    /**
     * The rounds of games: those played in a slot that plays no knockout round
     * (`playsKnockoutRounds`, #2241), a calendar week or a tournament's group matchday. Their
     * winners advance nowhere, since a team plays on after a loss, and a team may play any number
     * of their games and meet another more than once (#3265); only one team on both sides of one
     * game is refused. Empty unless given.
     */
    nonKnockoutRounds?: ReadonlySet<number>;
  },
): string[] {
  const problems: string[] = [];
  const byPlace = new MatchPlaceMap<BracketMatchInput>();
  for (const match of matches) {
    if (byPlace.has(match)) {
      problems.push(`${describeMatchPlace(match)} is used more than once`);
    }
    byPlace.set(match, match);
  }

  // A team is named once across the knockout's rounds. A round of games limits nothing about how
  // often a team plays (#3265): there a team is refused only on both sides of one game.
  const knockoutSideOwners = new Map<string, string>();
  const fedSides = new Set<string>();
  for (const match of matches) {
    if (!context.roundNumbers.has(match.roundNumber)) {
      problems.push(`${describeMatchPlace(match)} is in a round the event does not have`);
    }
    if (!homeAwayFitsSite(match)) {
      problems.push(`${describeMatchPlace(match)} ${match.isNeutralSite ? 'is at a neutral site, so neither side is home or away' : 'needs one home side and one away side'}`);
    }
    const sideOwners = context.nonKnockoutRounds?.has(match.roundNumber) === true ? new Map<string, string>() : knockoutSideOwners;
    for (const sideNumber of SIDE_NUMBERS) {
      const sportEventParticipantId = inputSideOf(match, sideNumber);
      if (sportEventParticipantId === null) continue;
      if (!context.fieldIds.has(sportEventParticipantId)) {
        problems.push(`${describeSide(match, sideNumber)} names ${sportEventParticipantId}, which is not on the event's field`);
        continue;
      }
      const owner = sideOwners.get(sportEventParticipantId);
      if (owner !== undefined) {
        problems.push(`${describeSide(match, sideNumber)} names the same field row as ${owner}`);
      } else {
        sideOwners.set(sportEventParticipantId, describeSide(match, sideNumber));
      }
    }

    for (const [link, who] of [[match.advancesTo, 'winner'], [match.loserAdvancesTo ?? null, 'loser']] as const) {
      if (link === null) continue;
      const verb = who === 'winner' ? 'advances' : 'sends its loser';
      const next = byPlace.get(link);
      if (!next) {
        problems.push(`${describeMatchPlace(match)} ${verb} to ${describeMatchPlace(link)}, which the bracket does not have`);
        continue;
      }
      // A play-in round's game may feed a side of another game of its own round (#2369: the NBA's
      // seventh-place loser plays the nine-ten winner); the cycle check below keeps that a bracket.
      if (next.roundNumber < match.roundNumber) {
        problems.push(`${describeMatchPlace(match)} ${verb} to ${describeMatchPlace(link)}, which is in an earlier round`);
      }
      const fed = describeSide(link, link.sideNumber);
      if (fedSides.has(fed)) {
        problems.push(`two matches advance to ${fed}`);
      }
      fedSides.add(fed);
      if (inputSideOf(next, link.sideNumber) !== null) {
        problems.push(`${fed} names a team, but ${describeMatchPlace(match)}'s ${who} fills it`);
      }
    }
  }

  problems.push(...sameRoundCycles(matches, byPlace));

  // A set of games has no final to find.
  const { finalRoundNumbers } = context;
  if (finalRoundNumbers === null || formsNoBracket(matches, (match) => match.advancesTo !== null)) {
    return problems;
  }
  // The final is the match of the FINAL slot's round (#2006), never the last round's. A match the
  // semifinals' losers play (#2353) sends its winner nowhere either, and is no final.
  const losersPlay = new MatchPlaceMap(matches.flatMap((match) => (match.loserAdvancesTo ? [[match.loserAdvancesTo, true] as const] : [])));
  const unlinked = matches.filter((match) => match.advancesTo === null && !losersPlay.has(match));
  const finals = unlinked.filter((match) => finalRoundNumbers.has(match.roundNumber));
  if (finals.length !== 1) {
    problems.push(`a bracket has one final, the one match of its FINAL slot's round, but this one has ${finals.length}`);
  }
  // Outside the final's round, only a reseeded bracket leaves a winner unplaced: the next round's reseed places it.
  if (context.reseeds !== true) {
    for (const match of unlinked.filter((each) => !finalRoundNumbers.has(each.roundNumber) && context.nonKnockoutRounds?.has(each.roundNumber) !== true)) {
      problems.push(`${describeMatchPlace(match)}'s winner advances nowhere, but it is not the final`);
    }
  }
  return problems;
}

/**
 * The matches a winner or loser link leads back to (#2369). Links go only to the same or a later
 * round, so a cycle stays within one round: each match whose links, followed through its own
 * round, come back to it is named once.
 */
function sameRoundCycles(matches: readonly BracketMatchInput[], byPlace: MatchPlaceMap<BracketMatchInput>): string[] {
  const sameRoundNext = (match: BracketMatchInput): BracketMatchInput[] => [match.advancesTo, match.loserAdvancesTo ?? null]
    .flatMap((link) => (link === null ? [] : [byPlace.get(link)]))
    .filter((next): next is BracketMatchInput => next !== undefined && next.roundNumber === match.roundNumber);
  return matches.flatMap((start) => {
    const seen = new MatchPlaceMap<true>();
    const queue = sameRoundNext(start);
    for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
      if (next === start) return [`${describeMatchPlace(start)} is fed, through its own round, by its own result`];
      if (seen.has(next)) continue;
      seen.set(next, true);
      queue.push(...sameRoundNext(next));
    }
    return [];
  });
}

/** A bracket as a load left it, and the matches it kept in place because something held them (#3500). */
export interface LoadedBracket {
  matches: SportEventRoundMatch[];
  kept: HeldBracket['kept'];
}

/** A reload that holds nothing: every stored match goes, every new one takes a new id. */
const NOTHING_HELD: HeldBracket = { kept: [], droppedOverrideIds: [], droppedTiebreakerSlotIds: [] };

/** A match's Game 1, which every match has from the start. */
function gameOneOf(match: SportEventRoundMatch): SportEventRoundMatch['games'][number] {
  const game = match.games.find((each) => each.gameNumber === 1);
  if (game === undefined) throw new Error(`Match ${match.id} has no Game 1.`);
  return game;
}

export interface SportEventBracketServiceDeps {
  sportEvents: Pick<SportEventRepository, 'findById'>;
  rounds: Pick<SportEventRoundRepository, 'findBySportEvent'>;
  field: SportEventParticipantRepository;
  matches: SportEventRoundMatchRepository;
  /** The event's row lock, taken before a bracket load or added rounds read the Games (#3555). */
  scopeLocks: Pick<ScopeLocks, 'lock'>;
  /** The Season seats, read for the byes a reseeded round's teams include (#2749). */
  seats: Pick<BracketSeatRepository, 'findSeatsForEvent'>;
  /** Whether a game has picks: a released game's spread is fixed once it has (#720). */
  predictions: Pick<ContestEntryRoundMatchPredictionRepository, 'hasAnyOnMatch'>;
  /** A game's new time can move its contests' entry reminders (#1170). */
  contests: Pick<ContestRepository, 'recheckReminders'>;
  /** What follows each results, field or game change it writes (#1946): the app's one map. */
  domainEvents: Pick<DomainEvents, 'collect'>;
  /** A bracket write's new results version (#3113). */
  derivations: Pick<EventDerivations, 'afterResults'>;
  /** The event's lock rule, which each new Game's lock is worked out by before its insert (#3376). */
  seasons: Pick<SportLeagueSeasonRepository, 'findEventLockRule'>;
  /**
   * What a bracket reload keeps of the stored bracket (#3500): the overrides on its Games and their
   * sides, the slots' tiebreaker Games, and each Game 1's provider id a feed's reload is matched by.
   */
  held: {
    overrides: Pick<AdminOverrideRepository, 'overridesOnGames'>;
    tiebreakers: Pick<SlotTiebreakerRepository, 'findBySportEvents'>;
    games: Pick<SportEventRoundMatchGameRepository, 'findBySportEvent'>;
  };
  newId?: () => string;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** Owns an event's bracket: its matches, their links and the reseed; read a bracket here. */
export class SportEventBracketService {
  constructor(private readonly deps: SportEventBracketServiceDeps) {}

  /** The bracket in round order, then match-number order; empty until it is loaded. */
  async listBracket(sportEventId: string): Promise<SportEventRoundMatch[]> {
    await this.requireBracketEvent(sportEventId);
    return this.deps.matches.findBySportEvent(sportEventId);
  }

  /**
   * The Games a squares contest can be played on now (`squaresGameChoices`, #2050), the default
   * first: what Create contest lists, and the one rule create checks a chosen Game against.
   * 422 SPORT_EVENT_NOT_BRACKET for an event that plays no matches.
   */
  async listSquaresGameChoices(sportEventId: string): Promise<SquaresGameChoice[]> {
    await this.requireBracketEvent(sportEventId);
    return squaresGameChoices(await this.deps.matches.findBySportEvent(sportEventId), this.deps.now());
  }

  /**
   * A root admin's test bracket (#2184): each match's seed group named by its code in the event's
   * competition (10h.2f), then loaded as `loadBracket` loads it. 422 BRACKET_SEED_GROUP_UNKNOWN for
   * a code the competition has no group for, naming each.
   */
  async loadTestBracket(sportEventId: string, matches: readonly TestBracketMatchInput[]): Promise<LoadedBracket> {
    const groups = matches.some((match) => (match.seedGroupCode ?? null) !== null) ? await this.deps.matches.findEventSeedGroups(sportEventId) : [];
    const idOfCode = new Map(groups.map((group) => [group.code, group.id]));
    const unknown = [...new Set(matches.flatMap((match) => (match.seedGroupCode == null || idOfCode.has(match.seedGroupCode) ? [] : [match.seedGroupCode])))];
    if (unknown.length > 0) {
      throw new SportEventError(`The event's competition has no seed group ${unknown.join(', ')}.`, 'BRACKET_SEED_GROUP_UNKNOWN', 422);
    }
    return this.loadBracket(sportEventId, matches.map(({ seedGroupCode, ...match }) => ({
      ...match,
      seedGroupId: seedGroupCode == null ? null : idOfCode.get(seedGroupCode) ?? null,
    })));
  }

  /**
   * Replaces the event's bracket with `matches`, all or none: an admin's list, or a feed's load,
   * whose Game 1s are written holding their games' provider ids (#3265). 409
   * SPORT_EVENT_BRACKET_LOCKED once the event is released; 422 BRACKET_INVALID with every problem
   * found when its shape is wrong. Each new Game is written with its lock (`gameLockOf`, #3376).
   * A match whose Game or side an override holds, or whose Game is its slot's tiebreaker, and
   * which the reload names again, is kept in place with its ids (#3500); one it no longer names is
   * removed with its overrides, and its slot's tiebreaker choice is cleared, as named steps.
   */
  async loadBracket(sportEventId: string, load: readonly BracketMatchInput[] | FeedBracketLoad): Promise<LoadedBracket> {
    const matches = 'providerCode' in load ? load.matches : load;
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
    const held = await this.heldOf(sportEventId, load);
    const lockRule = await this.deps.seasons.findEventLockRule(sportEventId);
    const writes = this.bracketWrite(load, lockRule, held.idOf);
    const followUps = combineJobsForWrite(await this.gamesWrite(sportEventId), await this.placedPastScoresWindow(event, load, lockRule.timeZone));
    await this.deps.matches.replaceBracket(sportEventId, writes, followUps.jobs, held.bracket);
    followUps.queued();
    await this.resultsChanged(sportEventId);
    this.deps.logger?.info({ sportEventId, matches: matches.length, kept: held.bracket.kept.length, droppedOverrides: held.bracket.droppedOverrideIds.length }, 'Loaded bracket');
    return { matches: await this.deps.matches.findBySportEvent(sportEventId), kept: held.bracket.kept };
  }

  /**
   * What a reload keeps of the stored bracket (#3500): each stored match an override (of any
   * status) or its slot's tiebreaker choice holds is matched to the reload's match by its model
   * keys alone (its Game 1's provider id where the feed's write names one, else its round and
   * number) and kept with its ids. A held match the reload does not name goes, its overrides and
   * its slot's tiebreaker choice removed first.
   */
  private async heldOf(sportEventId: string, load: readonly BracketMatchInput[] | FeedBracketLoad): Promise<{ bracket: HeldBracket; idOf: (place: MatchPlace) => string | undefined }> {
    const stored = await this.deps.matches.findBySportEvent(sportEventId);
    const gameIds = stored.flatMap((match) => match.games.map((game) => game.id));
    const [byOverrides, slots] = await Promise.all([
      gamesHeldByOverrides(this.deps.held.overrides, gameIds),
      gameIds.length === 0 ? Promise.resolve([]) : this.deps.held.tiebreakers.findBySportEvents([sportEventId]),
    ]);
    const tiebreakerSlotOf = new Map(slots.flatMap((slot) => (slot.tiebreakerGameId === null ? [] : [[slot.tiebreakerGameId, slot.sportEventSlotId] as const])));
    const heldMatches = stored.filter((match) => match.games.some((game) => byOverrides.held.has(game.id) || tiebreakerSlotOf.has(game.id)));
    if (heldMatches.length === 0) return { bracket: NOTHING_HELD, idOf: () => undefined };
    const inputs = 'providerCode' in load ? load.matches : load;
    // Game 1's provider id at the load's provider, read only where the feed's write names one.
    const externalIdOf = 'providerCode' in load && load.matches.some((match) => match.gameOneExternalId !== null)
      ? new Map((await this.deps.held.games.findBySportEvent(sportEventId, load.providerCode)).flatMap(({ game, externalId }) => (externalId === null || game.gameNumber !== 1 ? [] : [[game.id, externalId] as const])))
      : new Map<string, string>();
    const keptAt = new MatchPlaceMap<SportEventRoundMatch>([]);
    const taken = new Set<string>();
    for (const input of inputs) {
      const externalId = 'gameOneExternalId' in input ? input.gameOneExternalId : null;
      const match = heldMatches.find((each) => !taken.has(each.id) && (externalId !== null
        ? externalIdOf.get(gameOneOf(each).id) === externalId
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
   * (`gameLockOf`, #3376).
   */
  async addRoundMatches(sportEventId: string, load: readonly BracketMatchInput[] | FeedBracketLoad): Promise<SportEventRoundMatch[]> {
    const matches = 'providerCode' in load ? load.matches : load;
    // The event's row first, as `loadBracket` takes it (#3555).
    await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId });
    const event = await this.requireBracketEvent(sportEventId);
    const [rounds, field, stored] = await Promise.all([
      this.deps.rounds.findBySportEvent(sportEventId),
      this.deps.field.findBySportEvent(sportEventId),
      this.deps.matches.findBySportEvent(sportEventId),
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
    const lockRule = await this.deps.seasons.findEventLockRule(sportEventId);
    const writes = this.bracketWrite(load, lockRule, () => undefined);
    const followUps = combineJobsForWrite(await this.gamesWrite(sportEventId), await this.placedPastScoresWindow(event, load, lockRule.timeZone));
    await this.deps.matches.addMatches(sportEventId, writes, followUps.jobs);
    followUps.queued();
    await this.resultsChanged(sportEventId);
    this.deps.logger?.info({ sportEventId, rounds: roundNumbers, matches: matches.length }, 'Added rounds to the bracket');
    return this.deps.matches.findBySportEvent(sportEventId);
  }

  /** A load as the repository writes it: an admin's matches, or a feed's with each Game 1's provider id (#3265). */
  private bracketWrite(load: readonly BracketMatchInput[] | FeedBracketLoad, lockRule: EventLockRule, idOf: (place: MatchPlace) => string | undefined): readonly SportEventRoundMatchWrite[] | { providerCode: ProviderCode; matches: FeedMatchWrite[] } {
    if (!('providerCode' in load)) return this.matchWrites(load, lockRule, idOf).map(({ write }) => write);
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
   * Edits one match. Its time and site can change at any point; its sides only until release
   * (409 SPORT_EVENT_BRACKET_LOCKED). A side an earlier match's winner fills, a side naming a
   * field row the bracket already has, or both sides naming one team is 422 BRACKET_INVALID.
   * Its spread is not an edit of the match's: setSpread is its one writer.
   */
  async updateMatch(sportEventId: string, place: MatchPlace, edit: BracketMatchEdit): Promise<SportEventRoundMatch> {
    // The event's row before the edit's first write: the edit ends by moving its results version (#3113).
    await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId });
    const event = await this.requireBracketEvent(sportEventId);
    const bracket = await this.deps.matches.findBySportEvent(sportEventId);
    const match = bracket.find((candidate) => isAtPlace(candidate, place));
    if (!match) {
      throw new SportEventError(`Sport event ${sportEventId} has no ${describeMatchPlace(place)}.`, 'BRACKET_MATCH_NOT_FOUND', 404);
    }

    const changesSides = edit.sides !== undefined;
    if (changesSides) {
      this.assertPairingsEditable(event);
      const problems = await this.findSideEditProblems(match, bracket, edit);
      if (problems.length > 0) {
        this.deps.logger?.warn({ sportEventId, ...place, problems }, 'Refused a match edit with problems');
        throw new SportEventError(`${describeMatchPlace(place, { sentenceStart: true })} cannot be changed: ${problems.join('; ')}.`, 'BRACKET_INVALID', 422);
      }
    }
    const now = this.deps.now();
    const followUps = await this.gamesWrite(sportEventId);
    await this.deps.matches.edit(match.id, toEdit(edit), now, followUps.jobs);
    followUps.queued();
    await this.resultsChanged(sportEventId);
    // A squares grid closes at its game's start (#1170).
    if (edit.kickoff !== undefined && edit.kickoff.scheduled?.at.getTime() !== match.scheduledDate?.getTime()) {
      await this.deps.contests.recheckReminders({ sportEventId }, now);
    }
    this.deps.logger?.info({ sportEventId, ...place, changesSides }, 'Updated bracket match');
    const updated = (await this.deps.matches.findBySportEvent(sportEventId)).find((candidate) => candidate.id === match.id);
    return updated as SportEventRoundMatch;
  }

  /**
   * Sets a game's spread (#720, #3673), side 1's, or clears it with null: the one writer of a
   * spread, on any event, loaded, synced or built by hand, the same for every league. No feed of
   * ours sends a spread, so the admin's value is the value: a plain entry, with no override and no
   * note. It can change freely until release; after it, only while no entry has picked the game
   * (409 MATCH_SPREAD_LOCKED), and never back to none (422 MATCH_SPREAD_REQUIRED). The same spread
   * sent again changes nothing and is never refused. A board shows and scores against it, so a
   * changed spread moves the event's results version (#3113), under the event's lock taken first.
   */
  async setSpread(sportEventId: string, place: MatchPlace, spread: number | null): Promise<SportEventRoundMatch> {
    // The event's row before the first read: the check that no entry picked the game and the write line up with its other writers (#3113).
    await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId });
    const event = await this.requireBracketEvent(sportEventId);
    const bracket = await this.deps.matches.findBySportEvent(sportEventId);
    const match = bracket.find((candidate) => isAtPlace(candidate, place));
    if (!match) {
      throw new SportEventError(`Sport event ${sportEventId} has no ${describeMatchPlace(place)}.`, 'BRACKET_MATCH_NOT_FOUND', 404);
    }
    if (spread === matchSpread(match)) return match;
    if (event.status !== SportEventStatus.DRAFT) {
      this.assertSpreadKept(event, match, spread);
      await this.assertSpreadUnpicked(event, match);
    }
    const followUps = await this.gamesWrite(sportEventId);
    await this.deps.matches.edit(match.id, { spread }, this.deps.now(), followUps.jobs);
    followUps.queued();
    await this.resultsChanged(sportEventId);
    this.deps.logger?.info({ sportEventId, ...place, spread }, 'Set a game\'s spread');
    const updated = (await this.deps.matches.findBySportEvent(sportEventId)).find((candidate) => candidate.id === match.id);
    return updated as SportEventRoundMatch;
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
      this.deps.matches.findBySportEvent(event.id),
      this.deps.field.findBySportEvent(event.id),
    ]);
    if (bracket.length === 0) {
      return ['its bracket is not loaded'];
    }
    // A reseeded round's teams are placed after the round before it is played: read off the
    // matches' own slots, so the rounds are read only to name a gap.
    const placedLater = reseededRounds(bracket);
    const reseeds = placedLater.size > 0;
    // A bye waits out its round's pairing on its seat (#2749): it is in the bracket, though no side names it yet.
    const byes = reseeds ? await this.reseedByes(event.id, field) : [];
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
   * started; 422 BRACKET_INVALID when the teams left do not fit the round's places.
   */
  async proposeRoundMatchups(sportEventId: string, roundNumber: number): Promise<RoundMatchup[]> {
    const { bracket, seedOf, byes } = await this.requireReseededRound(sportEventId, roundNumber);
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
   * starts. Returns the bracket.
   */
  async setRoundMatchups(sportEventId: string, roundNumber: number, matchups: readonly RoundMatchup[]): Promise<SportEventRoundMatch[]> {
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
    return this.deps.matches.findBySportEvent(sportEventId);
  }

  /** The bracket, its seeds and its byes, for a released event's reseeded round that can be placed now. */
  private async requireReseededRound(sportEventId: string, roundNumber: number): Promise<{ bracket: SportEventRoundMatch[]; seedOf: Map<string, number | null>; byes: ReseedBye[] }> {
    const event = await this.requireBracketEvent(sportEventId);
    if (!(await this.reseeds(event))) {
      throw new SportEventError(`Sport event ${sportEventId}'s bracket does not reseed: each winner's next match is fixed by its link.`, 'BRACKET_NOT_RESEEDED', 422);
    }
    if (event.status === SportEventStatus.DRAFT) {
      throw new SportEventError(`Sport event ${sportEventId} is not released yet: set its pairings with the bracket.`, 'SPORT_EVENT_NOT_RELEASED', 409);
    }
    const [bracket, field] = await Promise.all([
      this.deps.matches.findBySportEvent(sportEventId),
      this.deps.field.findBySportEvent(sportEventId),
    ]);
    if (!reseededRounds(bracket).has(roundNumber)) {
      throw new SportEventError(`Round ${roundNumber} of sport event ${sportEventId} is not reseeded: its teams come from the links of the round before.`, 'BRACKET_NOT_RESEEDED', 422);
    }
    const blocker = roundPlacementBlocker(bracket, roundNumber);
    if (blocker) {
      this.deps.logger?.warn({ sportEventId, roundNumber, code: blocker.code }, 'Refused to place a reseeded round');
      throw new SportEventError(`Round ${roundNumber} cannot be placed: ${blocker.reason}.`, blocker.code, 409);
    }
    return { bracket, seedOf: new Map(field.map((entry) => [entry.id, entry.seedNumber ?? null])), byes: await this.reseedByes(sportEventId, field) };
  }

  /** The teams entering a reseeded round on a bye, from the event's Season seats (#2749); none for an event with no seats. */
  private async reseedByes(sportEventId: string, field: readonly Pick<SportEventParticipant, 'id' | 'participantId'>[]): Promise<ReseedBye[]> {
    return reseedByesOf(await this.deps.seats.findSeatsForEvent(sportEventId), field);
  }

  /** Whether the event's bracket reseeds: its slots are paired by reseeding (#2006). */
  private async reseeds(event: SportEvent): Promise<boolean> {
    return reseedsOf(await this.deps.rounds.findBySportEvent(event.id));
  }

  private async findSideEditProblems(
    match: SportEventRoundMatch,
    bracket: readonly SportEventRoundMatch[],
    edit: BracketMatchEdit,
  ): Promise<string[]> {
    const field = new Set((await this.deps.field.findBySportEvent(match.sportEventId)).map((entry) => entry.id));
    const after = new Map(match.sides.map((side) => [side.sideNumber, side.sportEventParticipantId]));
    for (const side of edit.sides ?? []) after.set(side.sideNumber, side.sportEventParticipantId);
    const problems: string[] = [];
    const named = [...after.values()].filter((rowId) => rowId !== null);
    if (new Set(named).size < named.length) {
      problems.push('both sides name the same team');
    }
    for (const [sideNumber, sportEventParticipantId] of after) {
      if (sportEventParticipantId === null || sportEventParticipantId === sideParticipantId(match, sideNumber)) continue;
      if (!field.has(sportEventParticipantId)) {
        problems.push(`side ${String(sideNumber)} names ${sportEventParticipantId}, which is not on the event's field`);
        continue;
      }
      if (isFedSide(bracket, match.id, sideNumber)) {
        problems.push(`side ${String(sideNumber)} is filled by an earlier match's result`);
      }
      const elsewhere = bracket.find((other) => other.id !== match.id && sideOfParticipant(other, sportEventParticipantId) !== null);
      if (elsewhere) {
        problems.push(`side ${String(sideNumber)} names a team already in ${describeMatchPlace(elsewhere)}`);
      }
    }
    return problems;
  }

  /**
   * A released game keeps a spread once it has one (#720): a pool against the spread checked every
   * spread when it took the week and never checks again, so a cleared spread would score every
   * pick on the game as a push. 422 MATCH_SPREAD_REQUIRED.
   */
  private assertSpreadKept(event: SportEvent, match: SportEventRoundMatch, spread: number | null | undefined): void {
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
  private async assertSpreadUnpicked(event: SportEvent, match: SportEventRoundMatch): Promise<void> {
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
  private assertPairingsEditable(event: SportEvent): void {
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
   * event takes scores (`eventTakesScores`). An admin's load, and an event with no scores provider,
   * say nothing.
   */
  private async placedPastScoresWindow(event: SportEvent, load: readonly BracketMatchInput[] | FeedBracketLoad, timeZone: string): Promise<JobsForWrite> {
    if (!('providerCode' in load)) return NO_JOBS_FOR_WRITE;
    const scoresProvider = event.kindSyncProviders.find((each) => each.syncKind === ProviderSyncKind.SCORES);
    const now = this.deps.now();
    if (scoresProvider === undefined || !eventTakesScores(event, now)) return NO_JOBS_FOR_WRITE;
    const placedLate = load.matches.some((match) => {
      const kickoff = kickoffOfInput(match);
      return kickoff !== null && isGamePastScoresWindow(kickoff, timeZone, now);
    });
    if (!placedLate) return NO_JOBS_FOR_WRITE;
    return this.deps.domainEvents.collect({ type: DomainEventType.GAMES_PLACED_PAST_SCORES_WINDOW, sportEventId: event.id, scoresSyncStart: scoresProvider.syncStart });
  }

  private async requireBracketEvent(sportEventId: string): Promise<SportEvent> {
    const event = await this.deps.sportEvents.findById(sportEventId);
    if (!event) {
      throw new SportEventError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
    }
    if (!eventPlaysMatches(event)) {
      this.deps.logger?.warn({ sportEventId, sport: event.sport }, 'Refused a bracket operation on an event that plays no bracket');
      throw new SportEventError(
        `A ${getSportDefinition(event.sport).name.toLowerCase()} event is not played as a bracket.`,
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
