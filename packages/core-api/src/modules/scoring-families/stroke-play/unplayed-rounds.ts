/**
 * #478 — every round a golfer does not play adds the contest's `unplayedRoundToPar` to their
 * contest to-par (+8, the usual rule, is an 80 on a par 72). It is a fixed number against par,
 * never read off a course's par (#2008). The penalty is contest scoring only; the event's own
 * standing keeps the golfer's real to-par over the rounds that count.
 *
 * Which rounds are unplayed:
 * - a golfer out of the event (cut, withdrawn or disqualified, or removed from the field):
 *   every scheduled round they did not finish, including the one they withdrew during;
 * - once the event is complete, every golfer the same way: there is nothing left to wait for;
 * - mid-event, a golfer still in it with no score at all: every round the field has moved past
 *   (a later round has started). A golfer still in it with a score keeps their live to-par
 *   untouched until the event completes, so a round suspended overnight is never penalised.
 *
 * Only the event's rounds (its Round rows, #2008, read by number, #3523) are scored (#375), and of
 * those only the rounds the feed did not call off (`isRoundCalledOff`, #3359): a called-off round
 * counts for nobody, whoever played some of it, here and in the event's own standing (#3529).
 */
import {
  type ContestScoringSettings,
  GameSideStatus,
  ParticipantScoringDefinitionIdSchema,
  ParticipantStandingStatus,
  SportEventStatus,
  type SportEvent,
  isInField,
  soleItem,
} from '@poolmaster/shared/domain';
import type { RoundProgressRow, ScoringFieldRow } from '@poolmaster/shared/db';
import { scoredRoundsOf, type ScoredRound } from './scored-rounds';

/**
 * What an unplayed round adds to par under a contest's scoring, or null for a contest ranked by
 * another family's definition: contest management refuses one, and if one were read it is left
 * unscored rather than scored under rules it lacks.
 */
export function unplayedRoundToParOf(scoring: ContestScoringSettings): number | null {
  return scoring.scoringDefinition ===
    ParticipantScoringDefinitionIdSchema.enum.STROKES_TO_PAR_TOTAL
    ? scoring.settings.unplayedRoundToPar
    : null;
}

/** What unplayed-round scoring reads off the event. */
export type UnplayedRoundScoringEvent = Pick<SportEvent, 'status' | 'slotDefinitions'> & {
  /** The event's Round rows and which the feed called off (#3359, #3523), as `FieldScoringEvent` carries them. */
  rounds: ReadonlyArray<{ roundNumber: number; calledOff: boolean }>;
};

/**
 * How many holes each of a stroke-play event's rounds has (#2047): the period count of the slot
 * its rounds are played in, which every round of a tournament shares. Null when the event covers
 * no slot with one, or slots that disagree.
 */
export function holesPerRound(event: Pick<SportEvent, 'slotDefinitions'>): number | null {
  const counts = [
    ...new Set(event.slotDefinitions.map((definition) => definition.periods?.count ?? null)),
  ];
  return soleItem(counts) ?? null;
}

/** A golfer's contest score and the rounds in it that were scored as unplayed. */
export interface GolfContestScore {
  score: number | null;
  unplayedRoundNumbers: number[];
}

/**
 * A round played to the end: finished, or every hole of the round (`holes`, from
 * `holesPerRound`) scored while the status has not caught up (the event can complete before the
 * last group's round is marked finished).
 */
export function isRoundFinished(round: ScoredRound, holes: number | null): boolean {
  return (
    round.result.status === GameSideStatus.FINISHED ||
    (round.result.status === null && holes !== null && round.result.periodsCompleted === holes)
  );
}

/** Whether a golfer's standing says they play no further round: cut, or withdrawn. */
export function isStandingOut(standing: { status: ParticipantStandingStatus } | null): boolean {
  return standing?.status === ParticipantStandingStatus.WITHDRAWN || standing?.status === ParticipantStandingStatus.ELIMINATED;
}

/**
 * Whether a golfer is out of the event: their field row is not active, or they withdrew or were
 * cut.
 */
export function isOutOfEvent(row: { entry: Pick<RoundProgressRow['entry'], 'status'>; standing: RoundProgressRow['standing'] }): boolean {
  return !isInField(row.entry) || isStandingOut(row.standing);
}

/** The field-wide facts every golfer's score is read against, computed once per field. */
export interface UnplayedRoundContext {
  /** The rounds a golfer is scored over: the event's rounds the feed did not call off. */
  scheduledRoundNumbers: number[];
  /** The event's rounds the feed called off (#3359): no golfer's strokes or penalty in one count. */
  cancelledRoundNumbers: ReadonlySet<number>;
  /** The highest round any golfer has a score for; rounds below it the field has moved past. */
  highestStartedRound: number;
  eventComplete: boolean;
  /** `holesPerRound` of the event. */
  holes: number | null;
  /** What each unplayed round adds to par: the contest's setting. */
  unplayedRoundToPar: number;
}

/** What scoring needs to fill a golfer's unplayed rounds; built once per event. */
export function buildUnplayedRoundContext(
  field: readonly ScoringFieldRow[],
  event: UnplayedRoundScoringEvent,
  unplayedRoundToPar: number,
): UnplayedRoundContext {
  let highestStartedRound = 0;
  for (const row of field) {
    for (const round of scoredRoundsOf(row)) {
      highestStartedRound = Math.max(highestStartedRound, round.roundNumber);
    }
  }
  return unplayedRoundContextOf(highestStartedRound, event, unplayedRoundToPar);
}

/** `buildUnplayedRoundContext` from the highest round the whole field has started, for scoring some of its golfers alone (#4096). */
export function unplayedRoundContextOf(
  highestStartedRound: number,
  event: UnplayedRoundScoringEvent,
  unplayedRoundToPar: number,
): UnplayedRoundContext {
  // An event with no Round rows scores only the rounds the field has played. Otherwise its rounds
  // are its Round rows (#3523) but for those the feed called off (#3359): their FIELD Match is
  // CANCELLED, whether the call came before anyone teed off or part way through the round. A
  // completed event also leaves out a round its field never reached that the feed neither scored
  // nor called off (a shortened event, or a feed gap): it counts for nobody (#2384), and the
  // provider findings check raises it for an admin (#3523).
  const eventComplete = event.status === SportEventStatus.COMPLETED;
  const cancelled = new Set(event.rounds.filter((round) => round.calledOff).map((round) => round.roundNumber));
  const scheduledRoundNumbers = event.rounds.length === 0
    ? Array.from({ length: highestStartedRound }, (_, index) => index + 1)
    : event.rounds
      .filter((round) => !round.calledOff && (!eventComplete || round.roundNumber <= highestStartedRound))
      .map((round) => round.roundNumber)
      .sort((left, right) => left - right);
  return {
    scheduledRoundNumbers,
    cancelledRoundNumbers: cancelled,
    highestStartedRound,
    eventComplete,
    holes: holesPerRound(event),
    unplayedRoundToPar,
  };
}

/**
 * A golfer's contest score with unplayed rounds filled by the contest's rule; the one computation.
 */
export function scoreGolferForContest(
  row: ScoringFieldRow,
  context: UnplayedRoundContext,
): GolfContestScore {
  const scoreUnplayed = (roundNumbers: readonly number[]) => ({
    unplayedRoundNumbers: [...roundNumbers],
    penalty: roundNumbers.length * context.unplayedRoundToPar,
  });

  const rounds = scoredRoundsOf(row);
  const finished = new Map(
    rounds
      .filter((round) => isRoundFinished(round, context.holes))
      .map((round) => [round.roundNumber, round]),
  );
  const missesScheduledRound = context.scheduledRoundNumbers.some(
    (roundNumber) => !finished.has(roundNumber),
  );
  // Strokes in a round the feed called off (#3359): their live to-par holds them, so it is not
  // their score.
  const playedCalledOffRound = rounds.some((round) => context.cancelledRoundNumbers.has(round.roundNumber));

  // Out of the event, or the event is over and they did not finish every round, or they have
  // strokes in a called-off round: the rounds they finished, then the unplayed score for every
  // other scheduled round. A round they withdrew partway through is dropped for it, and so is a
  // called-off round.
  if (isOutOfEvent(row) || (context.eventComplete && missesScheduledRound) || playedCalledOffRound) {
    const { unplayedRoundNumbers, penalty } = scoreUnplayed(
      context.scheduledRoundNumbers.filter((roundNumber) => !finished.has(roundNumber)),
    );
    const played = context.scheduledRoundNumbers.reduce(
      (sum, roundNumber) => sum + (finished.get(roundNumber)?.result.scoreToPar ?? 0),
      0,
    );
    const hasScore =
      unplayedRoundNumbers.length > 0 ||
      context.scheduledRoundNumbers.some((roundNumber) => finished.has(roundNumber));
    return { score: hasScore ? played + penalty : null, unplayedRoundNumbers };
  }

  // Still in it with a score (or done with every round): their live event to-par, untouched.
  const live = row.standing?.scoreToPar ?? null;
  if (live !== null || rounds.length > 0) {
    return { score: live, unplayedRoundNumbers: [] };
  }

  // Mid-event, still in it with no score at all: the unplayed score for each round the field has
  // moved past.
  const { unplayedRoundNumbers, penalty } = scoreUnplayed(
    context.scheduledRoundNumbers.filter(
      (roundNumber) => roundNumber < context.highestStartedRound,
    ),
  );
  return { score: unplayedRoundNumbers.length > 0 ? penalty : null, unplayedRoundNumbers };
}
