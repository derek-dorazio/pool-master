/**
 * MatchResultService — the admin's results for a bracket event (#699, the #599 knockout plan
 * §3.3), the head-to-head counterpart of racing's finishing order. The admin marks a match's winner,
 * with both scores or neither (a series' score is games won), or a game of a week as a tie (#792)
 * with its level scores; saving it, all or none:
 *
 * - completes the match with its winner and scores,
 * - puts the winner on the side of the match it advances to,
 * - and rewrites every team's core standing from the bracket: champion 1, runner-up 2, teams out in
 *   the same round sharing a place below everyone who went further, and a team that lost
 *   ELIMINATED. A week of games that forms no bracket (#768) ranks no team: a team is COMPLETE once its game is played or cancelled.
 *
 * A semifinal whose competition has a third-place match sends its loser there too (#2353), in the
 * same write. A result can be changed, or cleared, until the match its winner (or loser) advanced to
 * has a result of its own (409 SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED): changing an early winner then would leave the later
 * match between the wrong teams, so the admin clears the later result first. Fixing only the
 * scores never moves a team and is always allowed.
 *
 * A level score is a tie only where the slot's games can end level (`canEndTied`, #2046), and never
 * in a bracket. Where they cannot, a shoot-out settles it (#791): its winner is named by the
 * shoot-out's scores, kept apart from the game's score (IFAB Law 10) as Game 1's SHOOTOUT period.
 *
 * A result writes each side's outcome (#2046), the rollup of the match's Games: WON and LOST, or
 * TIED on both sides. A single game's scores are its Game 1's; a series' scores are games won,
 * counted from its Games, so its result writes no Game.
 *
 * A match in any sport may end early (#704): a retirement or a default stops it where it stood, so
 * its winner's score may be the lower, and a walkover was never played, so it has no score. Its
 * winner wins in full: every scorer reads only `winnerSide`.
 *
 * In a reseeded bracket (#722) a match before a reseed links nowhere: its winner's next match is
 * the one the admin placed it in. Changing or clearing that result swaps or empties the winner's
 * place there, under the same lock, and the admin can set the round again before it starts.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { RoundCallOffPlan, RoundCallOffRefusal } from '../round-call-off';
import type { Clock } from '../../../core/clock';
import { adminResultsRefusalOf, cancelRefusalOf, isWalkover, sideScoreRefusalOf, takesStatusByHand } from './admin-result-refusals';
import { EventWrite, type EventDerivations } from '../../events/event-derivations';
import type {
  BracketStandingWrite,
  GameSideScoreWrite,
  MatchResultWrite,
  MatchSideFill,
  SportEventRoundMatchGameRepository,
  SportEventRoundMatchRepository,
  SportEventRepository,
  BracketSyncTarget,
  SlotKindDefinitionReader,
} from '@poolmaster/shared/db';
import {
  CodedError,
  ProviderSyncKind,
  MatchEnding,
  type EnterableFactsWrite,
  type FactSource,
  describeMatchPlace,
  isAtPlace,
  type MatchPlace,
  matchPlaceOf,
  MatchSideOutcome,
  MatchStatus,
  ParticipantStandingStatus,
  PeriodKind,
  finalRoundsOfMatches,
  compareScores,
  gameNumbered,
  gameScoreOf,
  matchScoreOf,
  isGameInTiebreakerTotal,
  seriesGameStateOf,
  type SeriesGameState,
  shootoutScoreOf,
  getSportDefinition,
  periodNoun,
  canMatchEndTied,
  rankSortedScores,
  eventPlaysMatches,
  eventTakesScores,
  ADMIN_WRITTEN_GAME_STATUSES,
  FEED_WRITTEN_GAME_STATUSES,
  isMatchUnplayed,
  isRoundOfMatchesCalledOff,
  sideOfParticipant,
  winnerParticipantId,
  atMostOne,
  type BackgroundJobRequest,
  type GameResult,
  type GamePeriodScore,
  type SportEventRoundMatchResults,
  type SportEventRoundMatchGame,
  type SportEventRoundMatchScheduledGame,
  type SportEventRoundMatchStructure,
  hasPeriodScores,
  sidesSetAt,
  itemAt,
  unheldFactsWriteOf,
  type HandFactSource,
  type FedFactsWrite,
  homeAwayOf,
  winnerOfSides,
  isMatchDecided,
  AdminOverrideFact,
  isEventReleased,
  isCodedError,
  type SlotKindDefinition,
  type ResultRefusalCode,
} from '@poolmaster/shared/domain';
import type { ApiErrorCode } from '@poolmaster/contract';
import { seriesStandingOf } from './series-standing';
import type { JobsForWrite } from '../../background-jobs/background-job-queue';
import { DomainEventType, type DomainEvents, type MatchesPlaceable, type WriterDomainEvent, type ResultChange as EventResultChange } from '../../domain-events';
import { matchesPlaceableAfter } from '../../events/bracket-reseed';
import { formsNoBracket } from '../../events/bracket-problems';
import type { ChangedGame, ResultChange, SettledSlotCorrections } from '../settled-slot-corrections';

/** One side's part of a result: its score (games won, for a series) and its shoot-out kicks scored. */
interface SideResultInput {
  sideNumber: number;
  score: number | null;
  /** Left out is none. */
  shootoutScore?: number | null;
}

export interface MatchResultInput {
  /** The side number that won; null for a tie (#792), only where the games can end level. */
  winnerSideNumber: number | null;
  /**
   * Both sides: both scores or neither, the winner's the higher unless a shoot-out settled a
   * level score; both shoot-out scores or neither. A tie needs both scores, level.
   */
  sides: readonly SideResultInput[];
  /** How the match ended (#704); left out is PLAYED. */
  ending?: MatchEnding;
}

/** A side's final score in a Game and its shoot-out kicks, as a root admin's line sends it (#3284). */
export interface SideFinalScoreWrite {
  score: number;
  shootoutScore: number | null;
}

/** A root admin's line for one side of one Game (#3284): its periods of play, its final, or both; each left out keeps what is stored. */
export interface SideLineWrite {
  periodScores?: readonly GamePeriodScore[];
  final?: SideFinalScoreWrite;
}

/** One result of a batch and what its write does to its sides' overrides. */
interface MatchResultOf<Facts extends EnterableFactsWrite = FedFactsWrite> {
  input: MatchResultInput;
  facts: Facts;
}

/**
 * One final of a feed's batch (#3800): where it is played, and its result read off the match as
 * the finals before it in the batch left it (a final's teams can be the ones its semifinals in the
 * same batch sent on); null writes nothing for it.
 */
interface MatchResultRecord<Facts extends EnterableFactsWrite = FedFactsWrite> {
  place: MatchPlace;
  resultOn: (match: SportEventRoundMatchResults) => MatchResultOf<Facts> | null;
}

/**
 * Every code the feed's batch answers a final refused with (#3833): no match at its place, the
 * event takes no feed scores now (`takesScoresRefusal`), or a result refusal. A new refusal of the
 * batch does not compile until its type says so, so every reader of a refused final (the scores
 * writer's finding) names it.
 */
export type FedFinalRefusalCode = ResultRefusalCode | 'BRACKET_MATCH_NOT_FOUND' | 'SPORT_EVENT_NOT_RELEASED' | 'SPORT_EVENT_TAKES_NO_SCORES';

/** What a batch did with one of its finals, in order: written, skipped (its `resultOn` named none), or refused with the error the admin's single entry throws. */
export type MatchResultRecorded<Code extends ApiErrorCode = FedFinalRefusalCode> = { outcome: 'WRITTEN' } | { outcome: 'SKIPPED' } | { outcome: 'REFUSED'; refusal: CodedError<Code> };

/** A batch of finals written: the bracket as it stands after them, and each final's answer in order. */
interface RecordedResults {
  bracket: SportEventRoundMatchResults[];
  recorded: MatchResultRecorded[];
  /** What the batch's results wrote, for its caller's derivation: a filled later side among them (#3913). */
  wrote: EventWrite[];
}

export interface MatchResultServiceDeps {
  /** What each slot kind is (#4424): whose match the standings pass by. */
  slotKinds: Pick<SlotKindDefinitionReader, 'allDefinitions'>;
  sportEvents: Pick<SportEventRepository, 'findBracketSyncTarget'>;
  matches: Pick<SportEventRoundMatchRepository, 'findResultsBySportEvent' | 'findResultsInRound' | 'findResultsByGameIds' | 'findMatchResults' | 'applyResults' | 'saveGamePeriodScores'>;
  /** A side's final score in a Game that is not a decided single game's result, written as the feed's Game scores are (#3284). */
  /** And the Games' ids at the field's provider, which say whether a match a result completes is linked to a feed game yet (#3734). */
  games: Pick<SportEventRoundMatchGameRepository, 'applySync' | 'findBySportEvent'>;
  /** What follows each result and score it writes (#1946): the app's one map. */
  domainEvents: Pick<DomainEvents, 'collect' | 'collectAll'>;
  /**
   * The event's lock (#3113), each write's first step: two writers of one event's results come
   * one after the other, each with its own results version.
   */
  eventRows: Pick<SportEventRepository, 'lockForWrite'>;
  /** Raises a result corrected on a completed Match whose slot has settled, for a root admin (18.B). */
  settledSlots: Pick<SettledSlotCorrections, 'raiseIfSettled' | 'raiseEachIfSettled'>;
  /**
   * Writes the event's derived statuses (slot, event, competition and phase) in the same unit of
   * work as an admin's result (#3111). The feed's results derive once per batch in the score
   * publisher instead.
   */
  derivations: Pick<EventDerivations, 'afterWrite' | 'afterResults'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** The scores a result names, by side: what a correction is compared against. */
type ResultSides = Pick<MatchResultInput, 'winnerSideNumber' | 'sides'>;

/** Each side's score and shoot-out in the match as stored, for the sides a result names. */
export function storedResultSides(match: SportEventRoundMatchResults, result: ResultSides): { sideNumber: number; score: number | null; shootoutScore: number | null }[] {
  const gameOne = gameNumbered(match, 1);
  return result.sides.map(({ sideNumber }) => ({
    sideNumber,
    score: match.slot.seriesGames === 1 ? (gameOne === null ? null : gameScoreOf(gameOne, sideNumber)) : matchScoreOf(match, sideNumber),
    shootoutScore: match.slot.seriesGames === 1 && gameOne !== null ? shootoutScoreOf(gameOne, sideNumber) : null,
  }));
}

/** A single game's status the feed states, for its status owner to write (#3748). */
export interface FedGameStatusMove {
  gameId: string;
  status: MatchStatus;
}

/** What the status owner did with one move the feed states, the move as the caller asked it: written, with what it raised, or refused. */
export type FedGameStatusOutcome<Move extends FedGameStatusMove = FedGameStatusMove> = Move & (
  | { written: { after: SportEventRoundMatchResults[]; wrote: EventWrite[]; decided: boolean } }
  | { refused: CodedError }
);

/**
 * The slot and Game a result on this match changes, as the settled-slot rule is asked of it (18.B):
 * its slot, and a single game's Game 1, which a squares contest is played on.
 */
function resultChangeOf(sportEventId: string, match: SportEventRoundMatchResults): ResultChange {
  const gameOne = match.slot.seriesGames === 1 ? gameNumbered(match, 1) : null;
  return { sportEventId, seasonSlotIds: [match.slot.seasonSlotId], changedGames: gameOne === null ? [] : [{ id: gameOne.id, seasonSlotId: match.slot.seasonSlotId }] };
}

/**
 * Whether the match already holds this result: completed, the same winner, and each side's score
 * (and a single game's shoot-out) the same. A repeated sync writes nothing; a result that differs
 * on a completed match is a correction. A series compares its series score (`matchScoreOf`): a
 * best-of series its Game wins, so a Game's score corrected without changing them is no
 * correction here; a tie over legs its goals over the legs, so a leg corrected that moves the
 * aggregate is one, though the winner stands (#3839).
 */
export function holdsResult(match: SportEventRoundMatchResults, result: ResultSides): boolean {
  if (match.status !== MatchStatus.COMPLETED || winnerSideNumberOf(match) !== result.winnerSideNumber) return false;
  const stored = storedResultSides(match, result);
  return result.sides.every((side) => {
    const before = stored.find((each) => each.sideNumber === side.sideNumber);
    return before?.score === side.score && (match.slot.seriesGames !== 1 || before.shootoutScore === (side.shootoutScore ?? null));
  });
}

/** Each side's outcome once the match is decided: the winner WON and the other LOST, or both TIED. */
function outcomesOf(match: SportEventRoundMatchResults, winnerSideNumber: number | null): MatchResultWrite['outcomes'] {
  return match.sides.map(({ sideNumber }) => ({
    sideNumber,
    outcome: winnerSideNumber === null ? MatchSideOutcome.TIED : sideNumber === winnerSideNumber ? MatchSideOutcome.WON : MatchSideOutcome.LOST,
  }));
}

/** Every side PENDING: a match without a result. */
function pendingOutcomes(match: SportEventRoundMatchResults): MatchResultWrite['outcomes'] {
  return match.sides.map(({ sideNumber }) => ({ sideNumber, outcome: MatchSideOutcome.PENDING }));
}

/** The match as a result leaves it: its status, its sides' outcomes and its Game 1's scores. */
function withResult(match: SportEventRoundMatchResults, { id: _id, outcomes, gameOne, ...values }: MatchResultWrite): SportEventRoundMatchResults {
  return {
    ...match,
    ...values,
    sides: match.sides.map((side) => ({ ...side, outcome: outcomes.find((each) => each.sideNumber === side.sideNumber)?.outcome ?? side.outcome })),
    games: gameOne === null ? match.games : match.games.map((game) => (game.id !== gameOne.gameId ? game : withSideScores(game, gameOne.scores, values.status, values.completedAt))),
  };
}

/** A Game with its sides' scores and shoot-out as written. */
function withSideScores(game: SportEventRoundMatchGame, scores: readonly GameSideScoreWrite[], status: SportEventRoundMatchGame['status'], completedAt: Date | null): SportEventRoundMatchGame {
  return {
    ...game,
    status,
    completedAt,
    sideResults: game.sideResults.map((result) => {
      const write = scores.find((each) => each.sideNumber === result.sideNumber);
      if (write === undefined) return result;
      const shootout: GamePeriodScore[] = write.shootoutScore === null ? [] : [{ kind: PeriodKind.SHOOTOUT, periodNumber: 1, score: write.shootoutScore }];
      return { ...result, score: write.score, periodScores: [...result.periodScores.filter((period) => period.kind !== PeriodKind.SHOOTOUT), ...shootout] };
    }),
  };
}

/**
 * Why a head-to-head round cannot be called off (#3700), or null when it can: a round with no
 * match has nothing to call off (its warning stays until a real case shows what the feed sends); a
 * match that sends its winner on, since a knockout cannot lose a round; a round of series, whose
 * call-off is not supported yet (#3796: nothing fed leaves one to call off); a game played or under way.
 */
function roundCallOffRefusal(roundNumber: number, round: SportEventRoundMatchResults[]): RoundCallOffRefusal | null {
  if (round.length === 0) {
    return { code: 'ROUND_HOLDS_NO_GAMES', status: 422, message: `Round ${String(roundNumber)} holds no games, so there is nothing of it to call off.` };
  }
  if (round.some((match) => match.advancesToMatchId !== null || match.loserAdvancesToMatchId !== null)) {
    return { code: 'MATCH_IN_BRACKET', status: 422, message: `A match of round ${String(roundNumber)} sends its winner on: a knockout cannot lose a round.` };
  }
  if (round.some((match) => match.slot.seriesGames !== 1)) {
    return { code: 'ROUND_CALL_OFF_NOT_SUPPORTED', status: 422, message: `Round ${String(roundNumber)} is played in series, and a round of series cannot be called off yet.` };
  }
  const played = round.find((match) => match.status !== MatchStatus.CANCELLED && (!isMatchUnplayed(match.status) || hasPeriodScores(match)));
  if (played !== undefined) {
    return { code: 'MATCH_ALREADY_PLAYED', status: 409, message: `${describeMatchPlace(matchPlaceOf(played), { sentenceStart: true })} is played or under way: a round with a game played cannot be called off.` };
  }
  return null;
}

/** Whether a loaded game sends its winner on to a later match. */
const linksOn = (match: SportEventRoundMatchResults): boolean => match.advancesToMatchId !== null;

/**
 * What a result or a cancellation wrote: every one moves its match's status and decides its game
 * (`decided`); one that cancels the match, or writes a result on a cancelled one, also moves a Game
 * into or out of CANCELLED, which its slot's lock reads.
 */
function resultWrote(from: MatchStatus, to: MatchStatus): EventWrite[] {
  const cancelMoved = (from === MatchStatus.CANCELLED) !== (to === MatchStatus.CANCELLED);
  return [EventWrite.MATCH_STATUS_MOVED, EventWrite.GAME_DECIDED, ...(cancelMoved ? [EventWrite.GAMES_CANCELLED] : [])];
}

/**
 * Every team's standing in a week of games that forms no bracket, one row per team: no place, since
 * a week has no winner of its own, and COMPLETE once every game the team plays in the week is played
 * or cancelled, ACTIVE until then (#3265: a team may play several games of a week).
 */
export function gameStandings(matches: SportEventRoundMatchResults[], asOf: Date): BracketStandingWrite[] {
  const complete = new Map<string, boolean>();
  for (const match of matches) {
    const decided = isMatchDecided(match.status);
    for (const side of match.sides) {
      if (side.sportEventParticipantId === null) continue;
      complete.set(side.sportEventParticipantId, (complete.get(side.sportEventParticipantId) ?? true) && decided);
    }
  }
  return [...complete].map(([sportEventParticipantId, done]) => ({
    sportEventParticipantId,
    position: null,
    displayPosition: null,
    status: done ? ParticipantStandingStatus.COMPLETE : ParticipantStandingStatus.ACTIVE,
    asOf,
  }));
}

/**
 * Every bracket team's standing from the bracket's results. A team is ranked by how far it went:
 * the champion first, then each team by the round it went out in (later is better), and a team
 * still alive just ahead of those out in the round it has reached. Teams out in the same round,
 * and teams alive in the same round, share a place. Out in round N is the lost Game's round, so
 * a fed draw whose games no link joins is ranked the same way, its final the last of the event's
 * `eventRoundCount` rounds (#3722).
 */
export function bracketStandings(matches: SportEventRoundMatchResults[], asOf: Date, eventRoundCount: number, slotKinds: readonly SlotKindDefinition[]): BracketStandingWrite[] {
  const losersKinds = new Set(slotKinds.filter((kind) => kind.playedByLosers).map((kind) => kind.code));
  const highestRound = Math.max(0, ...matches.map((match) => match.roundNumber));
  const finalRounds = finalRoundsOfMatches(matches, eventRoundCount);
  const progress = new Map<string, { roundReached: number; lostInRound: number | null; champion: boolean }>();
  for (const match of matches) {
    // The third-place match (#2353) is played by teams already out in the semifinals: its winner
    // neither becomes champion nor reaches a further round, and its loser goes out no later.
    if (losersKinds.has(match.slot.slotKind)) continue;
    for (const side of match.sides) {
      const rowId = side.sportEventParticipantId;
      if (rowId === null) continue;
      const team = progress.get(rowId) ?? { roundReached: match.roundNumber, lostInRound: null, champion: false };
      team.roundReached = Math.max(team.roundReached, match.roundNumber);
      if (match.status === MatchStatus.COMPLETED && (side.outcome === MatchSideOutcome.WON || side.outcome === MatchSideOutcome.LOST)) {
        if (side.outcome === MatchSideOutcome.WON) {
          // The final is the match of the final's round (#2006), which sends its winner nowhere. A
          // winner a reseed has still to place has reached the next round.
          if (match.advancesToMatchId === null && finalRounds.has(match.roundNumber)) team.champion = true;
          else if (match.advancesToMatchId === null) team.roundReached = Math.max(team.roundReached, match.roundNumber + 1);
        } else {
          team.lostInRound = match.roundNumber;
        }
      }
      progress.set(rowId, team);
    }
  }
  // How far each team went, higher is further: out in round N is 2N, alive in round N is 2N + 1,
  // and the champion is past every round.
  const reach = [...progress].map(([sportEventParticipantId, team]) => ({
    sportEventParticipantId,
    team,
    reach: team.champion ? 2 * highestRound + 2 : team.lostInRound !== null ? 2 * team.lostInRound : 2 * team.roundReached + 1,
  })).sort((left, right) => compareScores('HIGHER_IS_BETTER', left.reach, right.reach));
  const ranks = rankSortedScores(reach.map((row) => row.reach));
  return reach.map(({ sportEventParticipantId, team }, index) => ({
    sportEventParticipantId,
    position: itemAt(ranks, index, 'rank').position,
    displayPosition: itemAt(ranks, index, 'rank').displayPosition,
    status: team.lostInRound !== null
      ? ParticipantStandingStatus.ELIMINATED
      : team.champion ? ParticipantStandingStatus.COMPLETE : ParticipantStandingStatus.ACTIVE,
    asOf,
  }));
}

/** Owns head-to-head match and Game results, and the standings they move. */
export class MatchResultService {
  constructor(private readonly deps: MatchResultServiceDeps) {}

  /**
   * One match's result with who writes it: a root admin's side final that decides a single game
   * or a series, or the feed's value a removed correction held out (#3502), written with every
   * check of a result and its follow-ups. A cancelled game never reaches here: its side line is
   * refused first (409 MATCH_CANCELLED).
   */
  private async enterWithFacts(sportEventId: string, place: MatchPlace, input: MatchResultInput, facts: EnterableFactsWrite): Promise<SportEventRoundMatchResults[]> {
    await this.lockEvent(sportEventId);
    const sportEvent = this.requireAccepted(await this.deps.sportEvents.findBracketSyncTarget(sportEventId), sportEventId, (event) => this.releasedRefusal(event));
    const bracket = await this.deps.matches.findResultsBySportEvent(sportEventId);
    const { after, recorded: [only], decided, wrote } = await this.writeResults(sportEvent, bracket, [{ place, resultOn: () => ({ input, facts }) }], () => null);
    if (only?.outcome === 'REFUSED') throw only.refusal;
    // The same result entered again changes no result and moves no status: nothing to derive (#3113).
    await this.deps.derivations.afterWrite([sportEventId], wrote, decided);
    return after;
  }

  /**
   * Enters or changes the results of the feed's finals for one event (#3800), in order: each a
   * winner, or a tie (#792) in a game of a week, which forms no bracket (a knockout always has a
   * winner). Each final is checked against the bracket as the finals before it in the batch left
   * it, by the checks the admin's single entry makes, so a semifinal and its final can come in
   * one batch, and a final refused leaves nothing for a later one to stand on. Each is answered
   * in order: written, or refused with the error the single entry throws (404
   * BRACKET_MATCH_NOT_FOUND; 409 MATCH_SIDES_NOT_SET while a side still waits for its team; 422
   * MATCH_RESULT_INVALID for one score without the other, scores the winner did not win by, a tie
   * that does not fit, a shoot-out that does not fit, or an early ending that does not
   * (`describeScoreProblem`); 409 SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED for a new winner once the
   * next match has a result). The event answers for every final at once: it asks the publisher's
   * own rule again at the write (`eventTakesScores`), so a draft that plays only rounds of games
   * takes the results (#3278), any other draft refuses each with 409 SPORT_EVENT_NOT_RELEASED, as
   * the admin's entry does, and an event past its correction window with 409
   * SPORT_EVENT_TAKES_NO_SCORES. Those are the codes `FedFinalRefusalCode` names. An event that is
   * not found or plays no matches is thrown (404 EVENT_NOT_FOUND, 422 SPORT_EVENT_NOT_BRACKET): the
   * publisher hands finals only for an event it read as playing them. Each final's `facts` carries what its write does to the standing
   * overrides of a single game's side scores (#3284), written with it. The batch is one lock, one
   * read of the event and of its bracket, one settled-slot ask, one write and one standings
   * rewrite, whatever its size. It writes no derived fact: the score publisher derives the event
   * once after the feed's batch (#3111), and records the matches decided with the event's new
   * results version (#3113).
   */
  async recordResults(sportEventId: string, finals: readonly MatchResultRecord[]): Promise<RecordedResults> {
    // The feed's batch holds the event's lock already (#3501); taken again here, it is the same lock.
    await this.lockEvent(sportEventId);
    // The publisher hands finals only for an event it read as playing matches: anything else is a caller's bug, thrown (#3833).
    const event = this.playsMatches(await this.deps.sportEvents.findBracketSyncTarget(sportEventId), sportEventId);
    if (event instanceof CodedError) throw event;
    // An event that takes no scores now refuses each final its match would take, by the same fold,
    // so each final is still read off its match (a final the match already holds is no refusal).
    const takesNone = this.takesScoresRefusal(event);
    const bracket = await this.deps.matches.findResultsBySportEvent(sportEventId);
    const { after, recorded, wrote } = await this.writeResults(event, bracket, finals, () => takesNone);
    return { bracket: after, recorded, wrote };
  }

  /** The event's lock, before any read a write is decided on (#3113). */
  private lockEvent(sportEventId: string): Promise<void> {
    return this.deps.eventRows.lockForWrite([sportEventId]);
  }

  /** The event, when it plays matches and `accepts` takes it; else the refusal thrown, as the admin's entry answers it. */
  private requireAccepted(event: BracketSyncTarget | null, sportEventId: string, accepts: (event: BracketSyncTarget) => CodedError | null): BracketSyncTarget {
    const played = this.playsMatches(event, sportEventId);
    if (played instanceof CodedError) throw played;
    const refused = accepts(played);
    if (refused !== null) throw refused;
    return played;
  }

  /**
   * The results of `finals` folded over the bracket in order, and written at once. Each final's
   * result is read off its match as the finals before it left it (`resultOn`), and `resultRefusal` (and `refuse`, the entry's own check) against the bracket as the
   * finals before it left it; a refused one changes nothing. Once for the batch: the settled-slot
   * raise, the placeable read and its one event, the Games-decided events (one per decided Game),
   * the standings and the jobs.
   */
  private async writeResults<Refused extends ApiErrorCode>(
    sportEvent: BracketSyncTarget,
    bracket: SportEventRoundMatchResults[],
    finals: readonly MatchResultRecord<EnterableFactsWrite>[],
    refuse: (match: SportEventRoundMatchResults) => CodedError<Refused> | null,
  ): Promise<{ after: SportEventRoundMatchResults[]; recorded: MatchResultRecorded<Refused | ResultRefusalCode | 'BRACKET_MATCH_NOT_FOUND'>[]; decided: EventResultChange[]; wrote: EventWrite[] }> {
    const sportEventId = sportEvent.id;
    const now = this.deps.now();
    let current: SportEventRoundMatchResults[] = [...bracket];
    const recorded: MatchResultRecorded<Refused | ResultRefusalCode | 'BRACKET_MATCH_NOT_FOUND'>[] = [];
    const results: MatchResultWrite[] = [];
    const sideFills: MatchSideFill[] = [];
    const changes: ResultChange[] = [];
    const decided: EventResultChange[] = [];
    const wrote: EventWrite[] = [];
    const advanced: { before: SportEventRoundMatchResults[]; match: SportEventRoundMatchResults; fills: readonly MatchSideFill[] }[] = [];
    const logged: Record<string, unknown>[] = [];
    for (const { place, resultOn } of finals) {
      const match = current.find((candidate) => isAtPlace(candidate, place));
      if (match === undefined) {
        recorded.push({ outcome: 'REFUSED', refusal: matchNotFound(sportEventId, place) });
        continue;
      }
      const resolved = resultOn(match);
      if (resolved === null) {
        recorded.push({ outcome: 'SKIPPED' });
        continue;
      }
      const { input, facts } = resolved;
      const refusal = refuse(match) ?? this.resultRefusal(sportEventId, current, match, place, input);
      if (refusal !== null) {
        recorded.push({ outcome: 'REFUSED', refusal });
        continue;
      }
      const ending = input.ending ?? MatchEnding.PLAYED;
      const winnerChanges = match.status !== MatchStatus.COMPLETED || winnerSideNumberOf(match) !== input.winnerSideNumber;
      // A different result on a final Match is a correction (18.B): stored, and raised when its slot has settled.
      const corrects = match.status === MatchStatus.COMPLETED && (!holdsResult(match, input) || match.ending !== ending);
      const gameOne = gameNumbered(match, 1);
      const result: MatchResultWrite = {
        id: match.id,
        status: MatchStatus.COMPLETED,
        ending,
        completedAt: now,
        outcomes: outcomesOf(match, input.winnerSideNumber),
        // A single game's score is its Game 1's; a series' is counted from its Games.
        gameOne: match.slot.seriesGames !== 1 || gameOne === null ? null : {
          gameId: gameOne.id,
          scores: input.sides.map(({ sideNumber, score, shootoutScore }) => ({ sideNumber, score, shootoutScore: shootoutScore ?? null })),
          enterableFacts: facts,
        },
      };
      // A tie sends nobody on: only a game that forms no bracket can end level.
      const winnerTeam = match.sides.find((side) => side.sideNumber === input.winnerSideNumber)?.sportEventParticipantId ?? null;
      const loserTeam = match.sides.find((side) => side.sideNumber !== input.winnerSideNumber)?.sportEventParticipantId ?? null;
      const fills = input.winnerSideNumber === null ? [] : [this.advance(current, match, winnerTeam), loserAdvance(match, loserTeam)].flatMap((fill) => (fill === null ? [] : [fill]));
      // Any result that changes play is asked of the slot it is in, whatever the match's status was:
      // a first result on a game its slot completed and settled without (cancelled, or put back
      // since, #3766) raises as a correction of a final does. A slot still being played raises none.
      // A result the match already holds is written again (its overrides' effects with it) but
      // decides nothing new: the event keeps its results version (#3113).
      if (winnerChanges || corrects) {
        changes.push(resultChangeOf(sportEventId, match));
        decided.push(matchDecided(sportEventId, match.id, now));
        wrote.push(...resultWrote(match.status, MatchStatus.COMPLETED));
      }
      // A result that leaves a match the field sync can now place has the event's field read again (#3724, #3734).
      if (winnerChanges) advanced.push({ before: current, match, fills });
      // A new winner sent on fills a later side, which an event page's checks read (#3913).
      if (winnerChanges && fills.length > 0) wrote.push(EventWrite.SIDES_CHANGED);
      results.push(result);
      sideFills.push(...fills);
      current = withResultAndFills(current, result, fills);
      recorded.push({ outcome: 'WRITTEN' });
      logged.push({ ...place, winnerSideNumber: input.winnerSideNumber, ending, winnerChanges, corrects });
    }
    if (results.length === 0) return { after: current, recorded, decided, wrote };

    // Raised before the write (SettledSlotCorrections says why), for every result of the batch at once.
    await this.deps.settledSlots.raiseEachIfSettled(changes);
    // The game is decided: what follows (its squares contests' settling) is written with its
    // result, and the match's being decided (its contests past their cutoff going live, #2914) by
    // the caller's results step (#3113).
    const placeable = await this.placeableAfter(sportEvent, advanced);
    const jobs = await this.gamesDecided(sportEventId, results.flatMap((result) => (result.gameOne === null ? [] : [result.gameOne.gameId])), now, placeable === null ? [] : [placeable]);
    // The standings are read off the bracket as it stands after the batch, which is answered.
    const asOf = this.deps.now();
    const standings = formsNoBracket(current, linksOn) ? gameStandings(current, asOf) : bracketStandings(current, asOf, sportEvent.roundCount, this.deps.slotKinds.allDefinitions());
    // A result write may move the match's status: its writer derives the slot after it (#3111).
    await this.deps.matches.applyResults({ results, sideFills, standings, jobs: jobs.jobs });
    jobs.queued();
    for (const each of logged) this.deps.logger?.info({ sportEventId, ...each }, 'Saved a match result');
    this.deps.logger?.debug({ sportEventId, results: results.length }, 'Rewrote the event standings');
    return { after: current, recorded, decided, wrote };
  }

  /**
   * Why a result cannot be written on `match` of `bracket` as it stands: 409 MATCH_SIDES_NOT_SET,
   * 422 MATCH_RESULT_INVALID or 409 SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED; null when it can.
   */
  private resultRefusal(sportEventId: string, bracket: SportEventRoundMatchResults[], match: SportEventRoundMatchResults, place: MatchPlace, input: MatchResultInput): CodedError<ResultRefusalCode> | null {
    if (match.sides.some((side) => side.sportEventParticipantId === null)) {
      this.deps.logger?.warn({ sportEventId, ...place }, 'Refused a result for a match whose teams are not both known');
      return new CodedError('MATCH_SIDES_NOT_SET', `${describeMatchPlace(place, { sentenceStart: true })} does not have both teams yet: enter the results of the matches that feed it first.`);
    }
    const ending = input.ending ?? MatchEnding.PLAYED;
    const scoreProblem = describeScoreProblem(input, {
      // A match is a bracket's where it plays a knockout round of an event whose games form one: a
      // tournament's group matchday plays none (`SlotKindDefinition.playsKnockoutRounds`, #2241), so its games end level
      // where their slot lets them.
      inBracket: match.slot.kindDefinition.playsKnockoutRounds && !formsNoBracket(bracket, linksOn),
      // A best-of series has a winner, and a tie level on goals goes to its last leg's shoot-out (#3839).
      canEndTied: canMatchEndTied(match.slot),
    }) ?? describeWalkoverPeriods(match, ending);
    if (scoreProblem) {
      this.deps.logger?.warn({ sportEventId, ...place, scoreProblem }, 'Refused a match result with invalid scores');
      return new CodedError('MATCH_RESULT_INVALID', `${describeMatchPlace(place, { sentenceStart: true })}'s result cannot be saved: ${scoreProblem}.`);
    }
    const winnerChanges = match.status !== MatchStatus.COMPLETED || winnerSideNumberOf(match) !== input.winnerSideNumber;
    return winnerChanges ? this.nextMatchLocked(sportEventId, bracket, match) : null;
  }

  /**
   * Writes one Game's status by hand (#3284): the owner of a Game status a root admin enters
   * (`ADMIN_ENTERED_GAME_STATUSES`) and of the status a removed entry restores. CANCELLED calls off
   * a game never played (#715, design Q5.9), such as a postponed regular-season game, which is then
   * added to the week it moves to while that week is still a draft: it counts for no pick and no
   * standing. Any status of a game not under way puts a cancelled game back: the status its entry's
   * removal writes, or the feed's it held out. Writing the status the match holds changes nothing.
   * Only a single game's status is written here: its Game 1 is the match, and a series' Games take
   * their status from the score sync. A root admin's entry, asking `eventTakesAdminResults` (#3798). 404
   * EVENT_NOT_FOUND; 422 SPORT_EVENT_NOT_BRACKET; 409 SPORT_EVENT_NOT_RELEASED for a draft, whose
   * games are edited freely; 409 SPORT_EVENT_TAKES_NO_SCORES for a cancelled event (past its correction window is taken, #3798); 404
   * BRACKET_MATCH_NOT_FOUND for no such Game; 422 GAME_STATUS_INVALID for a Game of a series, or
   * IN_PROGRESS or COMPLETED, which follow from scores; 409 MATCH_ALREADY_PLAYED for a game with a
   * result; 422 MATCH_IN_BRACKET for a game of a bracket (it sends its winner on, takes a team from
   * an earlier game, or sits among games of several rounds), since a bracket cannot lose a game.
   */
  async enterGameStatus(sportEventId: string, gameId: string, status: MatchStatus): Promise<void> {
    await this.lockEvent(sportEventId);
    // A draft's games are edited freely, so only a released event's game is called off.
    const event = await this.requireReleasedBracketEvent(sportEventId);
    this.requireTakesAdminResults(event);
    await this.writeGameStatusOf(event, gameId, status);
  }

  /**
   * `enterGameStatus` as a removed override's write takes it (#3502): the status its removal
   * restores, or the feed's it held out, on any released event, as every removal's write is.
   */
  async writeGameStatus(sportEventId: string, gameId: string, status: MatchStatus): Promise<void> {
    await this.lockEvent(sportEventId);
    await this.writeGameStatusOf(await this.requireReleasedBracketEvent(sportEventId), gameId, status);
  }

  /**
   * `writeGameStatus` as the score sync takes it (#3748): the feed calling off single games, or
   * listing ones it called off again, scheduled, postponed or under way (`FEED_WRITTEN_GAME_STATUSES`),
   * on a released event, with the event locked and read once for the batch in the sync's unit of
   * work; `facts` the feed's, its moment the play start of a game it puts back under way. Each move
   * meets the same refusals as a root admin's entry, answered per move rather than thrown, so one
   * refused game leaves the others written. It raises nothing itself: the sync's batch reports what
   * each wrote (`wrote`) and the match it decided (`decided`), as it does for the results it records (#3113).
   */
  async writeFedGameStatuses<Move extends FedGameStatusMove>(sportEventId: string, moves: readonly Move[], facts: EnterableFactsWrite): Promise<FedGameStatusOutcome<Move>[]> {
    if (moves.length === 0) return [];
    await this.lockEvent(sportEventId);
    let event: BracketSyncTarget;
    try {
      event = await this.requireReleasedBracketEvent(sportEventId);
    } catch (error) {
      if (!(error instanceof CodedError)) throw error;
      return moves.map((move) => ({ ...move, refused: error }));
    }
    const outcomes: FedGameStatusOutcome<Move>[] = [];
    // One at a time: each move's bracket is the one the next is read against, as the feed's results are.
    for (const move of moves) {
      try {
        const { after, moved } = await this.moveGameStatus(event, move.gameId, move.status, FEED_WRITTEN_GAME_STATUSES, facts);
        outcomes.push({ ...move, written: { after, wrote: moved === null ? [] : resultWrote(moved.from, move.status), decided: moved?.cancels ?? false } });
      } catch (error) {
        if (!isCodedError(error)) throw error;
        outcomes.push({ ...move, refused: error });
      }
    }
    return outcomes;
  }

  /**
   * A released head-to-head event's round as its call-off reads it (#3700, `RoundCallOffOwner`):
   * each match's Game 1 and its status, or why the round cannot be called off
   * (`roundCallOffRefusal`). No write. 404 EVENT_NOT_FOUND; 422 SPORT_EVENT_NOT_BRACKET; 409
   * SPORT_EVENT_NOT_RELEASED; 409 SPORT_EVENT_TAKES_NO_SCORES, but for a round already called off.
   */
  async roundToCallOff(sportEventId: string, roundNumber: number): Promise<RoundCallOffPlan> {
    const event = await this.requireReleasedBracketEvent(sportEventId);
    const round = await this.deps.matches.findResultsInRound(sportEventId, roundNumber);
    const games = round.map((match) => ({ gameId: gameNumbered(match, 1)?.id ?? null, status: match.status }));
    // A round already called off is answered as it stands, though the event it finished takes no more scores.
    if (isRoundOfMatchesCalledOff(round.map((match) => match.status))) return { refusal: null, games };
    this.requireTakesScores(event);
    const refusal = roundCallOffRefusal(roundNumber, round);
    if (refusal !== null) return { refusal, games: null };
    return { refusal: null, games };
  }

  /**
   * Calls off every game of one round of a released head-to-head event (#3700): the round the feed
   * states no more of, which only a root admin or the feed can name. Each match not yet cancelled is
   * cancelled as `enterGameStatus` cancels one, chained in one write under the event's lock, with one
   * derivation pass for them all. Refuses as `roundToCallOff`, with the refusal's code. Answers the
   * Games it cancelled; a round already called off answers none.
   */
  async callOffRound(sportEventId: string, roundNumber: number): Promise<{ gameIds: readonly string[] }> {
    await this.lockEvent(sportEventId);
    const event = await this.requireReleasedBracketEvent(sportEventId);
    this.requireTakesScores(event);
    const bracket = await this.deps.matches.findResultsBySportEvent(sportEventId);
    const round = bracket.filter((match) => match.roundNumber === roundNumber);
    const refusal = roundCallOffRefusal(roundNumber, round);
    if (refusal !== null) {
      this.deps.logger?.warn({ sportEventId, roundNumber, code: refusal.code }, 'Refused to call off a round');
      throw new CodedError(refusal.code, refusal.message);
    }
    const open = round.filter((match) => match.status !== MatchStatus.CANCELLED);
    const now = this.deps.now();
    const gameIds: string[] = [];
    const results = open.map((match): MatchResultWrite => {
      const gameOne = gameNumbered(match, 1);
      if (gameOne !== null) gameIds.push(gameOne.id);
      return {
        id: match.id, status: MatchStatus.CANCELLED, ending: MatchEnding.PLAYED, completedAt: null, outcomes: pendingOutcomes(match),
        gameOne: gameOne === null ? null : { gameId: gameOne.id, scores: [], enterableFacts: null },
      };
    });
    // A squares contest on a cancelled game ends Final with no scores (#711), as one game's call-off ends it.
    // The round's matches are written as one batch (#3800).
    if (results.length > 0) {
      const jobs = await this.gamesDecided(sportEventId, gameIds, now);
      await this.write(event, bracket, results, jobs.jobs);
      jobs.queued();
    }
    if (open.length > 0) {
      // Every match written moved from a status that is not CANCELLED to CANCELLED.
      await this.deps.derivations.afterWrite([sportEventId], [EventWrite.MATCH_STATUS_MOVED, EventWrite.GAME_DECIDED, EventWrite.GAMES_CANCELLED], open.map((match) => matchDecided(sportEventId, match.id, now)));
      this.deps.logger?.info({ sportEventId, roundNumber, matches: open.length }, 'Called off a round');
    }
    return { gameIds };
  }

  private async writeGameStatusOf(event: BracketSyncTarget, gameId: string, status: MatchStatus): Promise<void> {
    const { moved } = await this.moveGameStatus(event, gameId, status, ADMIN_WRITTEN_GAME_STATUSES, null);
    if (moved !== null) await this.deps.derivations.afterWrite([event.id], resultWrote(moved.from, status), moved.cancels ? [matchDecided(event.id, moved.matchId, moved.now)] : []);
  }

  /**
   * The one write of a single game's status (#3284, #3748): the match and its Game 1 together, the
   * squares job a cancel queues with it. `moved` is null when the match already holds the status.
   */
  private async moveGameStatus(event: BracketSyncTarget, gameId: string, status: MatchStatus, writable: readonly MatchStatus[], facts: EnterableFactsWrite | null): Promise<{ after: SportEventRoundMatchResults[]; moved: { from: MatchStatus; cancels: boolean; matchId: string; now: Date } | null }> {
    const sportEventId = event.id;
    const bracket = await this.deps.matches.findResultsBySportEvent(sportEventId);
    const { match } = this.requireGame(sportEventId, bracket, gameId);
    const place = matchPlaceOf(match);
    if (!takesStatusByHand(match) || !writable.includes(status)) {
      this.deps.logger?.warn({ sportEventId, ...place, status }, 'Refused a Game status written by hand');
      throw new CodedError('GAME_STATUS_INVALID', match.slot.seriesGames === 1
          ? `${describeMatchPlace(place, { sentenceStart: true })} is put ${status} by its scores, never by hand.`
          : `${describeMatchPlace(place, { sentenceStart: true })} is a series, whose Games take their status from the score sync.`);
    }
    if (match.status === status) return { after: bracket, moved: null };
    const cancels = status === MatchStatus.CANCELLED;
    if (!cancels && match.status !== MatchStatus.CANCELLED) {
      this.deps.logger?.warn({ sportEventId, ...place, status }, 'Refused a scheduled status for a game that is not cancelled');
      throw new CodedError('GAME_STATUS_INVALID', `${describeMatchPlace(place, { sentenceStart: true })} is not cancelled: its status follows the score sync.`);
    }
    // A reseeded bracket links no games, but its games still span several rounds.
    const refusal = cancels ? cancelRefusalOf(match, !formsNoBracket(bracket, linksOn)) : null;
    if (refusal === 'MATCH_ALREADY_PLAYED') {
      this.deps.logger?.warn({ sportEventId, ...place }, 'Refused to cancel a game that has a result');
      throw new CodedError('MATCH_ALREADY_PLAYED', `${describeMatchPlace(place, { sentenceStart: true })} has a result: clear it before cancelling the game.`);
    }
    if (refusal === 'MATCH_IN_BRACKET') {
      this.deps.logger?.warn({ sportEventId, ...place }, 'Refused to cancel a bracket game');
      throw new CodedError('MATCH_IN_BRACKET', `${describeMatchPlace(place, { sentenceStart: true })} is part of a bracket, which cannot lose a game: change its time instead.`);
    }
    // A single game's one Game takes the match's status, with no score (#2019). Its number is the
    // model's own fact for a single game: SeriesFormat SINGLE_GAME holds exactly Game 1, and only a
    // single game takes squares (the squares slot check), so this names the Game a squares contest is on.
    const gameOne = gameNumbered(match, 1);
    const result: MatchResultWrite = {
      id: match.id, status, ending: MatchEnding.PLAYED, completedAt: null, outcomes: pendingOutcomes(match),
      gameOne: gameOne === null ? null : { gameId: gameOne.id, scores: [], enterableFacts: facts },
    };
    // A squares contest on a cancelled game ends Final with no scores (#711, #743), in a job written
    // with it; a game put back on the schedule decides nothing, though its status move is still a
    // new version of the event's results (`resultWrote`, #3113).
    const now = this.deps.now();
    const jobs = cancels ? await this.gamesDecided(sportEventId, gameOne === null ? [] : [gameOne.id], now) : null;
    const after = await this.write(event, bracket, [result], jobs?.jobs ?? []);
    jobs?.queued();
    this.deps.logger?.info({ sportEventId, ...place, from: match.status, to: status }, cancels ? 'Cancelled a game' : 'Put a cancelled game back');
    return { after, moved: { from: match.status, cancels, matchId: match.id, now } };
  }

  /**
   * A root admin's line for one side of one Game (#3284): its periods of play, its final score,
   * or both, in one unit of work, each left out keeping what is stored. The periods are the
   * side's points in each period, not running totals; a set replaces the side's periods of play
   * as a whole, its shoot-out kept. The final goes where the feed's goes: a decided single game's
   * through its result (`writeResult`, every check the feed's result passes), any other Game's
   * through the Game's score write. Nothing is worked out from another value: a final that the
   * periods do not add up to is saved as sent. 404 EVENT_NOT_FOUND; 422 SPORT_EVENT_NOT_BRACKET;
   * 409 SPORT_EVENT_NOT_RELEASED for a draft that plays a bracket; 409 SPORT_EVENT_TAKES_NO_SCORES for
   * a cancelled event (`eventTakesAdminResults`: past its correction window is taken, #3798); 404 BRACKET_MATCH_NOT_FOUND for no such Game or side; 422
   * MATCH_SIDES_NOT_SET while a side waits for its team; 409 MATCH_CANCELLED for a cancelled game;
   * 422 MATCH_PERIOD_INVALID for periods on a game whose slot keeps none, a walkover, a shoot-out
   * row, a period of regulation past the slot's count, or a period sent twice; 409
   * GAME_NOT_UNDER_WAY for a final on a Game not yet played; and for a final on a decided single
   * game, 409 SPORT_EVENT_NOT_RELEASED in a draft and 422 MATCH_RESULT_INVALID on a walkover or
   * where the other side has no score (`sideScoreRefusalOf`).
   */
  async saveSideLine(sportEventId: string, gameId: string, sideNumber: number, line: SideLineWrite, source: HandFactSource): Promise<void> {
    await this.lockEvent(sportEventId);
    // A root admin's entry is taken where the feed's would be, and past the event's correction window too (`eventTakesAdminResults`, #3798).
    const event = await this.requireBracketEvent(sportEventId);
    this.requireTakesAdminResults(event);
    const { match, game } = await this.requireGameResult(sportEventId, gameId);
    const place = matchPlaceOf(match);
    if (!match.sides.some((side) => side.sideNumber === sideNumber)) {
      throw new CodedError('BRACKET_MATCH_NOT_FOUND', `${describeMatchPlace(place, { sentenceStart: true })} has no side ${String(sideNumber)}.`);
    }
    const refusal = sideScoreRefusalOf(event, match, game, sideNumber, AdminOverrideFact.GAME_PERIOD_SCORES);
    if (refusal === 'MATCH_SIDES_NOT_SET') {
      this.deps.logger?.warn({ sportEventId, ...place }, 'Refused a side\'s line for a game whose teams are not both known');
      throw new CodedError('MATCH_SIDES_NOT_SET', `${describeMatchPlace(place, { sentenceStart: true })} does not have both teams yet, so it has no score.`);
    }
    if (refusal === 'MATCH_CANCELLED') {
      this.deps.logger?.warn({ sportEventId, ...place }, 'Refused a side\'s line for a cancelled game');
      throw new CodedError('MATCH_CANCELLED', `${describeMatchPlace(place, { sentenceStart: true })} was cancelled, so it has no score.`);
    }
    if (line.periodScores !== undefined) {
      const problem = describeSideLinePeriodsProblem(match, line.periodScores);
      if (problem !== null) {
        this.deps.logger?.warn({ sportEventId, ...place, problem }, 'Refused a side\'s periods that its game does not keep');
        throw new CodedError('MATCH_PERIOD_INVALID', `${describeMatchPlace(place, { sentenceStart: true })}'s periods cannot be saved: ${problem}.`);
      }
    }
    const finalRefusal = line.final === undefined ? null : sideScoreRefusalOf(event, match, game, sideNumber, AdminOverrideFact.GAME_SIDE_SCORE);
    if (finalRefusal === 'GAME_NOT_UNDER_WAY') {
      this.deps.logger?.warn({ sportEventId, ...place, gameStatus: game.status }, 'Refused a final score for a Game not yet played');
      throw new CodedError('GAME_NOT_UNDER_WAY', `${describeMatchPlace(place, { sentenceStart: true })} has not been played, so it has no score yet.`);
    }
    if (finalRefusal === 'SPORT_EVENT_NOT_RELEASED') throw this.unreleased(event);
    if (finalRefusal === 'MATCH_RESULT_INVALID') {
      const scoreProblem = isWalkover(match) ? 'a walkover has no score' : 'give both scores or neither';
      this.deps.logger?.warn({ sportEventId, ...place, scoreProblem }, 'Refused a side\'s final score that its decided game cannot take');
      throw new CodedError('MATCH_RESULT_INVALID', `${describeMatchPlace(place, { sentenceStart: true })}'s result cannot be saved: ${scoreProblem}.`);
    }
    // The periods first: a lower final is then read against the periods it comes with.
    if (line.periodScores !== undefined) await this.saveSidePeriodScores(sportEventId, gameId, sideNumber, line.periodScores, source);
    if (line.final !== undefined) await this.saveSideFinal(sportEventId, gameId, sideNumber, line.final, source);
  }

  /**
   * Writes one side's final score in a Game where the feed's goes (#3284): a decided single
   * game's through its result, with the other side's score as stored and the winner its scores
   * name, so every check of a result holds; any other played Game's through the Game's own score
   * write, its status kept. A decided Game's change is raised for its settled slot first and
   * decides it again, as the feed's does. A series Game's change counts the series again
   * (`seriesResultAfter`, #3284 F5): a series it decides, or whose winner it changes, takes that
   * result in the same unit of work. The caller has checked the Game is played.
   */
  async saveSideFinal(sportEventId: string, gameId: string, sideNumber: number, final: SideFinalScoreWrite | null, source: FactSource): Promise<void> {
    // None clears the side's score: a root admin's removed fill.
    const written = final ?? { score: null, shootoutScore: null };
    await this.lockEvent(sportEventId);
    const { match, game } = await this.requireGameResult(sportEventId, gameId);
    if (match.slot.seriesGames === 1 && match.status === MatchStatus.COMPLETED) {
      const sides = match.sides.map((side) => (side.sideNumber === sideNumber
        ? { sideNumber, score: written.score, shootoutScore: written.shootoutScore }
        : { sideNumber: side.sideNumber, score: gameScoreOf(game, side.sideNumber), shootoutScore: shootoutScoreOf(game, side.sideNumber) }));
      await this.enterWithFacts(sportEventId, matchPlaceOf(match), { winnerSideNumber: winnerOfSides(sides), sides, ending: match.ending }, unheldFactsWriteOf(source, this.deps.now()));
      return;
    }
    const seriesMatch = match.slot.seriesGames === 1 ? null : await this.requireMatchResults(match.id);
    const series = seriesMatch === null ? null : this.seriesResultAfter(sportEventId, seriesMatch, game, sideNumber, written);
    const decided = game.status === MatchStatus.COMPLETED;
    // The side's score as it stands already changes no result: written again, with nothing after it (#3113).
    const same = gameScoreOf(game, sideNumber) === written.score && shootoutScoreOf(game, sideNumber) === written.shootoutScore;
    const change = same ? null : sideFinalChangeOf(match, game, seriesMatch?.games.map(seriesGameStateOf) ?? []);
    if (change !== null) await this.deps.settledSlots.raiseIfSettled(sportEventId, change.seasonSlotIds, change.changedGames);
    const now = this.deps.now();
    const jobs = await this.gamesDecided(sportEventId, decided && !same ? [gameId] : [], now);
    await this.deps.games.applySync({
      sportEventId, providerCode: null, created: [], mapped: [], moved: [], rescheduled: [], periods: [],
      scores: [{
        id: gameId,
        sportEventRoundMatchId: match.id,
        status: game.status,
        completedAt: game.completedAt,
        sides: game.sideResults.map((result) => (result.sideNumber === sideNumber
          ? { sideNumber, score: written.score, shootoutScore: written.shootoutScore, homeAway: homeAwayOf(game, sideNumber) }
          : { sideNumber: result.sideNumber, score: result.score, shootoutScore: shootoutScoreOf(game, result.sideNumber), homeAway: homeAwayOf(game, result.sideNumber) })),
      }],
      enterableFacts: unheldFactsWriteOf(source, now),
    }, jobs.jobs);
    jobs.queued();
    if (!same) await this.gameWritten(sportEventId, match.id, decided, now);
    // The series' result follows its Games in the same unit of work (#3284 F5), through every check a result passes.
    if (series !== null) await this.enterWithFacts(sportEventId, matchPlaceOf(match), series, unheldFactsWriteOf(source, this.deps.now()));
    this.deps.logger?.info({ sportEventId, gameId, sideNumber }, 'Saved one side\'s final score');
  }

  /**
   * The result a series takes once one of its Games' side scores is corrected (#3284 F5): the
   * series counted again from its Games as the correction leaves them, by the one series count
   * (`seriesStandingOf`) the score sync's writer uses. Null where nothing changes: the series is
   * still on, or the count names the result already stored. 422 MATCH_RESULT_INVALID where the
   * Games would hold more decided games than the series can have; 409 SERIES_RESULT_REOPENS where
   * a decided series would be left with no winner, which nothing reopens.
   */
  private seriesResultAfter(sportEventId: string, match: SportEventRoundMatchResults, game: SportEventRoundMatchGame, sideNumber: number, written: { score: number | null; shootoutScore: number | null }): MatchResultInput | null {
    const place = matchPlaceOf(match);
    // The Game as the correction leaves it, its shoot-out included: a tie level on goals is decided by the last leg's (#3839).
    const corrected = withSideScores(game, [{ sideNumber, score: written.score, shootoutScore: written.shootoutScore }], game.status, game.completedAt);
    const count = seriesStandingOf(match, match.games.map((each) => seriesGameStateOf(each.id === game.id ? corrected : each)));
    if (count === null) {
      this.deps.logger?.warn({ sportEventId, ...place, gameId: game.id }, 'Refused a side\'s final that leaves its series with more decided games than it can have');
      throw new CodedError('MATCH_RESULT_INVALID', `${describeMatchPlace(place, { sentenceStart: true })}'s result cannot be saved: the series would have more decided games than it can have.`);
    }
    if (count.winnerSideNumber === null) {
      if (match.status !== MatchStatus.COMPLETED) return null;
      this.deps.logger?.warn({ sportEventId, ...place, gameId: game.id }, 'Refused a side\'s final that leaves a decided series with no winner');
      throw new CodedError('SERIES_RESULT_REOPENS', `${describeMatchPlace(place, { sentenceStart: true })} is decided, and this score would leave it with no winner. A decided series is not reopened.`);
    }
    // A series' wins are counted from its Games, so a decided series that keeps its winner holds its result already (`holdsResult`).
    if (match.status === MatchStatus.COMPLETED && winnerSideNumberOf(match) === count.winnerSideNumber) return null;
    return { winnerSideNumber: count.winnerSideNumber, sides: [...count.scores].map(([side, score]) => ({ sideNumber: side, score, shootoutScore: count.shootoutScores?.get(side) ?? null })), ending: match.ending };
  }

  /**
   * Writes one side's whole set of period scores of a Game, an empty set clearing it (#3281): a
   * root admin's line, a removed fill, or a value put back, each the side's periods as a whole. The
   * same write and follow-ups as the feed's, and the same step before a
   * decided Game's periods change (a settled squares contest's box may move, #2019). The scores
   * are the caller's, already a set this Game held. 404 BRACKET_MATCH_NOT_FOUND for no such Game.
   */
  async saveSidePeriodScores(sportEventId: string, gameId: string, sideNumber: number, periodScores: readonly GamePeriodScore[], source: FactSource): Promise<void> {
    await this.lockEvent(sportEventId);
    const { match, game } = await this.requireGameResult(sportEventId, gameId);
    const change = sidePeriodScoresChangeOf(match, game);
    if (change !== null) await this.deps.settledSlots.raiseIfSettled(sportEventId, change.seasonSlotIds, change.changedGames);
    const decided = match.status === MatchStatus.COMPLETED;
    // The side's periods as they stand already change no result: written again, with nothing after them (#3113).
    const same = holdsPeriodScores(game, sideNumber, periodScores);
    const now = this.deps.now();
    const jobs = await this.gamesDecided(sportEventId, decided && !same ? [gameId] : [], now);
    await this.deps.matches.saveGamePeriodScores({ sportEventRoundMatchId: match.id, gameId, sides: [{ sideNumber, periodScores }], source }, jobs.jobs);
    jobs.queued();
    if (!same) await this.gameWritten(sportEventId, match.id, decided, now);
    this.deps.logger?.info({ sportEventId, gameId, sideNumber, periods: periodScores.length }, 'Saved one side\'s period scores');
  }

  /** The one Game with its results, its match as its shape; 404 BRACKET_MATCH_NOT_FOUND for one that is not the event's. */
  private async requireGameResult(sportEventId: string, gameId: string): Promise<GameResult> {
    const found = atMostOne(await this.deps.matches.findResultsByGameIds([gameId]), `Game ${gameId}`);
    if (found === undefined || found.match.sportEventId !== sportEventId) throw new CodedError('BRACKET_MATCH_NOT_FOUND', `Sport event ${sportEventId} has no Game ${gameId}.`);
    return found;
  }

  /** A series with every Game of it, to count it again: the match is one a Game read just named, so a miss is a broken read. */
  private async requireMatchResults(sportEventRoundMatchId: string): Promise<SportEventRoundMatchResults> {
    const match = await this.deps.matches.findMatchResults(sportEventRoundMatchId);
    if (match === null) throw new Error(`Match ${sportEventRoundMatchId} was not found, though one of its Games was read.`);
    return match;
  }

  /** The match the Game is in, and the Game, in the event's bracket. */
  private requireGame(sportEventId: string, bracket: SportEventRoundMatchResults[], gameId: string): { match: SportEventRoundMatchResults; game: SportEventRoundMatchGame } {
    for (const match of bracket) {
      const game = match.games.find((each) => each.id === gameId);
      if (game !== undefined) return { match, game };
    }
    throw new CodedError('BRACKET_MATCH_NOT_FOUND', `Sport event ${sportEventId} has no Game ${gameId}.`);
  }

  /**
   * The side of the next match the result puts `rowId` on, or empties; null for the final, and for
   * a match before a reseed whose winner is not placed yet.
   */
  private advance(bracket: SportEventRoundMatchResults[], match: SportEventRoundMatchResults, rowId: string | null): MatchSideFill | null {
    if (match.advancesToMatchId !== null && match.advancesToSideNumber !== null) {
      return sideFillOf({ id: match.advancesToMatchId, sideNumber: match.advancesToSideNumber }, match, rowId);
    }
    const placed = placementOf(bracket, match);
    return placed ? sideFillOf({ id: placed.match.id, sideNumber: placed.sideNumber }, match, rowId) : null;
  }

  /**
   * The event's field read again, when any of the batch's results leaves a match its field sync can
   * now place (`matchesPlaceableAfter`, each against the bracket as the results before it left it),
   * on an event whose FIELD a provider syncs; null otherwise. The Games' links are read once for the
   * batch, and only when a result completes a match. A root admin places the matches of an event no
   * feed fields.
   */
  private async placeableAfter(
    event: BracketSyncTarget,
    advanced: readonly { before: SportEventRoundMatchResults[]; match: SportEventRoundMatchResults; fills: readonly MatchSideFill[] }[],
  ): Promise<MatchesPlaceable | null> {
    const field = event.kindSyncProviders.find((each) => each.syncKind === ProviderSyncKind.FIELD);
    if (field === undefined) return null;
    let linked: Promise<ReadonlySet<string>> | null = null;
    const unlinked = async (matchIds: readonly string[]): Promise<ReadonlySet<string>> => {
      linked ??= this.deps.games.findBySportEvent(event.id, field.providerCode)
        .then((games) => new Set(games.flatMap(({ game, externalId }) => (externalId === null ? [] : [game.sportEventRoundMatchId]))));
      const held = await linked;
      return new Set(matchIds.filter((id) => !held.has(id)));
    };
    for (const { before, match, fills } of advanced) {
      // The Games' links are read once, by the first result that completes a match (`unlinked`).
      if (await matchesPlaceableAfter(before, match, fills, unlinked)) return { type: DomainEventType.MATCHES_PLACEABLE, sportEventId: event.id };
    }
    return null;
  }

  /** Results that fill no later side (a game's status by hand, a round called off), written at once as `writeResults` writes a batch's. */
  private async write(
    sportEvent: Pick<BracketSyncTarget, 'id' | 'roundCount'>,
    bracket: SportEventRoundMatchResults[],
    results: readonly MatchResultWrite[],
    jobs: readonly BackgroundJobRequest[],
  ): Promise<SportEventRoundMatchResults[]> {
    const after = results.reduce<SportEventRoundMatchResults[]>((current, result) => withResultAndFills(current, result, []), [...bracket]);
    const asOf = this.deps.now();
    const standings = formsNoBracket(after, linksOn) ? gameStandings(after, asOf) : bracketStandings(after, asOf, sportEvent.roundCount, this.deps.slotKinds.allDefinitions());
    await this.deps.matches.applyResults({ results, sideFills: [], standings, jobs });
    this.deps.logger?.debug({ sportEventId: sportEvent.id, results: results.length }, 'Rewrote the event standings');
    return after;
  }

  /**
   * What follows a match's being decided (#711, #1946), and each of the Games the write decides
   * with it (#2019): a single game's Game 1, never a series' Games, which the score sync decides.
   */
  /**
   * A Game's score or periods written (#3113): a decided Game decides its match again, with the
   * statuses that moves; any other Game's write changes only its event's results.
   */
  private async gameWritten(sportEventId: string, sportEventRoundMatchId: string, decided: boolean, at: Date): Promise<void> {
    if (decided) await this.deps.derivations.afterWrite([sportEventId], [EventWrite.GAME_DECIDED], [matchDecided(sportEventId, sportEventRoundMatchId, at)]);
    else await this.deps.derivations.afterResults([{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId }]);
  }

  private async gamesDecided(sportEventId: string, gameIds: readonly string[], decidedAt: Date, also: readonly WriterDomainEvent[] = []): Promise<JobsForWrite> {
    return this.deps.domainEvents.collectAll([
      ...gameIds.map((sportEventRoundMatchGameId): WriterDomainEvent => ({ type: DomainEventType.MATCH_GAME_DECIDED, sportEventId, sportEventRoundMatchGameId, decidedAt })),
      ...also,
    ]);
  }

  /** 409 SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED when the match's winner or loser already plays a next match with a result or scores; null when its result can change. */
  private nextMatchLocked(sportEventId: string, bracket: SportEventRoundMatchResults[], match: SportEventRoundMatchResults): CodedError<'SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED'> | null {
    const winnersNext = bracket.find((candidate) => candidate.id === match.advancesToMatchId) ?? placementOf(bracket, match)?.match;
    // A semifinal's loser plays on in the third-place match (#2353), under the same lock.
    const losersNext = bracket.find((candidate) => candidate.id === match.loserAdvancesToMatchId);
    // A quarter score belongs to the two teams playing (#772), so a next match with one is locked
    // as one with a result is: changing who plays it would leave the score on another pairing.
    const next = [winnersNext, losersNext].find((candidate) => candidate !== undefined && (candidate.status === MatchStatus.COMPLETED || hasPeriodScores(candidate)));
    if (next) {
      this.deps.logger?.warn({ sportEventId, match: matchPlaceOf(match), next: matchPlaceOf(next) }, 'Refused a match result change after the next match was decided or scored');
      return new CodedError('SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED', next.status === MatchStatus.COMPLETED
          ? `${describeMatchPlace(match, { sentenceStart: true })}'s ${next === losersNext ? 'loser' : 'winner'} already played the ${describeMatchPlace(next)}, which has a result: clear its result first.`
          : `${describeMatchPlace(match, { sentenceStart: true })}'s ${next === losersNext ? 'loser' : 'winner'} is playing the ${describeMatchPlace(next)}, which has scores entered: clear them first.`);
    }
    return null;
  }

  /**
   * The event results are entered for: one that plays a bracket (422 SPORT_EVENT_NOT_BRACKET) and is
   * released (409 SPORT_EVENT_NOT_RELEASED), since a draft's pairings can still change.
   */
  private async requireReleasedBracketEvent(sportEventId: string): Promise<BracketSyncTarget> {
    return this.requireAccepted(await this.deps.sportEvents.findBracketSyncTarget(sportEventId), sportEventId, (event) => this.releasedRefusal(event));
  }

  /** The event, which plays matches (422 SPORT_EVENT_NOT_BRACKET); 404 EVENT_NOT_FOUND. */
  private async requireBracketEvent(sportEventId: string): Promise<BracketSyncTarget> {
    return this.requireAccepted(await this.deps.sportEvents.findBracketSyncTarget(sportEventId), sportEventId, () => null);
  }

  /** The event, when it plays matches; else 404 EVENT_NOT_FOUND for no event, 422 SPORT_EVENT_NOT_BRACKET for one that plays none. */
  private playsMatches(event: BracketSyncTarget | null, sportEventId: string): BracketSyncTarget | CodedError {
    if (!event) return new CodedError('EVENT_NOT_FOUND', `Sport event ${sportEventId} was not found.`);
    if (!eventPlaysMatches(event)) {
      this.deps.logger?.warn({ sportEventId, sport: event.sport }, 'Refused a match result for an event that plays no bracket');
      return new CodedError('SPORT_EVENT_NOT_BRACKET', `A ${getSportDefinition(event.sport).name.toLowerCase()} event is not played as a bracket.`);
    }
    return event;
  }

  /** 409 SPORT_EVENT_NOT_RELEASED for a draft: its bracket can still change. */
  private releasedRefusal(event: BracketSyncTarget): CodedError<'SPORT_EVENT_NOT_RELEASED'> | null {
    return isEventReleased(event) ? null : this.unreleased(event);
  }

  /** `takesScoresRefusal`, thrown. */
  private requireTakesScores(event: BracketSyncTarget): void {
    const refusal = this.takesScoresRefusal(event);
    if (refusal !== null) throw refusal;
  }

  /**
   * A root admin's result is entered where `eventTakesAdminResults` says (#3798): any released event
   * but a cancelled one, past its correction window too, and a draft only as the feed's is (a draft
   * that plays only rounds of games, #3278; any other draft 409 SPORT_EVENT_NOT_RELEASED). A
   * cancelled event answers 409 SPORT_EVENT_TAKES_NO_SCORES.
   */
  private requireTakesAdminResults(event: BracketSyncTarget): void {
    const refusal = adminResultsRefusalOf(event);
    if (refusal === null) return;
    if (refusal === 'SPORT_EVENT_NOT_RELEASED') throw this.unreleased(event);
    this.deps.logger?.warn({ sportEventId: event.id, status: event.status }, 'Refused an admin result for a cancelled event');
    throw new CodedError('SPORT_EVENT_TAKES_NO_SCORES', `Sport event ${event.id} was cancelled, so it takes no results.`);
  }

  /**
   * The feed's result is written while the event takes scores (`eventTakesScores`, the publisher's
   * own rule, asked again at the write, #3278): a draft that plays only rounds of games takes it,
   * any other draft answers 409 SPORT_EVENT_NOT_RELEASED (its bracket can still change), and a
   * released event that takes none now (completed past its correction window, or called off)
   * answers 409 SPORT_EVENT_TAKES_NO_SCORES.
   */
  private takesScoresRefusal(event: BracketSyncTarget): CodedError<'SPORT_EVENT_NOT_RELEASED' | 'SPORT_EVENT_TAKES_NO_SCORES'> | null {
    if (eventTakesScores(event, this.deps.now())) return null;
    if (!isEventReleased(event)) return this.unreleased(event);
    this.deps.logger?.warn({ sportEventId: event.id, status: event.status }, 'Refused a feed result for an event that takes no scores now');
    return new CodedError('SPORT_EVENT_TAKES_NO_SCORES', `Sport event ${event.id} takes no more scores: it is cancelled, or past its correction window.`);
  }

  private unreleased(event: BracketSyncTarget): CodedError<'SPORT_EVENT_NOT_RELEASED'> {
    this.deps.logger?.warn({ sportEventId: event.id }, 'Refused a match result for an event that is not released');
    return new CodedError('SPORT_EVENT_NOT_RELEASED', `Sport event ${event.id} is not released yet: its bracket can still change, so it takes no results.`);
  }
}

/** 404 BRACKET_MATCH_NOT_FOUND. */
function matchNotFound(sportEventId: string, place: MatchPlace): CodedError<'BRACKET_MATCH_NOT_FOUND'> {
  return new CodedError('BRACKET_MATCH_NOT_FOUND', `Sport event ${sportEventId} has no ${describeMatchPlace(place)}.`);
}

/** The bracket with `result` written on its match and `fills` on the later matches' sides. */
function withResultAndFills(bracket: SportEventRoundMatchResults[], result: MatchResultWrite, fills: readonly MatchSideFill[]): SportEventRoundMatchResults[] {
  return bracket.map((candidate) => {
    if (candidate.id === result.id) return withResult(candidate, result);
    const filled = fills.filter((fill) => fill.id === candidate.id);
    if (filled.length === 0) return candidate;
    return {
      ...candidate,
      sides: candidate.sides.map((side) => {
        const fill = filled.find((each) => each.sideNumber === side.sideNumber);
        // The same team written again keeps its time (10h.2d).
        return fill === undefined ? side : { ...side, sportEventParticipantId: fill.sportEventParticipantId, teamSetAt: side.sportEventParticipantId === fill.sportEventParticipantId ? side.teamSetAt : fill.teamSetAt };
      }),
    };
  });
}

/** The side number that won a decided match, or null for a tie or a match without a result. */
function winnerSideNumberOf(match: SportEventRoundMatchResults): number | null {
  return match.sides.find((side) => side.outcome === MatchSideOutcome.WON)?.sideNumber ?? null;
}

/** The side of the third-place match a semifinal's result puts its loser on (#2353); null for a match that sends its loser nowhere. */
function loserAdvance(match: SportEventRoundMatchResults, rowId: string | null): MatchSideFill | null {
  return match.loserAdvancesToMatchId === null || match.loserAdvancesToSideNumber === null
    ? null
    : sideFillOf({ id: match.loserAdvancesToMatchId, sideNumber: match.loserAdvancesToSideNumber }, match, rowId);
}

/**
 * A side a result fills with one of `from`'s teams, the winner's or the loser's: set when `from`'s
 * own sides were (10h.2d), never when the result came in, so a past season loaded today keeps its
 * bracket's time. A result is taken only once both of `from`'s sides hold a team
 * (MATCH_SIDES_NOT_SET), so the side always takes one.
 */
function sideFillOf(side: Pick<MatchSideFill, 'id' | 'sideNumber'>, from: SportEventRoundMatchResults, rowId: string | null): MatchSideFill {
  return { ...side, sportEventParticipantId: rowId, teamSetAt: sidesSetAt(from) };
}

/**
 * Where a reseed placed the winner of a match that links nowhere: the next round's match naming it, and
 * the side. Undefined for a match without a result, or a winner not placed yet.
 */
function placementOf(bracket: SportEventRoundMatchResults[], match: SportEventRoundMatchResults): { match: SportEventRoundMatchResults; sideNumber: number } | undefined {
  if (match.advancesToMatchId !== null || match.status !== MatchStatus.COMPLETED) return undefined;
  const winnerId = winnerParticipantId(match);
  if (winnerId === null) return undefined;
  for (const later of bracket) {
    if (later.roundNumber !== match.roundNumber + 1) continue;
    const side = sideOfParticipant(later, winnerId);
    if (side !== null) return { match: later, sideNumber: side.sideNumber };
  }
  return undefined;
}

/** Where a result is entered: in a bracket or a week of games, and whether the slot's games can end level. */
export interface ScoreRules {
  inBracket: boolean;
  canEndTied: boolean;
}

/**
 * What is wrong with a result's scores, or null. Both scores or neither, and the winner's the
 * higher; except that a level score where the games cannot end level (`canEndTied` false, #2046)
 * names its winner by both shoot-out scores (#791), the winner's the higher. Shoot-out scores are
 * refused where the games can end level, and on a result that is not level. A tie (#792) needs a
 * game that can end level outside a bracket, and both scores, level. A match ended early (#704)
 * has a winner and no shoot-out: after a retirement or a default both scores or neither, the
 * winner's possibly the lower; after a walkover none.
 */
export function describeScoreProblem(
  { winnerSideNumber, sides, ending = MatchEnding.PLAYED }: Pick<MatchResultInput, 'winnerSideNumber' | 'sides' | 'ending'>,
  rules: ScoreRules,
): string | null {
  const scores = sides.map((side) => side.score);
  const kicks = sides.map((side) => side.shootoutScore ?? null);
  const hasShootout = kicks.some((each) => each !== null);
  const noScores = scores.every((score) => score === null);
  const bothScores = scores.every((score) => score !== null);
  if (ending !== MatchEnding.PLAYED) {
    if (winnerSideNumber === null) return 'a tie is played to its end';
    if (hasShootout) return 'a match that ended early has no shoot-out';
    if (ending === MatchEnding.WALKOVER) return noScores ? null : 'a walkover has no score';
    return noScores || bothScores ? null : 'give both scores or neither';
  }
  if (hasShootout && rules.canEndTied) return 'a game that can end level is never settled by a shoot-out';
  if (winnerSideNumber === null) {
    if (rules.inBracket) return 'a bracket match always has a winner';
    if (!rules.canEndTied) return 'this game cannot end level';
    const [first, second] = scores;
    return bothScores && first === second ? null : 'a tie needs both scores, level';
  }
  if (noScores) return hasShootout ? 'a shoot-out needs the score after extra time, level' : null;
  if (!bothScores) return 'give both scores or neither';
  const winner = sides.find((side) => side.sideNumber === winnerSideNumber);
  const loser = sides.find((side) => side.sideNumber !== winnerSideNumber);
  if (winner?.score == null || loser?.score == null) return 'the winner must be one of the match\'s sides';
  if (winner.score !== loser.score) {
    if (hasShootout) return 'a shoot-out is only held after a level score';
    return winner.score > loser.score ? null : 'the winner\'s score must be higher than the loser\'s';
  }
  if (rules.canEndTied) return 'the winner\'s score must be higher than the loser\'s';
  const winnerKicks = winner.shootoutScore ?? null;
  const loserKicks = loser.shootoutScore ?? null;
  if (winnerKicks === null || loserKicks === null) return 'a level score needs both shoot-out scores';
  return winnerKicks > loserKicks ? null : 'the winner\'s shoot-out score must be higher than the loser\'s';
}

/**
 * What is wrong with a side's periods of play for its Game, or null (#3284): what the model says a
 * Game keeps, never arithmetic between values. Its slot keeps a score by period; a walkover has
 * none; a shoot-out is the final's, never a period; a period of regulation is one of the slot's
 * count; each period is sent once.
 */
function describeSideLinePeriodsProblem(match: SportEventRoundMatchStructure, periodScores: readonly GamePeriodScore[]): string | null {
  const periods = match.slot.periods;
  if (periods === null) return 'its game keeps no score by period';
  if (periodScores.length > 0 && isWalkover(match)) return 'it was a walkover, which has no score';
  if (periodScores.some((period) => period.kind === PeriodKind.SHOOTOUT)) return 'a shoot-out goes with the final score, not with the periods';
  const regularPast = periodScores.find((period) => period.kind === PeriodKind.REGULAR && period.periodNumber > periods.count);
  if (regularPast !== undefined) return `a game has ${String(periods.count)} ${periodNoun(periods.unit).many}, so there is no ${periodNoun(periods.unit).one} ${String(regularPast.periodNumber)}`;
  const keys = periodScores.map((period) => `${period.kind}:${String(period.periodNumber)}`);
  if (new Set(keys).size !== keys.length) return 'a period is sent twice';
  return null;
}

/** A walkover was never played, so a match with a score at the end of a period was not one (#704). */
function describeWalkoverPeriods(match: SportEventRoundMatchResults, ending: MatchEnding): string | null {
  return ending === MatchEnding.WALKOVER && hasPeriodScores(match) ? 'a walkover has no score, so clear its period scores first' : null;
}

/** A game decided, and each of its Games named (#2019): what a result, a cancellation or a later period score says. */
function matchDecided(sportEventId: string, sportEventRoundMatchId: string, decidedAt: Date): EventResultChange {
  return { type: DomainEventType.GAME_DECIDED, sportEventId, sportEventRoundMatchId, decidedAt };
}

/** The one Game whose periods a side's write changes, as the settled-slot rule names a changed Game. */
function periodsChangedOn(match: SportEventRoundMatchStructure, { id }: Pick<SportEventRoundMatchScheduledGame, 'id'>): ChangedGame[] {
  return [{ id, seasonSlotId: match.slot.seasonSlotId }];
}

/**
 * What a write of a side's period scores of the Game changes of settled play (#3281, #3346), or
 * null for nothing: a decided match's Game, in its own slot. What `saveSidePeriodScores` raises by,
 * and what a root admin is told before the write (the settled slot it leaves behind).
 */
/** True when the Game's side holds exactly these periods already, in any order. */
function holdsPeriodScores(game: Pick<SportEventRoundMatchGame, 'sideResults'>, sideNumber: number, periodScores: readonly GamePeriodScore[]): boolean {
  const stored = game.sideResults.find((result) => result.sideNumber === sideNumber)?.periodScores ?? [];
  return stored.length === periodScores.length
    && periodScores.every((period) => stored.some((each) => each.kind === period.kind && each.periodNumber === period.periodNumber && each.score === period.score));
}

export function sidePeriodScoresChangeOf(match: SportEventRoundMatchStructure, game: Pick<SportEventRoundMatchScheduledGame, 'id'>): ResultChange | null {
  return match.status === MatchStatus.COMPLETED ? { sportEventId: match.sportEventId, seasonSlotIds: [], changedGames: periodsChangedOn(match, game) } : null;
}

/**
 * What a write of a side's final score of the Game changes of settled play (#3284, #3346), or null
 * for nothing: a decided single game's result names its slot, as does a Game the slot's tiebreaker
 * total is read from in a decided series (`isGameInTiebreakerTotal`, #4622); any other decided Game
 * names itself; the slot is the Game's own. What `saveSideFinal` raises by, and what a root admin
 * is told before the write. `seriesGames` are the match's Games, read where
 * `isDecidedTiebreakerSeries` says so and empty for any other match.
 */
export function sideFinalChangeOf(match: SportEventRoundMatchStructure, game: Pick<SportEventRoundMatchScheduledGame, 'id' | 'status'>, seriesGames: readonly SeriesGameState[]): ResultChange | null {
  const decidesSlot = (match.slot.seriesGames === 1 && match.status === MatchStatus.COMPLETED) || isGameInTiebreakerTotal(match, seriesGames, game.id);
  if (!decidesSlot && game.status !== MatchStatus.COMPLETED) return null;
  return { sportEventId: match.sportEventId, seasonSlotIds: decidesSlot ? [match.slot.seasonSlotId] : [], changedGames: periodsChangedOn(match, game) };
}

/**
 * What a write of the Game's status changes of settled play (#3284): its slot, which a cancelled
 * game counts for nothing in, and the Game a squares contest may be played on. What the Game
 * status entry and its removal are told before the write (the settled slot it leaves behind).
 */
export function gameStatusChangeOf(match: SportEventRoundMatchStructure, game: Pick<SportEventRoundMatchScheduledGame, 'id'>): ResultChange {
  return { sportEventId: match.sportEventId, seasonSlotIds: [match.slot.seasonSlotId], changedGames: periodsChangedOn(match, game) };
}

