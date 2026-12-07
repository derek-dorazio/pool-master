/**
 * Whether Create contest would take a contest of a given setup on an event right now (#1007), for
 * the public event pages' offers. The same checks as creating one (`ContestManagementService`'s
 * `assertSportEventContestEligible` and a bracket's teams), asked as a question instead
 * of refused with an error: past the cutoff is CLOSED, not released or not ready is NOT_YET.
 * It also says when the cutoff falls, so an event page is never kept past it (#1181).
 */
import {
  ContestOpening,
  ContestOpeningReason,
  eventPlaysMatches,
  hasSportEventStarted,
  isRosterContestType,
  slotToStartNext,
  ContestType,
  SportEventStatus,
  TierSetKind,
  tierSetKindOf,
  type SportLeagueEvent,
  type SportLeagueSeasonSlot,
  type SportEvent,
} from '@poolmaster/shared/domain';
import { evaluateEventOperationalState } from '../events/operational-timing';
import { ContestCutoffKind, cutoffTiming, slotWaitsForFeedingGames, type EventTiming } from '../contests/entry-window';
import type { ContestCreateSportEventReader, ContestCreateSportEventState } from './service';

/** The setup asked about: how its entries pick, and the Season slot it would start at, when known. */
export interface ContestOpeningSetup {
  contestType: ContestType;
  /** The Season slot a contest of the setup would start at (an event page's next slot), with its definition; omitted, its event's own. */
  startSlot?: { seasonSlotId: string; slotDefinitionId: string };
}

export interface ContestOpeningReader extends Pick<ContestCreateSportEventReader, 'findById' | 'findSlots' | 'findBracketProblem' | 'isSlotFieldDecided' | 'isPlayerSetBuilt'> {
  /**
   * The soonest kickoff of the event's games that could still take a squares contest (not
   * cancelled, in a round of single games, not kicked off), or null when none is left.
   */
  nextSquaresKickoff(sportEvent: ContestCreateSportEventState, now: Date): Promise<Date | null>;
}

/** Whether the setup opens on the event now, why not, and when the cutoff that would close it falls. */
export interface ContestOpeningWindow {
  opening: ContestOpening;
  /** Why it is NOT_YET or CLOSED; null when OPEN, or CLOSED because the event no longer exists. */
  reason: ContestOpeningReason | null;
  /**
   * The setup's cutoff on the event, ahead of now: the start of the slot it starts at (the event's
   * start without one), or for squares the next game's kickoff (after which another game may still
   * take one). Null when CLOSED, and when the slot it starts at has no start yet on an event under way.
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
  /** Which of a slot's sets a contest of the type picks from (`tierSetKindOf`, #2054); null for none. */
  tierSetKind: TierSetKind | null;
  /** Why it is NOT_YET or CLOSED; null when OPEN. */
  reason: EventOpeningReason | null;
}

/** A Season slot as an opening reads it: its status, its start, and whether it is a test slot. */
export type OpeningSlot = Pick<SportLeagueSeasonSlot, 'id' | 'status' | 'startsAt' | 'isTestData'>;

/**
 * The window of a contest covering these slots of the event, by the one cutoff rule
 * (`cutoffTiming`): it starts at the first of them, so a play-in under way does not close a
 * contest on the round after it (#2639). A test slot stands on its event's timing.
 */
export function slotsWindow(event: EventTiming & { id: string }, slots: readonly OpeningSlot[], now: Date): EventTiming {
  return cutoffTiming({
    kind: ContestCutoffKind.FIRST_COVERED_GAME,
    coveredSlots: slots.map((slot) => ({ seasonSlotId: slot.id, sportEventId: event.id, status: slot.status, startsAt: slot.startsAt, isTestData: slot.isTestData })),
  }, event, [], now);
}

/**
 * The one event-level rule (#1929, #1932): whether a contest type can start a contest on the
 * event now. A contest-ready event opens to every one. Whether it has started is judged by the
 * window of the slots the contest would cover (`startWindow`, #2639): Derek's rule is that a
 * contest goes by its covered slots' date and status, never the event's, so a bracket on the
 * Round of 64 still opens while the play-in is under way. With no window to hand (an event with no
 * slots), by the event's own start. A knockout under way still opens to squares, which closes at
 * its own game's kickoff (#711). Otherwise a started window is closed, and an event not started
 * waits to be released, then for its field.
 */
export function eventOpening(event: EventOpeningState, contestType: ContestType, now: Date, startWindow?: EventTiming): EventContestOpening {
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
  if (readinessReasons.length === 0 || (knockoutUnderWay && contestType === ContestType.SQUARES)) {
    return { contestType, opening: ContestOpening.OPEN, tierSetKind: tierSetKindOf(contestType), reason: null };
  }
  if (readinessReasons.includes('EVENT_STARTED')) {
    return { contestType, opening: ContestOpening.CLOSED, tierSetKind: tierSetKindOf(contestType), reason: ContestOpeningReason.EVENT_STARTED };
  }
  const reason = readinessReasons.includes('EVENT_NOT_RELEASED') ? ContestOpeningReason.EVENT_NOT_RELEASED : ContestOpeningReason.FIELD_NOT_LOADED;
  return { contestType, opening: ContestOpening.NOT_YET, tierSetKind: tierSetKindOf(contestType), reason };
}

/** An event that no longer exists: nothing opens on it, and it has no wait or start to name. */
const CLOSED_UNKNOWN: ContestOpeningWindow = { opening: ContestOpening.CLOSED, reason: null, closesAt: null };

/**
 * Whether a setup on the event can open now. It starts from the event-level rule
 * (`eventOpening`) and only narrows it: a setup's own cutoff (the event's start, or for squares the
 * next game's kickoff), the teams of the slot a field contest starts at, and a bracket's teams. A CLOSED or NOT_YET event row stays so.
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
    return CLOSED_UNKNOWN;
  }
  // The setup's window is the slot it starts at (#2639); without one, the event's own.
  const startSlot = setup.startSlot === undefined
    ? undefined
    : (await reader.findSlots([sportEvent.id])).get(sportEvent.id)?.find((slot) => slot.id === setup.startSlot?.seasonSlotId);
  const window = startSlot === undefined ? undefined : slotsWindow(sportEvent, [startSlot], now);
  const eventRow = eventOpening(sportEvent, setup.contestType, now, window);
  if (eventRow.opening === ContestOpening.CLOSED) {
    return { opening: ContestOpening.CLOSED, reason: eventRow.reason, closesAt: null };
  }
  let closesAt: Date | null;
  if (setup.contestType === ContestType.SQUARES) {
    // A squares contest's cutoff is its own game's kickoff, which the commissioner picks later.
    const kickoff = await reader.nextSquaresKickoff(sportEvent, now);
    if (kickoff === null) {
      return { opening: ContestOpening.CLOSED, reason: ContestOpeningReason.NO_GAME_LEFT, closesAt: null };
    }
    closesAt = kickoff;
  } else if (window === undefined) {
    // With no start slot, its window is the event's own, which the event row has already found still ahead.
    closesAt = sportEvent.startDate;
  } else {
    // The slot it starts at, which the event row has found still ahead. A slot with no start yet
    // closes at the event's start while that is ahead, and names no time on an event under way.
    closesAt = window.startDate ?? (hasSportEventStarted(sportEvent, now) ? null : sportEvent.startDate);
  }
  if (eventRow.opening === ContestOpening.NOT_YET) {
    return { opening: ContestOpening.NOT_YET, reason: eventRow.reason, closesAt };
  }
  // A contest picking from the field waits for every team of the slot it starts at (#2015);
  // brackets and pick'em pick sides, which can be "winner of", so they open earlier.
  if (isRosterContestType(setup.contestType) && setup.startSlot !== undefined
    && slotWaitsForFeedingGames(sportEvent, setup.startSlot.slotDefinitionId)
    && !await reader.isSlotFieldDecided(sportEvent.id, setup.startSlot.seasonSlotId)) {
    return { opening: ContestOpening.NOT_YET, reason: ContestOpeningReason.FIELD_NOT_DECIDED, closesAt };
  }
  // A contest picking players waits for the player tier set of the slot it starts at (#2030); with
  // no start slot it has no set to pick from yet.
  if (tierSetKindOf(setup.contestType) === TierSetKind.PLAYER
    && (setup.startSlot === undefined || !await reader.isPlayerSetBuilt(sportEvent.id, setup.startSlot.seasonSlotId))) {
    return { opening: ContestOpening.NOT_YET, reason: ContestOpeningReason.PICKS_NOT_TIERED, closesAt };
  }
  if (setup.contestType === ContestType.BRACKET && await reader.findBracketProblem(sportEvent.id) !== null) {
    return { opening: ContestOpening.NOT_YET, reason: ContestOpeningReason.BRACKET_NOT_SET, closesAt };
  }
  return { opening: ContestOpening.OPEN, reason: null, closesAt };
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
 * start (`slotToStartNext`), so that slot's window is the one judged (#2639); with none ahead, the
 * event's own. Create contest checks the chosen slots' and game's own cutoff when it takes the contest.
 */
export function eventContestOpenings(event: EventOpeningFacts, offeredContestTypes: readonly ContestType[], now: Date): EventContestOpening[] {
  const state: EventOpeningState = { ...event, playsMatches: eventPlaysMatches(event) };
  const next = slotToStartNext(event.slots, event, now);
  const window = next === null ? undefined : slotsWindow(event, [next], now);
  return offeredContestTypes.map((contestType) => eventOpening(state, contestType, now, window));
}
