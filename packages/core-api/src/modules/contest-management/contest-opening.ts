/**
 * Whether Create contest would take a contest of a given setup on an event right now (#1007), for
 * the public event pages' offers. The same checks as creating one (`ContestManagementService`'s
 * `assertSportEventContestEligible` and a bracket's teams), asked as a question instead
 * of refused with an error: past the cutoff is CLOSED, not released or not ready is NOT_YET.
 * It also says when the cutoff falls, so an event page is never kept past it (#1181).
 */
import {
  ContestEntryMethod,
  ContestOpening,
  ContestOpeningReason,
  eventPlaysMatches,
  hasSportEventStarted,
  LineupValue,
  isRosterContestType,
  slotToLockNext,
  type ContestType,
  ScoringDefinition,
  nonKnockoutWinPoints,
  type ContestRoundCoverage,
  type ContestScoring,
  type ContestTypeDefinition,
  SportEventStatus,
  TierSetKind,
  type SportLeagueEvent,
  type SportLeagueSeasonSlot,
  type SportEvent,
  ContestCutoffKind,
} from '@poolmaster/shared/domain';
import { evaluateEventOperationalState } from '../events/operational-timing';
import { cutoffTiming, slotWaitsForFeedingGames, type EventTiming } from '../contests/entry-window';
import type { ContestCreateSportEventReader, ContestCreateSportEventState } from './service';
import { picksGamesByWeek, weeklyGamesWait } from './event-games';

/** The setup asked about: how its entries pick, and the Season slot it would start at, when known. */
export interface ContestOpeningSetup {
  contestType: ContestType;
  /** What that contest type is: its template's `typeDefinition`. */
  typeDefinition: ContestTypeDefinition;
  /** How a contest of the setup scores (its template's): knockout round points alone ask for a knockout round (`scoresKnockoutRounds`). */
  scoring: ContestScoring;
  /** What a contest of the setup covers (the slots from its start on, #4416): a pick'em counts the games of these rounds (`weeklyGamesWait`). */
  coverage: ContestRoundCoverage;
  /** The Season slot a contest of the setup would start at (an event page's next slot), with its definition; omitted, its event's own. */
  startSlot?: { seasonSlotId: string; slotDefinitionId: string };
}

export interface ContestOpeningReader extends Pick<ContestCreateSportEventReader, 'findById' | 'findSlots' | 'findBracketProblems' | 'findKnockoutProblems' | 'countEventGames' | 'isSlotFieldDecided' | 'isPlayerSetBuilt' | 'areSetsPriced'> {
  /**
   * The soonest lock of the event's games that could still take a squares contest (not cancelled,
   * in a round of single games, its lock still ahead, #3078), or null when none is left: when a
   * squares contest made now would close at the earliest.
   */
  nextSquaresLock(sportEvent: ContestCreateSportEventState, now: Date): Promise<Date | null>;
}

/** Whether the setup opens on the event now, why not, and when the cutoff that would close it falls. */
export interface ContestOpeningWindow {
  opening: ContestOpening;
  /** Why it is NOT_YET or CLOSED; null when OPEN, or CLOSED because the event no longer exists or never takes the setup. */
  reason: ContestOpeningReason | null;
  /**
   * The setup's lock on the event, ahead of now (#3079): the lock of the slot it starts at, or for
   * squares the next game's lock (after which another game may still take one). Never a start: null
   * when CLOSED, with no start slot, and while the slot it starts at has no lock yet, which takes no
   * entries until it has one.
   */
  closesAt: Date | null;
}

/** What the event-level rule reads of an event: its row as the event list has it, no other read. */
export interface EventOpeningState {
  status: SportEventStatus;
  startDate: Date;
  participantCount: number;
  /** Whether it plays matches (`eventPlaysMatches`): only a knockout under way still opens to squares. */
  playsMatches: boolean;
}

/** The reasons the event-level rule gives, from the event row alone. */
export type EventOpeningReason = typeof ContestOpeningReason.EVENT_NOT_RELEASED | typeof ContestOpeningReason.FIELD_NOT_LOADED | typeof ContestOpeningReason.EVENT_STARTED;

/** Whether a contest of one contest type can be created on an event, and why not. */
export interface EventContestOpening {
  contestType: ContestType;
  opening: ContestOpening;
  /** Which of a slot's sets a contest of the type picks from (`ContestTypeDefinition.tierSetKind`, #2054); null for none. */
  tierSetKind: TierSetKind | null;
  /** Why it is NOT_YET or CLOSED; null when OPEN. */
  reason: EventOpeningReason | null;
}

/** A Season slot as an opening reads it: its status, its start, and whether it is a test slot. */
export type OpeningSlot = Pick<SportLeagueSeasonSlot, 'id' | 'status' | 'locksAt'>;

/**
 * The window of a contest covering these slots of the event, by the one cutoff rule
 * (`cutoffTiming`): it starts at the first of them, so a play-in under way does not close a
 * contest on the round after it (#2639). The window is the slots' lock (#3078).
 */
export function slotsWindow(event: EventTiming & { id: string }, slots: readonly OpeningSlot[]): EventTiming {
  return cutoffTiming({
    kind: ContestCutoffKind.FIRST_COVERED_GAME,
    coveredSlots: slots.map((slot) => ({ seasonSlotId: slot.id, sportEventId: event.id, status: slot.status, locksAt: slot.locksAt })),
  }, event, []);
}

/**
 * The one event-level rule (#1929, #1932): whether a contest type can start a contest on the
 * event now. A contest-ready event opens to every one. Whether it has started is judged by the
 * window of the slots the contest would cover (`startWindow`, #2639): Derek's rule is that a
 * contest goes by its covered slots' date and status, never the event's, so a bracket on the
 * Round of 64 still opens while the play-in is under way. With no window to hand (an event with no
 * slots), by the event's own start. A knockout under way still opens to a type played on one game
 * (squares), which closes at that game's kickoff (#711). Otherwise a started window is closed, and
 * an event not started waits to be released, then for its field.
 */
export function eventOpening(event: EventOpeningState, typeDefinition: Pick<ContestTypeDefinition, 'code' | 'tierSetKind' | 'playedOnOneGame'>, now: Date, startWindow?: EventTiming): EventContestOpening {
  const { code: contestType } = typeDefinition;
  const eventReasons = evaluateEventOperationalState({
    status: event.status,
    startDate: event.startDate,
    participantCount: event.participantCount,
    now,
  }).readinessReasons;
  const readinessReasons = startWindow === undefined
    ? eventReasons
    : [...eventReasons.filter((reason) => reason !== 'EVENT_STARTED'), ...(hasSportEventStarted(startWindow, now) ? ['EVENT_STARTED' as const] : [])];
  const knockoutUnderWay = event.playsMatches
    && event.status === SportEventStatus.IN_PROGRESS
    && eventReasons.every((reason) => reason === 'EVENT_STARTED');
  if (readinessReasons.length === 0 || (knockoutUnderWay && typeDefinition.playedOnOneGame)) {
    return { contestType, opening: ContestOpening.OPEN, tierSetKind: typeDefinition.tierSetKind, reason: null };
  }
  if (readinessReasons.includes('EVENT_STARTED')) {
    return { contestType, opening: ContestOpening.CLOSED, tierSetKind: typeDefinition.tierSetKind, reason: ContestOpeningReason.EVENT_STARTED };
  }
  const reason = readinessReasons.includes('EVENT_NOT_RELEASED') ? ContestOpeningReason.EVENT_NOT_RELEASED : ContestOpeningReason.FIELD_NOT_LOADED;
  return { contestType, opening: ContestOpening.NOT_YET, tierSetKind: typeDefinition.tierSetKind, reason };
}

/**
 * Nothing opens, with no wait or start to name: on an event that no longer exists, or for a setup
 * Create contest never takes on the event (knockout round points on one with no knockout round).
 */
const CLOSED_NO_REASON: ContestOpeningWindow = { opening: ContestOpening.CLOSED, reason: null, closesAt: null };

/**
 * Whether a setup on the event can open now. It starts from the event-level rule
 * (`eventOpening`) and only narrows it: a setup's own cutoff (the event's start, or for squares the
 * next game's kickoff), the games a survivor or pick'em starts on, the prices a
 * budget contest picks by, the teams of the slot a field contest starts at, and a bracket's teams. A CLOSED or NOT_YET event row stays so.
 *
 * Create contest refuses exactly when this is not OPEN, with one exception: FIELD_NOT_DECIDED. A
 * commissioner may set up a field contest as a draft before its first slot's teams are known, and
 * Open contest is what refuses it until they are. So FIELD_NOT_DECIDED means "you can set this up
 * now; it opens once the teams are known".
 */
export async function contestOpening(
  reader: ContestOpeningReader,
  sportEventId: string,
  setup: ContestOpeningSetup,
  now: Date,
): Promise<ContestOpeningWindow> {
  const sportEvent = await reader.findById(sportEventId);
  if (sportEvent === null) {
    return CLOSED_NO_REASON;
  }
  // The setup's window is the slot it starts at (#2639); without one, the event's own.
  const startSlot = setup.startSlot === undefined
    ? undefined
    : (await reader.findSlots([sportEvent.id])).get(sportEvent.id)?.find((slot) => slot.id === setup.startSlot?.seasonSlotId);
  const window = startSlot === undefined ? undefined : slotsWindow(sportEvent, [startSlot]);
  const eventRow = eventOpening(sportEvent, setup.typeDefinition, now, window);
  if (eventRow.opening === ContestOpening.CLOSED) {
    return { opening: ContestOpening.CLOSED, reason: eventRow.reason, closesAt: null };
  }
  // Knockout round points on an event that plays no knockout round never open there (#3836): Create contest refuses them.
  if (scoresKnockoutRounds(setup.typeDefinition, setup.scoring) && ((await reader.findKnockoutProblems([sportEvent.id])).get(sportEvent.id) ?? null) !== null) {
    return CLOSED_NO_REASON;
  }
  let closesAt: Date | null;
  if (setup.typeDefinition.playedOnOneGame) {
    // Its cutoff is its own game's lock, on the game the commissioner picks later.
    const kickoff = await reader.nextSquaresLock(sportEvent, now);
    if (kickoff === null) {
      return { opening: ContestOpening.CLOSED, reason: ContestOpeningReason.NO_GAME_LEFT, closesAt: null };
    }
    closesAt = kickoff;
  } else {
    // The lock of the slot it starts at (#3079), which the event row has found still ahead; none
    // while that slot has no lock yet, and none with no start slot: a start is never a lock.
    closesAt = window?.startDate ?? null;
  }
  if (eventRow.opening === ContestOpening.NOT_YET) {
    return { opening: ContestOpening.NOT_YET, reason: eventRow.reason, closesAt };
  }
  // A survivor or pick'em waits for the games of the event it starts on, and a pick'em against the spread for their spreads (#3851), as Create contest refuses it until then.
  if (picksGamesByWeek(setup.typeDefinition)) {
    const games = (await reader.countEventGames([sportEvent.id])).get(sportEvent.id);
    const wait = games === undefined ? null : weeklyGamesWait(setup, games);
    if (wait !== null) return { opening: ContestOpening.NOT_YET, reason: wait, closesAt };
  }
  // A budget contest waits for its set's prices (#4378), as Create contest refuses it until then; asked
  // before the teams below, which leave a draft that can be set up.
  if (setup.typeDefinition.picksBy === LineupValue.PRICE) {
    const [priced] = await reader.areSetsPriced([{ sportEventId: sportEvent.id, coveredSlotDefinitionIds: setup.coverage.slotDefinitionIds }]);
    if (priced !== true) return { opening: ContestOpening.NOT_YET, reason: ContestOpeningReason.FIELD_NOT_PRICED, closesAt };
  }
  // A contest picking from the field waits for every team of the slot it starts at (#2015);
  // brackets and pick'em pick sides, which can be "winner of", so they open earlier.
  if (isRosterContestType(setup.typeDefinition) && setup.startSlot !== undefined
    && slotWaitsForFeedingGames(sportEvent, setup.startSlot.slotDefinitionId)
    && !await reader.isSlotFieldDecided(sportEvent.id, setup.startSlot.seasonSlotId)) {
    return { opening: ContestOpening.NOT_YET, reason: ContestOpeningReason.FIELD_NOT_DECIDED, closesAt };
  }
  // A contest picking players waits for the player tier set of the slot it starts at (#2030); with
  // no start slot it has no set to pick from yet.
  if (setup.typeDefinition.tierSetKind === TierSetKind.PLAYER
    && (setup.startSlot === undefined || !await reader.isPlayerSetBuilt(sportEvent.id, setup.startSlot.seasonSlotId))) {
    return { opening: ContestOpening.NOT_YET, reason: ContestOpeningReason.PICKS_NOT_TIERED, closesAt };
  }
  const open: ContestOpeningWindow = { opening: ContestOpening.OPEN, reason: null, closesAt };
  return picksWholeBracket(setup.typeDefinition) ? withBracketProblem(open, setup.typeDefinition, (await reader.findBracketProblems([sportEvent.id])).get(sportEvent.id) ?? null) : open;
}

/**
 * Whether a setup's entry picks every game to the final (#721), so Create contest takes it only on
 * an event whose games fill in as a bracket (`findBracketProblem`): a type entered as a bracket.
 */
export function picksWholeBracket({ entryMethod }: Pick<ContestTypeDefinition, 'entryMethod'>): boolean {
  return entryMethod === ContestEntryMethod.BRACKET;
}

/**
 * Whether a setup scores how far each team goes (#715), so Create contest takes it only on an
 * event that plays a knockout round (`findKnockoutProblem`): knockout round points on any setup
 * but a bracket, which asks for its whole bracket instead (`picksWholeBracket`), and that scores
 * no win before the knockout rounds; one that does (#2971) has a week's or a matchday's wins to
 * score, so it is asked nothing.
 */
export function scoresKnockoutRounds(typeDefinition: Pick<ContestTypeDefinition, 'entryMethod'>, scoring: ContestScoring): boolean {
  return scoring.scoringDefinition === ScoringDefinition.KNOCKOUT_ROUND_POINTS && !picksWholeBracket(typeDefinition) && nonKnockoutWinPoints(scoring.settings) === null;
}

/**
 * A setup's opening once its event's bracket is asked about (#3836): an open bracket whose event's
 * games do not fill in as one (`problem`, `findBracketProblem`'s) waits as NOT_YET, BRACKET_NOT_SET,
 * since Create contest refuses it; any other opening stands. The one answer the offerings and the
 * event pages give, as Create contest decides it.
 */
export function withBracketProblem<Row extends { opening: ContestOpening; reason: ContestOpeningReason | null }>(row: Row, typeDefinition: Pick<ContestTypeDefinition, 'entryMethod'>, problem: string | null): Row {
  if (row.opening !== ContestOpening.OPEN || !picksWholeBracket(typeDefinition) || problem === null) return row;
  return { ...row, opening: ContestOpening.NOT_YET, reason: ContestOpeningReason.BRACKET_NOT_SET };
}

/** What an event's openings are read from: the event row as the event list has it, with its Season slots in play order, no other read. */
export interface EventOpeningFacts extends SportLeagueEvent, Pick<SportEvent, 'slotDefinitions'> {
  id: string;
  status: SportEventStatus;
  startDate: Date;
  participantCount: number;
  slots: readonly OpeningSlot[];
}

/**
 * Whether each contest type the event's sport league offers (its active templates', #2020) can
 * start a contest on it now (#1929), by the event-level rule, so the event list answers it for
 * every event with no further read. A contest made now starts at the event's next slot still to
 * lock (`slotToLockNext`, #3078), so that slot's window is the one judged (#2639); with none ahead, the
 * event's own. Create contest checks the chosen slots' and game's own cutoff when it takes the contest.
 */
export function eventContestOpenings(event: EventOpeningFacts, offeredContestTypes: readonly ContestTypeDefinition[], now: Date): EventContestOpening[] {
  const state: EventOpeningState = { ...event, playsMatches: eventPlaysMatches(event) };
  const next = slotToLockNext(event.slots, now);
  const window = next === null ? undefined : slotsWindow(event, [next]);
  return offeredContestTypes.map((typeDefinition) => eventOpening(state, typeDefinition, now, window));
}
