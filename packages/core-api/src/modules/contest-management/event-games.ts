/**
 * What a contest picked week by week (survivor, pick'em) asks of the games of the event it starts
 * on (#716, #719, #720, #785, #3851): Create contest refuses one on an event with no games to pick,
 * and a pick'em against the spread on one with a game missing its spread. The offerings and the
 * event pages ask the same counts, through the same reader, so they never offer such a setup open
 * where Create contest refuses it (#3836 rule A).
 */
import {
  ContestOpeningReason,
  ContestType,
  contestPickBasis,
  GamePickBasis,
  type ContestRoundCoverage,
  type ContestScoring,
} from '@poolmaster/shared/domain';

/** An event's games of one slot definition, cancelled ones left out. */
export interface SlotGameCounts {
  games: number;
  /** Those with no spread yet (#720). */
  withoutSpread: number;
}

/** An event's games as the week-by-week checks read them: one read of every event's games answers them all, whatever each contest covers. */
export interface EventGames {
  /** The event's games of each slot definition it plays (`coversMatchRound` reads a game's slot definition), cancelled ones left out. */
  bySlotDefinition: ReadonlyMap<string, SlotGameCounts>;
  /**
   * The games of the event's opening round, whatever a contest covers, with a team still to be
   * decided: a pool picked round by round needs only its first round's teams known, the later
   * rounds' come from the results (#785, #2971).
   */
  undecidedOpeningRound: number;
}

/** What a contest covering `coverage` counts of the event's games. */
export interface EventGameCounts extends SlotGameCounts {
  undecidedOpeningRound: number;
}

/** The event's games a contest covers (#2241): those of its covered slot definitions, or every game for a null coverage. */
export function gamesCovered(eventGames: EventGames, coverage: ContestRoundCoverage | null): EventGameCounts {
  const counted = coverage === null
    ? [...eventGames.bySlotDefinition.values()]
    : [...new Set(coverage.slotDefinitionIds)].flatMap((slotDefinitionId) => {
      const counts = eventGames.bySlotDefinition.get(slotDefinitionId);
      return counts === undefined ? [] : [counts];
    });
  return {
    games: counted.reduce((sum, counts) => sum + counts.games, 0),
    withoutSpread: counted.reduce((sum, counts) => sum + counts.withoutSpread, 0),
    undecidedOpeningRound: eventGames.undecidedOpeningRound,
  };
}

/** Whether a setup's entries pick week by week from the games of each week (survivor, pick'em): what `weeklyGamesWait` asks about. */
export function picksWeekByWeek(contestType: ContestType): boolean {
  return contestType === ContestType.SURVIVOR || contestType === ContestType.PICK_EM;
}

/** A week-by-week setup's wait on the games of the event it starts on. */
export type WeeklyGamesWait = typeof ContestOpeningReason.GAMES_NOT_SET | typeof ContestOpeningReason.SPREADS_NOT_SET;

/**
 * Why Create contest refuses a setup on the event it starts on for that event's games, or null when
 * the games do not stop it: a survivor needs a game of any round, a pick'em a game of the rounds it
 * covers (GAMES_NOT_SET), and a pick'em against the spread every covered game's spread
 * (SPREADS_NOT_SET). Any other setup is asked nothing. An opening round with a team still to be
 * decided is no wait: release refuses such an event, so Create contest treats one as a broken
 * invariant (`assertOpeningRoundDecided`), never as a reason to wait.
 */
export function weeklyGamesWait(
  setup: { contestType: ContestType; scoring: ContestScoring; coverage: ContestRoundCoverage },
  eventGames: EventGames,
): WeeklyGamesWait | null {
  if (setup.contestType === ContestType.SURVIVOR) {
    return gamesCovered(eventGames, null).games === 0 ? ContestOpeningReason.GAMES_NOT_SET : null;
  }
  if (setup.contestType !== ContestType.PICK_EM) return null;
  const covered = gamesCovered(eventGames, setup.coverage);
  if (covered.games === 0) return ContestOpeningReason.GAMES_NOT_SET;
  return contestPickBasis(setup.scoring) === GamePickBasis.AGAINST_THE_SPREAD && covered.withoutSpread > 0 ? ContestOpeningReason.SPREADS_NOT_SET : null;
}
