/**
 * Status bubbling (#2013, plan §6 step 5): a Season slot's status from its Matches, and an event's
 * status from its slots. Pure, so the refresh jobs and their tests read the same rule.
 */

import { MatchStatus, SeasonSlotStatus, SlotWindowStatus, SportEventStatus, ScoringFamily } from '@poolmaster/contract';
import { DAY_MS, MINUTE_MS } from './durations';
import { isMatchDecided, isMatchUnplayed } from './match-status';
import { DAY_ONLY_SLOT_STARTED_STATUSES, SPORT_EVENT_STATUS_MOVES } from './sport-event-status';
import { isDeclaredStatusMove, type AnyStatusMove, type StatusMove, type StatusMoves } from './status-moves';

/**
 * A Season slot's declared status moves (#3160), keyed by the status it is in. Its Matches start it,
 * complete it or cancel it (`seasonSlotStatusOf`), and take a slot set IN_PROGRESS by hand back to
 * SCHEDULED when none of them has started. A root admin starts, completes or cancels it by hand
 * (`adminSlotStatusMoves`, a part of these), and the feed cancels a slot nobody plays. COMPLETED and
 * CANCELLED are final: corrections go through Re-settle. `moveSeasonSlotStatus` in the core-api
 * adapters is the one writer.
 */
export const SEASON_SLOT_STATUS_MOVES = {
  [SeasonSlotStatus.SCHEDULED]: [SeasonSlotStatus.IN_PROGRESS, SeasonSlotStatus.COMPLETED, SeasonSlotStatus.CANCELLED],
  [SeasonSlotStatus.IN_PROGRESS]: [SeasonSlotStatus.SCHEDULED, SeasonSlotStatus.COMPLETED, SeasonSlotStatus.CANCELLED],
  [SeasonSlotStatus.COMPLETED]: [],
  [SeasonSlotStatus.CANCELLED]: [],
} as const satisfies StatusMoves<SeasonSlotStatus>;

/** A declared move of a Season slot's status: into `To`, or any declared move. */
export type SeasonSlotStatusMove<To extends SeasonSlotStatus = SeasonSlotStatus> = To extends SeasonSlotStatus
  ? ([To] extends [AnyStatusMove<typeof SEASON_SLOT_STATUS_MOVES>['to']] ? StatusMove<typeof SEASON_SLOT_STATUS_MOVES, To> : never)
  : never;

/**
 * A Season slot's date window status's declared moves (#3160): the feed or a root admin sets a
 * window as a best guess or as the published dates, either over the other, and a sync confirms a
 * guessed window once its games arrive. Any to any. `writeSlotWindow` and `moveSlotWindowStatus` in
 * the core-api adapters are its writers.
 */
export const SLOT_WINDOW_STATUS_MOVES = {
  [SlotWindowStatus.TENTATIVE]: [SlotWindowStatus.CONFIRMED],
  [SlotWindowStatus.CONFIRMED]: [SlotWindowStatus.TENTATIVE],
} as const satisfies StatusMoves<SlotWindowStatus>;

/** A declared move of a Season slot's window status: into `To`, or any declared move. */
export type SlotWindowStatusMove<To extends SlotWindowStatus = SlotWindowStatus> = To extends SlotWindowStatus
  ? ([To] extends [AnyStatusMove<typeof SLOT_WINDOW_STATUS_MOVES>['to']] ? StatusMove<typeof SLOT_WINDOW_STATUS_MOVES, To> : never)
  : never;

/** What a slot's status is computed from: where it stands, its Matches' statuses, and the feed's word that its play is over. */
export interface SlotStatusFacts {
  current: SeasonSlotStatus;
  matchStatuses: readonly MatchStatus[];
  /** The provider's feed called the slot's play final (a golf tournament's FINAL status) or called it off (#2384). */
  feedFinal: boolean;
}

/** Statuses a slot never leaves on its own: COMPLETED is final (corrections go through Re-settle, domain-model-concepts §4 *Not in the model*), and so is CANCELLED, set by a root admin or by the feed cancelling every Match. */
const SETTLED_SLOT_STATUSES: readonly SeasonSlotStatus[] = [SeasonSlotStatus.COMPLETED, SeasonSlotStatus.CANCELLED];

/** The feed cancelled every Match of the slot: its play was called off, in every scoring family (18.A). */
function everyMatchCancelled({ matchStatuses }: SlotStatusFacts): boolean {
  return matchStatuses.length > 0 && matchStatuses.every((status) => status === MatchStatus.CANCELLED);
}

function everyMatchDecided({ matchStatuses }: SlotStatusFacts): boolean {
  return matchStatuses.length > 0 && matchStatuses.every(isMatchDecided);
}

/**
 * When a slot's play is complete, one rule per scoring family. Matches and races are complete
 * when every Match is decided. A stroke-play event's rounds are not known in advance (a 3-round
 * event, a playoff), so it is complete only on the feed's word.
 *
 * Its values are code, so this is behaviour and the one registry for it, and stays here (#4420;
 * `rules/domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition, read
 * through a port*, **Data or code**). A yes or no, a number or a list about a family is a fact,
 * and goes on `ScoringFamilyDefinition`.
 */
const SLOT_COMPLETES = {
  [ScoringFamily.HEAD_TO_HEAD]: everyMatchDecided,
  [ScoringFamily.FINISH_POSITION]: everyMatchDecided,
  [ScoringFamily.STROKE_PLAY]: (facts: SlotStatusFacts) => facts.feedFinal,
} as const satisfies Record<ScoringFamily, (facts: SlotStatusFacts) => boolean>;

/**
 * Whether a slot's play is complete by its scoring family's own rule, whatever status it is in:
 * what a root admin who completes it by hand is told (`SlotCompleteConsequence.resultsFinal`).
 */
export function isSlotPlayComplete(scoringFamily: ScoringFamily, facts: SlotStatusFacts): boolean {
  return SLOT_COMPLETES[scoringFamily](facts);
}

/**
 * Whether a slot's play is over: COMPLETED or CANCELLED, which it never leaves on its own. A
 * contest settles a slot once it is (18.A), and settles itself once every covered slot is.
 */
export function isSlotStatusSettled(status: SeasonSlotStatus): boolean {
  return SETTLED_SLOT_STATUSES.includes(status);
}

/**
 * Whether a slot's play has begun, by its status: under way or over (`DAY_ONLY_SLOT_STARTED_STATUSES`).
 * A cancelled slot was never played, so it has not.
 * Don't use for: whether a slot has started for its picks and contests, which its posted start says
 * (`hasSeasonSlotStarted`).
 */
export function hasSlotPlayBegun(status: SeasonSlotStatus): boolean {
  return DAY_ONLY_SLOT_STARTED_STATUSES.includes(status);
}

/** Statuses of a slot whose play is not over: still to start, or under way. */
export const NOT_OVER_SEASON_SLOT_STATUSES: readonly SeasonSlotStatus[] = Object.values(SeasonSlotStatus)
  .filter((status) => !isSlotStatusSettled(status));

/**
 * Whether a Season slot can take an event (#3505): no event plays it and it is not finished. A
 * COMPLETED or CANCELLED slot is final (`SEASON_SLOT_STATUS_MOVES` names no move out of either), so
 * an event the feed lists for one later is never made on it: the events sync raises
 * EVENT_LISTED_FOR_FINISHED_SLOT instead. The one rule for every place the import picks a free slot.
 */
export function takesAnEvent(slot: { readonly sportEventId: string | null; readonly status: SeasonSlotStatus }): boolean {
  return slot.sportEventId === null && !isSlotStatusSettled(slot.status);
}

/**
 * Whether a finished slot counts toward a contest (#743, 18.A): a COMPLETED one. A CANCELLED slot
 * writes no standings and adds nothing to any total.
 */
export function isSlotCounted(status: SeasonSlotStatus): boolean {
  return status === SeasonSlotStatus.COMPLETED;
}

/**
 * Whether a covered slot of the contest was played and counted, in `sportEventId` where one is
 * named: its settle then saved a standing for every submitted entry. False when every such slot was
 * cancelled (#743), or finished with no event playing it: a completed contest then ranked nobody.
 * Read by a completed contest's boards and its podium (`contestPodiumPlace`). Don't use for: whether a slot of
 * a contest still in play has settled (`findSettledGameSlots`).
 */
export function countedForContest(contest: { readonly coveredSlots: readonly { readonly sportEventId: string | null; readonly status: SeasonSlotStatus }[] }, sportEventId?: string): boolean {
  return contest.coveredSlots.some((slot) => slot.sportEventId !== null
    && (sportEventId === undefined || slot.sportEventId === sportEventId) && isSlotCounted(slot.status));
}

/**
 * The status a slot's Matches give it: CANCELLED when the feed cancelled every one of them (18.A),
 * COMPLETED by its family's rule, IN_PROGRESS once any Match has started, SCHEDULED before. A
 * COMPLETED or CANCELLED slot keeps its status.
 */
export function seasonSlotStatusOf(scoringFamily: ScoringFamily, facts: SlotStatusFacts): SeasonSlotStatus {
  if (isSlotStatusSettled(facts.current)) return facts.current;
  if (everyMatchCancelled(facts)) return SeasonSlotStatus.CANCELLED;
  if (SLOT_COMPLETES[scoringFamily](facts)) return SeasonSlotStatus.COMPLETED;
  return facts.matchStatuses.some((status) => !isMatchUnplayed(status)) ? SeasonSlotStatus.IN_PROGRESS : SeasonSlotStatus.SCHEDULED;
}

/**
 * Whether a slot's Matches give it a final status it has not taken (#3301): it is not COMPLETED or
 * CANCELLED, yet its family's completion rule holds or the feed cancelled every Match, which is
 * `seasonSlotStatusOf`'s own answer. Its status refresh moves such a slot; one still waiting means
 * nothing settled it (its event's automatic lifecycle is off, or the refresh never ran), which the
 * SLOT_NOT_SETTLED finding shows a root admin once `slotSettleDueSince`'s wait has passed.
 */
export function isSlotPlayedNotSettled(scoringFamily: ScoringFamily, facts: SlotStatusFacts): boolean {
  return !isSlotStatusSettled(facts.current) && isSlotStatusSettled(seasonSlotStatusOf(scoringFamily, facts));
}

/**
 * Whether a COMPLETED slot's Matches changed after it completed (#2013): its family's completion
 * rule no longer holds, as when a Match moved back from final or the feed took back a
 * tournament's final. The slot stays COMPLETED, since COMPLETED is final; the change is a finding
 * for a root admin, who corrects it through Re-settle (domain-model-concepts §4 *Not in the model*). A slot with no Matches, which a
 * root admin completes by hand, has nothing that could change.
 */
export function isSlotChangedAfterCompleted(scoringFamily: ScoringFamily, facts: SlotStatusFacts): boolean {
  return facts.current === SeasonSlotStatus.COMPLETED && facts.matchStatuses.length > 0 && !SLOT_COMPLETES[scoringFamily](facts);
}

/** A status a root admin may set a slot to by hand: any but SCHEDULED, which only its Matches take it back to. */
export type AdminSlotStatusTarget = Exclude<SeasonSlotStatus, typeof SeasonSlotStatus.SCHEDULED>;

/** Those statuses as a list, in the order they come, for the contract that names them. */
export const ADMIN_SLOT_STATUS_TARGETS = [
  SeasonSlotStatus.IN_PROGRESS,
  SeasonSlotStatus.COMPLETED,
  SeasonSlotStatus.CANCELLED,
] as const satisfies readonly AdminSlotStatusTarget[];

/**
 * The statuses a root admin may set a slot to by hand (#2013), from where it stands: start it,
 * complete it (a postponed game that will not be played, a test slot, a tournament the feed never
 * calls final), or cancel it. COMPLETED and CANCELLED are final, so nothing moves on from them. A
 * slot set IN_PROGRESS by hand goes back to SCHEDULED on the next refresh of its Matches if none has
 * started; COMPLETED and CANCELLED hold.
 */
const ADMIN_SLOT_STATUS_MOVES: { readonly [From in SeasonSlotStatus]: readonly Extract<(typeof SEASON_SLOT_STATUS_MOVES)[From][number], AdminSlotStatusTarget>[] } = {
  // A root admin never takes a slot back to SCHEDULED.
  [SeasonSlotStatus.SCHEDULED]: [SeasonSlotStatus.IN_PROGRESS, SeasonSlotStatus.COMPLETED, SeasonSlotStatus.CANCELLED],
  [SeasonSlotStatus.IN_PROGRESS]: [SeasonSlotStatus.COMPLETED, SeasonSlotStatus.CANCELLED],
  [SeasonSlotStatus.COMPLETED]: [],
  [SeasonSlotStatus.CANCELLED]: [],
};

/**
 * The statuses a root admin may set a slot to from `status`, in the order they come: the one rule
 * for both the event's slot route and the Season's (#2644). A slot no event plays cannot start, as
 * nothing is played in it, so it may only be completed or cancelled.
 */
export function adminSlotStatusMoves(status: SeasonSlotStatus, { playedByEvent }: { playedByEvent: boolean }): readonly AdminSlotStatusTarget[] {
  const moves = ADMIN_SLOT_STATUS_MOVES[status];
  return playedByEvent ? moves : moves.filter((move) => move !== SeasonSlotStatus.IN_PROGRESS);
}

/**
 * The status an event's slots give it, or null for an event with no slots, which keeps its own:
 * CANCELLED when every slot is, COMPLETED when every slot is complete or cancelled, IN_PROGRESS
 * once any slot has started (a cancelled one has not), SCHEDULED before.
 */
function sportEventStatusOfSlots(slotStatuses: readonly SeasonSlotStatus[]): SportEventStatus | null {
  if (slotStatuses.length === 0) return null;
  if (slotStatuses.every((status) => status === SeasonSlotStatus.CANCELLED)) return SportEventStatus.CANCELLED;
  if (slotStatuses.every(isSlotStatusSettled)) return SportEventStatus.COMPLETED;
  // A cancelled slot was never played, so it starts nothing: the event waits for its other slots.
  return slotStatuses.some(hasSlotPlayBegun)
    ? SportEventStatus.IN_PROGRESS
    : SportEventStatus.SCHEDULED;
}

/**
 * The statuses an event moves through to take the status its slots give it, in order; none when
 * it stays where it is. A draft stays a draft (only release moves it). An event its slots finish
 * before it started passes through IN_PROGRESS, as its declared moves require. A status its
 * declared moves do not reach (back to SCHEDULED once started) is not taken.
 */
export function sportEventStatusStepsOfSlots(current: SportEventStatus, slotStatuses: readonly SeasonSlotStatus[]): SportEventStatus[] {
  if (current === SportEventStatus.DRAFT) return [];
  const target = sportEventStatusOfSlots(slotStatuses);
  if (target === null || target === current) return [];
  if (isDeclaredStatusMove(SPORT_EVENT_STATUS_MOVES, current, target)) return [target];
  return target === SportEventStatus.COMPLETED && isDeclaredStatusMove(SPORT_EVENT_STATUS_MOVES, current, SportEventStatus.IN_PROGRESS)
    ? [SportEventStatus.IN_PROGRESS, SportEventStatus.COMPLETED]
    : [];
}

/**
 * The status moves a read offers a root admin on a slot, each made through its event (setEventSlotStatus):
 * none on a slot no event plays, whose own moves are a read of their own (listSeasonSlotStatusMoves),
 * and none once its championship year takes no change any more (#4017).
 */
export function offeredSlotStatusMoves(status: SeasonSlotStatus, { playedByEvent, yearClosed }: { playedByEvent: boolean; yearClosed: boolean }): readonly AdminSlotStatusTarget[] {
  return yearClosed || !playedByEvent ? [] : adminSlotStatusMoves(status, { playedByEvent });
}

/** Why a slot's date window cannot be set now: each the API error code its refusal sends. */
export const SLOT_WINDOW_REFUSALS = ['CHAMPIONSHIP_YEAR_CLOSED', 'SEASON_SLOT_TAKES_NO_WINDOW', 'SEASON_SLOT_WINDOW_LOCKED'] as const;
export type SlotWindowRefusal = (typeof SLOT_WINDOW_REFUSALS)[number];

/**
 * Why a root admin cannot set a slot's date window now, or null when they can: the one rule of the
 * write and of every read that offers it (#4053). Its championship year is closing or settled, its
 * league's provider does not place it by date window, or it has completed: the sync places a slot's
 * games by its window on every run, so moving a finished one's could unplace its played games.
 */
export function slotWindowRefusalOf({ placedByWindow, status, yearClosed }: { placedByWindow: boolean; status: SeasonSlotStatus; yearClosed: boolean }): SlotWindowRefusal | null {
  if (yearClosed) return 'CHAMPIONSHIP_YEAR_CLOSED';
  if (!placedByWindow) return 'SEASON_SLOT_TAKES_NO_WINDOW';
  return status === SeasonSlotStatus.COMPLETED ? 'SEASON_SLOT_WINDOW_LOCKED' : null;
}

/** Why a Re-settle of the slot is refused, or null when it is allowed. */
export type SlotResettleRefusal = 'SEASON_SLOT_NOT_COMPLETED' | 'CHAMPIONSHIP_YEAR_CLOSED';

/**
 * How long a Re-settle waits in all before it gives up: its close job leaves the findings open,
 * and a correction's Re-settle stops waiting for a slot whose games stopped completing it (#3060).
 */
export const RESETTLE_GIVE_UP_AFTER_MS = DAY_MS;

/**
 * How long a correction to a settled slot waits before the slot re-settles by itself (#3060):
 * feeds correct in bursts, and every correction inside the window joins the one waiting job.
 */
export const CORRECTION_QUIET_WINDOW_MS = 30 * MINUTE_MS;
